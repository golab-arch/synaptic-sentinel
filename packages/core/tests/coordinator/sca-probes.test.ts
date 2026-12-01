import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attachScaProbeSearch,
  createProbeCorpusProvider,
  isCommentOnlyLine,
  isScaProbeEligible,
  isTestSourcePath,
  MAX_PROBE_FILE_BYTES,
  MAX_PROBE_SAMPLES,
  MAX_PROBES,
  normalizeProbeTerms,
  runScaProbes,
  scaScopeDir,
  searchProbe,
  type ProbeCorpus,
} from '../../src/coordinator/sca-probes.js';
import type { Finding } from '../../src/types/finding.js';

function scaFinding(
  overrides: Partial<NonNullable<Finding['sca']>> = {},
  lockfile = 'package-lock.json',
): Finding {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    scanId: 'scan-x',
    scoutId: 'trivy',
    severity: 'high',
    category: 'SCA',
    ruleId: 'CVE-2026-92081',
    title: 'fastify vuln',
    message: 'fastify is vulnerable',
    location: { path: lockfile, startLine: 1 },
    complianceRefs: [],
    fingerprint: 'fp-fastify',
    lifecycleState: 'new',
    createdAt: '2026-11-30T00:00:00.000Z',
    sca: {
      packageName: 'fastify',
      installedVersion: '5.8.2',
      fixVersions: [],
      packageManager: 'npm',
      dependencyContext: {
        directness: 'direct',
        pinnedBy: [],
        hasSiblingFixedCopy: false,
        introducedBy: [],
      },
      usage: {
        importerCount: 2,
        runtimeImporterCount: 1,
        importers: [{ path: 'src/server.ts' }, { path: 'src/routes/a.ts', typeOnly: true }],
        viaIntroducers: [],
      },
      ...overrides,
    },
  };
}

function corpus(files: Record<string, string>, complete = true): ProbeCorpus {
  return {
    complete,
    files: Object.entries(files).map(([path, text]) => ({ path, lines: text.split('\n') })),
  };
}

describe('isScaProbeEligible (v0.3.24 A2b)', () => {
  it('directa cargada en runtime → true', () => {
    expect(isScaProbeEligible(scaFinding())).toBe(true);
  });

  it('transitiva, solo type-only, sin usage, datos pre-A2 o no-SCA → false', () => {
    expect(
      isScaProbeEligible(
        scaFinding({
          dependencyContext: {
            directness: 'indirect',
            pinnedBy: [],
            hasSiblingFixedCopy: false,
            introducedBy: ['fastify@5.8.2'],
          },
        }),
      ),
    ).toBe(false);
    const typeOnly = scaFinding({
      usage: { importerCount: 1, runtimeImporterCount: 0, importers: [], viaIntroducers: [] },
    });
    expect(isScaProbeEligible(typeOnly)).toBe(false);
    expect(isScaProbeEligible(scaFinding({ usage: undefined }))).toBe(false);
    const preA2 = scaFinding({ usage: { importerCount: 3, importers: [], viaIntroducers: [] } });
    expect(isScaProbeEligible(preA2)).toBe(false);
    expect(isScaProbeEligible({ ...scaFinding(), category: 'SAST' })).toBe(false);
  });
});

describe('normalizeProbeTerms', () => {
  it('acepta identificadores y nombres de header; dedup sin mayusculas; max 3', () => {
    expect(
      normalizeProbeTerms(['trustProxy', ' http2 ', 'TRUSTPROXY', 'content-type', 'x$y']),
    ).toEqual(['trustProxy', 'http2', 'content-type']);
  });

  it('descarta expresiones, espacios, palabras cortas y no-strings', () => {
    expect(normalizeProbeTerms(['schema.body.content', 'a b', 'ab', 42, null, '1abc'])).toEqual([]);
  });
});

describe('isTestSourcePath / isCommentOnlyLine', () => {
  it('rutas de test por segmento o por nombre de archivo', () => {
    expect(isTestSourcePath('src/__tests__/server.ts')).toBe(true);
    expect(isTestSourcePath('test/helpers.ts')).toBe(true);
    expect(isTestSourcePath('src/api/server.test.ts')).toBe(true);
    expect(isTestSourcePath('src/api/server.spec.tsx')).toBe(true);
    expect(isTestSourcePath('src/api/server.ts')).toBe(false);
    expect(isTestSourcePath('src/latest/contest.ts')).toBe(false);
  });

  it('solo comentario: //, /*, * de JSDoc; codigo con comentario al final no', () => {
    expect(isCommentOnlyLine('  // trustProxy: true')).toBe(true);
    expect(isCommentOnlyLine('/* http2 */')).toBe(true);
    expect(isCommentOnlyLine('   * JSON Schema format.')).toBe(true);
    expect(isCommentOnlyLine('const a = { trustProxy: true }; // note')).toBe(false);
  });
});

describe('searchProbe / runScaProbes', () => {
  const files = {
    'src/server.ts': [
      "import Fastify from 'fastify';",
      '// http2: true would enable HTTP/2',
      'const server = Fastify({ logger: true, trustProxy: true });',
      'const schemaless = 1;',
    ].join('\n'),
    'src/routes/a.ts': "app.get('/x', { Schema: {} }, h);\nconst TRUSTPROXY = 2;",
  };

  it('palabra completa, sin distinguir mayusculas, ignorando comentarios', () => {
    const http2 = searchProbe(corpus(files), { condition: 'HTTP/2', terms: ['http2'] });
    expect(http2).toMatchObject({ matchCount: 0, fileCount: 0, samples: [] });
    const schema = searchProbe(corpus(files), { condition: 'schema', terms: ['schema'] });
    expect(schema.matchCount).toBe(1); // `schemaless` no cuenta; `Schema` si
    expect(schema.samples[0]).toEqual({
      path: 'src/routes/a.ts',
      line: 1,
      text: "app.get('/x', { Schema: {} }, h);",
    });
  });

  it('varios terminos = cualquiera; cuenta lineas y archivos; tope de muestras', () => {
    const many = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`src/f${String(i)}.ts`, 'trailer();\nhttp2;']),
    );
    const out = searchProbe(corpus(many), { condition: 'c', terms: ['trailer', 'http2'] });
    expect(out.matchCount).toBe(10);
    expect(out.fileCount).toBe(5);
    expect(out.samples).toHaveLength(MAX_PROBE_SAMPLES);
    const trust = searchProbe(corpus(files), { condition: 't', terms: ['trustProxy'] });
    expect(trust).toMatchObject({ matchCount: 2, fileCount: 2 });
  });

  it('caracteres especiales del termino no rompen la regex', () => {
    const out = searchProbe(corpus({ 'a.ts': 'const $async = 1;' }), {
      condition: 'c',
      terms: ['$async'],
    });
    expect(out.matchCount).toBe(1);
  });

  it('runScaProbes: archivos buscados, completitud y tope de condiciones', () => {
    const probes = Array.from({ length: MAX_PROBES + 2 }, (_, i) => ({
      condition: `c${String(i)}`,
      terms: ['http2'],
    }));
    const out = runScaProbes(corpus(files, false), probes);
    expect(out.filesSearched).toBe(2);
    expect(out.complete).toBe(false);
    expect(out.probes).toHaveLength(MAX_PROBES);
  });
});

describe('createProbeCorpusProvider', () => {
  let root = '';
  afterEach(() => {
    if (root !== '') rmSync(root, { recursive: true, force: true });
    root = '';
  });

  function write(rel: string, text: string): void {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, text);
  }

  it('JS/TS del alcance, sin tests, node_modules, ocultos ni Python; rutas POSIX relativas a la raiz', () => {
    root = mkdtempSync(join(tmpdir(), 'sca-probes-'));
    write('src/server.ts', 'const a = 1;');
    write('src/app.jsx', 'x');
    write('src/__tests__/server.ts', 'http2');
    write('src/api.test.ts', 'http2');
    write('node_modules/fastify/index.js', 'http2');
    write('.cache/x.js', 'http2');
    write('tool.py', 'http2');
    write('packages/web/src/main.ts', 'y');
    const corpusOf = createProbeCorpusProvider(root);
    const all = corpusOf('');
    expect(all.complete).toBe(true);
    expect(all.files.map((f) => f.path)).toEqual([
      'packages/web/src/main.ts',
      'src/app.jsx',
      'src/server.ts',
    ]);
    expect(corpusOf('')).toBe(all); // cache
    expect(corpusOf('packages/web').files.map((f) => f.path)).toEqual(['packages/web/src/main.ts']);
  });

  it('archivo fuente mayor al tope → incompleta; alcance fuera de la raiz o vacio → incompleta', () => {
    root = mkdtempSync(join(tmpdir(), 'sca-probes-'));
    write('src/server.ts', 'const a = 1;');
    write('src/big.js', 'x'.repeat(MAX_PROBE_FILE_BYTES + 1));
    write('src/big.test.js', 'x'.repeat(MAX_PROBE_FILE_BYTES + 1));
    const corpusOf = createProbeCorpusProvider(root);
    const scoped = corpusOf('');
    expect(scoped.complete).toBe(false);
    expect(scoped.files.map((f) => f.path)).toEqual(['src/server.ts']);
    expect(corpusOf('..').complete).toBe(false);
    expect(corpusOf('empty-dir').complete).toBe(false);
  });
});

describe('attachScaProbeSearch / scaScopeDir', () => {
  it('alcance = directorio del lockfile', () => {
    expect(scaScopeDir(scaFinding())).toBe('');
    expect(scaScopeDir(scaFinding({}, 'packages/web/package-lock.json'))).toBe('packages/web');
  });

  it('adjunta la busqueda en una copia; sin condiciones o no-SCA → mismo objeto', () => {
    const finding = scaFinding({}, 'packages/web/package-lock.json');
    const scopes: string[] = [];
    const corpusOf = (scope: string): ProbeCorpus => {
      scopes.push(scope);
      return corpus({ 'packages/web/a.ts': 'http2' });
    };
    const out = attachScaProbeSearch(
      finding,
      [{ condition: 'HTTP/2', terms: ['http2'] }],
      corpusOf,
    );
    expect(scopes).toEqual(['packages/web']);
    expect(out).not.toBe(finding);
    expect(finding.sca?.probeSearch).toBeUndefined();
    expect(out.sca?.probeSearch).toMatchObject({
      filesSearched: 1,
      complete: true,
      probes: [{ condition: 'HTTP/2', terms: ['http2'], matchCount: 1, fileCount: 1 }],
    });
    expect(attachScaProbeSearch(finding, [], corpusOf)).toBe(finding);
    const sast = { ...finding, category: 'SAST' as const };
    expect(attachScaProbeSearch(sast, [{ condition: 'c', terms: ['http2'] }], corpusOf)).toBe(sast);
  });
});
