import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attachScaUsage,
  attachScaUsageExcerpts,
  buildImportIndex,
  computeScaUsage,
  createProjectSourceReader,
  extractUsageExcerpt,
  findLockfileDirs,
  MAX_EXCERPT_FILES,
  MAX_EXCERPT_LINE_CHARS,
  MAX_SCA_USAGE_FILES,
  owningLockfileDir,
  packageNameFromId,
  packageNameFromSpecifier,
} from '../../src/coordinator/sca-usage.js';
import type { InteractionGraphNode } from '../../src/coordinator/interaction-graph.js';
import type { FileContext } from '../../src/coordinator/interaction-graph.js';
import type { Finding } from '../../src/types/finding.js';

function node(bareImports: string[], extra: Partial<FileContext> = {}): InteractionGraphNode {
  return {
    fileContext: {
      language: 'typescript',
      imports: [],
      importedBy: [],
      bareImports,
      importedSymbols: [],
      inferredRole: 'library',
      ...extra,
    } as FileContext,
    symbolContext: { definedSymbols: [], exportedSymbols: [] },
  };
}

function scaFinding(
  packageName: string,
  opts: { lockfile?: string; introducedBy?: string[]; packageManager?: string } = {},
): Finding {
  return {
    id: randomUUID(),
    scanId: 'scan-x',
    scoutId: 'trivy',
    severity: 'high',
    category: 'SCA',
    ruleId: `CVE-${packageName}`,
    title: `${packageName} vuln`,
    message: `${packageName} is vulnerable`,
    location: { path: opts.lockfile ?? 'package-lock.json', startLine: 1 },
    complianceRefs: [],
    fingerprint: `fp-${packageName}-${randomUUID()}`,
    lifecycleState: 'new',
    createdAt: '2026-11-30T00:00:00.000Z',
    sca: {
      packageName,
      installedVersion: '1.0.0',
      fixVersions: [],
      packageManager: opts.packageManager ?? 'npm',
      dependencyContext: {
        directness: (opts.introducedBy ?? []).length > 0 ? 'indirect' : 'direct',
        pinnedBy: [],
        hasSiblingFixedCopy: false,
        introducedBy: opts.introducedBy ?? [],
      },
    },
  };
}

describe('packageNameFromSpecifier', () => {
  it('extrae el nombre de paquete de specifiers simples, subpaths y scoped', () => {
    expect(packageNameFromSpecifier('fastify')).toBe('fastify');
    expect(packageNameFromSpecifier('firebase-admin/app')).toBe('firebase-admin');
    expect(packageNameFromSpecifier('@fastify/busboy')).toBe('@fastify/busboy');
    expect(packageNameFromSpecifier('@fastify/busboy/lib/main')).toBe('@fastify/busboy');
  });

  it('descarta builtins, relativos, absolutos y malformados', () => {
    expect(packageNameFromSpecifier('node:fs')).toBeUndefined();
    expect(packageNameFromSpecifier('./local')).toBeUndefined();
    expect(packageNameFromSpecifier('/abs/path')).toBeUndefined();
    expect(packageNameFromSpecifier('@scope')).toBeUndefined();
    expect(packageNameFromSpecifier('')).toBeUndefined();
  });
});

describe('packageNameFromId', () => {
  it('quita la version de IDs simples y scoped', () => {
    expect(packageNameFromId('firebase-admin@13.7.0')).toBe('firebase-admin');
    expect(packageNameFromId('@grpc/grpc-js@1.14.3')).toBe('@grpc/grpc-js');
    expect(packageNameFromId('noversion')).toBe('noversion');
  });
});

describe('owningLockfileDir', () => {
  it('elige el lockfile mas profundo que contiene al archivo', () => {
    const dirs = ['', 'packages/web'];
    expect(owningLockfileDir('src/api/routes/a.ts', dirs)).toBe('');
    expect(owningLockfileDir('packages/web/src/lib/firebase.ts', dirs)).toBe('packages/web');
    // Prefijo textual no es ancestro: packages/web-extra no pertenece a packages/web.
    expect(owningLockfileDir('packages/web-extra/x.ts', dirs)).toBe('');
  });

  it('undefined si ningun lockfile contiene al archivo', () => {
    expect(owningLockfileDir('src/a.ts', ['packages/web'])).toBeUndefined();
  });
});

describe('computeScaUsage (v0.3.24 A1)', () => {
  // Monorepo estilo SAAS: lockfile raiz + packages/web con su propio lockfile.
  const graph = new Map<string, InteractionGraphNode>([
    ['src/api/routes/chat.ts', node(['fastify', 'zod'], { trustBoundary: 'public-entry' })],
    [
      'src/__tests__/app.test.ts',
      node(['fastify'], { inferredRole: 'test', trustBoundary: 'test-fixture' }),
    ],
    ['src/storage/firestore/db.ts', node(['firebase-admin/firestore'])],
    ['src/util/pure.ts', node([])],
    ['packages/web/src/lib/firebase.ts', node(['firebase/app'])],
    ['packages/web/src/components/code.tsx', node(['react-syntax-highlighter'])],
  ]);
  const index = buildImportIndex(graph, ['', 'packages/web']);

  it('dependencia directa importada: cuenta y lista los importadores, mas expuestos primero', () => {
    const usage = computeScaUsage(scaFinding('fastify'), index);
    expect(usage?.importerCount).toBe(2);
    expect(usage?.importers.map((f) => f.path)).toEqual([
      'src/api/routes/chat.ts',
      'src/__tests__/app.test.ts',
    ]);
    expect(usage?.importers[0]).toEqual({
      path: 'src/api/routes/chat.ts',
      role: 'library',
      trustBoundary: 'public-entry',
    });
    expect(usage?.viaIntroducers).toEqual([]);
  });

  it('transitiva: 0 importadores directos + uso de su introductor (subpath import)', () => {
    const usage = computeScaUsage(
      scaFinding('node-forge', { introducedBy: ['firebase-admin@13.7.0'] }),
      index,
    );
    expect(usage?.importerCount).toBe(0);
    expect(usage?.importers).toEqual([]);
    expect(usage?.viaIntroducers).toEqual([
      {
        packageName: 'firebase-admin',
        importerCount: 1,
        runtimeImporterCount: 1,
        importers: [{ path: 'src/storage/firestore/db.ts', role: 'library' }],
      },
    ]);
  });

  it('acota al lockfile del hallazgo: el lockfile de packages/web no ve src/', () => {
    const usage = computeScaUsage(
      scaFinding('protobufjs', {
        lockfile: 'packages/web/package-lock.json',
        introducedBy: ['firebase@12.11.0'],
      }),
      index,
    );
    expect(usage?.viaIntroducers[0]?.importers.map((f) => f.path)).toEqual([
      'packages/web/src/lib/firebase.ts',
    ]);
    // fastify se importa en src/, pero no pertenece al lockfile de packages/web.
    const fastifyInWeb = computeScaUsage(
      scaFinding('fastify', { lockfile: 'packages/web/package-lock.json' }),
      index,
    );
    expect(fastifyInWeb?.importerCount).toBe(0);
  });

  it('introductor que nadie importa: importerCount 0 (analizado, no "desconocido")', () => {
    const usage = computeScaUsage(scaFinding('uuid', { introducedBy: ['some-cli@1.0.0'] }), index);
    expect(usage?.viaIntroducers).toEqual([
      { packageName: 'some-cli', importerCount: 0, runtimeImporterCount: 0, importers: [] },
    ]);
  });

  it('ecosistema sin correspondencia import↔paquete (pip) → sin analizar', () => {
    expect(
      computeScaUsage(scaFinding('requests', { packageManager: 'pip' }), index),
    ).toBeUndefined();
  });

  it('lockfile que no es duenio de ningun archivo analizado → sin analizar', () => {
    expect(
      computeScaUsage(scaFinding('fastify', { lockfile: 'tools/legacy/package-lock.json' }), index),
    ).toBeUndefined();
  });

  it('un hallazgo que no es SCA no se toca', () => {
    const sast = { ...scaFinding('x'), category: 'SAST' as const };
    expect(computeScaUsage(sast, index)).toBeUndefined();
  });

  it('lista como maximo MAX_SCA_USAGE_FILES archivos, el total va en importerCount', () => {
    const big = new Map<string, InteractionGraphNode>();
    for (let i = 0; i < MAX_SCA_USAGE_FILES + 5; i += 1) {
      big.set(`src/f${String(i).padStart(2, '0')}.ts`, node(['lodash']));
    }
    const usage = computeScaUsage(scaFinding('lodash'), buildImportIndex(big, ['']));
    expect(usage?.importerCount).toBe(MAX_SCA_USAGE_FILES + 5);
    expect(usage?.importers).toHaveLength(MAX_SCA_USAGE_FILES);
  });
});

describe('attachScaUsage', () => {
  it('adjunta sca.usage a los SCA aplicables y deja intactos los demas', () => {
    const graph = new Map<string, InteractionGraphNode>([['src/a.ts', node(['fastify'])]]);
    const index = buildImportIndex(graph, ['']);
    const sca = scaFinding('fastify');
    const pip = scaFinding('requests', { packageManager: 'pip' });
    const [withUsage, untouched] = attachScaUsage([sca, pip], index);
    expect(withUsage?.sca?.usage?.importerCount).toBe(1);
    expect(withUsage?.sca?.packageName).toBe('fastify');
    expect(untouched).toBe(pip);
  });
});

describe('findLockfileDirs', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it('encuentra los directorios con lockfile JS entre los ancestros de los archivos', () => {
    root = mkdtempSync(join(tmpdir(), 'sca-usage-'));
    writeFileSync(join(root, 'package-lock.json'), '{}');
    mkdirSync(join(root, 'packages', 'web', 'src'), { recursive: true });
    writeFileSync(join(root, 'packages', 'web', 'pnpm-lock.yaml'), '');
    mkdirSync(join(root, 'packages', 'api', 'src'), { recursive: true });
    const dirs = findLockfileDirs(root, [
      'src/index.ts',
      'packages/web/src/app.tsx',
      'packages/api/src/server.ts',
    ]);
    expect(dirs).toEqual(['', 'packages/web']);
  });
});

describe('runtime vs type-only (v0.3.24 A2)', () => {
  // Caso SAAS: casi todos los importadores de fastify son `import type`; el
  // unico uso en runtime (server.ts, startup-config) quedaba fuera del tope.
  const graph = new Map<string, InteractionGraphNode>();
  for (let i = 0; i < MAX_SCA_USAGE_FILES + 2; i += 1) {
    graph.set(
      `src/api/routes/r${String(i).padStart(2, '0')}.ts`,
      node(['fastify'], { trustBoundary: 'public-entry', typeOnlyBareImports: ['fastify'] }),
    );
  }
  graph.set('src/api/server.ts', node(['fastify'], { trustBoundary: 'startup-config' }));
  graph.set(
    'src/storage/db.ts',
    node(['firebase-admin/app', 'firebase-admin/firestore'], {
      typeOnlyBareImports: ['firebase-admin/firestore'],
    }),
  );
  graph.set(
    'src/storage/types.ts',
    node(['firebase-admin/firestore'], { typeOnlyBareImports: ['firebase-admin/firestore'] }),
  );
  const index = buildImportIndex(graph, ['']);

  it('cuenta runtime aparte y ordena runtime primero aunque sea menos expuesto', () => {
    const usage = computeScaUsage(scaFinding('fastify'), index);
    expect(usage?.importerCount).toBe(MAX_SCA_USAGE_FILES + 3);
    expect(usage?.runtimeImporterCount).toBe(1);
    expect(usage?.importers[0]).toEqual({
      path: 'src/api/server.ts',
      role: 'library',
      trustBoundary: 'startup-config',
    });
    expect(usage?.importers[1]?.typeOnly).toBe(true);
  });

  it('un paquete con algun specifier de valor en el archivo cuenta como runtime', () => {
    const usage = computeScaUsage(
      scaFinding('node-forge', { introducedBy: ['firebase-admin@13.7.0'] }),
      index,
    );
    expect(usage?.viaIntroducers[0]).toMatchObject({
      packageName: 'firebase-admin',
      importerCount: 2,
      runtimeImporterCount: 1,
    });
    expect(usage?.viaIntroducers[0]?.importers.map((f) => [f.path, f.typeOnly])).toEqual([
      ['src/storage/db.ts', undefined],
      ['src/storage/types.ts', true],
    ]);
  });
});

describe('extractUsageExcerpt (v0.3.24 A2, D4)', () => {
  it('import ESM + lineas que usan los nombres ligados (sin repetir)', () => {
    const source = [
      "import Fastify, { type FastifyInstance } from 'fastify';",
      "import { z } from 'zod';",
      '',
      'export function build(): FastifyInstance {',
      '  // Fastify() en un comentario no cuenta',
      '  const app = Fastify({ logger: true });',
      '  const again = Fastify({ logger: true });',
      '  const twice = Fastify({ logger: true });',
      '  return app;',
      '}',
    ].join('\n');
    expect(extractUsageExcerpt(source, 'fastify')).toEqual([
      { line: 1, text: "import Fastify, { type FastifyInstance } from 'fastify';" },
      { line: 6, text: 'const app = Fastify({ logger: true });' },
      { line: 7, text: 'const again = Fastify({ logger: true });' },
      { line: 8, text: 'const twice = Fastify({ logger: true });' },
    ]);
    // Lineas identicas no se repiten.
    const repeated = "import F from 'fastify';\nF();\nF();\nF();";
    expect(extractUsageExcerpt(repeated, 'fastify').map((l) => l.line)).toEqual([1, 2]);
  });

  it('subpath, import multi-linea y alias; ignora los specifiers de tipo', () => {
    const source = [
      'import {',
      '  initializeApp,',
      '  cert as makeCert,',
      '  type ServiceAccount,',
      "} from 'firebase-admin/app';",
      'const sa: ServiceAccount = load();',
      'initializeApp({ credential: makeCert(sa) });',
    ].join('\n');
    expect(extractUsageExcerpt(source, 'firebase-admin')).toEqual([
      {
        line: 1,
        text: "import { initializeApp, cert as makeCert, type ServiceAccount, } from 'firebase-admin/app';",
      },
      { line: 7, text: 'initializeApp({ credential: makeCert(sa) });' },
    ]);
  });

  it('require con destructuring y con rename', () => {
    const source = [
      "const { parse, stringify: dump } = require('yaml');",
      "const forge = require('node-forge');",
      'parse(input);',
      'dump(obj);',
      'forge.pki.certificateFromPem(pem);',
    ].join('\n');
    expect(extractUsageExcerpt(source, 'yaml').map((l) => l.line)).toEqual([1, 3, 4]);
    expect(extractUsageExcerpt(source, 'node-forge').map((l) => l.line)).toEqual([2, 5]);
  });

  it('import type: solo la linea del import (no liga nombres de valor)', () => {
    const source = "import type { FastifyInstance } from 'fastify';\nconst x: FastifyInstance = y;";
    expect(extractUsageExcerpt(source, 'fastify')).toEqual([
      { line: 1, text: "import type { FastifyInstance } from 'fastify';" },
    ]);
  });

  it('no confunde paquetes con prefijo comun ni accesos a propiedades', () => {
    const source = [
      "import uuidLib from 'uuid-extra';",
      "import { v4 } from 'uuid';",
      'obj.v4();',
      'v4();',
    ].join('\n');
    expect(extractUsageExcerpt(source, 'uuid')).toEqual([
      { line: 2, text: "import { v4 } from 'uuid';" },
      { line: 4, text: 'v4();' },
    ]);
  });

  it('vacio si el archivo no importa el paquete; respeta topes de lineas y largo', () => {
    expect(extractUsageExcerpt("import x from 'other';", 'fastify')).toEqual([]);
    const many = [
      "import { f } from 'pkg';",
      ...Array.from({ length: 10 }, (_, i) => `f(${String(i)});`),
    ];
    expect(extractUsageExcerpt(many.join('\n'), 'pkg', 3)).toHaveLength(3);
    const long = `import { f } from 'pkg';\nf('${'a'.repeat(400)}');`;
    const text = extractUsageExcerpt(long, 'pkg')[1]?.text ?? '';
    expect(text).toHaveLength(MAX_EXCERPT_LINE_CHARS);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('createProjectSourceReader', () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it('lee rutas dentro de la raiz y rechaza las que escapan', () => {
    root = mkdtempSync(join(tmpdir(), 'sca-reader-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'hello');
    const read = createProjectSourceReader(root);
    expect(read('src/a.ts')).toBe('hello');
    expect(read('src/missing.ts')).toBeUndefined();
    expect(read('../outside.ts')).toBeUndefined();
    expect(read('')).toBeUndefined();
  });
});

describe('attachScaUsageExcerpts (v0.3.24 A2, D4)', () => {
  const sources: Record<string, string> = {
    'src/server.ts': "import Fastify from 'fastify';\nconst app = Fastify();",
    'src/db.ts': "import { getFirestore } from 'firebase-admin/firestore';\ngetFirestore();",
  };
  const read = (p: string): string | undefined => sources[p];

  it('agrega lineas a importadores runtime (directo e introductor) y salta los type-only', () => {
    const finding = scaFinding('fastify');
    finding.sca!.usage = {
      importerCount: 2,
      runtimeImporterCount: 1,
      importers: [{ path: 'src/server.ts' }, { path: 'src/routes.ts', typeOnly: true }],
      viaIntroducers: [],
    };
    const out = attachScaUsageExcerpts(finding, read);
    expect(out.sca?.usage?.importers[0]?.excerpt?.map((l) => l.line)).toEqual([1, 2]);
    expect(out.sca?.usage?.importers[1]?.excerpt).toBeUndefined();
    // El hallazgo original no se muta.
    expect(finding.sca?.usage?.importers[0]?.excerpt).toBeUndefined();

    const transitive = scaFinding('node-forge', { introducedBy: ['firebase-admin@13.7.0'] });
    transitive.sca!.usage = {
      importerCount: 0,
      importers: [],
      viaIntroducers: [
        { packageName: 'firebase-admin', importerCount: 1, importers: [{ path: 'src/db.ts' }] },
      ],
    };
    const outT = attachScaUsageExcerpts(transitive, read);
    expect(outT.sca?.usage?.viaIntroducers[0]?.importers[0]?.excerpt).toHaveLength(2);
  });

  it('cita como maximo MAX_EXCERPT_FILES archivos por paquete', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_EXCERPT_FILES + 2; i += 1) {
      many[`src/f${String(i)}.ts`] = "import { f } from 'pkg';\nf();";
    }
    const finding = scaFinding('pkg');
    finding.sca!.usage = {
      importerCount: MAX_EXCERPT_FILES + 2,
      importers: Object.keys(many).map((path) => ({ path })),
      viaIntroducers: [],
    };
    const out = attachScaUsageExcerpts(finding, (p) => many[p]);
    expect(out.sca?.usage?.importers.filter((f) => f.excerpt !== undefined)).toHaveLength(
      MAX_EXCERPT_FILES,
    );
  });

  it('sin sca.usage o no-SCA: devuelve el mismo hallazgo', () => {
    const noUsage = scaFinding('fastify');
    expect(attachScaUsageExcerpts(noUsage, read)).toBe(noUsage);
    const sast = { ...scaFinding('x'), category: 'SAST' as const };
    expect(attachScaUsageExcerpts(sast, read)).toBe(sast);
  });
});
