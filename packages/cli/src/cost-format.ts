import { isPricedModel } from '@synaptic-sentinel/core';

/**
 * v0.3.24 A5c.1 — presentacion del costo cuando el modelo no tiene precio.
 *
 * `estimateCostUsd` devuelve 0 para un modelo que no esta en la pricing
 * table, y ese 0 queda persistido. Mostrarlo como "$0.0000" lo hacia pasar
 * por gratis. Estas funciones (puras) muestran "n/a" en la fila, excluyen
 * esos modelos del total y agregan un aviso que nombra los que faltan. Un
 * provider local (Ollama, LM Studio, vLLM) SI tiene precio: $0 real.
 */

/** Texto de la celda de costo de una fila: "$0.0123", o "n/a" sin precio. */
export function formatCostCell(costUsd: number, priced: boolean): string {
  return priced ? `$${costUsd.toFixed(4)}` : 'n/a';
}

/** Modelos sin precio entre las etiquetas `<provider>/<model>` dadas (sin repetir, ordenados). */
export function unpricedModels(providerLabels: Iterable<string>): string[] {
  return [...new Set([...providerLabels].filter((label) => !isPricedModel(label)))].sort();
}

/** Total: "$0.0123" si al menos un modelo tiene precio; si ninguno, "cost unknown". */
export function formatCostTotal(totalUsd: number, anyPriced: boolean): string {
  return anyPriced ? `$${totalUsd.toFixed(4)}` : 'cost unknown';
}

/** Aviso que nombra los modelos sin precio; `undefined` si no hay ninguno. */
export function unpricedNote(models: readonly string[]): string | undefined {
  if (models.length === 0) return undefined;
  return (
    `Cost unknown for ${models.join(', ')}: not in the pricing table, ` +
    `so not included in the total.`
  );
}
