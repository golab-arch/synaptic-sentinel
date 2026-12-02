import { describe, it, expect } from 'vitest';
import type { CostHistoryRow } from '@synaptic-sentinel/core';
import { computeCostHistoryTotals, repriceCostHistoryRows } from '../src/commands/cost-history.js';

function row(
  providerLabel: string,
  billableInputTokens: number,
  outputTokens: number,
  estimatedCostUsd = 0,
): CostHistoryRow {
  return {
    providerLabel,
    agentId: 'triage',
    calls: 3,
    inputTokens: billableInputTokens + 500,
    outputTokens,
    estimatedCostUsd,
    billableInputTokens,
    avgLatencyMs: 1000,
  };
}

describe('repriceCostHistoryRows (v0.3.25 #2)', () => {
  it('re-calcula con la tabla vigente aunque el costo guardado sea 0', () => {
    // Guardado con 0 cuando gpt-6.1-sol no tenia precio; hoy $2 / $10 por 1M.
    // (154110 * 2 + 11806 * 10) / 1e6 = 0.42628
    const [repriced] = repriceCostHistoryRows([row('openai/gpt-6.1-sol', 154110, 11806, 0)]);
    expect(repriced?.estimatedCostUsd).toBeCloseTo(0.42628, 6);
  });

  it('usa solo los input tokens cobrables (las llamadas fallidas no cuentan)', () => {
    // inputTokens = 1500 (incluye 500 de una llamada sin output), cobrables 1000.
    const [repriced] = repriceCostHistoryRows([row('openai/gpt-6.1-sol', 1000, 0)]);
    expect(repriced?.estimatedCostUsd).toBeCloseTo((1000 * 2) / 1e6, 9);
  });

  it('un modelo sin precio queda en 0 y uno local en 0', () => {
    const rows = repriceCostHistoryRows([
      row('openai/gpt-does-not-exist', 5000, 500, 0),
      row('ollama/gemma4:latest', 5000, 500, 0),
    ]);
    expect(rows.map((r) => r.estimatedCostUsd)).toEqual([0, 0]);
  });

  it('reemplaza un costo guardado con un precio viejo', () => {
    // claude-opus-4-7 se guardaba a $15 / $75; hoy $5 / $25.
    const stale = (1_000_000 * 15 + 100_000 * 75) / 1e6;
    const [repriced] = repriceCostHistoryRows([
      row('anthropic/claude-opus-4-7', 1_000_000, 100_000, stale),
    ]);
    expect(repriced?.estimatedCostUsd).toBeCloseTo(7.5, 6);
  });

  it('los totales suman el costo re-calculado y no tocan los demas campos', () => {
    const rows = repriceCostHistoryRows([
      row('openai/gpt-6.1-sol', 1_000_000, 0),
      row('anthropic/claude-sonnet-5-5', 0, 100_000),
    ]);
    expect(rows[0]?.calls).toBe(3);
    expect(computeCostHistoryTotals(rows).estimatedCostUsd).toBeCloseTo(2 + 1, 6);
  });
});
