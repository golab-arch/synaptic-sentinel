import { access } from 'node:fs/promises';
import type {
  FindingCategory,
  ScanRequest,
  ScoutAgent,
  ScoutResult,
} from '@synaptic-sentinel/core';
import { runProcess, type ProcessResult } from '../run-process.js';
import { TrivyOutputSchema } from './trivy-output.js';
import { normalizeTrivyOutput } from './normalizer.js';

/**
 * v0.3.25 (#3): tope de Trivy para descargar su base de vulnerabilidades
 * (~140 MB, vence cada 24 h). El default de Trivy (5 min) cortaba la
 * descarga desde `mirror.gcr.io` a ~300 KB/s ("context deadline exceeded").
 */
export const TRIVY_DB_UPDATE_TIMEOUT = '15m';

/**
 * v0.3.25 (#3): presupuesto total del scout en el Coordinator: la
 * actualizacion de la base (hasta 15 min) mas el escaneo.
 */
export const TRIVY_SCOUT_TIMEOUT_MS = 20 * 60 * 1000;

/** Ejecuta un proceso (inyectable en tests). */
export type RunProcessFn = (
  command: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal | undefined,
) => Promise<ProcessResult>;

/** Opciones de construccion de un `TrivyScout`. */
export interface TrivyScoutOptions {
  /** Ruta al binario de Trivy (lo instala `synaptic-sentinel scanners install`). */
  readonly binaryPath: string;
  /** Ejecutor de procesos; por defecto `runProcess` (los tests lo reemplazan). */
  readonly run?: RunProcessFn;
}

/**
 * Construye los argumentos de `trivy fs` para una peticion de escaneo.
 *
 * v0.3.25 (#3): el escaneo no actualiza la base (`--skip-db-update`); de eso
 * se encarga antes {@link buildTrivyDbUpdateArgs}, con su propio timeout.
 */
export function buildTrivyArgs(request: ScanRequest): string[] {
  const target = request.targetPaths[0] ?? '.';
  return ['fs', '--scanners', 'vuln', '--format', 'json', '--quiet', '--skip-db-update', target];
}

/**
 * v0.3.25 (#3): argumentos para actualizar la base de vulnerabilidades sin
 * escanear. Si la base esta al dia, Trivy no descarga nada. Se mantiene el
 * orden de repositorios por defecto de Trivy (`mirror.gcr.io`, luego
 * `ghcr.io` si el primero da error).
 */
export function buildTrivyDbUpdateArgs(): string[] {
  return [
    'fs',
    '--download-db-only',
    '--timeout',
    TRIVY_DB_UPDATE_TIMEOUT,
    '--no-progress',
    '--quiet',
  ];
}

/** Argumentos para leer la fecha de la base instalada. */
export function buildTrivyVersionArgs(): string[] {
  return ['version', '--format', 'json'];
}

/**
 * Lee `VulnerabilityDB.UpdatedAt` de `trivy version --format json` y la
 * devuelve como fecha `YYYY-MM-DD`; `undefined` si no se puede leer.
 */
export function parseTrivyDbDate(versionJson: string): string | undefined {
  try {
    const parsed = JSON.parse(versionJson) as { VulnerabilityDB?: { UpdatedAt?: unknown } };
    const updatedAt = parsed.VulnerabilityDB?.UpdatedAt;
    if (typeof updatedAt !== 'string') return undefined;
    const match = /^\d{4}-\d{2}-\d{2}/.exec(updatedAt);
    return match?.[0];
  } catch {
    return undefined;
  }
}

/**
 * Ultima linea util del stderr de Trivy (el motivo del fallo), sin el
 * timestamp ni el prefijo `FATAL\tFatal error\t` de su logger.
 */
export function lastStderrLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines.at(-1) ?? '';
  return last.replace(/^\S+\t(?:FATAL|ERROR)\t(?:Fatal error\t)?/, '');
}

/**
 * Scout de SCA que envuelve Trivy.
 *
 * Ejecuta `trivy fs --scanners vuln` como child process dentro del perimetro
 * del cliente y normaliza su salida JSON a `Finding[]` (categoria `SCA`):
 * dependencias con vulnerabilidades conocidas. Solo escanea vulnerabilidades
 * — secrets y misconfig son tarea de otros scouts. Un fallo se reporta como
 * `ScoutResult` `failed`; este scout nunca lanza desde `scan()`.
 *
 * v0.3.25 (#3): dos fases. (1) Actualiza la base de vulnerabilidades (cache
 * propia de Trivy) con un timeout de 15 min. (2) Escanea sin actualizarla.
 * Si (1) falla pero hay una base previa en disco, escanea con ella y el
 * resultado es `partial`, con un error que lo dice y su fecha: una base con
 * un dia de atraso es mejor que perder todo el SCA.
 */
export class TrivyScout implements ScoutAgent {
  readonly id = 'trivy';
  readonly displayName = 'Trivy';
  readonly category: FindingCategory = 'SCA';
  readonly timeoutMs = TRIVY_SCOUT_TIMEOUT_MS;

  readonly #run: RunProcessFn;

  constructor(private readonly options: TrivyScoutOptions) {
    this.#run = options.run ?? runProcess;
  }

  async isAvailable(): Promise<boolean> {
    try {
      await access(this.options.binaryPath);
      return true;
    } catch {
      return false;
    }
  }

  async scan(request: ScanRequest): Promise<ScoutResult> {
    const startedAt = new Date().toISOString();

    if (!(await this.isAvailable())) {
      return this.failedResult(
        request.scanId,
        startedAt,
        `Binario de Trivy no encontrado: ${this.options.binaryPath}`,
      );
    }

    try {
      // Fase 1: actualizar la base (no-op si esta al dia).
      const update = await this.#run(
        this.options.binaryPath,
        buildTrivyDbUpdateArgs(),
        request.rootPath,
        request.signal,
      );
      const updateFailed = update.exitCode !== 0;

      // Fase 2: escanear sin tocar la base.
      const proc = await this.#run(
        this.options.binaryPath,
        buildTrivyArgs(request),
        request.rootPath,
        request.signal,
      );

      if (updateFailed && proc.exitCode !== 0) {
        // Sin base previa (o el escaneo tambien fallo): no hay SCA posible.
        return this.failedResult(
          request.scanId,
          startedAt,
          `Could not download Trivy's vulnerability database (about 140 MB) within ` +
            `${TRIVY_DB_UPDATE_TIMEOUT}, and there is no earlier copy to scan with. ` +
            `Check the network and scan again. Trivy said: ${lastStderrLine(update.stderr)}`,
        );
      }

      let rawJson: unknown;
      try {
        // Trivy emite un objeto JSON; tolerar stdout vacio.
        rawJson = JSON.parse(proc.stdout.trim() === '' ? '{}' : proc.stdout);
      } catch {
        return this.failedResult(
          request.scanId,
          startedAt,
          `Trivy no devolvio JSON valido (exit ${String(proc.exitCode)}). ${proc.stderr.trim()}`,
        );
      }

      const parsed = TrivyOutputSchema.safeParse(rawJson);
      if (!parsed.success) {
        return this.failedResult(
          request.scanId,
          startedAt,
          `Salida de Trivy inesperada: ${parsed.error.message}`,
        );
      }

      const findings = normalizeTrivyOutput(parsed.data, {
        scanId: request.scanId,
        scoutId: this.id,
        rootPath: request.rootPath,
      });

      if (updateFailed) {
        const dbDate = await this.#readDbDate(request);
        return {
          scoutId: this.id,
          scanId: request.scanId,
          findings,
          status: 'partial',
          startedAt,
          finishedAt: new Date().toISOString(),
          error:
            `Trivy's vulnerability database could not be updated, so this scan used the copy ` +
            `already on disk${dbDate !== undefined ? ` (from ${dbDate})` : ''}. Advisories ` +
            `published since then are missing. Trivy said: ${lastStderrLine(update.stderr)}`,
        };
      }

      return {
        scoutId: this.id,
        scanId: request.scanId,
        findings,
        status: 'ok',
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return this.failedResult(request.scanId, startedAt, message);
    }
  }

  /** Fecha de la base instalada; `undefined` si no se puede leer. */
  async #readDbDate(request: ScanRequest): Promise<string | undefined> {
    try {
      const version = await this.#run(
        this.options.binaryPath,
        buildTrivyVersionArgs(),
        request.rootPath,
        request.signal,
      );
      return version.exitCode === 0 ? parseTrivyDbDate(version.stdout) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Construye un `ScoutResult` en estado `failed`. */
  private failedResult(scanId: string, startedAt: string, error: string): ScoutResult {
    return {
      scoutId: this.id,
      scanId,
      findings: [],
      status: 'failed',
      startedAt,
      finishedAt: new Date().toISOString(),
      error,
    };
  }
}
