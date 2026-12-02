import { describe, it, expect } from 'vitest';
import {
  formatCostCell,
  formatCostTotal,
  unpricedModels,
  unpricedNote,
} from '../src/cost-format.js';

describe('cost-format (v0.3.24 A5c.1)', () => {
  it('la celda muestra el costo con precio y "n/a" sin precio', () => {
    expect(formatCostCell(0.01234, true)).toBe('$0.0123');
    expect(formatCostCell(0, true)).toBe('$0.0000');
    expect(formatCostCell(0, false)).toBe('n/a');
  });

  it('unpricedModels deja solo los modelos fuera de la tabla, sin repetir', () => {
    expect(
      unpricedModels([
        'openai/gpt-does-not-exist',
        'openai/gpt-5',
        'ollama/gemma4:latest',
        'openai/gpt-does-not-exist',
        'anthropic/claude-future-100',
      ]),
    ).toEqual(['anthropic/claude-future-100', 'openai/gpt-does-not-exist']);
  });

  it('el total es "cost unknown" solo si ningun modelo tiene precio', () => {
    expect(formatCostTotal(0.5, true)).toBe('$0.5000');
    expect(formatCostTotal(0, false)).toBe('cost unknown');
  });

  it('el aviso nombra los modelos sin precio, o no aparece', () => {
    expect(unpricedNote([])).toBeUndefined();
    expect(unpricedNote(['openai/gpt-does-not-exist'])).toBe(
      'Cost unknown for openai/gpt-does-not-exist: not in the pricing table, so not included in the total.',
    );
  });
});
