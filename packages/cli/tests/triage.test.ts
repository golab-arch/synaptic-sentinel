import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ColonyDb, buildFpKnownPheromone } from '@synaptic-sentinel/core';
import type { LlmClient } from '@synaptic-sentinel/agents';
import {
  describeNoLlmCalls,
  describeReTriageOutcome,
  describeStage4Failures,
  runTriageCommand,
  selectStage4Backfill,
} from '../src/commands/triage.js';

/**
 * LlmClient falso: responde segun el agente que pregunta. El Context Agent
 * pide la "exploitability chain" en su system prompt y el Remediation Agent
 * describe el campo "fixedSnippet"; el resto es Triage. (Antes respondia
 * JSON de triage tambien al Remediation Agent, que fallaba en silencio.)
 */
function fakeLlm(): LlmClient {
  return {
    complete: (request) =>
      Promise.resolve(
        request.system.includes('exploitability chain')
          ? '{"summary":"s","entryPoint":"e","sink":"k","exposure":"x"}'
          : request.system.includes('"fixedSnippet"')
            ? '{"summary":"fix","recommendation":"do X"}'
            : '{"classification":"true_positive","confidence":0.8,"rationale":"motivo de prueba"}',
      ),
  };
}

/** Crea un colony.db con un scan y un finding pheromone por fingerprint. */
function seedDb(projectRoot: string, fingerprints: readonly string[]): string {
  // DG-093 A: tests siembran en el nuevo path .sentinel/ (preferred).
  mkdirSync(join(projectRoot, '.sentinel'), { recursive: true });
  const db = ColonyDb.open(join(projectRoot, '.sentinel', 'colony.db'));
  const scanId = randomUUID();
  db.insertScan({ id: scanId, startedAt: new Date().toISOString() });
  db.insertPheromones(
    fingerprints.map((fingerprint, i) => ({
      id: randomUUID(),
      type: 'finding',
      agentId: 'opengrep',
      scanId,
      payload: {
        id: randomUUID(),
        scanId,
        scoutId: 'opengrep',
        severity: 'high',
        category: 'SAST',
        ruleId: 'r',
        title: `hallazgo-${String(i)}`,
        message: 'mensaje',
        location: { path: `src/f${String(i)}.js`, startLine: 1 },
        complianceRefs: [],
        fingerprint,
        lifecycleState: 'new',
        createdAt: new Date().toISOString(),
      },
      createdAt: new Date().toISOString(),
    })),
  );
  db.close();
  return scanId;
}

/** Abre el colony.db de un proyecto sembrado. */
function openDb(projectRoot: string): ColonyDb {
  return ColonyDb.open(join(projectRoot, '.sentinel', 'colony.db'));
}

describe('runTriageCommand', () => {
  let root = '';
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('tria los hallazgos del ultimo scan y persiste los veredictos', async () => {
    root = join(tmpdir(), `triage-${randomUUID()}`);
    seedDb(root, ['fp-1', 'fp-2']);

    // DG-131 A Sub-A2: noGroup=true preserva la semántica pre-grouping
    // (cada finding → 1 context call). Sin noGroup, los 2 findings con
    // mismo ruleId 'r' se agrupan y solo el representative obtiene context.
    expect(await runTriageCommand({ path: root, llmClient: fakeLlm(), noGroup: true })).toBe(0);

    const db = openDb(root);
    expect([...db.getTriagedFingerprints()].sort()).toEqual(['fp-1', 'fp-2']);
    // Ambos hallazgos clasificados true_positive => el Context Agent corrio.
    expect(db.getContextExplanations()).toHaveLength(2);
    db.close();
  });

  /**
   * DG-131 A Sub-A2 (Cycle 117 FASE III R20): sin noGroup, findings con
   * mismo ruleId + package se agrupan. Solo el representative obtiene
   * context explanation. Los members reciben verdict propagado con
   * confidence downgrade + rationale suffix.
   */
  it('agrupa findings con mismo ruleId + representative obtiene 1 context call', async () => {
    root = join(tmpdir(), `triage-group-${randomUUID()}`);
    seedDb(root, ['fp-grouped-1', 'fp-grouped-2', 'fp-grouped-3']);

    expect(await runTriageCommand({ path: root, llmClient: fakeLlm() })).toBe(0);

    const db = openDb(root);
    expect([...db.getTriagedFingerprints()].sort()).toEqual([
      'fp-grouped-1',
      'fp-grouped-2',
      'fp-grouped-3',
    ]);
    // Solo el representative obtiene context (no propagado a members).
    expect(db.getContextExplanations()).toHaveLength(1);
    const verdicts = db.getTriageVerdicts();
    expect(verdicts).toHaveLength(3);
    // Todos deben compartir groupId + tener el mismo classification.
    const groupIds = new Set(verdicts.map((v) => v.groupId));
    expect(groupIds.size).toBe(1);
    expect([...groupIds][0]).toBeDefined();
    // Exactly 1 representative + 2 members.
    const reps = verdicts.filter((v) => v.isGroupRepresentative === true);
    const members = verdicts.filter((v) => v.isGroupRepresentative === false);
    expect(reps).toHaveLength(1);
    expect(members).toHaveLength(2);
    // Members tienen confidence downgraded (< representative).
    const repConf = reps[0]?.confidence ?? 0;
    for (const m of members) {
      expect(m.confidence).toBeLessThan(repConf);
    }
    // Members incluyen tag "member N of M" en el rationale.
    for (const m of members) {
      expect(m.rationale).toContain('group');
      expect(m.rationale).toMatch(/member \d+ of 3/);
    }
    db.close();
  });

  it('salta los hallazgos con fp_known (economia de tokens)', async () => {
    root = join(tmpdir(), `triage-${randomUUID()}`);
    const scanId = seedDb(root, ['fp-keep', 'fp-skip']);
    const seeded = openDb(root);
    seeded.insertPheromone(
      buildFpKnownPheromone({ scanId, agentId: 'tester', fingerprint: 'fp-skip' }),
    );
    seeded.close();

    let calls = 0;
    const countingLlm: LlmClient = {
      complete: () => {
        calls += 1;
        // Veredicto false_positive: no dispara el Context Agent, asi el
        // contador refleja solo las llamadas de triage.
        return Promise.resolve(
          '{"classification":"false_positive","confidence":0.5,"rationale":"r"}',
        );
      },
    };
    await runTriageCommand({ path: root, llmClient: countingLlm });

    expect(calls).toBe(1); // solo fp-keep
    const db = openDb(root);
    expect([...db.getTriagedFingerprints()]).toEqual(['fp-keep']);
    db.close();
  });

  it('no vuelve a triar un hallazgo ya triado', async () => {
    root = join(tmpdir(), `triage-${randomUUID()}`);
    seedDb(root, ['fp-1']);
    await runTriageCommand({ path: root, llmClient: fakeLlm() });

    let calls = 0;
    const countingLlm: LlmClient = {
      complete: () => {
        calls += 1;
        // Veredicto false_positive: no dispara el Context Agent, asi el
        // contador refleja solo las llamadas de triage.
        return Promise.resolve(
          '{"classification":"false_positive","confidence":0.5,"rationale":"r"}',
        );
      },
    };
    await runTriageCommand({ path: root, llmClient: countingLlm });
    expect(calls).toBe(0);
  });

  it('--re-triage no usa la colony memory: el modelo configurado re-evalua', async () => {
    root = join(tmpdir(), `triage-retriage-memory-${randomUUID()}`);
    const scanId = seedDb(root, ['fp-1']);
    // Evidencia fuerte (>= umbral 3) de que el patron "SAST:r" es FP.
    const seeded = openDb(root);
    seeded.recordLearningBatch(
      Array.from({ length: 3 }, () => ({ signature: 'SAST:r', classification: 'fp_pattern' })),
      scanId,
    );
    seeded.close();
    let calls = 0;
    const countingLlm: LlmClient = {
      complete: () => {
        calls += 1;
        return Promise.resolve(
          '{"classification":"false_positive","confidence":0.5,"rationale":"r"}',
        );
      },
    };

    // Corrida normal: la memoria pre-clasifica, sin llamada LLM.
    await runTriageCommand({ path: root, llmClient: countingLlm });
    expect(calls).toBe(0);
    let db = openDb(root);
    expect(db.getTriageVerdicts().map((v) => v.agentId)).toEqual(['colony-learning']);
    db.close();

    // Re-triage: la memoria NO pre-clasifica, el modelo se consulta.
    await runTriageCommand({ path: root, llmClient: countingLlm, reTriage: true });
    expect(calls).toBe(1);
    db = openDb(root);
    expect(db.getTriageVerdicts().map((v) => v.agentId)).toEqual(['triage']);
    db.close();
  });

  it('v0.3.24 A3: los SCA no se pre-clasifican por memoria ni le aportan patrones', async () => {
    root = join(tmpdir(), `triage-sca-no-memory-${randomUUID()}`);
    const scanId = seedDirectFastify(root, {
      'src/server.ts': "import Fastify from 'fastify';\nFastify();\n",
    });
    // Evidencia fuerte (>= umbral 3) previa de que "SCA:CVE-2026-92081" es TP.
    const seeded = openDb(root);
    seeded.recordLearningBatch(
      Array.from({ length: 3 }, () => ({
        signature: 'SCA:CVE-2026-92081',
        classification: 'real_pattern' as const,
      })),
      scanId,
    );
    seeded.close();
    let triageCalls = 0;
    const llm: LlmClient = {
      complete: (request) => {
        if (request.system.includes('Plan a code search')) {
          return Promise.resolve('{"probes":[]}');
        }
        if (request.system.includes('TRIAGE')) triageCalls += 1;
        return fakeLlm().complete(request); // triage → true_positive
      },
    };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(await runTriageCommand({ path: root, llmClient: llm, noGroup: true })).toBe(0);
    } finally {
      spy.mockRestore();
    }
    // Corrida normal (sin re-triage): igual se consulta al modelo.
    expect(triageCalls).toBe(1);
    const db = openDb(root);
    const verdicts = db.getTriageVerdicts();
    expect(verdicts.map((v) => [v.agentId, v.classification])).toEqual([
      ['triage', 'true_positive'],
    ]);
    // El TP del modelo no suma evidencia al patron SCA (sigue en 3).
    expect(
      db
        .getLearningRecords()
        .filter((r) => r.patternSignature === 'SCA:CVE-2026-92081')
        .map((r) => r.evidenceCount),
    ).toEqual([3]);
    db.close();
  });

  it('--re-triage conserva el veredicto previo de los hallazgos cuyo triage falla', async () => {
    root = join(tmpdir(), `triage-retriage-keep-${randomUUID()}`);
    seedDb(root, ['fp-0', 'fp-1']);
    // 1ra corrida: ambos TP con context + remediation.
    await runTriageCommand({ path: root, llmClient: fakeLlm(), noGroup: true });
    let db = openDb(root);
    expect(db.getContextExplanations()).toHaveLength(2);
    expect(db.getRemediationSuggestions()).toHaveLength(2);
    db.close();

    // Re-triage: hallazgo-0 pasa a FP; el triage de hallazgo-1 falla.
    const partialLlm: LlmClient = {
      complete: (request) =>
        request.user.includes('hallazgo-1')
          ? Promise.reject(new Error('400 Unsupported parameter'))
          : Promise.resolve('{"classification":"false_positive","confidence":0.7,"rationale":"r"}'),
    };
    const logs: string[] = [];
    const spyLog = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    const spyErr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await runTriageCommand({ path: root, llmClient: partialLlm, noGroup: true, reTriage: true });
    } finally {
      spyLog.mockRestore();
      spyErr.mockRestore();
    }

    db = openDb(root);
    const byFp = new Map(db.getTriageVerdicts().map((v) => [v.fingerprint, v]));
    // fp-0: reemplazado (FP nuevo) y su context/remediation previos se fueron.
    expect(byFp.get('fp-0')?.classification).toBe('false_positive');
    // fp-1: conserva el TP previo con su context + remediation.
    expect(byFp.get('fp-1')?.classification).toBe('true_positive');
    expect(db.getTriageVerdicts()).toHaveLength(2);
    expect(db.getContextExplanations().map((e) => e.fingerprint)).toEqual(['fp-1']);
    expect(db.getRemediationSuggestions().map((r) => r.fingerprint)).toEqual(['fp-1']);
    db.close();
    expect(logs.some((l) => l.includes('1 finding(s) got a new verdict; 1 kept'))).toBe(true);
    // El diff solo cubre el hallazgo con veredicto nuevo, identificado por
    // titulo + ubicacion (no por el prefijo del fingerprint).
    expect(logs).toContain(
      'Scan diff vs previous triage: 0 new, 1 re-classified (1 class, 0 confidence, 0 provider), 0 unchanged.',
    );
    expect(logs.some((l) => l.startsWith('  · re-classified hallazgo-0 — src/f0.js:1 '))).toBe(
      true,
    );
    expect(logs.some((l) => l.includes('hallazgo-1') && l.includes('re-classified'))).toBe(false);
  });

  it('--re-triage que falla entero no borra ningun veredicto', async () => {
    root = join(tmpdir(), `triage-retriage-allfail-${randomUUID()}`);
    seedDb(root, ['fp-0', 'fp-1']);
    await runTriageCommand({ path: root, llmClient: fakeLlm(), noGroup: true });
    const failingLlm: LlmClient = {
      complete: () => Promise.reject(new Error('400 Unsupported parameter')),
    };
    const logs: string[] = [];
    const spyLog = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    try {
      await runTriageCommand({ path: root, llmClient: failingLlm, noGroup: true, reTriage: true });
    } finally {
      spyLog.mockRestore();
    }
    // Sin veredictos nuevos no hay diff (antes repetia el de la corrida previa).
    expect(logs.some((l) => l.startsWith('Scan diff'))).toBe(false);
    const db = openDb(root);
    expect(db.getTriageVerdicts().map((v) => v.classification)).toEqual([
      'true_positive',
      'true_positive',
    ]);
    expect(db.getContextExplanations()).toHaveLength(2);
    expect(db.getRemediationSuggestions()).toHaveLength(2);
    db.close();
  });

  it('detiene el agente de triage en el 1er error fatal (modelo inexistente)', async () => {
    root = join(tmpdir(), `triage-breaker-fatal-${randomUUID()}`);
    seedDb(root, ['fp-0', 'fp-1', 'fp-2', 'fp-3']);
    let calls = 0;
    const llm: LlmClient = {
      complete: () => {
        calls += 1;
        return Promise.reject(
          new Error(
            '404 The model `gpt-does-not-exist` does not exist or you do not have access to it.',
          ),
        );
      },
    };
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    try {
      await runTriageCommand({ path: root, llmClient: llm, noGroup: true });
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(1);
    expect(logs.filter((l) => l.includes('! triage failed for'))).toHaveLength(1);
    const summary = logs.find((l) => l.startsWith('! triage agent stopped ('));
    expect(summary).toContain('3 LLM call(s) skipped');
    expect(summary).toContain('does not exist or you do not have access');
  });

  it('detiene el agente tras 3 errores identicos seguidos (no fatales)', async () => {
    root = join(tmpdir(), `triage-breaker-repeat-${randomUUID()}`);
    seedDb(root, ['fp-0', 'fp-1', 'fp-2', 'fp-3', 'fp-4']);
    let calls = 0;
    const llm: LlmClient = {
      complete: () => {
        calls += 1;
        return Promise.reject(new Error('500 Internal server error'));
      },
    };
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await runTriageCommand({ path: root, llmClient: llm, noGroup: true });
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(3);
  });

  it('cierra con "No LLM calls" solo cuando la corrida no llamo al LLM', async () => {
    root = join(tmpdir(), `triage-nollm-${randomUUID()}`);
    seedDb(root, ['fp-1']);
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    try {
      // 1ra corrida: hay llamadas al LLM → tabla de costo, sin la linea.
      await runTriageCommand({ path: root, llmClient: fakeLlm() });
      expect(logs.some((l) => l.startsWith('No LLM calls'))).toBe(false);
      // 2da corrida: todo ya triado y con context + remediation → 0 calls.
      logs.length = 0;
      await runTriageCommand({ path: root, llmClient: fakeLlm() });
      expect(logs).toContain(
        'No LLM calls in this run (nothing to triage or backfill). Estimated cost: $0.',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('respeta el --limit', async () => {
    root = join(tmpdir(), `triage-${randomUUID()}`);
    seedDb(root, ['fp-1', 'fp-2', 'fp-3']);
    await runTriageCommand({ path: root, llmClient: fakeLlm(), limit: 2 });

    const db = openDb(root);
    expect(db.getTriagedFingerprints().size).toBe(2);
    db.close();
  });

  it('v0.3.24 A2: el prompt SCA trae la evidencia y las lineas de uso leidas del proyecto', async () => {
    root = join(tmpdir(), `triage-sca-${randomUUID()}`);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'server.ts'),
      "import Fastify from 'fastify';\nconst app = Fastify({ logger: true });\n",
    );
    mkdirSync(join(root, '.sentinel'), { recursive: true });
    const seed = ColonyDb.open(join(root, '.sentinel', 'colony.db'));
    const scanId = randomUUID();
    seed.insertScan({ id: scanId, startedAt: new Date().toISOString() });
    seed.insertPheromones([
      {
        id: randomUUID(),
        type: 'finding',
        agentId: 'trivy',
        scanId,
        payload: {
          id: randomUUID(),
          scanId,
          scoutId: 'trivy',
          severity: 'high',
          category: 'SCA',
          ruleId: 'CVE-2026-33806',
          title: 'fastify: schema validation bypass',
          message: 'fastify 5.8.2 is vulnerable (CVE-2026-33806); fixed in 5.8.5.',
          location: { path: 'package-lock.json', startLine: 1 },
          complianceRefs: ['CVE-2026-33806'],
          fingerprint: 'sca-fastify',
          lifecycleState: 'new',
          createdAt: new Date().toISOString(),
          sca: {
            packageName: 'fastify',
            installedVersion: '5.8.2',
            fixVersions: ['5.8.5'],
            packageManager: 'npm',
            usage: {
              importerCount: 1,
              runtimeImporterCount: 1,
              importers: [{ path: 'src/server.ts', trustBoundary: 'startup-config' }],
              viaIntroducers: [],
            },
          },
        },
        createdAt: new Date().toISOString(),
      },
    ]);
    seed.close();

    const triagePrompts: string[] = [];
    const base = fakeLlm();
    const llm: LlmClient = {
      complete: (request) => {
        if (request.system.includes('TRIAGE')) triagePrompts.push(request.user);
        return base.complete(request);
      },
    };
    expect(await runTriageCommand({ path: root, llmClient: llm, noGroup: true })).toBe(0);
    expect(triagePrompts).toHaveLength(1);
    expect(triagePrompts[0]).toContain('Dependency evidence');
    expect(triagePrompts[0]).toContain('  · src/server.ts [startup-config]');
    expect(triagePrompts[0]).toContain("      L1: import Fastify from 'fastify';");
    expect(triagePrompts[0]).toContain('      L2: const app = Fastify({ logger: true });');

    // Las lineas citadas son solo del prompt: el hallazgo persistido no cambia.
    const db = openDb(root);
    const persisted = db
      .getPheromonesByScan(scanId)
      .map((p) => p.payload as { sca?: { usage?: { importers: { excerpt?: unknown }[] } } });
    expect(persisted[0]?.sca?.usage?.importers[0]?.excerpt).toBeUndefined();
    db.close();
  });

  it('v0.3.24 A2b: dependencia directa en runtime → plan, busqueda en el codigo, prompt y guard', async () => {
    root = join(tmpdir(), `triage-sca-probe-${randomUUID()}`);
    seedDirectFastify(root, {
      'src/server.ts':
        "import Fastify from 'fastify';\nconst app = Fastify({ trustProxy: true });\n",
      'src/__tests__/server.test.ts': 'const s = Fastify({ http2: true });\n',
    });
    const triagePrompts: string[] = [];
    let planCalls = 0;
    const llm: LlmClient = {
      complete: (request) => {
        if (request.system.includes('Plan a code search')) {
          planCalls += 1;
          return Promise.resolve(
            '{"probes":[{"condition":"HTTP/2 is enabled","terms":["http2"]},' +
              '{"condition":"trustProxy is configured","terms":["trustProxy"]}]}',
          );
        }
        if (request.system.includes('TRIAGE')) {
          triagePrompts.push(request.user);
          return Promise.resolve(
            '{"rationale":"Feature search: http2 has no occurrences, so the HTTP/2 path is not enabled.",' +
              '"classification":"false_positive","confidence":0.95}',
          );
        }
        return fakeLlm().complete(request);
      },
    };
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    try {
      expect(await runTriageCommand({ path: root, llmClient: llm, noGroup: true })).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(planCalls).toBe(1);
    expect(triagePrompts[0]).toContain(
      "- Feature search (SENTINEL searched 1 non-test source file(s) in this lockfile's scope",
    );
    // El test con http2 no cuenta; trustProxy si aparece en el codigo.
    expect(triagePrompts[0]).toContain('  · HTTP/2 is enabled [http2]: no occurrences.');
    expect(triagePrompts[0]).toContain('  · trustProxy is configured [trustProxy]: 1 line(s)');
    expect(triagePrompts[0]).toContain(
      '      src/server.ts:L2: const app = Fastify({ trustProxy: true });',
    );
    expect(logs).toContain(
      '    feature search: 2 condition(s), 1 with no occurrences in 1 file(s)',
    );

    const db = openDb(root);
    const verdict = db.getTriageVerdicts()[0];
    expect(verdict?.classification).toBe('false_positive');
    expect(verdict?.confidence).toBe(0.8); // MAX_PROBE_DISMISSAL_CONFIDENCE
    // La busqueda es solo del prompt: el hallazgo persistido no cambia.
    const persisted = db.getPheromonesByScan(db.getTriageVerdicts()[0]?.scanId ?? '');
    expect((persisted[0]?.payload as { sca?: { probeSearch?: unknown } }).sca?.probeSearch).toBe(
      undefined,
    );
    db.close();
  });

  it('v0.3.24 A2b: si el plan falla, se tria sin busqueda y el guard impide el descarte', async () => {
    root = join(tmpdir(), `triage-sca-probe-fail-${randomUUID()}`);
    seedDirectFastify(root, { 'src/server.ts': "import Fastify from 'fastify';\nFastify();\n" });
    const triagePrompts: string[] = [];
    const llm: LlmClient = {
      complete: (request) => {
        if (request.system.includes('Plan a code search')) {
          return Promise.resolve('I cannot help with that.');
        }
        triagePrompts.push(request.user);
        return Promise.resolve(
          '{"rationale":"Not used.","classification":"false_positive","confidence":0.9}',
        );
      },
    };
    const warns: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((msg: unknown) => {
      warns.push(String(msg));
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(await runTriageCommand({ path: root, llmClient: llm, noGroup: true })).toBe(0);
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
    }
    expect(warns.some((w) => w.startsWith('    feature search skipped for CVE-2026-92081'))).toBe(
      true,
    );
    expect(triagePrompts[0]).not.toContain('Feature search');
    const db = openDb(root);
    expect(db.getTriageVerdicts()[0]?.classification).toBe('inconclusive');
    db.close();
  });

  it('falla si no hay colony.db en el proyecto', async () => {
    root = join(tmpdir(), `triage-${randomUUID()}`);
    mkdirSync(root, { recursive: true });
    expect(await runTriageCommand({ path: root, llmClient: fakeLlm() })).toBe(1);
  });
});

/**
 * v0.3.24 A2b: proyecto con archivos fuente y un hallazgo SCA de fastify
 * como dependencia directa cargada en runtime (candidato a busqueda).
 */
function seedDirectFastify(projectRoot: string, files: Record<string, string>): string {
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(projectRoot, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, text);
  }
  mkdirSync(join(projectRoot, '.sentinel'), { recursive: true });
  const seed = ColonyDb.open(join(projectRoot, '.sentinel', 'colony.db'));
  const scanId = randomUUID();
  seed.insertScan({ id: scanId, startedAt: new Date().toISOString() });
  seed.insertPheromones([
    {
      id: randomUUID(),
      type: 'finding',
      agentId: 'trivy',
      scanId,
      payload: {
        id: randomUUID(),
        scanId,
        scoutId: 'trivy',
        severity: 'high',
        category: 'SCA',
        ruleId: 'CVE-2026-92081',
        title: 'fastify: crash via reply.trailer over HTTP/2',
        message: 'fastify 5.8.2 is vulnerable (CVE-2026-92081); fixed in 5.8.5.',
        location: { path: 'package-lock.json', startLine: 1 },
        complianceRefs: ['CVE-2026-92081'],
        fingerprint: 'sca-fastify-http2',
        lifecycleState: 'new',
        createdAt: new Date().toISOString(),
        sca: {
          packageName: 'fastify',
          installedVersion: '5.8.2',
          fixVersions: ['5.8.5'],
          packageManager: 'npm',
          advisoryDescription: 'Servers with HTTP/2 enabled that call reply.trailer() can crash.',
          dependencyContext: {
            directness: 'direct',
            pinnedBy: [],
            hasSiblingFixedCopy: false,
            introducedBy: [],
          },
          usage: {
            importerCount: 1,
            runtimeImporterCount: 1,
            importers: [{ path: 'src/server.ts' }],
            viaIntroducers: [],
          },
        },
      },
      createdAt: new Date().toISOString(),
    },
  ]);
  seed.close();
  return scanId;
}

/** LlmClient que cuenta las llamadas por agente (por su system prompt). */
function countingStage4Llm(opts: { failRemediation?: boolean } = {}): {
  llm: LlmClient;
  calls: { triage: number; context: number; remediation: number };
} {
  const calls = { triage: 0, context: 0, remediation: 0 };
  const llm: LlmClient = {
    complete: (request) => {
      if (request.system.includes('exploitability chain')) {
        calls.context += 1;
        return Promise.resolve('{"summary":"s","entryPoint":"e","sink":"k","exposure":"x"}');
      }
      if (request.system.includes('"fixedSnippet"')) {
        calls.remediation += 1;
        if (opts.failRemediation === true) {
          return Promise.reject(new Error('404 model not found'));
        }
        return Promise.resolve('{"summary":"fix it","recommendation":"do X"}');
      }
      calls.triage += 1;
      return Promise.resolve('{"classification":"true_positive","confidence":0.8,"rationale":"r"}');
    },
  };
  return { llm, calls };
}

/** Siembra un veredicto TP previo (sin contexto ni remediacion). */
function seedVerdict(
  projectRoot: string,
  scanId: string,
  fingerprint: string,
  extra: { groupId?: string; isGroupRepresentative?: boolean } = {},
): void {
  const db = openDb(projectRoot);
  db.insertTriageVerdicts([
    {
      id: randomUUID(),
      scanId,
      fingerprint,
      classification: 'true_positive',
      confidence: 0.9,
      rationale: 'previous run',
      agentId: 'triage',
      ...extra,
      createdAt: new Date().toISOString(),
    },
  ]);
  db.close();
}

describe('runTriageCommand — backfill del Stage 4', () => {
  let root = '';
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('genera contexto + remediacion faltantes de un TP previo SIN re-triarlo', async () => {
    root = join(tmpdir(), `triage-backfill-${randomUUID()}`);
    const scanId = seedDb(root, ['fp-tp']);
    seedVerdict(root, scanId, 'fp-tp');
    const { llm, calls } = countingStage4Llm();

    expect(await runTriageCommand({ path: root, llmClient: llm })).toBe(0);

    expect(calls).toEqual({ triage: 0, context: 1, remediation: 1 });
    const db = openDb(root);
    expect(db.getRemediationSuggestions().map((r) => r.fingerprint)).toEqual(['fp-tp']);
    expect(db.getContextExplanations().map((e) => e.fingerprint)).toEqual(['fp-tp']);
    // El veredicto existente no se toca.
    expect(db.getTriageVerdicts()).toHaveLength(1);
    db.close();
  });

  it('solo pide la pieza faltante (contexto presente → solo remediacion)', async () => {
    root = join(tmpdir(), `triage-backfill-partial-${randomUUID()}`);
    const scanId = seedDb(root, ['fp-tp']);
    seedVerdict(root, scanId, 'fp-tp');
    const db0 = openDb(root);
    db0.insertContextExplanations([
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-tp',
        summary: 's',
        entryPoint: 'e',
        sink: 'k',
        exposure: 'x',
        agentId: 'context',
        createdAt: new Date().toISOString(),
      },
    ]);
    db0.close();
    const { llm, calls } = countingStage4Llm();

    await runTriageCommand({ path: root, llmClient: llm });

    expect(calls).toEqual({ triage: 0, context: 0, remediation: 1 });
  });

  it('no hace backfill de miembros de grupo (heredan del representante)', async () => {
    root = join(tmpdir(), `triage-backfill-group-${randomUUID()}`);
    const scanId = seedDb(root, ['fp-member']);
    seedVerdict(root, scanId, 'fp-member', { groupId: 'g1', isGroupRepresentative: false });
    const { llm, calls } = countingStage4Llm();

    await runTriageCommand({ path: root, llmClient: llm });

    expect(calls).toEqual({ triage: 0, context: 0, remediation: 0 });
  });

  it('avisa en un resumen cuando la remediacion falla para todos los TP', async () => {
    root = join(tmpdir(), `triage-backfill-fail-${randomUUID()}`);
    const scanId = seedDb(root, ['fp-a', 'fp-b']);
    seedVerdict(root, scanId, 'fp-a');
    seedVerdict(root, scanId, 'fp-b');
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    const { llm, calls } = countingStage4Llm({ failRemediation: true });

    try {
      expect(await runTriageCommand({ path: root, llmClient: llm })).toBe(0);
    } finally {
      spy.mockRestore();
    }

    // "404 model not found" es fatal: el agente se detiene en el 1er fallo y
    // el 2do TP se omite (sin llamada). El resumen muestra la causa real.
    expect(calls.remediation).toBe(1);
    expect(logs.some((l) => l.startsWith('  ! remediation agent stopped: the model'))).toBe(true);
    const summary = logs.find((l) => l.startsWith('! remediation failed for ALL 1/1'));
    expect(summary).toContain('(+1 skipped after the agent was stopped)');
    expect(summary).toContain('Provider error: 404 model not found.');
    const db = openDb(root);
    expect(db.getRemediationSuggestions()).toHaveLength(0);
    expect(db.getContextExplanations()).toHaveLength(2);
    db.close();
  });
});

type BackfillFinding = Parameters<typeof selectStage4Backfill>[0][number];
type BackfillVerdict = Parameters<typeof selectStage4Backfill>[1][number];

describe('selectStage4Backfill', () => {
  const finding = (fingerprint: string): BackfillFinding =>
    ({ fingerprint, title: fingerprint }) as unknown as BackfillFinding;
  const verdict = (
    fingerprint: string,
    classification: 'true_positive' | 'false_positive' | 'inconclusive',
  ): BackfillVerdict => ({
    id: randomUUID(),
    scanId: 's',
    fingerprint,
    classification,
    confidence: 0.9,
    rationale: 'r',
    agentId: 'triage',
    createdAt: new Date().toISOString(),
  });

  it('el veredicto mas reciente manda (TP luego FP → no es candidato)', () => {
    const out = selectStage4Backfill(
      [finding('fp-1')],
      [verdict('fp-1', 'true_positive'), verdict('fp-1', 'false_positive')],
      new Set(),
      new Set(),
      new Set(),
    );
    expect(out).toEqual([]);
  });

  it('excluye FP conocidos / triados en esta corrida y marca solo lo faltante', () => {
    const out = selectStage4Backfill(
      [finding('fp-1'), finding('fp-2'), finding('fp-3')],
      [
        verdict('fp-1', 'true_positive'),
        verdict('fp-2', 'true_positive'),
        verdict('fp-3', 'true_positive'),
      ],
      new Set(['fp-1']),
      new Set(),
      new Set(['fp-3']),
    );
    expect(out.map((c) => [c.finding.fingerprint, c.needsContext, c.needsRemediation])).toEqual([
      ['fp-1', false, true],
      ['fp-2', true, true],
    ]);
  });
});

describe('describeReTriageOutcome', () => {
  it('distingue entre sin fallos y hallazgos que conservaron el veredicto previo', () => {
    expect(describeReTriageOutcome(96, 0)).toBe(
      'Re-triage outcome: 96 finding(s) got a new verdict; none kept a previous verdict due to a failure.',
    );
    expect(describeReTriageOutcome(0, 81)).toContain(
      '0 finding(s) got a new verdict; 81 kept their previous verdict because their triage failed',
    );
  });
});

describe('describeNoLlmCalls', () => {
  it('menciona la colony memory solo cuando pre-clasifico algo', () => {
    expect(describeNoLlmCalls(0)).toBe(
      'No LLM calls in this run (nothing to triage or backfill). Estimated cost: $0.',
    );
    expect(describeNoLlmCalls(3)).toBe(
      'No LLM calls in this run (3 finding(s) pre-classified from colony memory; ' +
        'nothing else to triage or backfill). Estimated cost: $0.',
    );
  });
});

describe('describeStage4Failures', () => {
  it('sin fallos → undefined; todos fallan → "ALL" + provider', () => {
    expect(
      describeStage4Failures('remediation', { attempts: 3, failures: 0 }, 'x/y'),
    ).toBeUndefined();
    const msg = describeStage4Failures(
      'remediation',
      { attempts: 3, failures: 3 },
      'anthropic/deepseek-v4-pro',
    );
    expect(msg).toContain('ALL 3/3');
    expect(msg).toContain('anthropic/deepseek-v4-pro');
    expect(describeStage4Failures('context', { attempts: 3, failures: 1 }, 'p')).toContain(
      'failed for 1/3',
    );
  });
});
