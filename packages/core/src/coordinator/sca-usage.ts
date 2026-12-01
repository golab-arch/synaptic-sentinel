import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { Finding, ScaIntroducerUsage, ScaUsage, ScaUsageFile } from '../types/finding.js';
import { isTypeOnlyImportText, type InteractionGraphNode } from './interaction-graph.js';

/**
 * v0.3.24 A1 — evidencia de uso SCA.
 *
 * Un hallazgo SCA vive en el lockfile (`package-lock.json:1`), asi que el
 * Interaction Graph no lo enriquece: el Triage Agent veia CVE + version y
 * nada del codigo. Este modulo cruza el paquete vulnerable (y las
 * dependencias directas que lo introducen) con los bare imports de cada
 * archivo del graph, acotado al lockfile del hallazgo. Determinista, sin
 * LLM, sin I/O salvo {@link findLockfileDirs} y
 * {@link createProjectSourceReader} (este ultimo lo usa el comando triage
 * para citar lineas de uso en el prompt — v0.3.24 A2, D4).
 */

/**
 * Ecosistemas (Trivy `Result.Type`) donde el nombre del import coincide con
 * el nombre del paquete. En Python no (`PyYAML` se importa como `yaml`), asi
 * que alli el uso queda sin analizar en vez de reportar un falso "0 usos".
 */
export const SCA_USAGE_ECOSYSTEMS: ReadonlySet<string> = new Set([
  'npm',
  'yarn',
  'pnpm',
  'bun',
  'node-pkg',
]);

/** Lockfiles JS que delimitan el alcance de un proyecto en un monorepo. */
export const JS_LOCKFILE_NAMES: readonly string[] = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
];

/** Tope de archivos listados por paquete (el total va en `importerCount`). */
export const MAX_SCA_USAGE_FILES = 10;

/**
 * Nombre de paquete de un bare import specifier: `fastify` → `fastify`,
 * `firebase-admin/app` → `firebase-admin`, `@fastify/busboy/lib` →
 * `@fastify/busboy`. `undefined` para builtins (`node:fs`), relativos,
 * absolutos o specifiers malformados.
 */
export function packageNameFromSpecifier(specifier: string): string | undefined {
  const spec = specifier.trim();
  if (spec.length === 0 || spec.startsWith('.') || spec.startsWith('/')) return undefined;
  if (spec.startsWith('node:')) return undefined;
  const parts = spec.split('/');
  if (spec.startsWith('@')) {
    if (parts.length < 2 || parts[0] === '@' || parts[1] === '') return undefined;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

/**
 * Nombre de un ID `name@version` de Trivy: `firebase-admin@13.7.0` →
 * `firebase-admin`, `@grpc/grpc-js@1.14.3` → `@grpc/grpc-js`.
 */
export function packageNameFromId(id: string): string {
  const at = id.lastIndexOf('@');
  return at > 0 ? id.slice(0, at) : id;
}

/** Directorio (POSIX, `''` = raiz) de una ruta relativa POSIX. */
function dirOf(relPath: string): string {
  const slash = relPath.lastIndexOf('/');
  return slash < 0 ? '' : relPath.slice(0, slash);
}

/** `true` si `dir` es `ancestor` o esta debajo de el (`''` contiene todo). */
function isWithin(dir: string, ancestor: string): boolean {
  return ancestor === '' || dir === ancestor || dir.startsWith(`${ancestor}/`);
}

/**
 * Directorio de lockfile "duenio" de un archivo: el mas profundo de
 * `lockfileDirs` que lo contiene. `undefined` si ninguno lo contiene.
 */
export function owningLockfileDir(
  filePath: string,
  lockfileDirs: readonly string[],
): string | undefined {
  const dir = dirOf(filePath);
  let best: string | undefined;
  for (const candidate of lockfileDirs) {
    if (!isWithin(dir, candidate)) continue;
    if (best === undefined || candidate.length > best.length) best = candidate;
  }
  return best;
}

/**
 * Directorios (relativos POSIX) que contienen un lockfile JS, buscando en
 * los ancestros de los archivos del graph. Unica funcion con I/O del modulo.
 */
export function findLockfileDirs(rootPath: string, filePaths: Iterable<string>): string[] {
  const candidates = new Set<string>(['']);
  for (const path of filePaths) {
    let dir = dirOf(path);
    while (!candidates.has(dir)) {
      candidates.add(dir);
      dir = dirOf(dir);
    }
  }
  const found: string[] = [];
  for (const dir of candidates) {
    if (JS_LOCKFILE_NAMES.some((name) => existsSync(join(rootPath, dir, name)))) found.push(dir);
  }
  return found.sort();
}

/** Orden de exposicion: los archivos mas expuestos primero. */
const BOUNDARY_RANK: Readonly<Record<string, number>> = {
  'public-entry': 0,
  'internal-handler': 1,
  'startup-config': 2,
  'private-worker': 3,
  'test-fixture': 4,
};

function boundaryRank(file: ScaUsageFile): number {
  return BOUNDARY_RANK[file.trustBoundary ?? 'internal-handler'] ?? 1;
}

/**
 * Orden de la muestra: primero los archivos que cargan el paquete en runtime
 * (v0.3.24 A2 — en SAAS 16 de 18 importadores de fastify son `import type`
 * y el unico uso real, `src/api/server.ts`, quedaba fuera del tope), luego
 * por exposicion, luego por ruta.
 */
function compareUsageFiles(a: ScaUsageFile, b: ScaUsageFile): number {
  const runtime = Number(a.typeOnly === true) - Number(b.typeOnly === true);
  return runtime || boundaryRank(a) - boundaryRank(b) || a.path.localeCompare(b.path);
}

/**
 * Indice `paquete → archivos que lo importan`, por lockfile duenio. Se
 * construye una vez por scan.
 */
export interface ImportIndex {
  /**
   * `lockfileDir → (packageName → archivos)`. Todo lockfile duenio de al
   * menos un archivo analizado tiene entrada (posiblemente vacia).
   */
  readonly byScope: ReadonlyMap<string, ReadonlyMap<string, readonly ScaUsageFile[]>>;
}

/** Construye el {@link ImportIndex} desde el Interaction Graph. */
export function buildImportIndex(
  graph: ReadonlyMap<string, InteractionGraphNode>,
  lockfileDirs: readonly string[],
): ImportIndex {
  const byScope = new Map<string, Map<string, ScaUsageFile[]>>();
  for (const [path, node] of graph) {
    const scope = owningLockfileDir(path, lockfileDirs);
    if (scope === undefined) continue;
    let scopeMap = byScope.get(scope);
    if (scopeMap === undefined) {
      scopeMap = new Map();
      byScope.set(scope, scopeMap);
    }
    // paquete → `true` si TODOS sus specifiers en este archivo son type-only.
    const typeOnlySpecs = new Set(node.fileContext.typeOnlyBareImports ?? []);
    const packages = new Map<string, boolean>();
    for (const spec of node.fileContext.bareImports ?? []) {
      const name = packageNameFromSpecifier(spec);
      if (name === undefined) continue;
      packages.set(name, (packages.get(name) ?? true) && typeOnlySpecs.has(spec));
    }
    if (packages.size === 0) continue;
    for (const [name, typeOnly] of packages) {
      const file: ScaUsageFile = {
        path,
        role: node.fileContext.inferredRole,
        ...(node.fileContext.trustBoundary !== undefined
          ? { trustBoundary: node.fileContext.trustBoundary }
          : {}),
        ...(typeOnly ? { typeOnly: true } : {}),
      };
      const list = scopeMap.get(name) ?? [];
      list.push(file);
      scopeMap.set(name, list);
    }
  }
  for (const scopeMap of byScope.values()) {
    for (const list of scopeMap.values()) {
      list.sort(compareUsageFiles);
    }
  }
  return { byScope };
}

/**
 * Evidencia de uso de un hallazgo SCA, o `undefined` si no aplica
 * (no es SCA, ecosistema sin correspondencia import↔paquete, o el
 * lockfile del hallazgo no es duenio de ningun archivo analizado).
 */
export function computeScaUsage(finding: Finding, index: ImportIndex): ScaUsage | undefined {
  const sca = finding.sca;
  if (finding.category !== 'SCA' || sca === undefined) return undefined;
  if (sca.packageManager === undefined || !SCA_USAGE_ECOSYSTEMS.has(sca.packageManager)) {
    return undefined;
  }
  const scopeMap = index.byScope.get(dirOf(finding.location.path));
  if (scopeMap === undefined) return undefined;
  const importersOf = (name: string): readonly ScaUsageFile[] => scopeMap.get(name) ?? [];
  const runtimeCount = (files: readonly ScaUsageFile[]): number =>
    files.filter((file) => file.typeOnly !== true).length;

  const direct = importersOf(sca.packageName);
  const introducerNames = [
    ...new Set((sca.dependencyContext?.introducedBy ?? []).map(packageNameFromId)),
  ].filter((name) => name !== sca.packageName);
  const viaIntroducers: ScaIntroducerUsage[] = introducerNames.map((name) => {
    const files = importersOf(name);
    return {
      packageName: name,
      importerCount: files.length,
      runtimeImporterCount: runtimeCount(files),
      importers: files.slice(0, MAX_SCA_USAGE_FILES),
    };
  });
  return {
    importerCount: direct.length,
    runtimeImporterCount: runtimeCount(direct),
    importers: direct.slice(0, MAX_SCA_USAGE_FILES),
    viaIntroducers,
  };
}

/**
 * Adjunta `sca.usage` a cada hallazgo SCA aplicable. Los demas hallazgos
 * se devuelven intactos (misma referencia).
 */
export function attachScaUsage(findings: readonly Finding[], index: ImportIndex): Finding[] {
  return findings.map((finding) => {
    const usage = computeScaUsage(finding, index);
    if (usage === undefined || finding.sca === undefined) return finding;
    return { ...finding, sca: { ...finding.sca, usage } };
  });
}

/** Linea de codigo citada como evidencia de uso. */
export type ScaUsageExcerptLine = NonNullable<ScaUsageFile['excerpt']>[number];

/** v0.3.24 A2 (D4): tope de lineas citadas por archivo. */
export const MAX_EXCERPT_LINES_PER_FILE = 5;
/** Tope de largo por linea citada (con `…`). */
export const MAX_EXCERPT_LINE_CHARS = 160;
/** Tope de archivos con lineas citadas por paquete. */
export const MAX_EXCERPT_FILES = 3;
/** Archivos mas grandes no se leen para extraer lineas (minificados, generados). */
export const MAX_EXCERPT_SOURCE_BYTES = 1_000_000;
/** Cuantas lineas hacia atras se busca el inicio de un import multi-linea. */
const MAX_STATEMENT_LOOKBACK = 20;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clip(text: string): string {
  return text.length <= MAX_EXCERPT_LINE_CHARS
    ? text
    : `${text.slice(0, MAX_EXCERPT_LINE_CHARS - 1)}…`;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Nombres locales de valor que liga un import/require (los de solo tipo no). */
function boundValueNames(statement: string): string[] {
  const names: string[] = [];
  const add = (candidate: string | undefined): void => {
    const name = candidate?.trim();
    if (name !== undefined && IDENTIFIER.test(name)) names.push(name);
  };
  const addNamed = (list: string, aliasSeparator: RegExp): void => {
    for (const raw of list.split(',')) {
      const spec = raw.trim();
      if (spec.length === 0 || /^type\s/.test(spec)) continue;
      const parts = spec.split(aliasSeparator);
      add(parts[parts.length - 1]);
    }
  };
  const esm = /^\s*import\s+([\s\S]*?)\s+from\s*['"`]/.exec(statement);
  if (esm !== null) {
    if (isTypeOnlyImportText(statement)) return [];
    const clause = esm[1] ?? '';
    add(/^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause)?.[1]);
    add(/\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause)?.[1]);
    const named = /\{([\s\S]*)\}/.exec(clause);
    if (named !== null) addNamed(named[1] ?? '', /\s+as\s+/);
    return names;
  }
  const cjs = /^\s*(?:const|let|var)\s+([\s\S]*?)\s*=\s*(?:await\s+)?(?:require|import)\s*\(/.exec(
    statement,
  );
  if (cjs !== null) {
    const target = (cjs[1] ?? '').trim();
    const destructured = /^\{([\s\S]*)\}$/.exec(target);
    if (destructured !== null) addNamed(destructured[1] ?? '', /\s*:\s*/);
    else add(target);
  }
  return names;
}

/**
 * v0.3.24 A2 (D4): lineas de `source` que importan `packageName` (o un
 * subpath) y, despues, lineas que usan los nombres de valor que ese import
 * liga. Heuristica textual, determinista, acotada a
 * {@link MAX_EXCERPT_LINES_PER_FILE}. Vacio si el archivo no lo importa.
 */
export function extractUsageExcerpt(
  source: string,
  packageName: string,
  maxLines: number = MAX_EXCERPT_LINES_PER_FILE,
): ScaUsageExcerptLine[] {
  const lines = source.split(/\r?\n/);
  const specifier = new RegExp(`(['"\`])${escapeRegExp(packageName)}(?:/[^'"\`]*)?\\1`);
  const statements: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!specifier.test(line) || !/\b(?:from|require|import)\b/.test(line)) continue;
    let start = i;
    const opener = /^\s*(?:import|export|const|let|var)\b/;
    while (start > 0 && i - start < MAX_STATEMENT_LOOKBACK && !opener.test(lines[start] ?? '')) {
      start -= 1;
    }
    if (!opener.test(lines[start] ?? '')) start = i;
    const text = lines
      .slice(start, i + 1)
      .map((l) => l.trim())
      .join(' ');
    statements.push({ start, end: i, text });
  }
  if (statements.length === 0) return [];

  const out: ScaUsageExcerptLine[] = [];
  const shownStatements = statements.slice(0, 2);
  for (const statement of shownStatements) {
    out.push({ line: statement.start + 1, text: clip(statement.text) });
  }
  const names = [...new Set(statements.flatMap((s) => boundValueNames(s.text)))];
  if (names.length === 0) return out.slice(0, maxLines);
  const usage = new RegExp(`(?<![\\w$.])(?:${names.map(escapeRegExp).join('|')})(?![\\w$])`);
  const inStatement = (index: number): boolean =>
    statements.some((s) => index >= s.start && index <= s.end);
  for (let i = 0; i < lines.length && out.length < maxLines; i += 1) {
    if (inStatement(i)) continue;
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.length === 0 || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    if (!usage.test(trimmed)) continue;
    // Lineas repetidas (`const app = Fastify();` en cada test) no suman evidencia.
    const text = clip(trimmed);
    if (out.some((existing) => existing.text === text)) continue;
    out.push({ line: i + 1, text });
  }
  return out;
}

/** Lee un archivo del proyecto por ruta relativa POSIX; `undefined` si no se puede. */
export type ProjectSourceReader = (relPath: string) => string | undefined;

/**
 * Lector con cache, acotado a `rootPath` (rutas que escapan de la raiz se
 * rechazan) y a {@link MAX_EXCERPT_SOURCE_BYTES}. Lo usa el comando triage.
 */
export function createProjectSourceReader(rootPath: string): ProjectSourceReader {
  const root = resolve(rootPath);
  const cache = new Map<string, string | undefined>();
  return (relPath) => {
    if (cache.has(relPath)) return cache.get(relPath);
    let content: string | undefined;
    const abs = resolve(root, relPath);
    const rel = relative(root, abs);
    if (rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)) {
      try {
        if (statSync(abs).size <= MAX_EXCERPT_SOURCE_BYTES) content = readFileSync(abs, 'utf8');
      } catch {
        content = undefined;
      }
    }
    cache.set(relPath, content);
    return content;
  };
}

function withExcerpts(
  files: readonly ScaUsageFile[],
  packageName: string,
  readSource: ProjectSourceReader,
): ScaUsageFile[] {
  let budget = MAX_EXCERPT_FILES;
  return files.map((file) => {
    if (budget === 0 || file.typeOnly === true) return file;
    const source = readSource(file.path);
    if (source === undefined) return file;
    const excerpt = extractUsageExcerpt(source, packageName);
    if (excerpt.length === 0) return file;
    budget -= 1;
    return { ...file, excerpt };
  });
}

/**
 * v0.3.24 A2 (D4): agrega `excerpt` a los primeros archivos que cargan el
 * paquete en runtime (y a los de cada introductor). Devuelve una copia para
 * el prompt; el hallazgo persistido no cambia. Sin `sca.usage` → intacto.
 */
export function attachScaUsageExcerpts(finding: Finding, readSource: ProjectSourceReader): Finding {
  const sca = finding.sca;
  const usage = sca?.usage;
  if (finding.category !== 'SCA' || sca === undefined || usage === undefined) return finding;
  return {
    ...finding,
    sca: {
      ...sca,
      usage: {
        ...usage,
        importers: withExcerpts(usage.importers, sca.packageName, readSource),
        viaIntroducers: usage.viaIntroducers.map((via) => ({
          ...via,
          importers: withExcerpts(via.importers, via.packageName, readSource),
        })),
      },
    },
  };
}
