import type { Finding, ScaUsageFile } from '../types/finding.js';
import { packageNameFromId } from './sca-usage.js';

/**
 * v0.3.24 A4 — presentacion de un SCA inconcluso (D1: estado solo de display).
 *
 * Un hallazgo SCA `inconclusive` NO es "el agente no pudo decidir" en el
 * mismo sentido que un SAST: la version instalada SI esta en el rango
 * afectado del advisory; lo que no se establecio es si el codigo vulnerable
 * se ejecuta en este proyecto. La UI lo muestra con esta etiqueta, una linea
 * de evidencia determinista (sin LLM) y SIN la confianza del modelo — un
 * 0.95 sobre "no se puede decidir" se leia como certeza. La clasificacion y
 * la confianza persistidas no cambian (JSON/SARIF las siguen exponiendo).
 */
export const SCA_UNESTABLISHED_LABEL = 'Affected · reachability not established';

/** `true` si el hallazgo se presenta como SCA afectado sin alcanzabilidad establecida. */
export function isScaReachabilityUnestablished(
  category: string,
  classification: string | undefined,
): boolean {
  return category === 'SCA' && classification === 'inconclusive';
}

/**
 * v0.3.24 A5a: fingerprints de los hallazgos SCA, para la opcion
 * `scaFingerprints` de `ColonyDb.getVerdictDiffAgainstPrevious`.
 */
export function scaFingerprintSet(
  findings: readonly Pick<Finding, 'category' | 'fingerprint'>[],
): Set<string> {
  return new Set(findings.filter((f) => f.category === 'SCA').map((f) => f.fingerprint));
}

/** Forma comun del uso directo y del uso de un introductor. */
interface UsageCounts {
  readonly importerCount: number;
  readonly runtimeImporterCount?: number | undefined;
  readonly importers: readonly ScaUsageFile[];
}

/** `true` si el archivo carga el paquete en runtime fuera de tests. */
function isProductionLoader(file: ScaUsageFile): boolean {
  return file.typeOnly !== true && file.trustBoundary !== 'test-fixture';
}

/**
 * Archivos que cargan el paquete en runtime fuera de tests. Si la muestra
 * lista todos los importadores, se descuentan los `import type` y los
 * `test-fixture`; si esta recortada, cuenta el total de runtime (sin datos
 * de runtime, previos a A2: cualquier import). Conservador: ante la duda
 * cuenta de mas, nunca de menos.
 */
export function scaProductionLoaderCount(usage: UsageCounts): number {
  if (usage.importers.length === usage.importerCount) {
    return usage.importers.filter(isProductionLoader).length;
  }
  return usage.runtimeImporterCount ?? usage.importerCount;
}

/** Primer archivo de la muestra que carga el paquete en runtime fuera de tests. */
function exampleLoader(usage: UsageCounts): string | undefined {
  return usage.importers.find(isProductionLoader)?.path;
}

/** "loaded at runtime by N file(s) (e.g. path)". */
function describeLoad(usage: UsageCounts): string | undefined {
  const count = scaProductionLoaderCount(usage);
  if (count === 0) return undefined;
  const example = exampleLoader(usage);
  return (
    `loaded at runtime by ${String(count)} file(s)` +
    (example !== undefined ? ` (e.g. ${example})` : '')
  );
}

/**
 * Linea de evidencia de un hallazgo SCA: que dice la evidencia de uso
 * (persistida con el hallazgo desde v0.3.24 A1/A2) sobre como este proyecto
 * carga el paquete. Determinista, en ingles (texto de producto). Describe
 * hechos, no un veredicto: la etiqueta ya dice que la alcanzabilidad no se
 * establecio.
 */
export function scaReachabilityEvidence(finding: Pick<Finding, 'sca'>): string {
  const sca = finding.sca;
  const usage = sca?.usage;
  if (sca === undefined || usage === undefined) {
    return 'How this project uses the package was not analyzed.';
  }
  const directLoad = describeLoad(usage);
  if (sca.dependencyContext?.directness === 'direct') {
    if (directLoad !== undefined) return `Direct dependency, ${directLoad}.`;
    if (usage.importerCount > 0) {
      return (
        `Direct dependency, imported only as types or by tests ` +
        `(${String(usage.importerCount)} file(s)).`
      );
    }
    return (
      `Direct dependency, but no source file in this lockfile's scope imports it ` +
      `(it may still be loaded by configuration, scripts or tooling).`
    );
  }
  const introducers = sca.dependencyContext?.introducedBy ?? [];
  const parts: string[] = [];
  if (introducers.length === 0) {
    parts.push('Transitive dependency; the direct dependency that introduces it is unknown');
  } else {
    const described = introducers.map((id) => {
      const via = usage.viaIntroducers.find((v) => v.packageName === packageNameFromId(id));
      if (via === undefined) return id;
      const load = describeLoad(via);
      return load !== undefined ? `${id}, ${load}` : `${id}, not loaded at runtime outside tests`;
    });
    parts.push(`Transitive dependency, introduced by ${described.join('; ')}`);
  }
  if (directLoad !== undefined) parts.push(`also imported directly, ${directLoad}`);
  return `${parts.join('; ')}.`;
}
