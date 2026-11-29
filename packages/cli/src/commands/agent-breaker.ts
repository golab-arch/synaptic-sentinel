/**
 * Corte por agente para una corrida de `triage` (feedback empirico
 * 2026-11-29): sin esto, un error que afecta a TODAS las llamadas de un
 * agente (credito agotado, key rechazada, modelo inexistente, parametro no
 * soportado) se repetia una vez por hallazgo — 46 a 81 lineas identicas y
 * otras tantas llamadas destinadas a fallar.
 *
 * Reglas:
 *   - Error fatal (cuenta / key / modelo, ver `classifyFatalProviderError`)
 *     → el agente se detiene en el PRIMER fallo.
 *   - Cualquier otro error repetido `repeatThreshold` veces seguidas con el
 *     mismo mensaje (normalizado) → el agente se detiene.
 *   - Un exito reinicia la racha. Los errores transitorios aislados
 *     (timeout, 429 puntual) no detienen nada: el SDK ya los reintenta.
 *
 * Detener un agente solo omite sus llamadas restantes EN ESTA CORRIDA; no
 * borra nada. Los hallazgos omitidos quedan como estaban (sin veredicto, o
 * con el previo en --re-triage) y el backfill completa context/remediation
 * en la proxima corrida.
 */

/** Agentes del Brain Layer que el corte vigila. */
export type BreakerAgentId = 'triage' | 'context' | 'remediation';

/** Categoria de un error que hace fallar todas las llamadas de un agente. */
export type FatalErrorKind = 'auth' | 'billing' | 'model';

/**
 * Clasifica un mensaje de error del provider como fatal (no reintentable
 * dentro de la corrida) o `undefined`. El SDK de OpenAI arma el mensaje como
 * `"<status> <mensaje>"` y el de Anthropic incluye el JSON del error, asi
 * que se reconoce por status inicial y por texto. Funcion pura.
 */
export function classifyFatalProviderError(message: string): FatalErrorKind | undefined {
  if (
    /credit balance|insufficient[_ ]quota|exceeded your current quota|payment required|^402\b/i.test(
      message,
    )
  ) {
    return 'billing';
  }
  if (
    /^(?:401|403)\b|invalid[_ ]api[_ ]key|incorrect api key|authentication_error|permission_error|permission_denied/i.test(
      message,
    )
  ) {
    return 'auth';
  }
  if (
    /model_not_found|does not exist or you do not have access/i.test(message) ||
    (/^404\b|not_found_error/i.test(message) && /model/i.test(message))
  ) {
    return 'model';
  }
  return undefined;
}

/**
 * Normaliza un mensaje de error para comparar rachas: quita los ids de
 * request que cambian en cada llamada (`req_...`, `"request_id":"..."`).
 */
export function normalizeErrorMessage(message: string): string {
  return message
    .replace(/"request_id"\s*:\s*"[^"]*"/g, '')
    .replace(/\breq_[A-Za-z0-9]+/g, '')
    .trim();
}

const FATAL_REASON: Readonly<Record<FatalErrorKind, string>> = {
  auth: 'the provider rejected the API key',
  billing: 'the provider account has no credit / quota left',
  model: 'the model does not exist or this key has no access to it',
};

interface StopState {
  readonly reason: string;
  readonly lastError: string;
}

/** Estado del corte para una corrida de triage (una instancia por corrida). */
export class AgentCircuitBreaker {
  readonly #repeatThreshold: number;
  readonly #stopped = new Map<BreakerAgentId, StopState>();
  readonly #streak = new Map<BreakerAgentId, { message: string; count: number }>();
  readonly #skipped = new Map<BreakerAgentId, number>();

  constructor(repeatThreshold = 3) {
    this.#repeatThreshold = repeatThreshold;
  }

  /** `true` si el agente fue detenido: sus llamadas restantes se omiten. */
  isStopped(agent: BreakerAgentId): boolean {
    return this.#stopped.has(agent);
  }

  /** Un exito reinicia la racha de errores repetidos. */
  recordSuccess(agent: BreakerAgentId): void {
    this.#streak.delete(agent);
  }

  /**
   * Registra un fallo. Devuelve la linea a imprimir si ESTE fallo detiene al
   * agente; `undefined` si el agente sigue activo.
   */
  recordFailure(agent: BreakerAgentId, message: string): string | undefined {
    if (this.#stopped.has(agent)) return undefined;
    const fatal = classifyFatalProviderError(message);
    let reason: string | undefined;
    if (fatal !== undefined) {
      reason = FATAL_REASON[fatal];
    } else {
      const normalized = normalizeErrorMessage(message);
      const previous = this.#streak.get(agent);
      const count =
        previous !== undefined && previous.message === normalized ? previous.count + 1 : 1;
      this.#streak.set(agent, { message: normalized, count });
      if (count >= this.#repeatThreshold) {
        reason = `the same error repeated ${String(count)} times in a row`;
      }
    }
    if (reason === undefined) return undefined;
    this.#stopped.set(agent, { reason, lastError: message });
    return (
      `  ! ${agent} agent stopped: ${reason}. Its remaining calls are skipped in this run ` +
      `(nothing is deleted).`
    );
  }

  /** Cuenta una llamada omitida porque el agente estaba detenido. */
  recordSkip(agent: BreakerAgentId): void {
    this.#skipped.set(agent, (this.#skipped.get(agent) ?? 0) + 1);
  }

  /** Llamadas omitidas del agente en esta corrida. */
  skipped(agent: BreakerAgentId): number {
    return this.#skipped.get(agent) ?? 0;
  }

  /** Motivo + ultimo error, si el agente fue detenido. */
  stopState(agent: BreakerAgentId): StopState | undefined {
    return this.#stopped.get(agent);
  }
}

/**
 * Resumen final cuando el agente de triage fue detenido (o `undefined`).
 * Funcion pura.
 */
export function describeTriageStop(
  stop: StopState | undefined,
  skipped: number,
  providerLabel: string,
): string | undefined {
  if (stop === undefined) return undefined;
  return (
    `! triage agent stopped (${stop.reason}; provider: ${providerLabel}) — ` +
    `${String(skipped)} LLM call(s) skipped, those findings keep their current state. ` +
    `Provider error: ${stripTrailingPeriod(stop.lastError)}. Fix the cause (model, API key ` +
    `or account) and run triage again.`
  );
}

/**
 * Quita el punto final de un mensaje del provider antes de citarlo en una
 * oracion que agrega el suyo (evita "...access to it.. Fix"). Funcion pura.
 */
export function stripTrailingPeriod(message: string): string {
  return message.replace(/\.+\s*$/, '');
}
