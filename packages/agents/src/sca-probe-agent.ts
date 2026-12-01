import {
  MAX_PROBES,
  normalizeProbeTerms,
  type Finding,
  type ScaProbePlanItem,
} from '@synaptic-sentinel/core';
import {
  extractJsonObject,
  JsonParseError,
  type AgentPrompt,
  type BrainAgent,
} from './brain-agent.js';
import { formatScaEvidence } from './triage-agent.js';

/**
 * v0.3.24 A2b — ScaProbeAgent: planifica la busqueda de condiciones de un
 * advisory SCA.
 *
 * Para una dependencia directa que el proyecto carga en runtime, el modelo
 * lee el advisory y nombra las condiciones que el codigo PROPIO del
 * proyecto tiene que cumplir para ejercitar el camino vulnerable, con los
 * identificadores que ese codigo necesariamente contendria. El comando
 * triage los busca (`attachScaProbeSearch`, core) y el Triage Agent decide
 * con el resultado. Este agente no clasifica nada.
 */
const SYSTEM_PROMPT = `You are a senior application security (AppSec) analyst.
A project depends directly on a package with a known vulnerability and loads
it at runtime. Plan a code search that can show whether the project meets the
conditions the advisory requires.

List the conditions that the project's OWN source code must meet for the
vulnerable code path to run: a configuration option it passes, an API method
it calls, a schema keyword it declares, a protocol it enables. For each
condition give 1 to 3 identifiers that any project code meeting it would
necessarily contain literally. SENTINEL searches every non-test source file of
the project for those identifiers as whole words, case-insensitive. If none
appears, the condition is treated as not met.

Rules:
- List only NECESSARY conditions: if the condition is not met, the advisory
  cannot apply. Do not list conditions that merely make exploitation easier.
- Choose the most general identifier every use of the feature must contain:
  the option key or the method name (e.g. trustProxy, trailer, schema), never
  an expression (e.g. not schema.body.content) and never the package's own
  name or import binding.
- When the requirement is a key or setting nested inside a larger feature
  (e.g. body.content inside a route schema, an option inside a plugin's
  options), list the enclosing feature as its OWN separate condition with its
  own identifier (e.g. schema), in addition to the nested one. Nested key
  names are often common words (content, type, value) that appear all over
  unrelated code; the enclosing feature's name usually does not. Never merge
  them into one condition: a condition counts as met if ANY of its
  identifiers appears.
- Identifiers are single words: letters, digits, _, $ or -; at least 3
  characters; no dots or spaces.
- Skip conditions that do not show in the project's source text: library
  defaults, network exposure, attacker behavior, versions.
- If the advisory affects ordinary use of the package with no project-side
  condition, return an empty list.
- At most ${String(MAX_PROBES)} conditions.

Respond ONLY with a valid JSON object, no markdown and no extra text:
{"probes":[{"condition":"<the advisory's requirement, in one short sentence>","terms":["<identifier>"]}]}`;

/** Plan de busqueda: condiciones validas (puede ser vacio). */
export interface ScaProbePlan {
  readonly probes: readonly ScaProbePlanItem[];
}

/** Parsea el plan; descarta condiciones sin identificadores validos. Pura. */
export function parseScaProbePlan(raw: string): ScaProbePlan {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(raw));
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    throw new JsonParseError(raw, cause);
  }
  const list = (parsed as { probes?: unknown }).probes;
  if (!Array.isArray(list)) return { probes: [] };
  const probes: ScaProbePlanItem[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const { condition, terms } = item as { condition?: unknown; terms?: unknown };
    if (typeof condition !== 'string' || condition.trim().length === 0) continue;
    if (!Array.isArray(terms)) continue;
    const valid = normalizeProbeTerms(terms);
    if (valid.length === 0) continue;
    probes.push({ condition: condition.trim().slice(0, 200), terms: valid });
    if (probes.length === MAX_PROBES) break;
  }
  return { probes };
}

/** Agente que planifica la busqueda de condiciones de un advisory SCA. */
export class ScaProbeAgent implements BrainAgent<Finding, ScaProbePlan> {
  readonly id = 'sca-probe';
  readonly displayName = 'SCA Probe Planner';
  readonly maxTokens = 400;

  buildPrompt(finding: Finding): AgentPrompt {
    const user = [
      'Vulnerable dependency:',
      `- Rule: ${finding.ruleId}`,
      `- Title: ${finding.title}`,
      '',
      formatScaEvidence(finding),
    ].join('\n');
    return { system: SYSTEM_PROMPT, user };
  }

  parseResponse(raw: string): ScaProbePlan {
    return parseScaProbePlan(raw);
  }
}
