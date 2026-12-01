import { z } from 'zod';

/** Severidad de un hallazgo (subconjunto del contrato del tomo). */
const SeveritySchema = z.enum(['critical', 'high', 'medium', 'low', 'info']);

/**
 * Priority/risk score (DG-118 A) — SEPARADO del `confidence` del triage.
 * Forma identica al `PriorityScore` del core; replicado aqui por la
 * frontera CLI↔extension (la extension NO importa core).
 */
const PriorityScoreSchema = z.enum(['urgent', 'high', 'medium', 'low', 'noise']);

/** Priority/risk score en la forma que consume la extension. */
export type ExtensionPriorityScore = z.infer<typeof PriorityScoreSchema>;

/** Ubicacion de un hallazgo dentro del codigo del cliente. */
const FindingLocationSchema = z.object({
  path: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive().optional(),
  startColumn: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
  snippet: z.string().optional(),
});

/** Veredicto de triage del Brain Layer (forma minima, solo para mostrar). */
const ExtensionTriageSchema = z.object({
  classification: z.string().min(1),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1),
});

/**
 * Veredicto histórico (subset render-only) — DG-130 A Sub-A2.
 * Se renderea en la section "Previously (N prior verdicts)" del sidebar.
 * `providerLabel` se usa para el banner heurístico de razón del cambio.
 */
const ExtensionPreviousVerdictSchema = z.object({
  classification: z.string().min(1),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1),
  providerLabel: z.string().min(1),
  createdAt: z.string().datetime(),
});

/** Diff-aware summary del scan actual (DG-130 A Sub-A2 + DG-132 A Sub-A2 breakdown). */
const ExtensionScanDiffSchema = z.object({
  newFindingsCount: z.number().int().nonnegative(),
  reclassifiedCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
  /**
   * DG-132 A Sub-A2 (R22): reclassified breakdown por reason. Aditivo
   * backward-compat: tomos legacy sin este field siguen validando.
   */
  reclassifiedByReason: z
    .object({
      classChanged: z.number().int().nonnegative(),
      confidenceDelta: z.number().int().nonnegative(),
      providerChanged: z.number().int().nonnegative(),
    })
    .optional(),
});

/** Explicacion de contexto del Brain Layer (forma minima, solo para mostrar). */
const ExtensionContextSchema = z.object({
  summary: z.string().min(1),
  entryPoint: z.string().min(1),
  sink: z.string().min(1),
  exposure: z.string().min(1),
});

/** Sugerencia de remediacion del Brain Layer (forma minima, solo para mostrar). */
const ExtensionRemediationSchema = z.object({
  summary: z.string().min(1),
  recommendation: z.string().min(1),
  fixedSnippet: z.string().min(1).optional(),
});

/** Hallazgo, en la forma minima que consume la extension. */
const ExtensionFindingSchema = z.object({
  severity: SeveritySchema,
  category: z.string().min(1),
  ruleId: z.string().min(1),
  title: z.string().min(1),
  message: z.string().min(1),
  location: FindingLocationSchema,
  /** Huella estable: identifica el hallazgo para marcarlo como falso positivo. */
  fingerprint: z.string().min(1),
  lifecycleState: z.string().min(1).default('new'),
  /** Veredicto de triage, presente solo si el hallazgo fue triado. */
  triage: ExtensionTriageSchema.optional(),
  /** Explicacion de contexto, presente solo si el hallazgo fue explicado. */
  context: ExtensionContextSchema.optional(),
  /** Sugerencia de remediacion, presente solo si el hallazgo fue remediado. */
  remediation: ExtensionRemediationSchema.optional(),
  /**
   * DG-130 A Sub-A2: veredictos previos (append-only cross-scan). Ordenados
   * DESC por `createdAt` — index 0 = veredicto ACTUAL, index 1 = anterior.
   * Presente solo si la CLI cargó verdict_history. Aditivo backward-compat.
   */
  previouslyVerdicts: z.array(ExtensionPreviousVerdictSchema).optional(),
  /**
   * DG-131 A Sub-A2 (R20): id opaco del grupo triage-agregado. Aditivo
   * backward-compat. El sidebar usa esto para renderear badge [grouped].
   */
  groupId: z.string().min(1).optional(),
  /**
   * DG-131 A Sub-A2: `true` para representative del grupo, `false` para
   * members propagados. `undefined` sin grupo. Aditivo backward-compat.
   */
  isGroupRepresentative: z.boolean().optional(),
  /**
   * Priority/risk score (DG-118 A — Cycle 109). Computado por
   * `computePriorityScore` en el reporter desde (severity,
   * triage.classification). SEPARADO del `triage.confidence` (que es
   * "confianza del LLM en su veredicto", no prioridad). Opcional para
   * backward compat con tomos pre-DG-118 A (la UI hace fallback graceful
   * a severity-only render si no esta presente).
   */
  priorityScore: PriorityScoreSchema.optional(),
  /**
   * v0.3.24 A4: presente solo en un SCA triado `inconclusive` — afectado,
   * alcanzabilidad no establecida. `evidence` la arma la CLI sin LLM. La UI
   * muestra {@link SCA_UNESTABLISHED_LABEL} y la evidencia, sin la confianza.
   */
  scaReachability: z
    .object({ status: z.literal('not_established'), evidence: z.string().min(1) })
    .optional(),
});

/**
 * v0.3.24 A4: etiqueta de un SCA inconcluso. Replica `SCA_UNESTABLISHED_LABEL`
 * del core (la frontera CLI↔extension impide importarlo).
 */
export const SCA_UNESTABLISHED_LABEL = 'Affected · reachability not established';

/**
 * Schema minimo del tomo exportado por la CLI.
 *
 * Solo valida el subconjunto que la extension necesita para pintar
 * diagnostics; los demas campos del tomo (metadata, integrity, ...) se
 * ignoran. El tomo es la frontera de contrato entre la CLI y la extension
 * (DG-021 A: la extension no importa los paquetes del motor).
 */
/**
 * Override directive replicado para la extension (DG-115 A Step 5 — §4 #15
 * 'prismjs misleading remediation'). Forma identica al
 * `OverrideDirective` del core; la frontera CLI↔extension impide importar.
 */
const ExtensionOverrideDirectiveSchema = z.object({
  manager: z.enum(['npm', 'yarn', 'pnpm']),
  packageName: z.string().min(1),
  versionRange: z.string().min(1),
  snippet: z.string().min(1),
  hasSiblingFixedCopy: z.boolean(),
  pinnedBy: z.array(z.string().min(1)).default([]),
});

/** Override directive en la forma que consume la extension (DG-115 A). */
export type ExtensionOverrideDirective = z.infer<typeof ExtensionOverrideDirectiveSchema>;

/**
 * Remediation target de un FindingGroup (DG-113 A Step 4 — §4 #4).
 * Forma identica al `RemediationTarget` del core; replicada aqui por la
 * frontera CLI↔extension (la extension NO importa core).
 */
const ExtensionRemediationTargetSchema = z.object({
  recommendedFixes: z.record(z.string(), z.string()),
  display: z.string(),
  heterogeneous: z.boolean(),
  noFixAvailable: z.boolean(),
  /** Override directive — DG-115 A Step 5. Opcional. */
  overrideDirective: ExtensionOverrideDirectiveSchema.optional(),
});

/**
 * FindingGroup en la forma que consume la extension (DG-113 A Step 4).
 * Solo valida lo minimo que el webview necesita: familyKey + findings
 * (subset minimal: fingerprint, severity, title, ruleId — para join +
 * render) + remediation.
 */
const ExtensionFindingGroupSchema = z.object({
  familyKey: z.string().min(1),
  findings: z.array(
    z.object({
      fingerprint: z.string().min(1),
      severity: SeveritySchema,
      title: z.string().min(1),
      ruleId: z.string().min(1),
      message: z.string().min(1),
      location: FindingLocationSchema,
    }),
  ),
  remediation: ExtensionRemediationTargetSchema,
});

/** FindingGroup en la forma que consume la extension. */
export type ExtensionFindingGroup = z.infer<typeof ExtensionFindingGroupSchema>;

export const ExtensionTomoSchema = z.object({
  summary: z.object({
    scanId: z.string().min(1),
    status: z.enum(['ok', 'degraded']),
    totalFindings: z.number().int().nonnegative(),
    /**
     * DG-130 A Sub-A2: diff-aware summary opcional. Presente solo si hay
     * findings con history cargado. Aditivo backward-compat.
     */
    scanDiff: ExtensionScanDiffSchema.optional(),
  }),
  findings: z.array(ExtensionFindingSchema),
  /** Grupos SCA por package family — DG-113 A Step 4. Opcional. */
  groups: z.array(ExtensionFindingGroupSchema).optional(),
});

/** Tomo en la forma que consume la extension. */
export type ExtensionTomo = z.infer<typeof ExtensionTomoSchema>;

/** Hallazgo en la forma que consume la extension. */
export type ExtensionFinding = z.infer<typeof ExtensionFindingSchema>;

/** Veredicto histórico en la forma que consume la extension (DG-130 A). */
export type ExtensionPreviousVerdict = z.infer<typeof ExtensionPreviousVerdictSchema>;

/** Diff-aware summary en la forma que consume la extension (DG-130 A). */
export type ExtensionScanDiff = z.infer<typeof ExtensionScanDiffSchema>;

/** Valida y parsea el JSON de un tomo. Lanza si no cumple el contrato minimo. */
export function parseTomo(raw: unknown): ExtensionTomo {
  return ExtensionTomoSchema.parse(raw);
}

/**
 * Cost summary del cross-provider Brain Layer (DG-099 A) — output del
 * sub-comando `cost-history --json`. La extension lo muestra como card
 * en el sidebar webview, al lado del summary card de findings.
 *
 * Forma identica a `CostHistoryJson` del CLI: si el contrato cambia ahi,
 * ajustar este schema en el mismo cycle.
 */
const CostHistoryRowSchema = z.object({
  providerLabel: z.string().min(1),
  agentId: z.enum(['triage', 'context', 'remediation']),
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  avgLatencyMs: z.number().nonnegative(),
  /**
   * v0.3.24 A5c.1: `false` si el modelo no esta en la pricing table de la
   * CLI — su costo (0) no es real. Ausente (CLI anterior) = con precio.
   */
  priced: z.boolean().optional(),
});

const CostHistoryTotalsSchema = z.object({
  calls: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});

export const CostSummarySchema = z.object({
  limit: z.number().int().positive(),
  rows: z.array(CostHistoryRowSchema),
  totals: CostHistoryTotalsSchema,
  /**
   * ISO 8601 timestamp del registro mas reciente en `triage_token_usage`
   * (DG-107 A). Opcional. Cuando esta presente, el renderer muestra
   * "as of <date>" en el header de la cost card — clave para que el
   * usuario sepa que la cost summary es de hace X tiempo y no del
   * triage que acaba de correr (caso: cambio de provider con todos
   * findings ya triaged → 0 LLM calls → cost card stale).
   */
  latestSessionAt: z.string().datetime().optional(),
});

/** Cost summary del Brain Layer en la forma que consume la extension (DG-099 A). */
export type CostSummary = z.infer<typeof CostSummarySchema>;

/**
 * Datos de la cost card: el `CostSummary` de la CLI + contexto que solo la
 * extension conoce. `fromEarlierRun` = el triage que acaba de correr no hizo
 * llamadas al LLM, asi que la ultima sesion con costo es de una corrida
 * anterior (posiblemente otro provider/modelo).
 */
export interface CostCardData extends CostSummary {
  readonly fromEarlierRun?: boolean;
}

/**
 * `true` si la ultima sesion con costo es anterior al inicio del triage que
 * acaba de correr — es decir, ese triage no registro ninguna llamada al LLM.
 * Sin `latestSessionAt` (nunca hubo costo) devuelve `false`: la card ya
 * muestra su estado vacio.
 */
export function isCostFromEarlierRun(summary: CostSummary, triageStartedAtMs: number): boolean {
  if (summary.latestSessionAt === undefined) return false;
  const latest = Date.parse(summary.latestSessionAt);
  return Number.isFinite(latest) && latest < triageStartedAtMs;
}

/**
 * Parsea el JSON emitido por `synaptic-sentinel cost-history --json`.
 *
 * Devuelve `null` defensivamente si el shape no coincide: la extension
 * decide no renderear la cost card cuando recibe null, en lugar de
 * romper el render del sidebar entero.
 */
export function parseCostSummary(raw: unknown): CostSummary | null {
  const result = CostSummarySchema.safeParse(raw);
  return result.success ? result.data : null;
}
