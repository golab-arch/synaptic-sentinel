import { describe, it, expect } from 'vitest';
import { JsonParseError, runAgent } from '../src/brain-agent.js';
import type { LlmClient } from '../src/llm-client.js';
import {
  FABRICATED_DISMISSAL_PATTERNS,
  MAX_CONTENT_CHARS_PER_STEP,
  MAX_INTERMEDIATE_STEPS_IN_PROMPT,
  TRIAGE_CLASSIFICATIONS,
  TriageAgent,
  formatDataflowTrace,
  formatScaEvidence,
  guardAgainstFabricatedDismissals,
  guardScaFalsePositiveWithoutUsage,
  MAX_PROBE_DISMISSAL_CONFIDENCE,
  scaHasNoProductionLoad,
} from '../src/triage-agent.js';
import type { TriageVerdict } from '../src/triage-agent.js';
import type { DataflowTrace } from '@synaptic-sentinel/core';

/** Fecha fija para los tests del buildPrompt (DG-111 Step 2 — determinism). */
const FIXED_DATE = '2026-05-29';

/** Construye un Finding valido para alimentar al Triage Agent. */
function makeFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    scanId: 'scan-1',
    scoutId: 'opengrep',
    severity: 'high',
    category: 'SAST',
    ruleId: 'test-rule',
    title: 'sentinel-js-eval-usage',
    message: 'Uso de eval() con entrada no confiable.',
    location: { path: 'src/x.ts', startLine: 3, snippet: 'eval(userInput)' },
    complianceRefs: ['CWE-95'],
    fingerprint: 'src/x.ts:test-rule:3',
    lifecycleState: 'new',
    createdAt: '2026-05-21T00:00:00.000Z',
    ...overrides,
  };
}

describe('TriageAgent.buildPrompt', () => {
  it('incluye los datos del hallazgo y pide una respuesta JSON', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    expect(prompt.system).toContain('JSON');
    expect(prompt.user).toContain('test-rule');
    expect(prompt.user).toContain('src/x.ts:3');
    expect(prompt.user).toContain('eval(userInput)'); // snippet
  });

  it('usa "(no disponible)" cuando el hallazgo no trae snippet', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(
      makeFinding({ location: { path: 'a.js', startLine: 1 } }) as never,
    );
    expect(prompt.user).toContain('(not available)');
  });

  it('system prompt modela explicitamente SCA (DG-111 Step 2 — §4 #1)', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    expect(prompt.system).toMatch(/\bSCA\b/);
    expect(prompt.system).toMatch(/Software Composition Analysis/);
  });

  it('system prompt fija scanner metadata como GROUND TRUTH (DG-111 Step 2)', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    expect(prompt.system).toMatch(/GROUND TRUTH/);
    expect(prompt.system).toMatch(/CVE.*authoritative|authoritative.*CVE/is);
    expect(prompt.system).toMatch(/training cutoff is NOT/i);
  });

  it('system prompt prohibe FP por "CVE no existe" / fabricated (DG-111 Step 2)', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    // `Do NOT classify ... false_positive` puede tener un line-break interno
    // por wrapping del prompt; matcheamos cross-line con [\s\S].
    expect(prompt.system).toMatch(/Do NOT classify[\s\S]*?false_positive/);
    expect(prompt.system).toMatch(/fabricated/);
    expect(prompt.system).toMatch(/future-dated/);
  });

  it('user prompt incluye la current date inyectada (DG-111 Step 2)', () => {
    const prompt = new TriageAgent({ currentDate: '2026-05-29' }).buildPrompt(
      makeFinding() as never,
    );
    expect(prompt.user).toContain('Current date (real-world authoritative): 2026-05-29');
  });

  it('user prompt usa hoy como default cuando NO se inyecta currentDate (DG-111 Step 2)', () => {
    const prompt = new TriageAgent().buildPrompt(makeFinding() as never);
    // Hoy en formato YYYY-MM-DD (UTC). El test es deterministico al
    // dia: ambas llamadas a new Date() ocurren en la misma milesima.
    const today = new Date().toISOString().slice(0, 10);
    expect(prompt.user).toContain(`Current date (real-world authoritative): ${today}`);
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('system prompt declara rationale ANTES de classification en el JSON shape (DG-111.1 A — Step 2 hotfix CoT)', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    const rationaleIdx = prompt.system.indexOf('"rationale"');
    const classificationIdx = prompt.system.indexOf('"classification"');
    const confidenceIdx = prompt.system.indexOf('"confidence"');
    expect(rationaleIdx).toBeGreaterThan(-1);
    expect(classificationIdx).toBeGreaterThan(-1);
    expect(confidenceIdx).toBeGreaterThan(-1);
    // Orden CoT: rationale → classification → confidence.
    expect(rationaleIdx).toBeLessThan(classificationIdx);
    expect(classificationIdx).toBeLessThan(confidenceIdx);
  });

  it('system prompt instruye explicitamente "write the rationale FIRST" (DG-111.1 A)', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    expect(prompt.system).toMatch(/write the rationale FIRST/);
    expect(prompt.system).toMatch(/THEN derive[\s\S]*?classification/);
    expect(prompt.system).toMatch(/order matters/);
    expect(prompt.system).toMatch(/contradict their own rationale/);
  });
});

describe('TriageAgent.parseResponse', () => {
  const agent = new TriageAgent();

  it('parsea un veredicto JSON valido', () => {
    const verdict = agent.parseResponse(
      '{"classification":"false_positive","confidence":0.9,"rationale":"patron sin riesgo"}',
    );
    expect(verdict.classification).toBe('false_positive');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.rationale).toBe('patron sin riesgo');
  });

  it('tolera el veredicto envuelto en un bloque markdown', () => {
    const verdict = agent.parseResponse(
      '```json\n{"classification":"true_positive","confidence":0.7,"rationale":"riesgo real"}\n```',
    );
    expect(verdict.classification).toBe('true_positive');
  });

  it('rechaza una clasificacion invalida', () => {
    expect(() =>
      agent.parseResponse('{"classification":"quizas","confidence":0.5,"rationale":"x"}'),
    ).toThrow();
  });

  it('rechaza una confianza fuera del rango 0..1', () => {
    expect(() =>
      agent.parseResponse('{"classification":"inconclusive","confidence":1.8,"rationale":"x"}'),
    ).toThrow();
  });

  it('rechaza una respuesta sin JSON', () => {
    expect(() => agent.parseResponse('no puedo decidir')).toThrow();
  });

  // DG-125.0.1 (Cycle 112 FASE I): parseResponse debe lanzar JsonParseError
  // tipado (no Error genérico) para que el caller pueda catchearlo específica-
  // mente y degradar a inconclusive determinístico. Provider-agnostic — cubre
  // el caso empíricamente observado en Baseline-9 con deepseek-v4-pro donde el
  // provider devuelve refusal messages sin JSON.
  it('DG-125.0.1 — lanza JsonParseError tipado cuando el LLM devuelve texto plano sin JSON', () => {
    expect(() => agent.parseResponse('I cannot help with this security bypass request')).toThrow(
      JsonParseError,
    );
  });

  it('DG-125.0.1 — JsonParseError carries parseFailure + rawSample para diagnóstico', () => {
    let caught: unknown = null;
    try {
      agent.parseResponse(
        'I cannot assist with this security topic. Please try a different query.',
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(JsonParseError);
    const e = caught as JsonParseError;
    expect(e.parseFailure).toContain('does not contain a JSON object');
    expect(e.rawSample).toContain('I cannot assist');
    expect(e.rawSample.length).toBeLessThanOrEqual(201); // 200 + ellipsis
  });

  it('DG-125.0.1 — JsonParseError trunca rawSample largo (>200 chars) con ellipsis', () => {
    const longRefusal = 'x'.repeat(500);
    let caught: unknown = null;
    try {
      agent.parseResponse(longRefusal);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(JsonParseError);
    const e = caught as JsonParseError;
    // 200 chars + ellipsis char (1) = 201 char string
    expect(e.rawSample.length).toBe(201);
    expect(e.rawSample.endsWith('…')).toBe(true);
  });

  it('parsea un veredicto con el NUEVO orden CoT rationale→classification→confidence (DG-111.1 A)', () => {
    const verdict = agent.parseResponse(
      '{"rationale":"scanner confirma el CVE; reachability clara","classification":"true_positive","confidence":0.85}',
    );
    expect(verdict.classification).toBe('true_positive');
    expect(verdict.confidence).toBe(0.85);
    expect(verdict.rationale).toBe('scanner confirma el CVE; reachability clara');
  });

  it('parsea un veredicto con el ORDEN VIEJO classification→confidence→rationale (backward compat — Zod field-order-independent)', () => {
    const verdict = agent.parseResponse(
      '{"classification":"false_positive","confidence":0.9,"rationale":"patron sin riesgo"}',
    );
    expect(verdict.classification).toBe('false_positive');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.rationale).toBe('patron sin riesgo');
  });
});

describe('runAgent con TriageAgent', () => {
  it('tria un hallazgo de punta a punta con un LLM falso', async () => {
    const llm: LlmClient = {
      complete: () =>
        Promise.resolve(
          '{"classification":"true_positive","confidence":0.85,"rationale":"eval con entrada del usuario"}',
        ),
    };
    const verdict = await runAgent(
      new TriageAgent({ currentDate: FIXED_DATE }),
      makeFinding() as never,
      llm,
    );
    expect(TRIAGE_CLASSIFICATIONS).toContain(verdict.classification);
    expect(verdict.classification).toBe('true_positive');
    expect(verdict.confidence).toBe(0.85);
  });

  it('end-to-end: un FP "fabricated" del LLM en un finding SCA es overridden a inconclusive por el guard (DG-111 Step 2 + DG-111.2 A)', async () => {
    const llm: LlmClient = {
      complete: () =>
        Promise.resolve(
          '{"classification":"false_positive","confidence":0.85,"rationale":"CVE-2026-33896 appears fabricated; no such CVE exists in NVD."}',
        ),
    };
    // DG-111.2 A: el guard solo aplica a SCA. Para validar el happy path
    // post-fix, el finding debe ser SCA (la categoria de los CVE-related).
    const verdict = await runAgent(
      new TriageAgent({ currentDate: FIXED_DATE }),
      makeFinding({ category: 'SCA' }) as never,
      llm,
    );
    expect(verdict.classification).toBe('inconclusive');
    expect(verdict.rationale).toContain('Brain Layer guard (DG-111 Step 2)');
    expect(verdict.rationale).toContain('CVE-2026-33896 appears fabricated');
  });

  it('end-to-end: un FP de Secrets con rationale tipo-dismissal NO es overridden (DG-111.2 A precision hotfix)', async () => {
    // Caso documentado en Entry #129: generic-api-key en
    // src/tests/sai-checks.test.ts pasaba de FP 0.9 a INC 0.5 porque el
    // guard interpretaba 'not a real production secret' del rationale del
    // fixture como dismissal de CVE fabricado. El finding es Secrets, sin
    // CVE — el guard NO debe activarse.
    const llm: LlmClient = {
      complete: () =>
        Promise.resolve(
          '{"classification":"false_positive","confidence":0.9,"rationale":"test file fixture; the credential string is redacted by Gitleaks --redact and serves as a placeholder, not a real production secret."}',
        ),
    };
    const verdict = await runAgent(
      new TriageAgent({ currentDate: FIXED_DATE }),
      makeFinding({ category: 'Secrets', ruleId: 'generic-api-key' }) as never,
      llm,
    );
    expect(verdict.classification).toBe('false_positive');
    expect(verdict.confidence).toBe(0.9);
    expect(verdict.rationale).toContain('not a real production secret');
    expect(verdict.rationale).not.toContain('Brain Layer guard');
  });
});

describe('guardAgainstFabricatedDismissals — DG-111 Step 2 / §4 #1 + DG-111.2 A precision hotfix', () => {
  /** Helper: construye un TriageVerdict bien-formado para el guard. */
  function makeVerdict(overrides: Partial<TriageVerdict> = {}): TriageVerdict {
    return {
      classification: 'false_positive',
      confidence: 0.85,
      rationale: 'pattern matched but no real risk in this context',
      ...overrides,
    } as TriageVerdict;
  }

  it('override FP a inconclusive cuando el rationale dice "fabricated" (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'CVE-2026-33896 appears fabricated.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
    expect(v.confidence).toBe(0.5);
  });

  it('override FP a inconclusive cuando el rationale dice "fictional" (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'The version 11.1.0 of uuid is fictional.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
  });

  it('override FP a inconclusive cuando el rationale dice "spurious" (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'Further indicating this CVE is spurious.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
  });

  it('override FP a inconclusive cuando el rationale dice "non-existent" (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'This CVE is non-existent in NVD.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
  });

  it('override FP a inconclusive cuando el rationale dice "nonexistent" sin guion (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'CVE id is nonexistent.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
  });

  it('override FP a inconclusive cuando el rationale dice "not a real release" (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'uuid 11.1.0 is not a real release history entry.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
  });

  it('override FP a inconclusive cuando el rationale dice "future-dated" (SCA)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'This is a future-dated CVE that cannot exist yet.' }),
      'SCA',
    );
    expect(v.classification).toBe('inconclusive');
  });

  it('override FP a inconclusive cuando el rationale dice "future CVE" / "future release" (SCA)', () => {
    expect(
      guardAgainstFabricatedDismissals(
        makeVerdict({ rationale: 'Reference to a future CVE we cannot validate.' }),
        'SCA',
      ).classification,
    ).toBe('inconclusive');
    expect(
      guardAgainstFabricatedDismissals(
        makeVerdict({ rationale: 'Looks like a future release of the package.' }),
        'SCA',
      ).classification,
    ).toBe('inconclusive');
    expect(
      guardAgainstFabricatedDismissals(
        makeVerdict({ rationale: 'Future advisory beyond training cutoff.' }),
        'SCA',
      ).classification,
    ).toBe('inconclusive');
  });

  it('NO override de TP aunque el rationale tenga keywords de dismissal (proteccion narrow al FP)', () => {
    const verdict = makeVerdict({
      classification: 'true_positive',
      rationale: 'Even though some users call this fabricated, the pattern is exploitable.',
    });
    const v = guardAgainstFabricatedDismissals(verdict, 'SCA');
    expect(v.classification).toBe('true_positive');
    expect(v.rationale).toBe(verdict.rationale);
  });

  it('NO override de INC aunque el rationale tenga keywords de dismissal', () => {
    const verdict = makeVerdict({
      classification: 'inconclusive',
      rationale: 'Hard to tell if the CVE is fictional or real without more context.',
    });
    const v = guardAgainstFabricatedDismissals(verdict, 'SCA');
    expect(v.classification).toBe('inconclusive');
    expect(v.rationale).toBe(verdict.rationale); // preservado intacto
  });

  it('NO override de FP cuando el rationale es legitimo (sin dismissal keywords)', () => {
    const verdict = makeVerdict({
      classification: 'false_positive',
      rationale: 'Test fixture file with intentional vulnerable code; not production.',
    });
    const v = guardAgainstFabricatedDismissals(verdict, 'SCA');
    expect(v.classification).toBe('false_positive');
    expect(v.rationale).toBe(verdict.rationale);
    expect(v.confidence).toBe(verdict.confidence);
  });

  it('preserva el rationale original (truncado a 200 chars) en el verdict overridden', () => {
    const longRationale =
      'CVE-2026-33896 is fabricated. '.repeat(20) +
      'plus extra noise that should be truncated past 200 chars.';
    const v = guardAgainstFabricatedDismissals(makeVerdict({ rationale: longRationale }), 'SCA');
    expect(v.classification).toBe('inconclusive');
    expect(v.rationale).toContain('Original rationale:');
    expect(v.rationale).toContain('...'); // truncation marker
    // No debe contener la noise del final (corroborates truncation).
    expect(v.rationale).not.toContain('plus extra noise that should be truncated');
  });

  it('preserva el rationale completo (sin truncacion) cuando es < 200 chars', () => {
    const shortRationale = 'CVE-2026-33896 appears fabricated.';
    const v = guardAgainstFabricatedDismissals(makeVerdict({ rationale: shortRationale }), 'SCA');
    expect(v.rationale).toContain(shortRationale);
    expect(v.rationale).not.toContain('...'); // no truncation
  });

  it('FABRICATED_DISMISSAL_PATTERNS exporta los regex (anti-drift)', () => {
    expect(FABRICATED_DISMISSAL_PATTERNS.length).toBeGreaterThanOrEqual(7);
    for (const p of FABRICATED_DISMISSAL_PATTERNS) expect(p).toBeInstanceOf(RegExp);
  });

  // ────────────────────────────────────────────────────────────────────
  // DG-111.2 A precision hotfix: category gate — el guard SOLO aplica a SCA.
  // ────────────────────────────────────────────────────────────────────

  it('NO override de FP en finding Secrets aunque el rationale tenga keywords de dismissal (DG-111.2 A)', () => {
    // Caso documentado en Entry #129: generic-api-key en
    // src/tests/sai-checks.test.ts paso de FP 0.9 a INC 0.5 porque el
    // guard misfirea con 'not a real production secret' del fixture.
    const verdict = makeVerdict({
      classification: 'false_positive',
      rationale:
        'test file fixture; the credential is redacted and serves as a placeholder, not a real production secret.',
    });
    const v = guardAgainstFabricatedDismissals(verdict, 'Secrets');
    expect(v.classification).toBe('false_positive');
    expect(v.rationale).toBe(verdict.rationale); // preservado intacto
    expect(v.confidence).toBe(verdict.confidence);
  });

  it('NO override de FP en finding SAST aunque el rationale mencione "fabricated" en otro contexto (DG-111.2 A)', () => {
    const verdict = makeVerdict({
      classification: 'false_positive',
      rationale:
        'eval() in a test fixture with hardcoded input; the threat is fabricated for testing.',
    });
    const v = guardAgainstFabricatedDismissals(verdict, 'SAST');
    expect(v.classification).toBe('false_positive');
    expect(v.rationale).toBe(verdict.rationale);
  });

  it('NO override de FP en finding IaC / VibeCoded / BusinessLogic (DG-111.2 A — solo SCA)', () => {
    const dismissalRationale = 'This vulnerability appears fabricated based on the config.';
    for (const cat of ['IaC', 'VibeCoded', 'BusinessLogic']) {
      const v = guardAgainstFabricatedDismissals(
        makeVerdict({ rationale: dismissalRationale }),
        cat,
      );
      expect(v.classification).toBe('false_positive'); // preservado
      expect(v.rationale).toBe(dismissalRationale);
    }
  });

  it('NO override de FP cuando category es string vacio (default antes de buildPrompt — DG-111.2 A)', () => {
    const v = guardAgainstFabricatedDismissals(
      makeVerdict({ rationale: 'CVE-2026-33896 appears fabricated.' }),
      '',
    );
    expect(v.classification).toBe('false_positive');
  });
});

describe('formatDataflowTrace + buildPrompt dataflow section — DG-112 A Step 3', () => {
  /** Helper: construye un DataflowTrace para tests. */
  function makeTrace(overrides: Partial<DataflowTrace> = {}): DataflowTrace {
    return {
      source: { path: 'src/api.js', startLine: 17, content: 'req.body.id' },
      intermediateSteps: [{ path: 'src/api.js', startLine: 20, content: 'id' }],
      sink: { path: 'src/api.js', startLine: 25, content: 'db.query(id)' },
      ...overrides,
    };
  }

  it('formato base: incluye Source, Step N, Sink con path:line + content', () => {
    const out = formatDataflowTrace(makeTrace());
    expect(out).toContain('- Source: src/api.js:17 `req.body.id`');
    expect(out).toContain('- Step 1: src/api.js:20 `id`');
    expect(out).toContain('- Sink: src/api.js:25 `db.query(id)`');
  });

  it('intermediateSteps vacio: solo emite Source + Sink', () => {
    const out = formatDataflowTrace(makeTrace({ intermediateSteps: [] }));
    expect(out).toContain('Source:');
    expect(out).toContain('Sink:');
    expect(out).not.toContain('Step 1:');
    expect(out).not.toContain('elided');
  });

  it('cap defensivo: colapsa el medio cuando intermediateSteps.length > MAX (DG-112 A)', () => {
    const big = Array.from({ length: 60 }, (_, i) => ({
      path: 'a.js',
      startLine: i + 1,
      content: `step${String(i)}`,
    }));
    const out = formatDataflowTrace(makeTrace({ intermediateSteps: big }));
    // Cuenta de "- Step" en la salida: <= MAX intermediate + Source + Sink.
    const stepLines = out.split('\n').filter((l) => l.startsWith('- Step'));
    expect(stepLines.length).toBeLessThanOrEqual(MAX_INTERMEDIATE_STEPS_IN_PROMPT);
    // Marker de ellipsis con conteo de elided.
    expect(out).toMatch(/- … \(\d+ steps? elided for prompt size\)/);
    expect(out).toContain('Source:'); // no se eliden Source
    expect(out).toContain('Sink:'); // no se eliden Sink
    // Primer y ultimo step preservados (no es el primer/ultimo del array original).
    expect(out).toContain('step0'); // primer step del array (preservado en first half)
    expect(out).toContain('step59'); // ultimo step (preservado en second half)
  });

  it('cap defensivo: trunca content > MAX_CONTENT_CHARS_PER_STEP con `…`', () => {
    const longContent = 'X'.repeat(MAX_CONTENT_CHARS_PER_STEP + 50);
    const out = formatDataflowTrace(
      makeTrace({
        source: { path: 'a.js', startLine: 1, content: longContent },
      }),
    );
    expect(out).toContain('…');
    // El content truncado tiene MAX-1 X + un `…` = MAX chars total.
    expect(out).toContain(`\`${'X'.repeat(MAX_CONTENT_CHARS_PER_STEP - 1)}…\``);
    expect(out).not.toContain('X'.repeat(MAX_CONTENT_CHARS_PER_STEP)); // no preservado completo
  });

  it('cap defensivo: NO trunca content cuando es exactamente MAX_CONTENT_CHARS_PER_STEP', () => {
    const exact = 'Y'.repeat(MAX_CONTENT_CHARS_PER_STEP);
    const out = formatDataflowTrace(
      makeTrace({ source: { path: 'a.js', startLine: 1, content: exact } }),
    );
    expect(out).toContain(`\`${exact}\``);
    expect(out).not.toContain('…');
  });

  it('user prompt incluye seccion "Dataflow trace:" cuando finding.dataflowTrace presente (DG-112 A)', () => {
    const finding = makeFinding({
      category: 'SAST',
      dataflowTrace: makeTrace(),
    });
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(finding as never);
    expect(prompt.user).toContain('Dataflow trace (source → intermediate → sink):');
    expect(prompt.user).toContain('- Source: src/api.js:17 `req.body.id`');
    expect(prompt.user).toContain('- Sink: src/api.js:25 `db.query(id)`');
  });

  it('user prompt NO incluye seccion "Dataflow trace:" cuando finding.dataflowTrace ausente (DG-112 A)', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    expect(prompt.user).not.toContain('Dataflow trace');
    expect(prompt.user).not.toContain('Source:');
  });
});

/** Hallazgo SCA con evidencia A1/A2 (estilo SAAS). */
function makeScaFinding(sca: Record<string, unknown> = {}): Record<string, unknown> {
  return makeFinding({
    scoutId: 'trivy',
    category: 'SCA',
    ruleId: 'CVE-2026-33806',
    title: 'fastify: Schema validation bypass via malformed Content-Type header',
    message: 'fastify 5.8.2 is vulnerable (CVE-2026-33806); fixed in 5.8.5.',
    location: { path: 'package-lock.json', startLine: 1 },
    complianceRefs: ['CVE-2026-33806', 'CWE-1287'],
    sca: {
      packageName: 'fastify',
      installedVersion: '5.8.2',
      fixVersions: ['5.8.5'],
      packageManager: 'npm',
      advisoryDescription: 'Applications using schema.body.content can have validation bypassed.',
      dependencyContext: {
        directness: 'direct',
        pinnedBy: [],
        hasSiblingFixedCopy: false,
        introducedBy: [],
      },
      usage: {
        importerCount: 3,
        runtimeImporterCount: 1,
        importers: [
          {
            path: 'src/api/server.ts',
            role: 'library',
            trustBoundary: 'public-entry',
            excerpt: [
              { line: 5, text: "import Fastify from 'fastify';" },
              { line: 32, text: 'const server = Fastify({' },
            ],
          },
          { path: 'src/api/routes/a.ts', trustBoundary: 'public-entry', typeOnly: true },
        ],
        viaIntroducers: [],
      },
      ...sca,
    },
  });
}

describe('formatScaEvidence + prompt SCA (v0.3.24 A2)', () => {
  it('dependencia directa: paquete, CWE, advisory, camino y uso runtime/type-only con lineas', () => {
    const out = formatScaEvidence(makeScaFinding() as never);
    expect(out).toContain('Dependency evidence');
    expect(out).toContain('- Package: fastify 5.8.2 (npm); fixed in 5.8.5');
    expect(out).toContain('- Weakness: CWE-1287');
    expect(out).not.toContain('CVE-2026-33806, CWE');
    expect(out).toContain('- Advisory: Applications using schema.body.content');
    expect(out).toContain('- Dependency path: direct dependency of the project.');
    expect(out).toContain(
      '- Direct usage of fastify: 3 project file(s) import it; 1 load it at runtime, 2 only as types',
    );
    expect(out).toContain('  · src/api/server.ts [public-entry, role library]');
    expect(out).toContain("      L5: import Fastify from 'fastify';");
    expect(out).toContain(
      '  · src/api/routes/a.ts [public-entry] (type-only import: not loaded at runtime)',
    );
    expect(out).toContain('  · … (+1 more file(s))');
  });

  it('transitiva: introductor y su uso', () => {
    const out = formatScaEvidence(
      makeScaFinding({
        packageName: 'node-forge',
        dependencyContext: {
          directness: 'indirect',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy: ['firebase-admin@13.7.0'],
        },
        usage: {
          importerCount: 0,
          runtimeImporterCount: 0,
          importers: [],
          viaIntroducers: [
            {
              packageName: 'firebase-admin',
              importerCount: 1,
              runtimeImporterCount: 1,
              importers: [{ path: 'src/storage/db.ts' }],
            },
          ],
        },
      }) as never,
    );
    expect(out).toContain(
      '- Dependency path: transitive, introduced by the direct dependency firebase-admin@13.7.0.',
    );
    expect(out).toContain('- Direct usage of node-forge: no project file imports it.');
    expect(out).toContain(
      '- Usage of the introducing dependency firebase-admin: 1 project file(s) import it; 1 load it at runtime.',
    );
    expect(out).toContain('  · src/storage/db.ts');
  });

  it('sin usage: lo declara "not analyzed"; datos pre-A2 sin runtimeImporterCount', () => {
    const notAnalyzed = formatScaEvidence(makeScaFinding({ usage: undefined }) as never);
    expect(notAnalyzed).toContain('- Project usage: not analyzed');
    const preA2 = formatScaEvidence(
      makeScaFinding({ usage: { importerCount: 2, importers: [], viaIntroducers: [] } }) as never,
    );
    expect(preA2).toContain('- Direct usage of fastify: 2 project file(s) import it.');
  });

  it('no-SCA: vacio; el prompt SAST no trae la seccion', () => {
    expect(formatScaEvidence(makeFinding() as never)).toBe('');
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(makeFinding() as never);
    expect(prompt.user).not.toContain('Dependency evidence');
  });

  it('el prompt SCA incluye la seccion y el system prompt las reglas SCA', () => {
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(
      makeScaFinding() as never,
    );
    expect(prompt.user).toContain('Dependency evidence');
    expect(prompt.system).toContain('Dependency (SCA) findings:');
    expect(prompt.system).toContain('type-only imports are erased at compile time');
    expect(prompt.system).toContain('cite the dependency path and the usage evidence');
  });
});

/** Busqueda de condiciones (A2b) con un resultado por condicion. */
function probeSearch(matchCounts: readonly number[], complete = true): Record<string, unknown> {
  return {
    filesSearched: 165,
    complete,
    probes: matchCounts.map((matchCount, i) => ({
      condition: `condition ${String(i)}`,
      terms: [`term${String(i)}`],
      matchCount,
      fileCount: matchCount > 0 ? 1 : 0,
      samples:
        matchCount > 0
          ? [{ path: 'src/api/routes/a.ts', line: 7, text: `term${String(i)}: 1` }]
          : [],
    })),
  };
}

describe('formatScaEvidence: busqueda de condiciones (v0.3.24 A2b)', () => {
  it('lista cada condicion; cero → "no occurrences"; con ocurrencias → lineas', () => {
    const out = formatScaEvidence(makeScaFinding({ probeSearch: probeSearch([0, 2]) }) as never);
    expect(out).toContain(
      "- Feature search (SENTINEL searched 165 non-test source file(s) in this lockfile's scope",
    );
    expect(out).toContain('  · condition 0 [term0]: no occurrences.');
    expect(out).toContain('  · condition 1 [term1]: 2 line(s) in 1 file(s), e.g.');
    expect(out).toContain('      src/api/routes/a.ts:L7: term1: 1');
    expect(out).not.toContain('INCOMPLETE');
  });

  it('busqueda incompleta: lo advierte', () => {
    const out = formatScaEvidence(
      makeScaFinding({ probeSearch: probeSearch([0], false) }) as never,
    );
    expect(out).toContain('INCOMPLETE');
    expect(out).toContain('no occurrences does not prove absence');
  });

  it('sin busqueda: no hay seccion; el system prompt explica cuando permite descartar', () => {
    expect(formatScaEvidence(makeScaFinding() as never)).not.toContain('Feature search');
    const prompt = new TriageAgent({ currentDate: FIXED_DATE }).buildPrompt(
      makeScaFinding() as never,
    );
    expect(prompt.system).toContain('"Feature search" found no occurrence');
    expect(prompt.system).toContain('Occurrences found by the search do not prove');
  });
});

describe('scaHasNoProductionLoad (v0.3.24 A2b)', () => {
  const scaOf = (sca: Record<string, unknown>): never =>
    (makeScaFinding(sca) as { sca: never }).sca;
  const usage = (importers: Record<string, unknown>[]): Record<string, unknown> => ({
    importerCount: importers.length,
    runtimeImporterCount: importers.filter((f) => f['typeOnly'] !== true).length,
    importers,
    viaIntroducers: [],
  });

  it('directa: solo type-only o tests → true; produccion en runtime → false', () => {
    expect(
      scaHasNoProductionLoad(scaOf({ usage: usage([{ path: 'a.ts', typeOnly: true }]) })),
    ).toBe(true);
    expect(
      scaHasNoProductionLoad(
        scaOf({ usage: usage([{ path: 't/a.test.ts', trustBoundary: 'test-fixture' }]) }),
      ),
    ).toBe(true);
    expect(scaHasNoProductionLoad(scaOf({ usage: usage([{ path: 'src/server.ts' }]) }))).toBe(
      false,
    );
  });

  it('muestra recortada: usa el conteo runtime (conservador)', () => {
    // makeScaFinding: 3 importadores, 2 listados, 1 runtime.
    expect(scaHasNoProductionLoad(scaOf({}))).toBe(false);
  });

  it('transitiva: introductores sin carga → true; uno con carga o sin introductores → false', () => {
    const transitive = (viaIntroducers: unknown[], introducedBy: string[]): never =>
      scaOf({
        packageName: 'node-forge',
        dependencyContext: {
          directness: 'indirect',
          pinnedBy: [],
          hasSiblingFixedCopy: false,
          introducedBy,
        },
        usage: { importerCount: 0, runtimeImporterCount: 0, importers: [], viaIntroducers },
      });
    const via = (runtime: number): Record<string, unknown> => ({
      packageName: 'firebase-admin',
      importerCount: 1,
      runtimeImporterCount: runtime,
      importers: [{ path: 'src/db.ts', ...(runtime === 0 ? { typeOnly: true } : {}) }],
    });
    const intro = ['firebase-admin@13.7.0'];
    expect(scaHasNoProductionLoad(transitive([via(0)], intro))).toBe(true);
    expect(scaHasNoProductionLoad(transitive([via(1)], intro))).toBe(false);
    expect(scaHasNoProductionLoad(transitive([], []))).toBe(false);
  });
});

describe('guardScaFalsePositiveWithoutUsage (v0.3.24 A2 D3 + A2b)', () => {
  const fp: TriageVerdict = {
    classification: 'false_positive',
    confidence: 0.95,
    rationale: 'The package does not seem to be used.',
  };

  it('SCA FP sin usage → inconclusive con el rationale original', () => {
    const out = guardScaFalsePositiveWithoutUsage(
      fp,
      makeScaFinding({ usage: undefined }) as never,
    );
    expect(out.classification).toBe('inconclusive');
    expect(out.confidence).toBe(0.5);
    expect(out.rationale).toContain('usage of this package was not analyzed');
    expect(out.rationale).toContain('does not seem to be used');
  });

  it('SCA FP de un paquete cargado en runtime, sin busqueda → inconclusive', () => {
    const out = guardScaFalsePositiveWithoutUsage(fp, makeScaFinding() as never);
    expect(out.classification).toBe('inconclusive');
    expect(out.rationale).toContain('no complete feature search found a condition');
  });

  it('busqueda completa con una condicion en cero → FP, confianza recortada', () => {
    const out = guardScaFalsePositiveWithoutUsage(
      fp,
      makeScaFinding({ probeSearch: probeSearch([3, 0]) }) as never,
    );
    expect(out.classification).toBe('false_positive');
    expect(out.confidence).toBe(MAX_PROBE_DISMISSAL_CONFIDENCE);
    const low: TriageVerdict = { ...fp, confidence: 0.6 };
    expect(
      guardScaFalsePositiveWithoutUsage(
        low,
        makeScaFinding({ probeSearch: probeSearch([0]) }) as never,
      ),
    ).toBe(low);
  });

  it('busqueda incompleta, o todas las condiciones con ocurrencias → inconclusive', () => {
    for (const search of [probeSearch([0], false), probeSearch([1, 2])]) {
      const out = guardScaFalsePositiveWithoutUsage(
        fp,
        makeScaFinding({ probeSearch: search }) as never,
      );
      expect(out.classification).toBe('inconclusive');
    }
  });

  it('sin carga de produccion (solo type-only): el FP se respeta sin busqueda', () => {
    const typeOnly = makeScaFinding({
      usage: {
        importerCount: 1,
        runtimeImporterCount: 0,
        importers: [{ path: 'src/api/routes/a.ts', typeOnly: true }],
        viaIntroducers: [],
      },
    });
    expect(guardScaFalsePositiveWithoutUsage(fp, typeOnly as never)).toBe(fp);
  });

  it('TP/INC no se tocan; no-SCA no se toca', () => {
    const tp: TriageVerdict = { ...fp, classification: 'true_positive' };
    expect(
      guardScaFalsePositiveWithoutUsage(tp, makeScaFinding({ usage: undefined }) as never),
    ).toBe(tp);
    const inc: TriageVerdict = { ...fp, classification: 'inconclusive' };
    expect(guardScaFalsePositiveWithoutUsage(inc, makeScaFinding() as never)).toBe(inc);
    expect(guardScaFalsePositiveWithoutUsage(fp, makeFinding() as never)).toBe(fp);
    expect(guardScaFalsePositiveWithoutUsage(fp, undefined)).toBe(fp);
  });

  it('end-to-end via runAgent: sin usage → INC; runtime sin busqueda → INC; condicion ausente → FP', async () => {
    const llm: LlmClient = {
      complete: () =>
        Promise.resolve(
          '{"rationale":"The feature search found no schema in any source file, so schema.body.content is not used.","classification":"false_positive","confidence":0.7}',
        ),
    };
    const agent = new TriageAgent({ currentDate: FIXED_DATE });
    const without = await runAgent(agent, makeScaFinding({ usage: undefined }) as never, llm);
    expect(without.classification).toBe('inconclusive');
    const noSearch = await runAgent(agent, makeScaFinding() as never, llm);
    expect(noSearch.classification).toBe('inconclusive');
    const searched = await runAgent(
      agent,
      makeScaFinding({ probeSearch: probeSearch([0]) }) as never,
      llm,
    );
    expect(searched.classification).toBe('false_positive');
    expect(searched.confidence).toBe(0.7);
  });
});
