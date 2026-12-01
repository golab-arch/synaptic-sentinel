import { describe, it, expect } from 'vitest';
import {
  isScaReachabilityUnestablished,
  scaProductionLoaderCount,
  scaReachabilityEvidence,
  SCA_UNESTABLISHED_LABEL,
} from '../../src/coordinator/sca-reachability.js';
import type { ScaMetadata, ScaUsageFile } from '../../src/types/finding.js';

/** Metadata SCA minima con el uso y el contexto dados. */
function sca(partial: Partial<ScaMetadata>): { sca: ScaMetadata } {
  return { sca: { packageName: 'pkg', installedVersion: '1.0.0', fixVersions: [], ...partial } };
}

const server: ScaUsageFile = { path: 'src/api/server.ts', trustBoundary: 'public-entry' };
const typeOnly: ScaUsageFile = { path: 'src/api/routes/a.ts', typeOnly: true };
const test: ScaUsageFile = { path: 'src/__tests__/a.test.ts', trustBoundary: 'test-fixture' };

describe('isScaReachabilityUnestablished (v0.3.24 A4)', () => {
  it('solo un SCA inconclusive', () => {
    expect(SCA_UNESTABLISHED_LABEL).toBe('Affected · reachability not established');
    expect(isScaReachabilityUnestablished('SCA', 'inconclusive')).toBe(true);
    expect(isScaReachabilityUnestablished('SCA', 'false_positive')).toBe(false);
    expect(isScaReachabilityUnestablished('SCA', 'true_positive')).toBe(false);
    expect(isScaReachabilityUnestablished('SCA', undefined)).toBe(false);
    expect(isScaReachabilityUnestablished('SAST', 'inconclusive')).toBe(false);
  });
});

describe('scaProductionLoaderCount (v0.3.24 A4)', () => {
  it('muestra completa: descuenta import type y tests', () => {
    expect(
      scaProductionLoaderCount({
        importerCount: 3,
        runtimeImporterCount: 2,
        importers: [server, typeOnly, test],
      }),
    ).toBe(1);
  });

  it('muestra recortada: cuenta el total de runtime (conservador)', () => {
    expect(
      scaProductionLoaderCount({ importerCount: 18, runtimeImporterCount: 2, importers: [server] }),
    ).toBe(2);
  });

  it('sin datos de runtime (previo a A2): cuenta cualquier import', () => {
    expect(scaProductionLoaderCount({ importerCount: 4, importers: [server] })).toBe(4);
  });
});

describe('scaReachabilityEvidence (v0.3.24 A4)', () => {
  it('sin evidencia de uso: lo dice', () => {
    expect(scaReachabilityEvidence({})).toBe('How this project uses the package was not analyzed.');
    expect(scaReachabilityEvidence(sca({}))).toBe(
      'How this project uses the package was not analyzed.',
    );
  });

  it('directa cargada en runtime: cantidad y un archivo de ejemplo (caso fastify SAAS)', () => {
    const evidence = scaReachabilityEvidence(
      sca({
        dependencyContext: {
          directness: 'direct',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy: [],
        },
        usage: {
          importerCount: 18,
          runtimeImporterCount: 2,
          importers: [server, test, typeOnly],
          viaIntroducers: [],
        },
      }),
    );
    expect(evidence).toBe(
      'Direct dependency, loaded at runtime by 2 file(s) (e.g. src/api/server.ts).',
    );
  });

  it('directa importada solo como tipos o por tests', () => {
    const evidence = scaReachabilityEvidence(
      sca({
        dependencyContext: {
          directness: 'direct',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy: [],
        },
        usage: {
          importerCount: 2,
          runtimeImporterCount: 1,
          importers: [typeOnly, test],
          viaIntroducers: [],
        },
      }),
    );
    expect(evidence).toBe('Direct dependency, imported only as types or by tests (2 file(s)).');
  });

  it('directa sin ningun importador en el alcance', () => {
    const evidence = scaReachabilityEvidence(
      sca({
        dependencyContext: {
          directness: 'direct',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy: [],
        },
        usage: { importerCount: 0, runtimeImporterCount: 0, importers: [], viaIntroducers: [] },
      }),
    );
    expect(evidence).toContain("no source file in this lockfile's scope imports it");
  });

  it('transitiva: nombra cada introductor y si se carga (caso node-forge SAAS)', () => {
    const evidence = scaReachabilityEvidence(
      sca({
        dependencyContext: {
          directness: 'indirect',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy: ['firebase-admin@13.7.0', '@scope/tool@2.0.0'],
        },
        usage: {
          importerCount: 0,
          runtimeImporterCount: 0,
          importers: [],
          viaIntroducers: [
            {
              packageName: 'firebase-admin',
              importerCount: 6,
              runtimeImporterCount: 4,
              importers: [{ path: 'src/storage/firestore/firestore-client.ts' }],
            },
            {
              packageName: '@scope/tool',
              importerCount: 1,
              runtimeImporterCount: 0,
              importers: [{ path: 'src/x.ts', typeOnly: true }],
            },
          ],
        },
      }),
    );
    expect(evidence).toBe(
      'Transitive dependency, introduced by firebase-admin@13.7.0, loaded at runtime by 4 ' +
        'file(s) (e.g. src/storage/firestore/firestore-client.ts); @scope/tool@2.0.0, not ' +
        'loaded at runtime outside tests.',
    );
  });

  it('transitiva sin introductor conocido, pero importada directamente', () => {
    const evidence = scaReachabilityEvidence(
      sca({
        dependencyContext: {
          directness: 'indirect',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy: [],
        },
        usage: {
          importerCount: 1,
          runtimeImporterCount: 1,
          importers: [server],
          viaIntroducers: [],
        },
      }),
    );
    expect(evidence).toBe(
      'Transitive dependency; the direct dependency that introduces it is unknown; also ' +
        'imported directly, loaded at runtime by 1 file(s) (e.g. src/api/server.ts).',
    );
  });
});
