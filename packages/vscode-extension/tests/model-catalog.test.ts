import { describe, it, expect } from 'vitest';
import {
  credentialTestOutcome,
  extractChatModelIds,
  listProviderModels,
  supportsModelListing,
} from '../src/model-catalog.js';

/** Fetch falso que registra la request y responde `body` con `status`. */
function fakeFetch(
  status: number,
  body: unknown,
): { fetchImpl: typeof fetch; calls: { url: string; headers: Record<string, string> }[] } {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = ((url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe('supportsModelListing', () => {
  it('soporta los providers con endpoint de listado', () => {
    for (const p of ['anthropic', 'openai', 'deepseek', 'gemini', 'perplexity'] as const) {
      expect(supportsModelListing(p)).toBe(true);
    }
  });

  it('bedrock / azure / ollama no se listan aqui (manual / caller)', () => {
    expect(supportsModelListing('bedrock')).toBe(false);
    expect(supportsModelListing('azure')).toBe(false);
    expect(supportsModelListing('ollama')).toBe(false);
  });
});

describe('extractChatModelIds', () => {
  it('OpenAI: filtra embeddings / audio / imagen / moderacion y ordena', () => {
    const ids = extractChatModelIds('openai', {
      data: [
        { id: 'gpt-5-mini' },
        { id: 'text-embedding-3-large' },
        { id: 'whisper-1' },
        { id: 'dall-e-3' },
        { id: 'omni-moderation-latest' },
        { id: 'gpt-5' },
        { id: 'tts-1' },
      ],
    });
    expect(ids).toEqual(['gpt-5', 'gpt-5-mini']);
  });

  it('Together: array plano, solo type=chat', () => {
    const ids = extractChatModelIds('together', [
      { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', type: 'chat' },
      { id: 'BAAI/bge-large-en-v1.5', type: 'embedding' },
      { id: 'black-forest-labs/FLUX.1-schnell', type: 'image' },
    ]);
    expect(ids).toEqual(['meta-llama/Llama-3.3-70B-Instruct-Turbo']);
  });

  it('Groq: descarta modelos con active=false', () => {
    const ids = extractChatModelIds('groq', {
      data: [
        { id: 'llama-3.3-70b-versatile', active: true },
        { id: 'old-model', active: false },
      ],
    });
    expect(ids).toEqual(['llama-3.3-70b-versatile']);
  });

  it('Anthropic: respeta el orden del API (mas nuevos primero)', () => {
    const ids = extractChatModelIds('anthropic', {
      data: [{ id: 'claude-z-newest' }, { id: 'claude-a-older' }],
      has_more: false,
    });
    expect(ids).toEqual(['claude-z-newest', 'claude-a-older']);
  });

  it('Gemini nativo: solo generateContent y sin prefijo models/', () => {
    const ids = extractChatModelIds('gemini', {
      models: [
        { name: 'models/gemini-x-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      ],
    });
    expect(ids).toEqual(['gemini-x-flash']);
  });

  it('respuesta con forma inesperada → lista vacia (no lanza)', () => {
    expect(extractChatModelIds('openai', null)).toEqual([]);
    expect(extractChatModelIds('openai', { foo: 1 })).toEqual([]);
    expect(extractChatModelIds('openai', { data: [1, null, { id: 3 }] })).toEqual([]);
  });
});

describe('listProviderModels', () => {
  it('DeepSeek: GET {baseUrl}/models con Bearer', async () => {
    const { fetchImpl, calls } = fakeFetch(200, { data: [{ id: 'deepseek-chat' }] });
    const result = await listProviderModels('deepseek', 'sk-test', { fetchImpl });
    expect(result).toEqual({ ok: true, models: ['deepseek-chat'] });
    expect(calls[0]?.url).toBe('https://api.deepseek.com/v1/models');
    expect(calls[0]?.headers['Authorization']).toBe('Bearer sk-test');
  });

  it('OpenAI sin baseUrl en la tabla usa el endpoint oficial', async () => {
    const { fetchImpl, calls } = fakeFetch(200, { data: [{ id: 'gpt-5' }] });
    await listProviderModels('openai', 'sk-test', { fetchImpl });
    expect(calls[0]?.url).toBe('https://api.openai.com/v1/models');
  });

  it('Anthropic: x-api-key + anthropic-version', async () => {
    const { fetchImpl, calls } = fakeFetch(200, { data: [{ id: 'claude-x' }] });
    await listProviderModels('anthropic', 'sk-ant', { fetchImpl });
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(calls[0]?.headers['x-api-key']).toBe('sk-ant');
    expect(calls[0]?.headers['anthropic-version']).toBe('2023-06-01');
    expect(calls[0]?.headers['Authorization']).toBeUndefined();
  });

  it('Perplexity: /v1/models aunque su baseUrl de chat no lleve /v1', async () => {
    const { fetchImpl, calls } = fakeFetch(200, { data: [{ id: 'sonar-pro' }] });
    await listProviderModels('perplexity', 'pplx', { fetchImpl });
    expect(calls[0]?.url).toBe('https://api.perplexity.ai/v1/models');
  });

  it('Gemini: endpoint nativo con x-goog-api-key', async () => {
    const { fetchImpl, calls } = fakeFetch(200, {
      models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }],
    });
    const result = await listProviderModels('gemini', 'AIza', { fetchImpl });
    expect(result).toEqual({ ok: true, models: ['gemini-x'] });
    expect(calls[0]?.url).toContain('generativelanguage.googleapis.com/v1beta/models');
    expect(calls[0]?.headers['x-goog-api-key']).toBe('AIza');
  });

  it('401 → error accionable que NO incluye la API key', async () => {
    const { fetchImpl } = fakeFetch(401, { error: 'bad key' });
    const result = await listProviderModels('groq', 'sk-secret-123', { fetchImpl });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/401.*rejected/);
      expect(result.error).not.toContain('sk-secret-123');
    }
  });

  it('error de red → { ok: false } sin lanzar', async () => {
    const fetchImpl = (() => Promise.reject(new Error('ENOTFOUND'))) as unknown as typeof fetch;
    const result = await listProviderModels('mistral', 'k', { fetchImpl });
    expect(result).toEqual({ ok: false, error: 'network error: ENOTFOUND' });
  });

  it('respuesta sin modelos de chat → error', async () => {
    const { fetchImpl } = fakeFetch(200, { data: [{ id: 'text-embedding-3-small' }] });
    const result = await listProviderModels('openai', 'k', { fetchImpl });
    expect(result).toEqual({
      ok: false,
      error: 'the provider returned no chat models',
      keyAccepted: true,
    });
  });

  it('bedrock → manual, sin request', async () => {
    const { fetchImpl, calls } = fakeFetch(200, {});
    const result = await listProviderModels('bedrock', 'k', { fetchImpl });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('credentialTestOutcome (boton Test)', () => {
  it('listado OK → tested, con la cantidad de modelos', () => {
    const outcome = credentialTestOutcome('deepseek', { ok: true, models: ['a', 'b'] });
    expect(outcome.testStatus).toBe('ok');
    expect(outcome.testMessage).toContain('2 chat models');
  });

  it('401 → error con el motivo', () => {
    const outcome = credentialTestOutcome('openai', {
      ok: false,
      error: 'HTTP 401: the API key was rejected',
    });
    expect(outcome.testStatus).toBe('error');
    expect(outcome.testMessage).toContain('401');
  });

  it('200 sin modelos de chat → la key es valida (ok)', () => {
    const outcome = credentialTestOutcome('openai', {
      ok: false,
      error: 'the provider returned no chat models',
      keyAccepted: true,
    });
    expect(outcome.testStatus).toBe('ok');
  });

  it('bedrock / azure → pending (no se marca "tested" sin validar)', () => {
    for (const provider of ['bedrock', 'azure'] as const) {
      const outcome = credentialTestOutcome(provider, { ok: false, error: 'n/a' });
      expect(outcome.testStatus).toBe('pending');
      expect(outcome.testMessage).toContain('not available');
    }
  });
});
