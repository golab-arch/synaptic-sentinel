import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCANNERS_MANIFEST } from '../../cli/src/scanners/scanners.manifest.js';
import { buildTrivyDbUpdateArgs, lastStderrLine } from '../src/trivy/trivy-scout.js';

/**
 * v0.3.25 (#4): `globalSetup` del proyecto Vitest `integration`.
 *
 * Actualiza UNA vez la base de vulnerabilidades de Trivy (~140 MB, vence
 * cada 24 h) antes de los tests de integracion. Sin esto, el primer test que
 * corre Trivy con la base vencida (el scout, `cli-runner`) se come la
 * descarga dentro de su timeout de 120 s y falla. Con la base al dia tarda
 * menos de un segundo. Usa los mismos argumentos que `TrivyScout`.
 *
 * Si el binario no esta instalado no hace nada (los tests se omiten solos).
 * Si la descarga falla, avisa y sigue: el test de Trivy mostrara el motivo.
 */
export default function setup(): void {
  const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const version = SCANNERS_MANIFEST.scanners.trivy?.version;
  if (version === undefined) return;
  const binaryName = process.platform === 'win32' ? 'trivy.exe' : 'trivy';
  const binaryPath = join(repoRoot, SCANNERS_MANIFEST.installDir, 'trivy', version, binaryName);
  if (!existsSync(binaryPath)) return;

  const startedAt = Date.now();
  const result = spawnSync(binaryPath, buildTrivyDbUpdateArgs(), {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 16 * 60 * 1000,
  });
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  if (result.status !== 0) {
    console.warn(
      `[integration setup] Trivy DB update failed after ${seconds} s: ` +
        `${lastStderrLine(result.stderr ?? '') || String(result.error ?? 'unknown error')}`,
    );
    return;
  }
  console.log(`[integration setup] Trivy DB ready (${seconds} s).`);
}
