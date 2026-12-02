import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  TrivyScout,
  TRIVY_SCOUT_TIMEOUT_MS,
  buildTrivyArgs,
  buildTrivyDbUpdateArgs,
  lastStderrLine,
  parseTrivyDbDate,
  type RunProcessFn,
} from '../../src/trivy/trivy-scout.js';
import type { ProcessResult } from '../../src/run-process.js';
import type { ScanRequest } from '@synaptic-sentinel/core';

/** Binario "existente" para que isAvailable() sea true (este mismo archivo). */
const existingBinary = fileURLToPath(import.meta.url);

/** Salida JSON minima de Trivy con una vulnerabilidad en lodash. */
const TRIVY_JSON = JSON.stringify({
  Results: [
    {
      Target: 'package-lock.json',
      Class: 'lang-pkgs',
      Type: 'npm',
      Vulnerabilities: [
        {
          VulnerabilityID: 'CVE-2021-23337',
          PkgName: 'lodash',
          InstalledVersion: '4.17.20',
          FixedVersion: '4.17.21',
          Severity: 'HIGH',
          Title: 'lodash: command injection via template',
        },
      ],
    },
  ],
});

/** Ejecutor falso: responde segun el subcomando y registra las llamadas. */
function fakeRun(responses: {
  update: ProcessResult;
  scan: ProcessResult;
  version?: ProcessResult;
}): { run: RunProcessFn; calls: string[][] } {
  const calls: string[][] = [];
  const run: RunProcessFn = (_cmd, args) => {
    calls.push([...args]);
    if (args[0] === 'version') {
      return Promise.resolve(responses.version ?? { stdout: '', stderr: '', exitCode: 1 });
    }
    return Promise.resolve(args.includes('--download-db-only') ? responses.update : responses.scan);
  };
  return { run, calls };
}

const OK_EMPTY: ProcessResult = { stdout: '', stderr: '', exitCode: 0 };
const DEADLINE: ProcessResult = {
  stdout: '',
  stderr:
    'FATAL\tFatal error\tinit error: DB error: failed to download vulnerability DB: ' +
    'context deadline exceeded\n',
  exitCode: 1,
};

const baseRequest: ScanRequest = {
  scanId: 'scan-1',
  rootPath: '/proyecto',
  targetPaths: [],
  mode: 'full',
};

describe('buildTrivyArgs', () => {
  it('construye los argumentos de "trivy fs --scanners vuln" con salida JSON', () => {
    const args = buildTrivyArgs(baseRequest);
    expect(args[0]).toBe('fs');
    expect(args).toContain('--scanners');
    expect(args).toContain('vuln');
    expect(args).toContain('--format');
    expect(args).toContain('json');
    expect(args).toContain('--quiet');
    expect(args[args.length - 1]).toBe('.'); // sin targets -> directorio actual
  });

  it('usa el primer target cuando la peticion trae rutas', () => {
    const args = buildTrivyArgs({ ...baseRequest, targetPaths: ['pkg'] });
    expect(args[args.length - 1]).toBe('pkg');
  });

  it('v0.3.25 #3: el escaneo no actualiza la base', () => {
    expect(buildTrivyArgs(baseRequest)).toContain('--skip-db-update');
  });
});

describe('buildTrivyDbUpdateArgs (v0.3.25 #3)', () => {
  it('solo descarga la base, con timeout de 15 min y sin barra de progreso', () => {
    const args = buildTrivyDbUpdateArgs();
    expect(args).toEqual([
      'fs',
      '--download-db-only',
      '--timeout',
      '15m',
      '--no-progress',
      '--quiet',
    ]);
    // Mantiene el orden de repositorios por defecto de Trivy.
    expect(args).not.toContain('--db-repository');
  });
});

describe('parseTrivyDbDate (v0.3.25 #3)', () => {
  it('extrae la fecha de VulnerabilityDB.UpdatedAt', () => {
    const json = JSON.stringify({
      Version: '0.70.0',
      VulnerabilityDB: { Version: 2, UpdatedAt: '2026-12-01T07:10:20.651039486Z' },
    });
    expect(parseTrivyDbDate(json)).toBe('2026-12-01');
  });

  it('undefined si no hay base o el JSON no es valido', () => {
    expect(parseTrivyDbDate(JSON.stringify({ Version: '0.70.0' }))).toBeUndefined();
    expect(parseTrivyDbDate('no es json')).toBeUndefined();
  });
});

describe('lastStderrLine (v0.3.25 #3)', () => {
  it('deja solo el motivo, sin timestamp ni prefijo FATAL (salida real de Trivy 0.70)', () => {
    const stderr =
      '2026-12-02T15:34:56-03:00\tFATAL\tFatal error\trun error: init error: DB error: ' +
      'failed to download vulnerability DB: copy error: context deadline exceeded\n';
    expect(lastStderrLine(stderr)).toBe(
      'run error: init error: DB error: failed to download vulnerability DB: ' +
        'copy error: context deadline exceeded',
    );
    expect(lastStderrLine('')).toBe('');
  });
});

describe('TrivyScout.scan en dos fases (v0.3.25 #3)', () => {
  it('declara un presupuesto propio de 20 min', () => {
    expect(new TrivyScout({ binaryPath: existingBinary }).timeoutMs).toBe(TRIVY_SCOUT_TIMEOUT_MS);
    expect(TRIVY_SCOUT_TIMEOUT_MS).toBe(20 * 60 * 1000);
  });

  it('actualiza la base y luego escanea: ok', async () => {
    const { run, calls } = fakeRun({
      update: OK_EMPTY,
      scan: { stdout: TRIVY_JSON, stderr: '', exitCode: 0 },
    });
    const result = await new TrivyScout({ binaryPath: existingBinary, run }).scan(baseRequest);
    expect(result.status).toBe('ok');
    expect(result.findings).toHaveLength(1);
    expect(result.error).toBeUndefined();
    expect(calls.map((args) => args.includes('--download-db-only'))).toEqual([true, false]);
  });

  it('si la base no se actualiza pero hay una previa: partial, con hallazgos y la fecha', async () => {
    const { run } = fakeRun({
      update: DEADLINE,
      scan: { stdout: TRIVY_JSON, stderr: '', exitCode: 0 },
      version: {
        stdout: JSON.stringify({ VulnerabilityDB: { UpdatedAt: '2026-12-01T07:10:20Z' } }),
        stderr: '',
        exitCode: 0,
      },
    });
    const result = await new TrivyScout({ binaryPath: existingBinary, run }).scan(baseRequest);
    expect(result.status).toBe('partial');
    expect(result.findings).toHaveLength(1);
    expect(result.error).toContain('could not be updated');
    expect(result.error).toContain('(from 2026-12-01)');
    expect(result.error).toContain('context deadline exceeded');
  });

  it('si no se actualiza y no hay base previa: failed con un mensaje claro', async () => {
    const { run } = fakeRun({
      update: DEADLINE,
      scan: {
        stdout: '',
        stderr: 'FATAL\t--skip-db-update cannot be specified on the first run\n',
        exitCode: 1,
      },
    });
    const result = await new TrivyScout({ binaryPath: existingBinary, run }).scan(baseRequest);
    expect(result.status).toBe('failed');
    expect(result.findings).toEqual([]);
    expect(result.error).toContain('no earlier copy');
    expect(result.error).toContain('context deadline exceeded');
  });
});

describe('TrivyScout', () => {
  it('expone su identidad de scout', () => {
    const scout = new TrivyScout({ binaryPath: '/x/trivy' });
    expect(scout.id).toBe('trivy');
    expect(scout.displayName).toBe('Trivy');
    expect(scout.category).toBe('SCA');
  });

  it('isAvailable() es true si el binario existe', async () => {
    const scout = new TrivyScout({ binaryPath: fileURLToPath(import.meta.url) });
    expect(await scout.isAvailable()).toBe(true);
  });

  it('isAvailable() es false si el binario no existe', async () => {
    const scout = new TrivyScout({ binaryPath: '/ruta/que/no/existe/trivy-zzz' });
    expect(await scout.isAvailable()).toBe(false);
  });

  it('scan() devuelve un ScoutResult failed si el binario no esta disponible', async () => {
    const scout = new TrivyScout({ binaryPath: '/ruta/que/no/existe/trivy-zzz' });
    const result = await scout.scan(baseRequest);
    expect(result.status).toBe('failed');
    expect(result.scoutId).toBe('trivy');
    expect(result.findings).toEqual([]);
    expect(result.error).toBeDefined();
  });
});
