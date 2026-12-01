import { z } from 'zod';
import {
  CrossFileContextSchema,
  FileContextSchema,
  SymbolContextSchema,
} from '../coordinator/interaction-graph.js';
import { PriorityScoreSchema } from '../coordinator/priority-score.js';
import { SeveritySchema } from './severity.js';

/** Categorias de hallazgo cubiertas por SYNAPTIC Sentinel (v0.4 §2.5, §4.2). */
export const FINDING_CATEGORIES = [
  'SAST',
  'Secrets',
  'SCA',
  'IaC',
  'VibeCoded',
  'BusinessLogic',
] as const;

/** Schema de validacion para la categoria de un hallazgo. */
export const FindingCategorySchema = z.enum(FINDING_CATEGORIES);

/** Categoria de un hallazgo de seguridad. */
export type FindingCategory = z.infer<typeof FindingCategorySchema>;

/** Estados del ciclo de vida de un hallazgo (v0.4 §4.2). */
export const LIFECYCLE_STATES = ['new', 'known', 'accepted_risk', 'remediated'] as const;

/** Schema de validacion para el estado de ciclo de vida. */
export const LifecycleStateSchema = z.enum(LIFECYCLE_STATES);

/** Estado de ciclo de vida de un hallazgo. */
export type LifecycleState = z.infer<typeof LifecycleStateSchema>;

/** Ubicacion de un hallazgo dentro del codigo del cliente. */
export const FindingLocationSchema = z.object({
  /** Ruta relativa a la raiz del proyecto, normalizada con separador `/`. */
  path: z.string().min(1),
  /** Linea inicial, 1-based. */
  startLine: z.number().int().positive(),
  /** Linea final, 1-based. Si se omite, se asume igual a `startLine`. */
  endLine: z.number().int().positive().optional(),
  /** Columna inicial, 1-based. */
  startColumn: z.number().int().positive().optional(),
  /** Columna final, 1-based. */
  endColumn: z.number().int().positive().optional(),
  /** Fragmento de codigo afectado, si el scanner lo provee. */
  snippet: z.string().optional(),
});

/** Ubicacion de un hallazgo. */
export type FindingLocation = z.infer<typeof FindingLocationSchema>;

/**
 * Paso (step) en el dataflow trace de un hallazgo taint (DG-112 A Step 3).
 *
 * Forma canonica unificada para source, sink y variables intermedias del
 * trace que OpenGrep emite para reglas `mode: taint`. Los paths estan
 * relativizados al rootPath del scan + normalizados con separador `/`
 * (igual que `FindingLocation.path`). El campo `content` es el snippet
 * de codigo en ese punto del flujo.
 */
export const DataflowStepSchema = z.object({
  /** Ruta relativa a la raiz del proyecto, separador `/`. */
  path: z.string().min(1),
  /** Linea (1-based) del step. */
  startLine: z.number().int().positive(),
  /** Snippet del codigo en ese punto del flujo. */
  content: z.string().min(1),
});

/** Paso en un dataflow trace. */
export type DataflowStep = z.infer<typeof DataflowStepSchema>;

/**
 * Dataflow trace canonico de un hallazgo taint (DG-112 A Step 3 — §4 #3
 * del SENTINEL-EVALUATION-REPORT). Source → (intermediate steps) → sink.
 *
 * Se popula solo para findings que vienen de reglas `mode: taint` (SAST
 * taint). Pattern-based, secrets, SCA, IaC, VibeCoded, BusinessLogic: el
 * field queda `undefined`. El Brain Layer (TriageAgent) usa el trace en
 * el user prompt para razonar sobre la verdadera reachability source→sink
 * en lugar de mirar solo el snippet del match.
 */
export const DataflowTraceSchema = z.object({
  source: DataflowStepSchema,
  intermediateSteps: z.array(DataflowStepSchema).default([]),
  sink: DataflowStepSchema,
});

/** Dataflow trace de un hallazgo taint. */
export type DataflowTrace = z.infer<typeof DataflowTraceSchema>;

/**
 * Metadata SCA (Software Composition Analysis) de un hallazgo de Trivy
 * (DG-113 A Step 4 — §4 #4 del SENTINEL-EVALUATION-REPORT). Se popula solo
 * para findings de `category: 'SCA'`; sub-objeto opcional para preservar
 * backward compatibility con Findings legacy en colony.db.
 *
 * Sirve para el grouping de findings por package family (cross-lockfile +
 * intra-package) y el computo del remediation target (MAX semver de los
 * fix versions del grupo). Los 3 campos vienen del Trivy `Vulnerability`:
 * `PkgName`, `InstalledVersion`, `FixedVersion` (parseado a `string[]`).
 */
/**
 * Contexto de dependency-graph de un finding SCA (DG-115 A Step 5 — §4 #15
 * 'prismjs misleading remediation'). Sirve para detectar el caso clasico
 * en que un bump top-level NO resuelve la vulnerabilidad porque existe
 * una copia anidada pineada por un parent transitive (e.g. `prismjs`
 * 1.27.0 vulnerable bajo `refractor@3.6.0` pinned `~1.27.0`, mientras
 * `prismjs` 1.30.0 ya existe top-level).
 *
 * Populado desde `Trivy Result.Packages[]` matcheando vuln↔Package via
 * `PkgIdentifier.UID`. Opcional — Trivy versions older o targets no-npm
 * pueden no exponerlo; en ese caso degrada gracefully (no se emite
 * override directive).
 */
export const DependencyContextSchema = z.object({
  /**
   * Es transitive (`indirect`) o top-level (`direct`)? `root` para el
   * package raiz del proyecto. `unknown` cuando Trivy no lo expone.
   */
  directness: z.enum(['direct', 'indirect', 'root', 'unknown']).default('unknown'),
  /**
   * IDs `name@version` de los packages que pinean esta copia especifica
   * (i.e. la incluyen en su `DependsOn`). Permite construir el caveat
   * que cita al pinner ("pinned by refractor@3.6.0"). Vacio si no hay
   * pinners detectados (e.g. para `direct` deps top-level).
   */
  pinnedBy: z.array(z.string().min(1)).default([]),
  /**
   * `true` si OTRA copia del mismo `packageName` con version >= fix
   * existe en el grafo. Indica el caso clasico "bump top-level no fixea
   * porque la vulnerable esta nested pineada por otra cosa" — el caveat
   * UX se vuelve FUERTE.
   */
  hasSiblingFixedCopy: z.boolean().default(false),
  /**
   * v0.3.24 A1 (SCA evidence): IDs `name@version` de las dependencias
   * DIRECTAS del proyecto que introducen esta copia (recorrido en anchura
   * por el grafo inverso de `DependsOn` hasta un package `direct`). Vacio
   * para una dependencia directa, o si el lockfile no expone el grafo.
   * Ejemplo SAAS: `node-forge@1.3.3` → `['firebase-admin@13.7.0']`.
   */
  introducedBy: z.array(z.string().min(1)).default([]),
});

/** Contexto de dependency-graph de un finding SCA. */
export type DependencyContext = z.infer<typeof DependencyContextSchema>;

/**
 * v0.3.24 A1: un archivo del proyecto que importa un paquete (evidencia de
 * uso SCA). `role`/`trustBoundary` vienen del Interaction Graph.
 */
export const ScaUsageFileSchema = z.object({
  /** Ruta relativa (POSIX) del archivo importador. */
  path: z.string().min(1),
  /** Rol inferido del archivo (`entry`, `library`, `test`, ...). */
  role: z.string().min(1).optional(),
  /** Exposicion del archivo (`public-entry`, `test-fixture`, ...). */
  trustBoundary: z.string().min(1).optional(),
  /**
   * v0.3.24 A2: `true` si el archivo importa el paquete SOLO como tipos
   * (`import type`): no lo carga en runtime. Ausente = import de valor o
   * dato previo a A2.
   */
  typeOnly: z.boolean().optional(),
  /**
   * v0.3.24 A2 (D4): lineas del archivo donde se importa / usa el paquete.
   * Las agrega el comando triage en memoria, justo antes del prompt; NO se
   * persisten con el hallazgo del scan.
   */
  excerpt: z.array(z.object({ line: z.number().int().positive(), text: z.string() })).optional(),
});

/** Archivo importador de un paquete. */
export type ScaUsageFile = z.infer<typeof ScaUsageFileSchema>;

/** v0.3.24 A1: importadores de una dependencia directa que introduce el paquete. */
export const ScaIntroducerUsageSchema = z.object({
  /** Nombre del paquete introductor (sin version), e.g. `firebase-admin`. */
  packageName: z.string().min(1),
  /** Total de archivos del proyecto que lo importan. */
  importerCount: z.number().int().nonnegative(),
  /** v0.3.24 A2: de esos, cuantos lo cargan en runtime (no solo tipos). */
  runtimeImporterCount: z.number().int().nonnegative().optional(),
  /** Muestra acotada de esos archivos (runtime y mas expuestos primero). */
  importers: z.array(ScaUsageFileSchema).default([]),
});

/** Uso de un paquete introductor. */
export type ScaIntroducerUsage = z.infer<typeof ScaIntroducerUsageSchema>;

/**
 * v0.3.24 A1 (SCA evidence): evidencia determinista de uso del paquete
 * vulnerable en el codigo del proyecto, calculada desde los bare imports
 * del Interaction Graph y acotada al lockfile del hallazgo (en un monorepo
 * con varios lockfiles, cada archivo pertenece al lockfile mas cercano).
 *
 * `undefined` = no analizado (ecosistema no soportado o graph no
 * disponible) — distinto de `importerCount: 0` (analizado: nadie lo importa).
 */
export const ScaUsageSchema = z.object({
  /** Total de archivos que importan el paquete vulnerable directamente. */
  importerCount: z.number().int().nonnegative(),
  /**
   * v0.3.24 A2: de esos, cuantos lo cargan en runtime (excluye `import
   * type`). Ausente en datos previos a A2 (desconocido).
   */
  runtimeImporterCount: z.number().int().nonnegative().optional(),
  /** Muestra acotada de esos archivos (runtime y mas expuestos primero). */
  importers: z.array(ScaUsageFileSchema).default([]),
  /** Uso de cada dependencia directa que introduce el paquete (si es transitivo). */
  viaIntroducers: z.array(ScaIntroducerUsageSchema).default([]),
});

/** Evidencia de uso de un paquete vulnerable. */
export type ScaUsage = z.infer<typeof ScaUsageSchema>;

/**
 * v0.3.24 A2b: resultado de buscar en el codigo del proyecto los
 * identificadores de una condicion que el advisory exige (una opcion, un
 * metodo, un keyword de schema). Cero ocurrencias = la condicion no se
 * cumple en ningun archivo buscado.
 */
export const ScaProbeResultSchema = z.object({
  /** Condicion del advisory, en palabras del modelo que planifico la busqueda. */
  condition: z.string().min(1),
  /** Identificadores buscados (palabra completa, sin distinguir mayusculas). */
  terms: z.array(z.string().min(1)).min(1),
  /** Lineas con al menos una ocurrencia, en todos los archivos buscados. */
  matchCount: z.number().int().nonnegative(),
  /** Archivos con al menos una ocurrencia. */
  fileCount: z.number().int().nonnegative(),
  /** Primeras ocurrencias, para que el modelo las juzgue. */
  samples: z
    .array(
      z.object({
        path: z.string().min(1),
        line: z.number().int().positive(),
        text: z.string(),
      }),
    )
    .default([]),
});

/** Resultado de una condicion buscada. */
export type ScaProbeResult = z.infer<typeof ScaProbeResultSchema>;

/**
 * v0.3.24 A2b: busqueda de condiciones del advisory en los archivos fuente
 * (no tests) del alcance del lockfile. La agrega el comando triage en
 * memoria, justo antes del prompt; NO se persiste con el hallazgo.
 */
export const ScaProbeSearchSchema = z.object({
  /** Archivos fuente buscados. */
  filesSearched: z.number().int().nonnegative(),
  /**
   * `false` si algun archivo fuente no se pudo leer o excedia el tope de
   * tamano: entonces "cero ocurrencias" no prueba ausencia.
   */
  complete: z.boolean(),
  probes: z.array(ScaProbeResultSchema).default([]),
});

/** Busqueda de condiciones de un advisory. */
export type ScaProbeSearch = z.infer<typeof ScaProbeSearchSchema>;

export const ScaMetadataSchema = z.object({
  /** Nombre del paquete (e.g. `protobufjs`, `@protobufjs/utf8`). */
  packageName: z.string().min(1),
  /** Version instalada (e.g. `7.5.4`). */
  installedVersion: z.string().min(1),
  /**
   * Fix versions parseadas desde Trivy `FixedVersion` (que puede ser
   * comma-separated, e.g. `"7.5.6, 8.0.2"`). Lista vacia si no hay fix
   * conocido.
   */
  fixVersions: z.array(z.string().min(1)).default([]),
  /**
   * Package manager autoritativo del target — `npm`, `yarn`, `pnpm`,
   * etc. (DG-115 A). Viene del field `Type` del `Result` de Trivy.
   * Determina el formato del override directive (npm `overrides`, yarn
   * `resolutions`, pnpm `pnpm.overrides`). Opcional — si Trivy no lo
   * emite, el directive no se construye.
   */
  packageManager: z.string().optional(),
  /** Contexto de dependency-graph (DG-115 A). */
  dependencyContext: DependencyContextSchema.optional(),
  /**
   * v0.3.24 A1: descripcion del advisory (Trivy `Description`), recortada.
   * Suele nombrar la funcion, opcion o condicion vulnerable — la pieza que
   * permite contrastar el advisory con el uso real del paquete.
   */
  advisoryDescription: z.string().min(1).optional(),
  /** v0.3.24 A1: evidencia de uso del paquete en el codigo del proyecto. */
  usage: ScaUsageSchema.optional(),
  /** v0.3.24 A2b: busqueda de condiciones del advisory (solo en memoria, triage). */
  probeSearch: ScaProbeSearchSchema.optional(),
});

/** Metadata SCA. */
export type ScaMetadata = z.infer<typeof ScaMetadataSchema>;

/**
 * Hallazgo de seguridad producido por un Scout (capa determinista, sin LLM).
 *
 * Los campos de enriquecimiento del Brain Layer (explicacion contextualizada,
 * cadena de explotabilidad, remediacion) se agregan aguas abajo del pipeline;
 * no forman parte del hallazgo crudo de un Scout.
 */
export const FindingSchema = z.object({
  /** Identificador unico del hallazgo (UUID). */
  id: z.string().uuid(),
  /** Scan al que pertenece el hallazgo. */
  scanId: z.string().min(1),
  /** Scout que lo produjo (ej. `opengrep`, `gitleaks`). */
  scoutId: z.string().min(1),
  /** Severidad del hallazgo. */
  severity: SeveritySchema,
  /** Categoria del hallazgo. */
  category: FindingCategorySchema,
  /** Identificador de la regla del scanner que disparo el hallazgo. */
  ruleId: z.string().min(1),
  /** Titulo corto y legible. */
  title: z.string().min(1),
  /** Descripcion del hallazgo. */
  message: z.string().min(1),
  /** Ubicacion en el codigo. */
  location: FindingLocationSchema,
  /**
   * Referencias a controles y estandares (ej. `CWE-89`, `OWASP-A03`).
   * El mapeo completo a frameworks de cumplimiento lo amplia el Compliance Mapper.
   */
  complianceRefs: z.array(z.string().min(1)).default([]),
  /**
   * Huella estable del hallazgo, independiente del `scanId` — habilita la
   * deduplicacion entre scans y alimenta `learning_records.pattern_signature`.
   */
  fingerprint: z.string().min(1),
  /** Estado de ciclo de vida. Un hallazgo recien producido es `new`. */
  lifecycleState: LifecycleStateSchema.default('new'),
  /** Marca temporal de creacion (ISO-8601). */
  createdAt: z.string().datetime(),
  /**
   * Dataflow trace de un hallazgo taint (DG-112 A Step 3 — §4 #3 del
   * reporte). Solo poblado para findings de reglas `mode: taint`; queda
   * `undefined` para pattern-based, secrets, SCA, IaC, etc. Aditivo +
   * backward-compatible: Findings ya persistidos en colony.db sin este
   * field siguen validando contra el schema (queda undefined).
   */
  dataflowTrace: DataflowTraceSchema.optional(),
  /**
   * Metadata SCA — solo poblada para findings de `category: 'SCA'`
   * (Trivy). Aditiva + backward-compatible (DG-113 A Step 4 — §4 #4 del
   * reporte). Sirve para grouping por package family + computo de
   * remediation target.
   */
  sca: ScaMetadataSchema.optional(),
  /**
   * Priority/risk score (DG-118 A Cycle 109) — SEPARADO del `confidence`
   * del triage verdict. Computado deterministicamente desde (severity,
   * triage classification) por `computePriorityScore`. Solo poblado en el
   * tomo emitido por el reporter (tras join con TriageVerdict); en
   * findings persistidos crudos en colony.db queda `undefined`. UI lo
   * renderiza como badge prominente al lado del severity, demoteando el
   * confidence% a placement secundario para evitar la confusion
   * empirica "TP% se lee como prioridad" reportada en el user-handoff.
   */
  priorityScore: PriorityScoreSchema.optional(),
  /**
   * File context del Interaction Graph (DG-123 A Cycle 111 — R18 v1 del
   * research doc Section 12 "Architectural North Star").
   *
   * Poblado por el Coordinator en Stage 1.5b (post-exclude-list, pre-stage-2)
   * cuando el archivo del finding es de un lenguaje soportado (TS/TSX/JS/
   * Python en v1). Solo aditivo + backward-compatible: findings persistidos
   * pre-DG-123 A quedan sin este campo (undefined). Findings en archivos de
   * lenguajes no soportados también quedan sin el campo.
   *
   * Sirve para que Triage/Context Agents evalúen el finding como nodo en un
   * grafo de interacciones (rol del archivo, quién lo importa, qué importa)
   * en lugar de un snippet aislado.
   */
  fileContext: FileContextSchema.optional(),
  /**
   * Symbol context del Interaction Graph (DG-123 A Cycle 111).
   *
   * Símbolos top-level (functions/classes/consts) declarados en el archivo del
   * finding, y cuáles están exportados. Mismos criterios de población que
   * `fileContext`.
   */
  symbolContext: SymbolContextSchema.optional(),
  /**
   * DG-127 A (Cycle 113 FASE II — R18 v2 symbol-level cross-file resolution).
   *
   * Signatures cross-file resueltas per-finding: para cada identifier del
   * snippet que match un import, adjunta la signature del symbol en el
   * archivo target. Precomputado en Coordinator Stage 1.5b desde
   * `location.snippet` + `fileContext.importedSymbols` + graph nodes.
   *
   * Habilita al LLM razonar cross-module: en el caso original SQL injection
   * cross-module (SYNAPTIC_SAAS `agent.ts` → `agentLoop.execute()`), el LLM
   * ahora ve la signature de `execute()` desde `agent-loop.ts` sin pedir
   * "internals". Cap defensivo: MAX_CROSS_FILE_SIGNATURES_PER_FINDING = 3.
   *
   * Aditivo backward-compat — findings de pre-DG-127 A en colony.db siguen
   * valid con `crossFileContext` undefined.
   */
  crossFileContext: CrossFileContextSchema.optional(),
});

/** Hallazgo de seguridad. */
export type Finding = z.infer<typeof FindingSchema>;
