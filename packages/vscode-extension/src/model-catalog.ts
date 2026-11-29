import type { ProviderName } from '@synaptic-sentinel/core';
import { OPENAI_COMPAT_DEFAULT_BASE_URLS } from '@synaptic-sentinel/agents';

/**
 * Catalogo de modelos por provider para el panel "Configure Brain Layer
 * Providers": consulta el endpoint de listado de cada provider con la API
 * key del usuario y devuelve los ids de modelos de chat, para que el panel
 * los ofrezca en un combo en lugar de obligar a escribirlos a mano.
 *
 * Corre SOLO en el extension host: la API key nunca cruza al webview
 * (invariante DG-074 B) — el webview recibe unicamente los nombres.
 *
 * Endpoints (verificados contra la doc de cada provider, 2026-11):
 *   - OpenAI-compatible (openai, groq, deepseek, mistral, together,
 *     fireworks, xai): `GET {baseUrl}/models` con `Authorization: Bearer`.
 *   - perplexity: `GET https://api.perplexity.ai/v1/models` (su baseUrl de
 *     chat no lleva `/v1`, el de modelos si).
 *   - anthropic: `GET https://api.anthropic.com/v1/models?limit=1000` con
 *     `x-api-key` + `anthropic-version` (orden: mas nuevos primero).
 *   - gemini: endpoint NATIVO `GET .../v1beta/models` con `x-goog-api-key`,
 *     filtrado por `supportedGenerationMethods` ∋ `generateContent`. El
 *     `/openai/models` de la capa compat no esta documentado oficialmente
 *     y hay reportes de 401.
 *   - bedrock / azure: sin listado (firma AWS / deployments por instancia)
 *     → entrada manual.
 *   - ollama: lo resuelve el caller con `listOllamaModelsWithInfo`.
 */

/** Resultado de listar los modelos de un provider. */
export type ModelListResult =
  | { readonly ok: true; readonly models: readonly string[] }
  | {
      readonly ok: false;
      readonly error: string;
      /**
       * `true` cuando el provider respondio 200 (la key es valida) pero no
       * hubo modelos de chat utilizables. El boton Test lo reporta como OK.
       */
      readonly keyAccepted?: true;
    };

/** Opciones de {@link listProviderModels}. */
export interface ListProviderModelsOptions {
  /** Implementacion de `fetch` (override para tests). */
  readonly fetchImpl?: typeof fetch;
  /** Timeout de la request en ms. Default 10 s. */
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=1000';
const ANTHROPIC_VERSION = '2023-06-01';
const PERPLEXITY_MODELS_URL = 'https://api.perplexity.ai/v1/models';
const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';

/** Providers cuyo listado no se soporta (entrada manual). */
const MANUAL_ONLY: ReadonlySet<ProviderName> = new Set<ProviderName>(['bedrock', 'azure']);

/**
 * Ids que NO son modelos de chat (embeddings, audio, imagen, moderacion,
 * rerank...). Heuristica por nombre para providers que no exponen el tipo;
 * el combo es una ayuda — el campo de texto sigue aceptando cualquier id.
 */
const NON_CHAT_ID =
  /(embed|whisper|tts|transcri|dall-e|image|imagen|moderation|rerank|realtime|audio|speech|guard|davinci|babbage|sora|veo)/i;

/** Indica si el panel puede listar modelos para este provider. */
export function supportsModelListing(provider: ProviderName): boolean {
  return provider !== 'ollama' && !MANUAL_ONLY.has(provider);
}

/** Construye la request de listado para un provider soportado. */
function buildRequest(
  provider: ProviderName,
  apiKey: string,
): { url: string; headers: Record<string, string> } {
  switch (provider) {
    case 'anthropic':
      return {
        url: ANTHROPIC_MODELS_URL,
        headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION },
      };
    case 'gemini':
      return { url: GEMINI_MODELS_URL, headers: { 'x-goog-api-key': apiKey } };
    case 'perplexity':
      return { url: PERPLEXITY_MODELS_URL, headers: { Authorization: `Bearer ${apiKey}` } };
    default: {
      const base = OPENAI_COMPAT_DEFAULT_BASE_URLS[provider] ?? OPENAI_DEFAULT_BASE_URL;
      return {
        url: `${base.replace(/\/+$/, '')}/models`,
        headers: { Authorization: `Bearer ${apiKey}` },
      };
    }
  }
}

/** Lee un campo string de un objeto desconocido. */
function str(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Extrae los ids de modelos de chat de la respuesta de un provider.
 * Pura (testeable sin red). Acepta `{ data: [...] }` (OpenAI / Anthropic),
 * un array plano (Together) o `{ models: [...] }` (Gemini nativo).
 */
export function extractChatModelIds(provider: ProviderName, body: unknown): string[] {
  const entries: unknown[] = Array.isArray(body)
    ? body
    : typeof body === 'object' && body !== null
      ? (() => {
          const b = body as Record<string, unknown>;
          if (Array.isArray(b['data'])) return b['data'] as unknown[];
          if (Array.isArray(b['models'])) return b['models'] as unknown[];
          return [];
        })()
      : [];

  const ids: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    if (provider === 'gemini') {
      const methods = e['supportedGenerationMethods'];
      if (!Array.isArray(methods) || !methods.includes('generateContent')) continue;
      const name = str(e, 'name');
      if (name === undefined) continue;
      const id = name.replace(/^models\//, '');
      if (NON_CHAT_ID.test(id)) continue;
      ids.push(id);
      continue;
    }
    const id = str(e, 'id');
    if (id === undefined) continue;
    // Together expone `type` ("chat", "embedding", "image"...).
    const type = str(e, 'type');
    if (type !== undefined && provider === 'together' && type !== 'chat') continue;
    // Groq marca modelos retirados con `active: false`.
    if (e['active'] === false) continue;
    if (provider !== 'anthropic' && NON_CHAT_ID.test(id)) continue;
    ids.push(id);
  }

  const unique = Array.from(new Set(ids));
  // Anthropic ya viene ordenado de mas nuevo a mas viejo: se respeta.
  return provider === 'anthropic' ? unique : unique.sort((a, b) => a.localeCompare(b));
}

/** Resultado del boton "Test" de una credencial (lo que pinta el panel). */
export interface CredentialTestOutcome {
  /** `pending` = no se pudo validar por red (la key sigue "configured"). */
  readonly testStatus: 'ok' | 'error' | 'pending';
  readonly testMessage: string;
}

/**
 * Traduce el listado de modelos a un resultado de Test (paso 2 del model
 * picker): listar modelos es un request autenticado y gratuito, asi que es
 * una validacion real de la key. Pura, testeable sin red.
 *
 * Providers sin listado (bedrock / azure) quedan `pending` con un mensaje
 * honesto — NO se marcan "tested" solo porque la key este guardada.
 */
export function credentialTestOutcome(
  provider: ProviderName,
  result: ModelListResult,
): CredentialTestOutcome {
  if (!supportsModelListing(provider)) {
    return {
      testStatus: 'pending',
      testMessage:
        `Key is saved. Network validation is not available for ${provider} ` +
        `(it needs your region / deployment URL) — it is checked on the first triage run.`,
    };
  }
  if (result.ok) {
    return {
      testStatus: 'ok',
      testMessage: `Key accepted by ${provider} — ${result.models.length} chat models available.`,
    };
  }
  if (result.keyAccepted === true) {
    return {
      testStatus: 'ok',
      testMessage: `Key accepted by ${provider}, but it returned no chat models.`,
    };
  }
  return { testStatus: 'error', testMessage: `Test failed: ${result.error}.` };
}

/** Mensaje corto y accionable para un status HTTP de error. */
function describeHttpError(status: number): string {
  if (status === 401 || status === 403) return `HTTP ${status}: the API key was rejected`;
  // xAI responde 400 (no 401) ante una key invalida — verificado 2026-11.
  if (status === 400) return 'HTTP 400: request rejected — check the API key';
  if (status === 404) return 'HTTP 404: this provider does not expose a model list';
  if (status === 429) return 'HTTP 429: rate limited, try again in a moment';
  return `HTTP ${status}`;
}

/**
 * Lista los modelos de chat de un provider con la API key dada. Nunca lanza:
 * cualquier falla (red, timeout, HTTP, JSON) vuelve como `{ ok: false }`
 * con un mensaje para la UI. Los mensajes NUNCA incluyen la API key.
 */
export async function listProviderModels(
  provider: ProviderName,
  apiKey: string,
  options: ListProviderModelsOptions = {},
): Promise<ModelListResult> {
  if (!supportsModelListing(provider)) {
    return { ok: false, error: `model listing is not available for ${provider}` };
  }
  const { url, headers } = buildRequest(provider, apiKey);
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...headers },
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, error: describeHttpError(response.status) };
    const models = extractChatModelIds(provider, (await response.json()) as unknown);
    if (models.length === 0) {
      return { ok: false, error: 'the provider returned no chat models', keyAccepted: true };
    }
    return { ok: true, models };
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, error: 'request timed out' };
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `network error: ${message}` };
  } finally {
    clearTimeout(timeoutId);
  }
}
