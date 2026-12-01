import { readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Finding, ScaProbeResult, ScaProbeSearch } from '../types/finding.js';
import { collectSourceFiles, detectLanguage, inferTrustBoundary } from './interaction-graph.js';

/**
 * v0.3.24 A2b — busqueda de condiciones de un advisory SCA.
 *
 * La evidencia de uso (A1/A2) muestra DONDE se carga un paquete, pero no
 * prueba que una funcion del paquete NO se use en el proyecto. Muchos
 * advisories de dependencias directas exigen una condicion del lado del
 * proyecto (una opcion como `trustProxy`, un metodo como `reply.trailer`,
 * un keyword de schema). El Triage Agent nombra esas condiciones y sus
 * identificadores (ScaProbeAgent); este modulo los busca, palabra completa y
 * sin distinguir mayusculas, en todos los archivos fuente JS/TS que no son
 * tests dentro del alcance del lockfile del hallazgo. Cero ocurrencias en
 * una busqueda completa = la condicion no se cumple.
 *
 * Es conservador a proposito: salvo las lineas que son solo comentario,
 * una ocurrencia en cualquier contexto cuenta (bloquea el descarte, nunca lo habilita).
 */

/** Maximo de condiciones por advisory. */
export const MAX_PROBES = 4;
/** Maximo de identificadores por condicion. */
export const MAX_PROBE_TERMS = 3;
/** Ocurrencias citadas por condicion. */
export const MAX_PROBE_SAMPLES = 3;
/** Tope de tamano de un archivo buscado; uno mayor deja la busqueda incompleta. */
export const MAX_PROBE_FILE_BYTES = 2_000_000;
/** Tope de archivos buscados; mas deja la busqueda incompleta. */
export const MAX_PROBE_FILES = 20_000;
/** Largo maximo de una linea citada. */
const MAX_SAMPLE_CHARS = 160;

/**
 * Identificador buscable: empieza con letra, `_` o `$`; sigue con letras,
 * digitos, `_`, `$` o `-` (nombres de header). Sin puntos ni espacios: una
 * expresion como `schema.body.content` es demasiado especifica (su ausencia
 * literal no prueba que la funcionalidad no se use).
 */
const PROBE_TERM = /^[A-Za-z_$][\w$-]{2,63}$/;

/** Condicion planificada por el modelo, antes de buscarla. */
export interface ScaProbePlanItem {
  readonly condition: string;
  readonly terms: readonly string[];
}

/** Archivo fuente ya leido, por lineas. */
export interface ProbeCorpusFile {
  readonly path: string;
  readonly lines: readonly string[];
}

/** Archivos fuente de un alcance de lockfile. */
export interface ProbeCorpus {
  readonly files: readonly ProbeCorpusFile[];
  /** `false` si algun archivo no se pudo leer o excedia los topes. */
  readonly complete: boolean;
}

/** Devuelve el corpus de un alcance (directorio relativo POSIX del lockfile). */
export type ProbeCorpusProvider = (scopeDir: string) => ProbeCorpus;

/**
 * Un hallazgo SCA es candidato a busqueda si es una dependencia directa que
 * el proyecto carga en runtime: ahi el advisory suele depender de como el
 * proyecto la usa. Las transitivas dependen de los internos del paquete
 * introductor, que esta busqueda no ve.
 */
export function isScaProbeEligible(finding: Finding): boolean {
  const sca = finding.sca;
  if (finding.category !== 'SCA' || sca === undefined) return false;
  if (sca.dependencyContext?.directness !== 'direct') return false;
  return (sca.usage?.runtimeImporterCount ?? 0) > 0;
}

/** Filtra y deduplica identificadores; descarta expresiones y palabras cortas. */
export function normalizeProbeTerms(terms: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const term of terms) {
    if (typeof term !== 'string') continue;
    const trimmed = term.trim();
    if (!PROBE_TERM.test(trimmed)) continue;
    if (out.some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) continue;
    out.push(trimmed);
    if (out.length === MAX_PROBE_TERMS) break;
  }
  return out;
}

/** Ruta de test: segmento `__tests__/`, `test/`, ... o archivo `*.test.*` / `*.spec.*`. */
export function isTestSourcePath(relPath: string): boolean {
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(relPath)) return true;
  return inferTrustBoundary(relPath).boundary === 'test-fixture';
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clip(text: string): string {
  return text.length > MAX_SAMPLE_CHARS ? `${text.slice(0, MAX_SAMPLE_CHARS - 1)}…` : text;
}

/**
 * Linea que es solo comentario (`//`, `/*`, `*` de un bloque JSDoc): el
 * codigo comentado no corre. Un comentario al final de una linea con codigo
 * si cuenta (conservador).
 */
export function isCommentOnlyLine(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*');
}

/** Busca una condicion en el corpus (ignora lineas que son solo comentario). Pura. */
export function searchProbe(corpus: ProbeCorpus, probe: ScaProbePlanItem): ScaProbeResult {
  const alternatives = probe.terms.map(escapeRegExp).join('|');
  const pattern = new RegExp(`(?<![\\w$])(?:${alternatives})(?![\\w$])`, 'i');
  let matchCount = 0;
  let fileCount = 0;
  const samples: ScaProbeResult['samples'] = [];
  for (const file of corpus.files) {
    let inFile = false;
    file.lines.forEach((text, index) => {
      if (isCommentOnlyLine(text) || !pattern.test(text)) return;
      matchCount += 1;
      inFile = true;
      if (samples.length < MAX_PROBE_SAMPLES) {
        samples.push({ path: file.path, line: index + 1, text: clip(text.trim()) });
      }
    });
    if (inFile) fileCount += 1;
  }
  return {
    condition: probe.condition,
    terms: [...probe.terms],
    matchCount,
    fileCount,
    samples,
  };
}

/** Busca todas las condiciones. Pura. */
export function runScaProbes(
  corpus: ProbeCorpus,
  probes: readonly ScaProbePlanItem[],
): ScaProbeSearch {
  return {
    filesSearched: corpus.files.length,
    complete: corpus.complete,
    probes: probes.slice(0, MAX_PROBES).map((probe) => searchProbe(corpus, probe)),
  };
}

function toPosix(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/');
}

/**
 * Corpus de archivos fuente JS/TS (sin tests) por alcance de lockfile, con
 * cache. Rechaza alcances que escapan de `rootPath`. Lo usa el comando triage.
 */
export function createProbeCorpusProvider(rootPath: string): ProbeCorpusProvider {
  const root = resolve(rootPath);
  const cache = new Map<string, ProbeCorpus>();
  return (scopeDir) => {
    const cached = cache.get(scopeDir);
    if (cached !== undefined) return cached;
    const scopeAbs = resolve(root, scopeDir);
    const rel = relative(root, scopeAbs);
    let corpus: ProbeCorpus;
    if (rel.startsWith('..') || isAbsolute(rel)) {
      corpus = { files: [], complete: false };
    } else {
      const oversized: string[] = [];
      const absPaths = collectSourceFiles(scopeAbs, {
        maxFileBytes: MAX_PROBE_FILE_BYTES,
        oversized,
      });
      const isSearchable = (abs: string): boolean => {
        const language = detectLanguage(abs);
        return language !== null && language !== 'python';
      };
      let complete = !oversized.some(
        (abs) => isSearchable(abs) && !isTestSourcePath(toPosix(relative(root, abs))),
      );
      const files: ProbeCorpusFile[] = [];
      for (const abs of absPaths.sort()) {
        if (!isSearchable(abs)) continue;
        const path = toPosix(relative(root, abs));
        if (isTestSourcePath(path)) continue;
        if (files.length === MAX_PROBE_FILES) {
          complete = false;
          break;
        }
        try {
          files.push({ path, lines: readFileSync(abs, 'utf8').split(/\r?\n/) });
        } catch {
          complete = false;
        }
      }
      // Sin archivos no hay nada que pruebe ausencia.
      corpus = { files, complete: complete && files.length > 0 };
    }
    cache.set(scopeDir, corpus);
    return corpus;
  };
}

/** Directorio (POSIX) del lockfile de un hallazgo SCA: el de su `location.path`. */
export function scaScopeDir(finding: Finding): string {
  const path = finding.location.path;
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

/**
 * Adjunta `sca.probeSearch` (copia para el prompt; el hallazgo persistido no
 * cambia). Sin condiciones validas, o si no es SCA, devuelve el hallazgo intacto.
 */
export function attachScaProbeSearch(
  finding: Finding,
  probes: readonly ScaProbePlanItem[],
  corpusOf: ProbeCorpusProvider,
): Finding {
  const sca = finding.sca;
  if (finding.category !== 'SCA' || sca === undefined || probes.length === 0) return finding;
  const probeSearch = runScaProbes(corpusOf(scaScopeDir(finding)), probes);
  return { ...finding, sca: { ...sca, probeSearch } };
}
