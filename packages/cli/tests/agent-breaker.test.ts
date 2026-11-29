import { describe, it, expect } from 'vitest';
import {
  AgentCircuitBreaker,
  classifyFatalProviderError,
  describeTriageStop,
  normalizeErrorMessage,
} from '../src/commands/agent-breaker.js';

describe('classifyFatalProviderError', () => {
  it('reconoce credito / cuota agotados (Anthropic y OpenAI)', () => {
    expect(
      classifyFatalProviderError(
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}',
      ),
    ).toBe('billing');
    expect(
      classifyFatalProviderError('429 You exceeded your current quota, please check your plan'),
    ).toBe('billing');
  });

  it('reconoce key rechazada', () => {
    expect(classifyFatalProviderError('401 Incorrect API key provided: sk-...')).toBe('auth');
    expect(
      classifyFatalProviderError(
        '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      ),
    ).toBe('auth');
  });

  it('reconoce modelo inexistente o sin acceso (OpenAI y Anthropic)', () => {
    expect(
      classifyFatalProviderError(
        '404 The model `gpt-does-not-exist` does not exist or you do not have access to it.',
      ),
    ).toBe('model');
    expect(
      classifyFatalProviderError(
        '404 {"type":"error","error":{"type":"not_found_error","message":"model: deepseek-v4-pro"}}',
      ),
    ).toBe('model');
  });

  it('NO trata como fatales los errores transitorios', () => {
    expect(classifyFatalProviderError('Request timed out.')).toBeUndefined();
    expect(classifyFatalProviderError('Quota exhausted at openai (HTTP 429).')).toBeUndefined();
    expect(classifyFatalProviderError('500 Internal server error')).toBeUndefined();
    expect(
      classifyFatalProviderError("400 Unsupported parameter: 'max_tokens' is not supported"),
    ).toBeUndefined();
  });
});

describe('normalizeErrorMessage', () => {
  it('quita los ids de request para comparar rachas', () => {
    const a = normalizeErrorMessage('400 boom {"request_id":"req_011ChXH1Ppj8"}');
    const b = normalizeErrorMessage('400 boom {"request_id":"req_011ChXH1R7NX"}');
    expect(a).toBe(b);
  });
});

describe('AgentCircuitBreaker', () => {
  it('fatal → se detiene al primer fallo y cuenta las omisiones', () => {
    const breaker = new AgentCircuitBreaker();
    const line = breaker.recordFailure('context', '401 Incorrect API key provided');
    expect(line).toContain('context agent stopped: the provider rejected the API key');
    expect(breaker.isStopped('context')).toBe(true);
    expect(breaker.isStopped('remediation')).toBe(false);
    breaker.recordSkip('context');
    breaker.recordSkip('context');
    expect(breaker.skipped('context')).toBe(2);
    // Una vez detenido, nuevos fallos no vuelven a imprimir la linea.
    expect(breaker.recordFailure('context', '401 Incorrect API key provided')).toBeUndefined();
  });

  it('no fatal → se detiene con 3 iguales seguidos; un exito reinicia la racha', () => {
    const breaker = new AgentCircuitBreaker();
    expect(breaker.recordFailure('triage', 'Request timed out.')).toBeUndefined();
    expect(breaker.recordFailure('triage', 'Request timed out.')).toBeUndefined();
    breaker.recordSuccess('triage');
    expect(breaker.recordFailure('triage', 'Request timed out.')).toBeUndefined();
    expect(breaker.recordFailure('triage', 'Request timed out.')).toBeUndefined();
    expect(breaker.recordFailure('triage', 'Request timed out.')).toContain(
      'the same error repeated 3 times in a row',
    );
  });

  it('errores distintos no forman racha', () => {
    const breaker = new AgentCircuitBreaker();
    breaker.recordFailure('triage', 'error A');
    breaker.recordFailure('triage', 'error B');
    breaker.recordFailure('triage', 'error A');
    expect(breaker.isStopped('triage')).toBe(false);
  });
});

describe('describeTriageStop', () => {
  it('undefined si el agente no fue detenido; si no, causa + omitidas', () => {
    expect(describeTriageStop(undefined, 0, 'openai/x')).toBeUndefined();
    const msg = describeTriageStop(
      {
        reason: 'the model does not exist or this key has no access to it',
        lastError: '404 nope.',
      },
      80,
      'openai/gpt-does-not-exist',
    );
    expect(msg).toContain('80 LLM call(s) skipped');
    expect(msg).toContain('provider: openai/gpt-does-not-exist');
    // Sin doble punto aunque el mensaje del provider ya termine en ".".
    expect(msg).toContain('Provider error: 404 nope. Fix the cause');
    expect(msg).not.toContain('..');
  });
});
