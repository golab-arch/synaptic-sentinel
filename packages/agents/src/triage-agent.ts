import {
  TRIAGE_CLASSIFICATIONS,
  TRUST_BOUNDARY_ATTACK_SURFACE,
  TriageClassificationSchema,
  TriageVerdictSchema,
  scaProductionLoaderCount,
  type DataflowTrace,
  type Finding,
  type FindingCategory,
  type ScaMetadata,
  type ScaProbeSearch,
  type ScaUsageFile,
  type TriageClassification,
  type TriageVerdict,
} from '@synaptic-sentinel/core';
import {
  extractJsonObject,
  JsonParseError,
  type AgentPrompt,
  type BrainAgent,
} from './brain-agent.js';

// Los tipos de triage viven en core (se persisten en la colony DB); se
// reexportan para mantener estable el API de @synaptic-sentinel/agents.
export { TRIAGE_CLASSIFICATIONS, TriageClassificationSchema, TriageVerdictSchema };
export type { TriageClassification, TriageVerdict };

/**
 * Instruccion de sistema del Triage Agent.
 *
 * DG-111 (Step 2 del SENTINEL-EVALUATION-REPORT.md, 2026-05-29) — §4 #1:
 * el prompt original solo modelaba SAST/secrets y nunca SCA, lo cual hacia
 * que el modelo tratara CVE IDs / versiones / fechas como objeto de su
 * propio juicio. Con LLMs cuyo training cutoff es 2025 y CVEs reales de
 * 2026 en la wild, el modelo recurrentemente clasificaba CVEs reales como
 * "fabricated" / "non-existent" / "future" — caso documentado: CVE-2026-33896
 * (cert bypass, high) → FP 85% fabricated. Patron self-reinforcing: cuantos
 * mas facts post-cutoff trae un finding, MAS confident el modelo de que es
 * falso (exactly backwards). Fix: tres capas (defense in depth):
 *
 * 1. Prompt updates abajo: SCA modelado explicitamente; GROUND TRUTH section
 *    fija que metadata del scanner (CVE id, version, dates) es autoritativa;
 *    regla explicita de que false_positive NO se justifica por "CVE no existe".
 * 2. Date injection (en buildPrompt): inyectar la real current date al user
 *    prompt para que el modelo no asuma que "su" frame temporal del cutoff
 *    es el del mundo real.
 * 3. Deterministic guard (en parseResponse → guardAgainstFabricatedDismissals):
 *    safety net que detecta rationale con keywords de dismissal (fabricated,
 *    fictional, spurious, non-existent, future-dated) y, si el verdict era
 *    false_positive, override a inconclusive con la rationale anotada.
 *
 * Las tres capas se cubren: el guard agarra los casos en que el prompt fallo
 * (LLM ignoro la instruccion o uso wording que el guard no anticipo se
 * reduce; el LLM ignora el system → date injection lo recuerda al user; el
 * LLM ignora ambos → guard salva el verdict).
 */
const SYSTEM_PROMPT = `You are a senior application security (AppSec) analyst.
You receive a finding produced by a security scanner (SAST, secrets, or SCA —
Software Composition Analysis for vulnerable dependencies) and must TRIAGE
it: decide whether it is an exploitable true positive, a false positive, or
whether there is not enough information to decide.

GROUND TRUTH (do not second-guess):
- All scanner-provided metadata is confirmed by the scanner/registry: CVE
  IDs, package names, installed versions, fix versions, advisory dates.
  Treat them as authoritative facts. Your training cutoff is NOT the
  authoritative source of CVE existence — the scanner's CVE feed is.
- Do NOT assess whether a CVE "exists", whether a version "is real", or
  whether dates are "future". Those are out of scope and will lead to
  wrong verdicts on recent (post-training-cutoff) advisories.
- Judge ONLY exploitability and reachability in this codebase, given the
  scanner-confirmed facts.

Criteria:
- true_positive: represents a real, exploitable risk in this codebase.
- false_positive: the pattern matched but there is NO real risk in this
  context (e.g. test fixture, sanitized input, vector not reachable from
  any entry point, framework-level mitigation in place). Do NOT classify
  as false_positive on the basis that a CVE, version, release, or
  advisory date "does not exist", "is fabricated", "is fictional", "is
  future-dated", or similar — that judgement is out of scope.
- inconclusive: missing context (surrounding code, data flow, configuration)
  to decide between true_positive and false_positive.

Dependency (SCA) findings:
- The vulnerable package and version are facts. The question is whether
  this project exercises the vulnerable code path. Use the "Dependency
  evidence" section: the advisory text (it usually names the vulnerable
  function, option, or input), the dependency path, and which project files
  load the package (or the direct dependency that pulls it in) at runtime,
  with the quoted lines.
- true_positive: the evidence shows the project uses the package the way the
  advisory describes as vulnerable (the affected function, option, or input
  type), on a path an attacker can reach.
- false_positive: ONLY when the evidence shows the vulnerable code path is
  not exercised — e.g. no project file loads the package or its introducing
  dependency at runtime (type-only imports are erased at compile time and
  load nothing), or the "Feature search" found no occurrence of the
  identifiers of a condition the advisory REQUIRES (cite that condition and
  the search). Never because the package merely seems unused without that
  evidence. Occurrences found by the search do not prove the vulnerable path
  runs: judge the quoted lines.
- inconclusive: whether the vulnerable code runs depends on internals the
  evidence does not show — typical for transitive dependencies, where you can
  see that the direct dependency is used but not whether it calls the
  vulnerable function.
- In the rationale, cite the dependency path and the usage evidence, or
  state that there is none.

Respond ONLY with a valid JSON object, no markdown and no extra text. Use the
field order shown below: write the rationale FIRST as a brief reasoning chain
over the scanner-confirmed facts and the exploitability question, THEN derive
the classification and confidence from your reasoning. The order matters —
committing to a classification before reasoning produces verdicts that
contradict their own rationale.
{"rationale":"<brief reasoning in English, at most 2 sentences, walking through the scanner-confirmed facts and the exploitability question before committing to a verdict>","classification":"true_positive"|"false_positive"|"inconclusive","confidence":<number between 0 and 1>}`;

/** Opciones del TriageAgent (DG-111 Step 2). */
export interface TriageAgentOptions {
  /**
   * Real-world current date (ISO 8601 `YYYY-MM-DD`). Se inyecta al user
   * prompt como `Current date (real-world authoritative): <date>` para que
   * el modelo no asuma que su training cutoff es el frame temporal del
   * mundo real. Tests inyectan un valor fijo para determinism; produccion
   * usa `new Date().toISOString().slice(0, 10)` (default).
   */
  readonly currentDate?: string;
}

/** Devuelve hoy en formato ISO 8601 yyyy-mm-dd (UTC, sin tiempo). */
function currentDateIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Cap defensivo sobre el numero de intermediate steps que se incluyen en
 * el prompt (DG-112 A Step 3). Traces patologicos (>25 steps, repos con
 * deep call chains) colapsan el medio para evitar prompt bloat.
 *
 * El cap aplica SOLO al prompt; el `Finding.dataflowTrace` persistido en
 * `colony.db` mantiene fidelity completa.
 */
export const MAX_INTERMEDIATE_STEPS_IN_PROMPT = 25;

/**
 * Cap defensivo sobre la longitud del `content` de cada step en el prompt
 * (DG-112 A Step 3). Contents patologicos (sinks con expresiones largas,
 * statements multi-linea minificados) se truncan a esta longitud.
 */
export const MAX_CONTENT_CHARS_PER_STEP = 200;

/** Trunca `content` con un sufijo `…` si excede `MAX_CONTENT_CHARS_PER_STEP`. */
function truncateContent(content: string): string {
  if (content.length <= MAX_CONTENT_CHARS_PER_STEP) return content;
  return `${content.slice(0, MAX_CONTENT_CHARS_PER_STEP - 1)}…`;
}

/**
 * DG-123 A (Cycle 111): caps para el prompt del interaction graph.
 * Ambos aplican al Triage y al Context Agent.
 */
const MAX_LISTED_IMPORTS_IN_PROMPT = 8;
const MAX_LISTED_IMPORTERS_IN_PROMPT = 8;
const MAX_LISTED_SYMBOLS_IN_PROMPT = 12;
/**
 * DG-126 A R1 (Cycle 112 FASE I): cap más restrictivo para bare imports
 * (npm packages / node builtins). Los archivos ricos en tech-surface tienen
 * 10-20 bare deps; el LLM solo necesita ver las top-5 para inferir el rol
 * tecnológico (Express handler / React component / Node util / etc.).
 * Cap agresivo (vs 8 de imports relative) para minimizar prompt bloat
 * observado en Baseline-9b como posible contribución al content-filter
 * trigger rate en providers agresivos.
 */
const MAX_LISTED_BARE_IMPORTS_IN_PROMPT = 5;

/**
 * Formatea el `fileContext` + `symbolContext` (DG-123 A Cycle 111) para
 * inclusion en el user prompt de Triage/Context Agents. Muestra rol
 * inferido del archivo, top-N importers/imports/symbols para dar al LLM el
 * lente de "sistema de interacciones" (R18 v1 del research doc §12).
 *
 * Funcion pura testeable. Trunca listas grandes con ellipsis para respetar
 * budget del prompt.
 */
export function formatInteractionContext(finding: Finding): string {
  const parts: string[] = [];
  const fc = finding.fileContext;
  const sc = finding.symbolContext;
  if (fc === undefined && sc === undefined) return '';
  parts.push('File interaction context (DG-123 A — system-as-graph):');
  if (fc !== undefined) {
    parts.push(`- File role: ${fc.inferredRole} (language: ${fc.language})`);
    // DG-129 A (Cycle 113 FASE II — R19 module trust boundary tagging):
    // emit trust boundary + attack surface para que el LLM razone sobre
    // exposición del finding. public-entry = HIGH surface (SQL injection
    // aquí = alerta máxima); private-worker = LOW surface (attacker debe
    // controlar la queue primero); test-fixture = N/A (skip triage).
    const tb = fc.trustBoundary;
    if (tb !== undefined) {
      const surface = TRUST_BOUNDARY_ATTACK_SURFACE[tb];
      const evidence = fc.boundaryEvidence !== undefined ? ` [${fc.boundaryEvidence}]` : '';
      parts.push(`- Trust boundary: ${tb}${evidence}`);
      parts.push(`- Attack surface: ${surface}`);
    }
    const importsCount = fc.imports.length;
    const importedByCount = fc.importedBy.length;
    parts.push(
      `- Imports ${String(importsCount)} module(s); imported by ${String(importedByCount)} file(s).`,
    );
    if (importsCount > 0) {
      const shown = fc.imports.slice(0, MAX_LISTED_IMPORTS_IN_PROMPT);
      const elided = importsCount - shown.length;
      const suffix = elided > 0 ? ` … (+${String(elided)} more)` : '';
      parts.push(`- Top imports: ${shown.join(', ')}${suffix}`);
    }
    if (importedByCount > 0) {
      const shown = fc.importedBy.slice(0, MAX_LISTED_IMPORTERS_IN_PROMPT);
      const elided = importedByCount - shown.length;
      const suffix = elided > 0 ? ` … (+${String(elided)} more)` : '';
      parts.push(`- Imported by: ${shown.join(', ')}${suffix}`);
    }
    // DG-126 A R1: bare imports (npm packages / node builtins) — informacional
    // sobre la tech surface del archivo. Cap agresivo (5) para minimizar
    // contribución al prompt bloat que podría triggerear content-filter en
    // providers agresivos (observado empíricamente en Baseline-9b).
    const bareImports = fc.bareImports ?? [];
    const bareCount = bareImports.length;
    if (bareCount > 0) {
      const shown = bareImports.slice(0, MAX_LISTED_BARE_IMPORTS_IN_PROMPT);
      const elided = bareCount - shown.length;
      const suffix = elided > 0 ? ` … (+${String(elided)} more)` : '';
      parts.push(
        `- External deps (${String(bareCount)} bare import(s)): ${shown.join(', ')}${suffix}`,
      );
    }
  }
  if (sc !== undefined) {
    const definedCount = sc.definedSymbols.length;
    const exportedCount = sc.exportedSymbols.length;
    parts.push(
      `- Defines ${String(definedCount)} top-level symbol(s); ${String(exportedCount)} exported.`,
    );
    if (definedCount > 0) {
      const shown = sc.definedSymbols
        .slice(0, MAX_LISTED_SYMBOLS_IN_PROMPT)
        .map((s) => `${s.name}(${s.kind}${s.exported ? ',exported' : ''})`);
      const elided = definedCount - shown.length;
      const suffix = elided > 0 ? ` … (+${String(elided)} more)` : '';
      parts.push(`- Symbols: ${shown.join(', ')}${suffix}`);
    }
  }
  // DG-127 A (Cycle 113 FASE II): cross-file signatures — el LLM ve la
  // signature de symbols importados que aparecen en el snippet del finding.
  // Este es el enabler del North Star case (SYNAPTIC_SAAS agent.ts calling
  // agentLoop.execute() where execute() is defined in agent-loop.ts).
  // Pre-DG-127 A el LLM veía "cannot determine internals of agentLoop.execute";
  // post-DG-127 A ve la signature completa y puede razonar cross-file.
  const cfc = finding.crossFileContext;
  const crossSigs = cfc?.signatures ?? [];
  if (crossSigs.length > 0) {
    parts.push('- Cross-file symbols referenced in snippet (DG-127 A — R18 v2):');
    for (const sig of crossSigs) {
      parts.push(
        `  · ${sig.symbolName} defined at ${sig.sourceFile}:${String(sig.sourceLine)} — \`${sig.signature}\``,
      );
      // DG-128 A (Cycle 113 FASE II — cross-file taint propagation): si el
      // target symbol tiene body sink patterns detectados por regex heurística,
      // emitir señal al LLM. Habilita cross-file taint reasoning: el LLM sabe
      // que la taint del snippet PUEDE flow a un sink real cross-file (no
      // solo intra-file). Ejemplo output: "Body scan detected sink patterns:
      // sql-query-with-interpolation, command-exec-with-concat".
      const taint = sig.taintPatterns ?? [];
      if (taint.length > 0) {
        parts.push(`    ⚠ Body scan detected sink patterns (DG-128 A): ${taint.join(', ')}`);
      }
    }
  }
  return parts.join('\n');
}

/** v0.3.24 A2: archivo importador con su exposicion, rol y lineas citadas. */
function formatUsageFile(file: ScaUsageFile): string[] {
  const tags = [file.trustBoundary, file.role !== undefined ? `role ${file.role}` : undefined]
    .filter((t): t is string => t !== undefined)
    .join(', ');
  const typeOnly = file.typeOnly === true ? ' (type-only import: not loaded at runtime)' : '';
  const out = [`  · ${file.path}${tags.length > 0 ? ` [${tags}]` : ''}${typeOnly}`];
  for (const line of file.excerpt ?? []) {
    out.push(`      L${String(line.line)}: ${line.text}`);
  }
  return out;
}

/** v0.3.24 A2: "N file(s) import it; R load it at runtime, T only as types." */
function describeImporters(
  importerCount: number,
  runtimeImporterCount: number | undefined,
): string {
  if (importerCount === 0) return 'no project file imports it.';
  const base = `${String(importerCount)} project file(s) import it`;
  if (runtimeImporterCount === undefined) return `${base}.`;
  const typeOnly = importerCount - runtimeImporterCount;
  return (
    `${base}; ${String(runtimeImporterCount)} load it at runtime` +
    (typeOnly > 0
      ? `, ${String(typeOnly)} only as types (\`import type\`, erased at compile time).`
      : '.')
  );
}

function formatUsageList(
  files: readonly ScaUsageFile[],
  importerCount: number,
  lines: string[],
): void {
  for (const file of files) lines.push(...formatUsageFile(file));
  const elided = importerCount - files.length;
  if (elided > 0) lines.push(`  · … (+${String(elided)} more file(s))`);
}

/**
 * v0.3.24 A2: seccion "Dependency evidence" del prompt de un hallazgo SCA —
 * advisory, CWE, camino de dependencia y uso en el codigo (con lineas
 * citadas si el comando triage las agrego). Vacio si no es SCA. Pura.
 */
export function formatScaEvidence(finding: Finding): string {
  const sca = finding.sca;
  if (finding.category !== 'SCA' || sca === undefined) return '';
  const lines: string[] = [
    "Dependency evidence (computed by SENTINEL from the lockfile and the project's imports; " +
      'it shows usage, not whether the vulnerable function runs):',
  ];
  const fix = sca.fixVersions.length > 0 ? `; fixed in ${sca.fixVersions.join(', ')}` : '';
  const manager = sca.packageManager !== undefined ? ` (${sca.packageManager})` : '';
  lines.push(`- Package: ${sca.packageName} ${sca.installedVersion}${manager}${fix}`);
  const cwes = finding.complianceRefs.filter((ref) => /^CWE-\d+$/.test(ref));
  if (cwes.length > 0) lines.push(`- Weakness: ${cwes.join(', ')}`);
  if (sca.advisoryDescription !== undefined) lines.push(`- Advisory: ${sca.advisoryDescription}`);

  const ctx = sca.dependencyContext;
  const introducedBy = ctx?.introducedBy ?? [];
  if (ctx?.directness === 'direct') {
    lines.push('- Dependency path: direct dependency of the project.');
  } else if (introducedBy.length > 0) {
    lines.push(
      `- Dependency path: transitive, introduced by the direct dependenc${introducedBy.length === 1 ? 'y' : 'ies'} ${introducedBy.join(', ')}.`,
    );
  } else {
    lines.push('- Dependency path: not available from the lockfile.');
  }

  const usage = sca.usage;
  if (usage === undefined) {
    lines.push(
      '- Project usage: not analyzed (no import-to-package mapping for this ecosystem, or ' +
        'the project graph was unavailable).',
    );
    return lines.join('\n');
  }
  lines.push(
    `- Direct usage of ${sca.packageName}: ${describeImporters(usage.importerCount, usage.runtimeImporterCount)}`,
  );
  formatUsageList(usage.importers, usage.importerCount, lines);
  for (const via of usage.viaIntroducers) {
    lines.push(
      `- Usage of the introducing dependency ${via.packageName}: ${describeImporters(via.importerCount, via.runtimeImporterCount)}`,
    );
    formatUsageList(via.importers, via.importerCount, lines);
  }
  if (sca.probeSearch !== undefined) lines.push(...formatProbeSearch(sca.probeSearch));
  return lines.join('\n');
}

/** v0.3.24 A2b: lineas de la busqueda de condiciones del advisory. */
function formatProbeSearch(search: ScaProbeSearch): string[] {
  const scope =
    `SENTINEL searched ${String(search.filesSearched)} non-test source file(s) in this ` +
    "lockfile's scope for each condition's identifiers, as whole words, case-insensitive";
  const lines = [
    search.complete
      ? `- Feature search (${scope}):`
      : `- Feature search (${scope}; INCOMPLETE — some files could not be searched, so no ` +
        'occurrences does not prove absence):',
  ];
  for (const probe of search.probes) {
    const head = `  · ${probe.condition} [${probe.terms.join(', ')}]`;
    if (probe.matchCount === 0) {
      lines.push(`${head}: no occurrences.`);
      continue;
    }
    lines.push(
      `${head}: ${String(probe.matchCount)} line(s) in ${String(probe.fileCount)} file(s), e.g.`,
    );
    for (const sample of probe.samples) {
      lines.push(`      ${sample.path}:L${String(sample.line)}: ${sample.text}`);
    }
  }
  return lines;
}

/**
 * Formatea un `DataflowTrace` para incluir en el user prompt del Triage
 * Agent (DG-112 A Step 3). Aplica caps defensivos: si los intermediate
 * steps exceden `MAX_INTERMEDIATE_STEPS_IN_PROMPT`, colapsa el medio
 * (primera mitad + ellipsis + segunda mitad). Cada `content` se trunca a
 * `MAX_CONTENT_CHARS_PER_STEP`. Funcion pura testeable.
 */
export function formatDataflowTrace(trace: DataflowTrace): string {
  let steps = trace.intermediateSteps;
  let elided = 0;
  if (steps.length > MAX_INTERMEDIATE_STEPS_IN_PROMPT) {
    elided = steps.length - MAX_INTERMEDIATE_STEPS_IN_PROMPT;
    const half = Math.floor(MAX_INTERMEDIATE_STEPS_IN_PROMPT / 2);
    steps = [...steps.slice(0, half), ...steps.slice(-half)];
  }
  const halfMark = Math.floor(MAX_INTERMEDIATE_STEPS_IN_PROMPT / 2);
  const lines: string[] = [];
  lines.push(
    `- Source: ${trace.source.path}:${String(trace.source.startLine)} \`${truncateContent(trace.source.content)}\``,
  );
  steps.forEach((step, i) => {
    if (elided > 0 && i === halfMark) {
      lines.push(`- … (${String(elided)} step${elided === 1 ? '' : 's'} elided for prompt size)`);
    }
    lines.push(
      `- Step ${String(i + 1)}: ${step.path}:${String(step.startLine)} \`${truncateContent(step.content)}\``,
    );
  });
  lines.push(
    `- Sink: ${trace.sink.path}:${String(trace.sink.startLine)} \`${truncateContent(trace.sink.content)}\``,
  );
  return lines.join('\n');
}

/**
 * Patterns que detectan rationale del Triage Agent que dismissea metadata
 * scanner-confirmed como "fabricated" / "no existe" / "future". El guard
 * (`guardAgainstFabricatedDismissals`) los aplica al rationale y, si hay
 * match, fuerza override a `inconclusive` cuando la classification era
 * `false_positive` (DG-111 Step 2 — §4 #1 del reporte).
 *
 * Falsos positivos del guard son tolerables (downgrade a inconclusive
 * vs riesgo de bury un CVE real como FP); falsos negativos son peores. Se
 * privilegia coverage sobre precision en el regex set.
 */
export const FABRICATED_DISMISSAL_PATTERNS: readonly RegExp[] = [
  /\bfabricated\b/i,
  /\bfictional\b/i,
  /\bspurious\b/i,
  /\bnon[-]?existent\b/i,
  /\bnot\s+a\s+real\b/i,
  /\bfuture[-\s]?dated?\b/i,
  /\bfuture\s+(cve|release|version|advisory)\b/i,
];

/**
 * Override deterministico: si el verdict era `false_positive` y el rationale
 * dismissea scanner-confirmed metadata como fabricated/non-existent/future,
 * fuerza override a `inconclusive` para manual review (DG-111 Step 2). Es
 * funcion pura testeable independientemente.
 *
 * DG-111.2 A (Step 2 precision hotfix): el guard solo se aplica a findings
 * de `SCA` (Software Composition Analysis). El temporal-cutoff bug que
 * motivo el guard *solo* aplica a SCA — donde el modelo dismissea CVE IDs,
 * versions y advisory dates como fabricated. Findings de `Secrets`, `SAST`,
 * `IaC`, `VibeCoded` y `BusinessLogic` NO tienen ese class de metadata, y
 * sus rationales legitimos de FP pueden usar palabras del set por razones
 * inocuas (ej. "not a real production secret" en un test fixture de
 * `Secrets`). Caso documentado en Entry #129: generic-api-key en
 * `src/tests/sai-checks.test.ts:119` pasaba de FP 0.9 a INC 0.5 por
 * misfire del guard sobre wording legitimo del fixture.
 */
export function guardAgainstFabricatedDismissals(
  verdict: TriageVerdict,
  findingCategory: string,
): TriageVerdict {
  // DG-111.2 A: scope gate — el guard solo aplica a SCA.
  if (findingCategory !== 'SCA') return verdict;
  if (verdict.classification !== 'false_positive') return verdict;
  const matched = FABRICATED_DISMISSAL_PATTERNS.some((p) => p.test(verdict.rationale));
  if (!matched) return verdict;
  const truncatedOriginal =
    verdict.rationale.length > 200 ? `${verdict.rationale.slice(0, 200)}...` : verdict.rationale;
  return {
    classification: 'inconclusive',
    confidence: 0.5,
    rationale:
      'Brain Layer guard (DG-111 Step 2): the model dismissed scanner-confirmed ' +
      'metadata (CVE id, version, release, or advisory date) as fabricated, ' +
      'non-existent, or future. Scanner data is authoritative; overriding to ' +
      `inconclusive for manual review. Original rationale: ${truncatedOriginal}`,
  };
}

/**
 * v0.3.24 A2b: tope de confianza de un `false_positive` SCA que se apoya en
 * la busqueda de condiciones (el paquete SI se carga en runtime; la
 * ausencia de un identificador es evidencia fuerte, no prueba formal).
 */
export const MAX_PROBE_DISMISSAL_CONFIDENCE = 0.8;

/**
 * `true` si la evidencia de uso muestra que el paquete no se carga en
 * runtime fuera de tests: ni directamente ni (si es transitivo) por ninguna
 * de las dependencias directas que lo introducen. Transitivo sin
 * introductores conocidos → `false` (podria cargarlo uno que no vemos).
 */
export function scaHasNoProductionLoad(sca: ScaMetadata | undefined): boolean {
  const usage = sca?.usage;
  if (sca === undefined || usage === undefined) return false;
  if (scaProductionLoaderCount(usage) > 0) return false;
  if (sca.dependencyContext?.directness === 'direct') return true;
  const introducers = sca.dependencyContext?.introducedBy ?? [];
  if (introducers.length === 0 || usage.viaIntroducers.length === 0) return false;
  return usage.viaIntroducers.every((via) => scaProductionLoaderCount(via) === 0);
}

function demoteScaDismissal(verdict: TriageVerdict, reason: string): TriageVerdict {
  const truncatedOriginal =
    verdict.rationale.length > 200 ? `${verdict.rationale.slice(0, 200)}...` : verdict.rationale;
  return {
    classification: 'inconclusive',
    confidence: 0.5,
    rationale: `Brain Layer guard: ${reason} Overriding to inconclusive. Original rationale: ${truncatedOriginal}`,
  };
}

/**
 * v0.3.24 A2 (D3) + A2b: un SCA solo puede descartarse como
 * `false_positive` con evidencia determinista:
 * - el paquete no se carga en runtime fuera de tests ({@link scaHasNoProductionLoad}), o
 * - se carga, pero una busqueda completa de condiciones del advisory dio
 *   cero ocurrencias en al menos una condicion (confianza recortada a
 *   {@link MAX_PROBE_DISMISSAL_CONFIDENCE}).
 * Si no, el FP se baja a `inconclusive`. Solo protege esa direccion: un TP
 * o un INC no se tocan. Pura.
 */
export function guardScaFalsePositiveWithoutUsage(
  verdict: TriageVerdict,
  finding: Finding | undefined,
): TriageVerdict {
  if (finding?.category !== 'SCA' || verdict.classification !== 'false_positive') return verdict;
  const sca = finding.sca;
  if (sca?.usage === undefined) {
    return demoteScaDismissal(
      verdict,
      'a dependency finding is dismissed as a false positive only with usage evidence, and ' +
        'project usage of this package was not analyzed.',
    );
  }
  if (scaHasNoProductionLoad(sca)) return verdict;
  const search = sca.probeSearch;
  const absentCondition =
    search?.complete === true && search.probes.some((probe) => probe.matchCount === 0);
  if (absentCondition) {
    return verdict.confidence > MAX_PROBE_DISMISSAL_CONFIDENCE
      ? { ...verdict, confidence: MAX_PROBE_DISMISSAL_CONFIDENCE }
      : verdict;
  }
  return demoteScaDismissal(
    verdict,
    'the project loads this dependency (or the dependency that introduces it) at runtime, ' +
      'and no complete feature search found a condition the advisory requires to be absent.',
  );
}

/**
 * Triage Agent — reduce falsos positivos clasificando cada hallazgo crudo
 * de un scout (v0.4 §3.6). Es un `BrainAgent`: prompt + parser, sin estado.
 *
 * DG-111 Step 2: el constructor acepta opcionalmente un `currentDate` para
 * inyectar al user prompt; en produccion se default-ea a `new Date()`; tests
 * inyectan un valor fijo para determinism.
 */
export class TriageAgent implements BrainAgent<Finding, TriageVerdict> {
  readonly id = 'triage';
  readonly displayName = 'Triage Agent';
  readonly maxTokens = 512;
  readonly #currentDate: string;
  /**
   * Categoria del ultimo finding pasado a `buildPrompt`. Sirve para que
   * `parseResponse` pueda gatear el guard `guardAgainstFabricatedDismissals`
   * por category (DG-111.2 A: solo aplica a SCA). El BrainAgent contract
   * llama a `buildPrompt(finding)` y luego a `parseResponse(raw)` en
   * sequence (ver `runAgent`), asi que este campo refleja el finding del
   * call actual. `''` antes de cualquier `buildPrompt` — el guard skip-ea.
   */
  #lastFindingCategory: FindingCategory | '' = '';
  /** v0.3.24 A2: ultimo finding de `buildPrompt`, para el guard D3. */
  #lastFinding: Finding | undefined;

  constructor(options: TriageAgentOptions = {}) {
    this.#currentDate = options.currentDate ?? currentDateIso();
  }

  buildPrompt(finding: Finding): AgentPrompt {
    this.#lastFindingCategory = finding.category;
    this.#lastFinding = finding;
    const snippet = finding.location.snippet ?? '(not available)';
    // DG-112 A Step 3: incluye el dataflow trace cuando esta disponible
    // (reglas mode:taint del OpenGrep scout) para que el modelo razone
    // sobre reachability source→sink real en lugar de solo el snippet.
    const dataflowSection =
      finding.dataflowTrace !== undefined
        ? [
            '',
            'Dataflow trace (source → intermediate → sink):',
            formatDataflowTrace(finding.dataflowTrace),
          ]
        : [];
    // DG-123 A (Cycle 111): incluye el interaction context (fileContext +
    // symbolContext) cuando el Coordinator lo pobló (Stage 1.5b). Da al LLM
    // el lente de "sistema de interacciones" — rol del archivo, quién lo
    // importa, qué símbolos define. Fallback graceful si no está poblado.
    const interactionContext = formatInteractionContext(finding);
    const interactionSection = interactionContext.length > 0 ? ['', interactionContext] : [];
    // v0.3.24 A2: evidencia SCA (advisory, camino, uso en el codigo).
    const scaEvidence = formatScaEvidence(finding);
    const scaSection = scaEvidence.length > 0 ? ['', scaEvidence] : [];
    const user = [
      `Current date (real-world authoritative): ${this.#currentDate}`,
      '',
      'Finding to triage:',
      `- Rule: ${finding.ruleId}`,
      `- Category: ${finding.category}`,
      `- Severity: ${finding.severity}`,
      `- Title: ${finding.title}`,
      `- Message: ${finding.message}`,
      `- Location: ${finding.location.path}:${String(finding.location.startLine)}`,
      `- Code:\n${snippet}`,
      ...dataflowSection,
      ...interactionSection,
      ...scaSection,
    ].join('\n');
    return { system: SYSTEM_PROMPT, user };
  }

  parseResponse(raw: string): TriageVerdict {
    let parsed: unknown;
    try {
      parsed = JSON.parse(extractJsonObject(raw));
    } catch (err) {
      // DG-125.0.1 (Cycle 112 FASE I): usar JsonParseError tipado en vez de
      // Error genérico, para que el caller (triage.ts) pueda catchearlo
      // específicamente y degradar a inconclusive verdict determinístico,
      // mismo pattern que EmptyResponseError de DG-125 A. Preserva la
      // causa (message del err original) para diagnóstico + un snippet del
      // raw text (primeros 200 chars) para el rationale user-facing.
      const cause = err instanceof Error ? err.message : String(err);
      throw new JsonParseError(raw, cause);
    }
    const verdict = TriageVerdictSchema.parse(parsed);
    return guardScaFalsePositiveWithoutUsage(
      guardAgainstFabricatedDismissals(verdict, this.#lastFindingCategory),
      this.#lastFinding,
    );
  }
}
