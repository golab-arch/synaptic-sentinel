import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { ColonyDb } from '../../src/colony/colony-db.js';
import { buildFpKnownPheromone } from '../../src/types/fp-known.js';
import { scaFingerprintSet } from '../../src/coordinator/sca-reachability.js';

/** Construye un scan valido de base. */
function makeScan(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: randomUUID(), startedAt: new Date().toISOString(), ...overrides };
}

/** Construye una feromona valida de base, asociada a `scanId`. */
function makePheromone(
  scanId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: randomUUID(),
    type: 'finding',
    agentId: 'opengrep',
    scanId,
    payload: { findingId: 'f-1' },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('ColonyDb (base en memoria)', () => {
  it('aplica el schema y expone la version', () => {
    const db = ColonyDb.open(':memory:');
    expect(db.getSchemaVersion()).toBe('7');
    db.close();
  });

  it('inserta y recupera un scan', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const fetched = db.getScan(String(scan['id']));
    expect(fetched?.id).toBe(scan['id']);
    expect(fetched?.finishedAt).toBeUndefined();
    db.close();
  });

  it('completeScan marca el scan como finalizado', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const finishedAt = new Date().toISOString();
    db.completeScan(String(scan['id']), finishedAt, { scoutsRun: 1 });
    expect(db.getScan(String(scan['id']))?.finishedAt).toBe(finishedAt);
    db.close();
  });

  it('inserta un lote de feromonas y las recupera por scan', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertPheromones([
      makePheromone(scanId, { payload: { findingId: 'f-1' } }),
      makePheromone(scanId, { payload: { findingId: 'f-2' } }),
    ]);
    const rows = db.getPheromonesByScan(scanId);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.decayRate).toBe(0.1); // default del schema
    expect(rows[0]?.payload).toEqual({ findingId: 'f-1' });
    db.close();
  });

  it('filtra feromonas por target y por tipo', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertPheromone(makePheromone(scanId, { targetPath: 'src/a.ts', type: 'finding' }));
    db.insertPheromone(makePheromone(scanId, { targetPath: 'src/a.ts', type: 'fp_known' }));
    expect(db.getPheromonesByTarget('src/a.ts')).toHaveLength(2);
    expect(db.getPheromonesByTarget('src/a.ts', 'fp_known')).toHaveLength(1);
    db.close();
  });

  it('rechaza una feromona con un tipo invalido (validacion zod)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    expect(() =>
      db.insertPheromone(makePheromone(String(scan['id']), { type: 'rumor' })),
    ).toThrow();
    db.close();
  });

  it('rechaza una feromona cuyo scan no existe (foreign key)', () => {
    const db = ColonyDb.open(':memory:');
    expect(() => db.insertPheromone(makePheromone(randomUUID()))).toThrow();
    db.close();
  });
});

describe('ColonyDb.getKnownFingerprints', () => {
  it('devuelve un set vacio cuando no hay feromonas', () => {
    const db = ColonyDb.open(':memory:');
    expect(db.getKnownFingerprints('finding').size).toBe(0);
    db.close();
  });

  it('extrae payload.fingerprint solo de las feromonas del tipo pedido', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertPheromones([
      makePheromone(scanId, { payload: { fingerprint: 'fp-a' } }),
      makePheromone(scanId, { payload: { fingerprint: 'fp-b' } }),
    ]);
    db.insertPheromone(
      buildFpKnownPheromone({ scanId, agentId: 'tester', fingerprint: 'fp-falso' }),
    );

    expect([...db.getKnownFingerprints('finding')].sort()).toEqual(['fp-a', 'fp-b']);
    expect([...db.getKnownFingerprints('fp_known')]).toEqual(['fp-falso']);
    db.close();
  });

  it('ignora las feromonas sin fingerprint en el payload', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    // payload sin `fingerprint` (forma valida de un Pheromone, payload libre).
    db.insertPheromone(makePheromone(String(scan['id']), { payload: { findingId: 'f-1' } }));
    expect(db.getKnownFingerprints('finding').size).toBe(0);
    db.close();
  });
});

describe('ColonyDb - triage verdicts (schema v2)', () => {
  /** Construye un veredicto de triage valido de base. */
  function makeVerdict(
    scanId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: randomUUID(),
      scanId,
      fingerprint: 'fp-1',
      classification: 'true_positive',
      confidence: 0.9,
      rationale: 'riesgo real',
      agentId: 'triage',
      createdAt: new Date().toISOString(),
      ...overrides,
    };
  }

  it('inserta veredictos de triage y expone sus fingerprints', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertTriageVerdicts([
      makeVerdict(scanId, { fingerprint: 'fp-a' }),
      makeVerdict(scanId, { fingerprint: 'fp-b', classification: 'false_positive' }),
    ]);
    expect([...db.getTriagedFingerprints()].sort()).toEqual(['fp-a', 'fp-b']);
    db.close();
  });

  it('getTriagedFingerprints es vacio sin veredictos', () => {
    const db = ColonyDb.open(':memory:');
    expect(db.getTriagedFingerprints().size).toBe(0);
    db.close();
  });

  it('getLatestScanId devuelve el scan mas reciente', () => {
    const db = ColonyDb.open(':memory:');
    expect(db.getLatestScanId()).toBeUndefined();
    const older = randomUUID();
    const newer = randomUUID();
    db.insertScan(makeScan({ id: older, startedAt: '2026-05-21T10:00:00.000Z' }));
    db.insertScan(makeScan({ id: newer, startedAt: '2026-05-21T12:00:00.000Z' }));
    expect(db.getLatestScanId()).toBe(newer);
    db.close();
  });

  it('rechaza un veredicto con confianza fuera de rango (validacion zod)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    expect(() =>
      db.insertTriageVerdicts([makeVerdict(String(scan['id']), { confidence: 5 })]),
    ).toThrow();
    db.close();
  });

  it('getTriageVerdicts devuelve los registros insertados', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    db.insertTriageVerdicts([
      makeVerdict(String(scan['id']), { fingerprint: 'fp-a', rationale: 'motivo a' }),
    ]);
    const verdicts = db.getTriageVerdicts();
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]?.fingerprint).toBe('fp-a');
    expect(verdicts[0]?.rationale).toBe('motivo a');
    db.close();
  });
});

describe('ColonyDb - context explanations (schema v3)', () => {
  /** Construye una explicacion de contexto valida de base. */
  function makeExplanation(
    scanId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: randomUUID(),
      scanId,
      fingerprint: 'fp-1',
      summary: 'eval sobre entrada del usuario',
      entryPoint: 'req.query.expr',
      sink: 'eval()',
      exposure: 'ejecucion de codigo arbitrario',
      agentId: 'context',
      createdAt: new Date().toISOString(),
      ...overrides,
    };
  }

  it('inserta explicaciones de contexto y las recupera', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    db.insertContextExplanations([
      makeExplanation(String(scan['id']), { fingerprint: 'fp-a', sink: 'exec()' }),
    ]);
    const explanations = db.getContextExplanations();
    expect(explanations).toHaveLength(1);
    expect(explanations[0]?.fingerprint).toBe('fp-a');
    expect(explanations[0]?.sink).toBe('exec()');
    db.close();
  });

  it('getContextExplanations es vacio sin explicaciones', () => {
    const db = ColonyDb.open(':memory:');
    expect(db.getContextExplanations()).toHaveLength(0);
    db.close();
  });

  it('rechaza una explicacion con un campo vacio (validacion zod)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    expect(() =>
      db.insertContextExplanations([makeExplanation(String(scan['id']), { sink: '' })]),
    ).toThrow();
    db.close();
  });
});

describe('ColonyDb - remediation suggestions (schema v4)', () => {
  /** Construye una sugerencia de remediacion valida de base. */
  function makeSuggestion(
    scanId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: randomUUID(),
      scanId,
      fingerprint: 'fp-1',
      summary: 'parametrizar la consulta',
      recommendation: 'usar consultas preparadas en vez de concatenar el input',
      agentId: 'remediation',
      createdAt: new Date().toISOString(),
      ...overrides,
    };
  }

  it('inserta sugerencias de remediacion y las recupera', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    db.insertRemediationSuggestions([
      makeSuggestion(String(scan['id']), { fingerprint: 'fp-a', fixedSnippet: 'q(sql, [id])' }),
    ]);
    const suggestions = db.getRemediationSuggestions();
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.fingerprint).toBe('fp-a');
    expect(suggestions[0]?.fixedSnippet).toBe('q(sql, [id])');
    db.close();
  });

  it('persiste una sugerencia sin fixedSnippet (columna opcional)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    db.insertRemediationSuggestions([makeSuggestion(String(scan['id']))]);
    expect(db.getRemediationSuggestions()[0]?.fixedSnippet).toBeUndefined();
    db.close();
  });

  it('getRemediationSuggestions es vacio sin sugerencias', () => {
    const db = ColonyDb.open(':memory:');
    expect(db.getRemediationSuggestions()).toHaveLength(0);
    db.close();
  });

  it('rechaza una sugerencia con un campo requerido vacio (validacion zod)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    expect(() =>
      db.insertRemediationSuggestions([makeSuggestion(String(scan['id']), { recommendation: '' })]),
    ).toThrow();
    db.close();
  });
});

describe('ColonyDb - learning records (v0.4 §3.5)', () => {
  it('registra un patron nuevo con evidenceCount 1', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    db.recordLearningBatch(
      [{ signature: 'SAST:eval', classification: 'real_pattern' }],
      String(scan['id']),
    );
    const records = db.getLearningRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.patternSignature).toBe('SAST:eval');
    expect(records[0]?.classification).toBe('real_pattern');
    expect(records[0]?.evidenceCount).toBe(1);
    db.close();
  });

  it('acumula evidenceCount al repetir el mismo patron y clasificacion', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.recordLearningBatch(
      [
        { signature: 'SAST:eval', classification: 'real_pattern' },
        { signature: 'SAST:eval', classification: 'real_pattern' },
      ],
      scanId,
    );
    // Segundo lote, como en una corrida de triage posterior.
    db.recordLearningBatch([{ signature: 'SAST:eval', classification: 'real_pattern' }], scanId);
    const records = db.getLearningRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.evidenceCount).toBe(3);
    db.close();
  });

  it('mantiene registros separados por clasificacion del mismo patron', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    db.recordLearningBatch(
      [
        { signature: 'SAST:eval', classification: 'real_pattern' },
        { signature: 'SAST:eval', classification: 'fp_pattern' },
      ],
      String(scan['id']),
    );
    expect(db.getLearningRecords()).toHaveLength(2);
    db.close();
  });

  it('un lote vacio es un no-op y getLearningRecords arranca vacio', () => {
    const db = ColonyDb.open(':memory:');
    db.recordLearningBatch([], 'scan-x');
    expect(db.getLearningRecords()).toHaveLength(0);
    db.close();
  });
});

describe('ColonyDb.getPheromonesByFingerprint', () => {
  it('devuelve las feromonas de cualquier tipo con ese fingerprint', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertPheromone(makePheromone(scanId, { payload: { fingerprint: 'fp-1' } }));
    db.insertPheromone(makePheromone(scanId, { payload: { fingerprint: 'fp-2' } }));
    db.insertPheromone(buildFpKnownPheromone({ scanId, agentId: 't', fingerprint: 'fp-1' }));

    const forFp1 = db.getPheromonesByFingerprint('fp-1');
    expect(forFp1.map((pheromone) => pheromone.type).sort()).toEqual(['finding', 'fp_known']);
    expect(db.getPheromonesByFingerprint('fp-2')).toHaveLength(1);
    expect(db.getPheromonesByFingerprint('fp-ausente')).toHaveLength(0);
    db.close();
  });
});

describe('ColonyDb (base en disco)', () => {
  const dbPath = join(tmpdir(), `colony-test-${randomUUID()}.db`);

  afterEach(() => {
    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  it('persiste los datos entre aperturas sucesivas', () => {
    const scanId = randomUUID();
    const first = ColonyDb.open(dbPath);
    first.insertScan(makeScan({ id: scanId }));
    first.close();

    const second = ColonyDb.open(dbPath);
    expect(second.getScan(scanId)?.id).toBe(scanId);
    second.close();
  });

  describe('ColonyDb.open — diagnóstico defensivo (DG-092 A)', () => {
    it('lanza un error accionable cuando el directorio parent no existe', () => {
      const fakePath = join(tmpdir(), 'does-not-exist-' + randomUUID(), 'colony.db');
      expect(() => ColonyDb.open(fakePath)).toThrow(/parent directory.*does not exist/);
    });

    it('el mensaje de error incluye el path absoluto solicitado', () => {
      const fakePath = join(tmpdir(), 'does-not-exist-' + randomUUID(), 'colony.db');
      const err = (() => {
        try {
          ColonyDb.open(fakePath);
          return null;
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      })();
      expect(err).not.toBeNull();
      // El path completo aparece textual en el mensaje.
      expect(err).toContain(fakePath);
    });

    it(':memory: sigue funcionando sin pre-flight de directorio (legacy contract)', () => {
      // El path-mágico ':memory:' es el contrato de sqlite para una DB en RAM.
      // Pre-flight de directorio NO debe disparar para este caso.
      const db = ColonyDb.open(':memory:');
      expect(db.getSchemaVersion()).toBe('7');
      db.close();
    });
  });

  describe('ColonyDb.open — lock huerfano (colony.db.lock)', () => {
    const lockDbPath = join(tmpdir(), `colony-lock-test-${randomUUID()}.db`);
    const lockPath = `${lockDbPath}.lock`;
    const journalPath = `${lockDbPath}-journal`;
    const TEN_MIN = 10 * 60 * 1000;

    /** Crea una DB valida y simula un proceso muerto con el lock tomado. */
    function seedLockedDb(withJournal = false): void {
      ColonyDb.open(lockDbPath).close();
      mkdirSync(lockPath);
      if (withJournal) writeFileSync(journalPath, '');
    }

    /** Mensaje de error de `ColonyDb.open` (o null si abrio). */
    function openError(options: Parameters<typeof ColonyDb.open>[1]): string | null {
      try {
        ColonyDb.open(lockDbPath, options).close();
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }

    afterEach(() => {
      rmSync(lockPath, { recursive: true, force: true });
      rmSync(journalPath, { force: true });
      rmSync(lockDbPath, { force: true });
    });

    it('recupera un lock viejo sin journal: lo borra, avisa y abre', () => {
      seedLockedDb();
      const warnings: string[] = [];
      const db = ColonyDb.open(lockDbPath, {
        now: () => Date.now() + TEN_MIN,
        onWarning: (m) => warnings.push(m),
      });
      expect(db.getSchemaVersion()).toBe('7');
      db.close();
      expect(existsSync(lockPath)).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(lockPath);
    });

    it('NO toca un lock reciente: error accionable con la ruta exacta', () => {
      seedLockedDb();
      const warnings: string[] = [];
      const err = openError({ onWarning: (m) => warnings.push(m) });
      expect(err).toMatch(/is locked: the lock folder/);
      expect(err).toContain(lockPath);
      expect(err).toContain('database is locked');
      expect(existsSync(lockPath)).toBe(true);
      expect(warnings).toHaveLength(0);
    });

    it('NO toca un lock viejo si hay -journal: avisa que no se borre el journal', () => {
      seedLockedDb(true);
      const err = openError({ now: () => Date.now() + TEN_MIN, onWarning: () => undefined });
      expect(err).toContain(lockPath);
      expect(err).toMatch(/-journal" file is also present.*do NOT/s);
      expect(existsSync(lockPath)).toBe(true);
    });

    it('sin lock no emite avisos', () => {
      const warnings: string[] = [];
      ColonyDb.open(lockDbPath, { onWarning: (m) => warnings.push(m) }).close();
      expect(warnings).toHaveLength(0);
    });
  });

  describe('clearTriageDataForFingerprints + getLatestTriageSessionTimestamp — DG-107 A', () => {
    function seedFullTriageSession(
      db: ColonyDb,
      fingerprints: readonly string[],
    ): {
      scanId: string;
      sessionId: string;
    } {
      const scanId = randomUUID();
      db.insertScan({ id: scanId, startedAt: '2026-05-28T10:00:00.000Z' });
      const sessionId = randomUUID();
      const now = '2026-05-28T11:00:00.000Z';
      db.insertTriageVerdicts(
        fingerprints.map((fp) => ({
          id: randomUUID(),
          scanId,
          fingerprint: fp,
          classification: 'true_positive',
          confidence: 0.9,
          rationale: 'r',
          agentId: 'triage',
          createdAt: now,
        })),
      );
      db.insertContextExplanations(
        fingerprints.map((fp) => ({
          id: randomUUID(),
          scanId,
          fingerprint: fp,
          summary: 's',
          entryPoint: 'e',
          sink: 'k',
          exposure: 'x',
          agentId: 'context',
          createdAt: now,
        })),
      );
      db.insertRemediationSuggestions(
        fingerprints.map((fp) => ({
          id: randomUUID(),
          scanId,
          fingerprint: fp,
          summary: 's',
          recommendation: 'r',
          agentId: 'remediation',
          createdAt: now,
        })),
      );
      db.insertTokenUsages(
        fingerprints.map((fp) => ({
          id: randomUUID(),
          triageSessionId: sessionId,
          scanId,
          fingerprint: fp,
          providerLabel: 'anthropic/claude-haiku',
          agentId: 'triage' as const,
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostUsd: 0.01,
          latencyMs: 1000,
          createdAt: now,
        })),
      );
      return { scanId, sessionId };
    }

    it('borra verdicts + contexts + remediations para los fingerprints dados; preserva fp_known + token_usage', () => {
      const db = ColonyDb.open(':memory:');
      const { scanId } = seedFullTriageSession(db, ['fp-1', 'fp-2', 'fp-3']);
      // mark-fp manual para fp-1 (NO debe perderse)
      db.insertPheromone(buildFpKnownPheromone({ scanId, agentId: 'user', fingerprint: 'fp-1' }));

      const deleted = db.clearTriageDataForFingerprints(['fp-1', 'fp-2', 'fp-3']);

      // 3 verdicts + 3 contexts + 3 remediations = 9 rows
      expect(deleted).toBe(9);
      expect(db.getTriagedFingerprints().size).toBe(0);
      expect(db.getContextExplanations()).toHaveLength(0);
      expect(db.getRemediationSuggestions()).toHaveLength(0);
      // PRESERVADOS:
      expect([...db.getKnownFingerprints('fp_known')]).toContain('fp-1');
      expect(db.getCostHistory(10)).toHaveLength(1); // token_usage rollup intacto
      db.close();
    });

    it('no borra verdicts de fingerprints que NO estan en la lista', () => {
      const db = ColonyDb.open(':memory:');
      seedFullTriageSession(db, ['fp-keep-1', 'fp-clear', 'fp-keep-2']);

      const deleted = db.clearTriageDataForFingerprints(['fp-clear']);

      expect(deleted).toBe(3); // 1 verdict + 1 context + 1 remediation
      expect([...db.getTriagedFingerprints()].sort()).toEqual(['fp-keep-1', 'fp-keep-2']);
      db.close();
    });

    it('devuelve 0 cuando la lista de fingerprints esta vacia (no-op)', () => {
      const db = ColonyDb.open(':memory:');
      seedFullTriageSession(db, ['fp-1']);
      expect(db.clearTriageDataForFingerprints([])).toBe(0);
      expect(db.getTriagedFingerprints().size).toBe(1);
      db.close();
    });

    it('getLatestTriageSessionTimestamp devuelve undefined sin token_usage', () => {
      const db = ColonyDb.open(':memory:');
      expect(db.getLatestTriageSessionTimestamp()).toBeUndefined();
      db.close();
    });

    it('getLatestTriageSessionTimestamp devuelve el created_at mas reciente', () => {
      const db = ColonyDb.open(':memory:');
      const scanId = randomUUID();
      db.insertScan({ id: scanId, startedAt: '2026-05-28T10:00:00.000Z' });
      const sessionId = randomUUID();
      db.insertTokenUsages([
        {
          id: randomUUID(),
          triageSessionId: sessionId,
          scanId,
          fingerprint: 'fp-1',
          providerLabel: 'anthropic/claude-haiku',
          agentId: 'triage',
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostUsd: 0.01,
          latencyMs: 1000,
          createdAt: '2026-05-28T11:00:00.000Z',
        },
        {
          id: randomUUID(),
          triageSessionId: sessionId,
          scanId,
          fingerprint: 'fp-2',
          providerLabel: 'anthropic/claude-haiku',
          agentId: 'triage',
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostUsd: 0.01,
          latencyMs: 1000,
          createdAt: '2026-05-28T14:35:00.000Z', // mas reciente
        },
      ]);
      expect(db.getLatestTriageSessionTimestamp()).toBe('2026-05-28T14:35:00.000Z');
      db.close();
    });
  });

  describe('getCostHistory order — DG-105 A', () => {
    it('ordena por workflow del Brain Layer: triage → context → remediation', () => {
      const db = ColonyDb.open(':memory:');
      const scanId = randomUUID();
      db.insertScan({ id: scanId, startedAt: new Date().toISOString() });
      const sessionId = randomUUID();
      const baseRecord = {
        triageSessionId: sessionId,
        scanId,
        fingerprint: 'fp-test',
        providerLabel: 'anthropic/claude-haiku-4-5-20251001',
        inputTokens: 100,
        outputTokens: 50,
        latencyMs: 1000,
        createdAt: new Date().toISOString(),
      };
      // Inserto en orden REMEDIATION → TRIAGE → CONTEXT a propósito,
      // con distintos cost USD, para garantizar que el orden de salida NO
      // dependa del orden de insercion ni del cost (la SQL antigua los
      // ordenaba por estimated_cost_usd DESC, que producia ordenes
      // contraintuitivos observados empíricamente en captura v0.3.9).
      db.insertTokenUsages([
        {
          id: randomUUID(),
          ...baseRecord,
          agentId: 'remediation',
          estimatedCostUsd: 0.05, // El mas alto — al usar cost DESC seria el primero.
        },
        {
          id: randomUUID(),
          ...baseRecord,
          agentId: 'triage',
          estimatedCostUsd: 0.01,
        },
        {
          id: randomUUID(),
          ...baseRecord,
          agentId: 'context',
          estimatedCostUsd: 0.03,
        },
      ]);
      const rows = db.getCostHistory(10);
      expect(rows.map((r) => r.agentId)).toEqual(['triage', 'context', 'remediation']);
      db.close();
    });

    it('dentro de cada agente, ordena por provider_label estable (multi-provider)', () => {
      const db = ColonyDb.open(':memory:');
      const scanId = randomUUID();
      db.insertScan({ id: scanId, startedAt: new Date().toISOString() });
      const sessionId = randomUUID();
      const baseRecord = {
        triageSessionId: sessionId,
        scanId,
        fingerprint: 'fp-test',
        agentId: 'triage' as const,
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: 0.01,
        latencyMs: 1000,
        createdAt: new Date().toISOString(),
      };
      db.insertTokenUsages([
        { id: randomUUID(), ...baseRecord, providerLabel: 'zzz/last' },
        { id: randomUUID(), ...baseRecord, providerLabel: 'aaa/first' },
        { id: randomUUID(), ...baseRecord, providerLabel: 'mmm/middle' },
      ]);
      const rows = db.getCostHistory(10);
      expect(rows.map((r) => r.providerLabel)).toEqual(['aaa/first', 'mmm/middle', 'zzz/last']);
      db.close();
    });

    it('v0.3.25 #2: billableInputTokens excluye las llamadas sin output (fallidas)', () => {
      const db = ColonyDb.open(':memory:');
      const scanId = randomUUID();
      db.insertScan({ id: scanId, startedAt: new Date().toISOString() });
      const base = {
        triageSessionId: randomUUID(),
        scanId,
        fingerprint: 'fp-test',
        agentId: 'triage' as const,
        providerLabel: 'openai/gpt-6.1-sol',
        estimatedCostUsd: 0,
        latencyMs: 1000,
        createdAt: new Date().toISOString(),
      };
      db.insertTokenUsages([
        { id: randomUUID(), ...base, inputTokens: 1000, outputTokens: 100 },
        { id: randomUUID(), ...base, inputTokens: 2000, outputTokens: 200 },
        { id: randomUUID(), ...base, inputTokens: 500, outputTokens: 0 },
      ]);
      const [row] = db.getCostHistory(10);
      expect(row?.inputTokens).toBe(3500);
      expect(row?.billableInputTokens).toBe(3000);
      expect(row?.outputTokens).toBe(300);
      expect(row?.estimatedCostUsd).toBe(0);
      db.close();
    });
  });
});

/**
 * DG-130 A Sub-A2 (Cycle 116 FASE III): verdict_history append-only cross-scan.
 *
 * Cubre: insert transaccional, query DESC order, batch map, diff buckets
 * (new/reclassified/unchanged), y — el invariante MÁS CRÍTICO — la
 * persistencia del history a través de clearTriageDataForFingerprints
 * (re-triage NO debe borrar el history).
 */
describe('ColonyDb - verdict history (schema v6, DG-130 A Sub-A2)', () => {
  function makeHistoryRecord(
    scanId: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: randomUUID(),
      scanId,
      fingerprint: 'fp-h',
      classification: 'true_positive',
      confidence: 0.8,
      rationale: 'razón',
      providerLabel: 'deepseek/deepseek-v4-flash',
      agentId: 'triage',
      createdAt: new Date().toISOString(),
      ...overrides,
    };
  }

  it('inserta history batch y recupera por fingerprint en orden DESC', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertVerdictHistoryBatch([
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-1',
        confidence: 0.5,
        createdAt: '2026-07-01T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-1',
        classification: 'false_positive',
        confidence: 0.95,
        createdAt: '2026-07-02T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-1',
        classification: 'inconclusive',
        confidence: 0.7,
        createdAt: '2026-07-03T00:00:00.000Z',
      }),
    ]);
    const history = db.getVerdictHistoryForFingerprint('fp-1', 5);
    expect(history).toHaveLength(3);
    // DESC order: la más reciente (fecha mayor) primero.
    expect(history[0]?.confidence).toBe(0.7);
    expect(history[0]?.classification).toBe('inconclusive');
    expect(history[1]?.confidence).toBe(0.95);
    expect(history[2]?.confidence).toBe(0.5);
    db.close();
  });

  it('getVerdictHistoryForFingerprint respeta el limit', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    for (let i = 0; i < 10; i += 1) {
      db.insertVerdictHistoryBatch([
        makeHistoryRecord(scanId, {
          fingerprint: 'fp-x',
          createdAt: new Date(2026, 0, i + 1).toISOString(),
        }),
      ]);
    }
    expect(db.getVerdictHistoryForFingerprint('fp-x', 3)).toHaveLength(3);
    expect(db.getVerdictHistoryForFingerprint('fp-x', 100)).toHaveLength(10);
    db.close();
  });

  it('getVerdictHistoryByFingerprints devuelve mapa cap per-fingerprint', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertVerdictHistoryBatch([
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-a',
        createdAt: '2026-07-01T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-a',
        classification: 'false_positive',
        createdAt: '2026-07-02T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-a',
        classification: 'inconclusive',
        createdAt: '2026-07-03T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-b',
        createdAt: '2026-07-01T00:00:00.000Z',
      }),
    ]);
    const map = db.getVerdictHistoryByFingerprints(['fp-a', 'fp-b', 'fp-missing'], 2);
    // fp-a tiene 3 registros → capped a 2 (los más recientes)
    expect(map.get('fp-a')).toHaveLength(2);
    expect(map.get('fp-a')?.[0]?.classification).toBe('inconclusive'); // más reciente
    expect(map.get('fp-a')?.[1]?.classification).toBe('false_positive');
    // fp-b tiene 1 → 1
    expect(map.get('fp-b')).toHaveLength(1);
    // fp-missing → no entry en el map
    expect(map.has('fp-missing')).toBe(false);
    db.close();
  });

  it('getVerdictDiffAgainstPrevious clasifica en new/reclassified/unchanged', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    // fp-new: solo 1 registro → bucket "new"
    // fp-flip: 2 registros con classification distinta → bucket "reclassified"
    // fp-same: 2 registros con misma classification → bucket "unchanged"
    // fp-orphan: sin ningún registro → excluido del diff
    db.insertVerdictHistoryBatch([
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-new',
        createdAt: '2026-07-03T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-flip',
        classification: 'false_positive',
        createdAt: '2026-07-01T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-flip',
        classification: 'inconclusive',
        createdAt: '2026-07-02T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-same',
        classification: 'true_positive',
        createdAt: '2026-07-01T00:00:00.000Z',
      }),
      makeHistoryRecord(scanId, {
        fingerprint: 'fp-same',
        classification: 'true_positive',
        createdAt: '2026-07-02T00:00:00.000Z',
      }),
    ]);
    const diff = db.getVerdictDiffAgainstPrevious(['fp-new', 'fp-flip', 'fp-same', 'fp-orphan']);
    expect(diff.newFindings).toEqual(['fp-new']);
    expect(diff.reclassified).toHaveLength(1);
    expect(diff.reclassified[0]).toEqual(
      expect.objectContaining({
        fingerprint: 'fp-flip',
        from: 'false_positive',
        to: 'inconclusive',
        reason: 'class-changed',
      }),
    );
    expect(diff.unchanged).toEqual(['fp-same']);
    db.close();
  });

  it('rechaza history record sin providerLabel (validacion zod)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    expect(() =>
      db.insertVerdictHistoryBatch([makeHistoryRecord(scanId, { providerLabel: '' })]),
    ).toThrow();
    db.close();
  });

  it('history persiste a través de clearTriageDataForFingerprints (invariante crítico)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    // Simulamos el flow del CLI: insertar triage verdict + history al mismo tiempo.
    const record = {
      id: randomUUID(),
      scanId,
      fingerprint: 'fp-persist',
      classification: 'false_positive' as const,
      confidence: 0.95,
      rationale: 'no reachable',
      agentId: 'triage',
      createdAt: new Date().toISOString(),
    };
    db.insertTriageVerdicts([record]);
    db.insertVerdictHistoryBatch([{ ...record, providerLabel: 'anthropic/claude-haiku-4-5' }]);
    // Sanity: ambos existen
    expect(db.getTriagedFingerprints()).toContain('fp-persist');
    expect(db.getVerdictHistoryForFingerprint('fp-persist').length).toBe(1);
    // Re-triage flow: clearTriageDataForFingerprints borra triage_verdicts
    const deleted = db.clearTriageDataForFingerprints(['fp-persist']);
    expect(deleted).toBeGreaterThan(0);
    // triage_verdicts vacío
    expect(db.getTriagedFingerprints().has('fp-persist')).toBe(false);
    // verdict_history PRESERVADO — este es el invariante crítico DG-130 A
    expect(db.getVerdictHistoryForFingerprint('fp-persist').length).toBe(1);
    db.close();
  });
});

/**
 * DG-131 A Sub-A2 (Cycle 117 FASE III R20): persistence de groupId +
 * isGroupRepresentative en triage_verdicts + verdict_history schema v7.
 * Aditivo backward-compat (NULL default para findings sin group).
 */
describe('ColonyDb - group metadata persistence (schema v7, DG-131 A Sub-A2)', () => {
  it('persiste groupId + isGroupRepresentative en triage_verdicts + los recupera', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    const groupId = 'group-abc-123';
    db.insertTriageVerdicts([
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-rep',
        classification: 'true_positive',
        confidence: 0.75,
        rationale: 'group representative rationale',
        agentId: 'triage',
        groupId,
        isGroupRepresentative: true,
        createdAt: new Date().toISOString(),
      },
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-member',
        classification: 'true_positive',
        confidence: 0.675,
        rationale: 'group representative rationale [group SCA:x, member 2 of 2]',
        agentId: 'triage',
        groupId,
        isGroupRepresentative: false,
        createdAt: new Date().toISOString(),
      },
    ]);
    const verdicts = db.getTriageVerdicts();
    expect(verdicts).toHaveLength(2);
    const rep = verdicts.find((v) => v.fingerprint === 'fp-rep');
    const member = verdicts.find((v) => v.fingerprint === 'fp-member');
    expect(rep?.groupId).toBe(groupId);
    expect(rep?.isGroupRepresentative).toBe(true);
    expect(member?.groupId).toBe(groupId);
    expect(member?.isGroupRepresentative).toBe(false);
    db.close();
  });

  it('findings sin groupId siguen persistiendo (backward-compat)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertTriageVerdicts([
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-solitary',
        classification: 'false_positive',
        confidence: 0.9,
        rationale: 'ungrouped rationale',
        agentId: 'triage',
        createdAt: new Date().toISOString(),
      },
    ]);
    const verdicts = db.getTriageVerdicts();
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]?.groupId).toBeUndefined();
    expect(verdicts[0]?.isGroupRepresentative).toBeUndefined();
    db.close();
  });

  it('DG-132 A: reclassified reason precedence class > provider > confidence + delta metrics', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    // Setup 4 fingerprints con distintos reclassification reasons:
    // fp-class: class changed (TP → FP)
    // fp-provider: same class, diff provider
    // fp-confidence: same class + provider, confidence delta >= 0.15
    // fp-unchanged: same class + provider + confidence
    db.insertVerdictHistoryBatch([
      // fp-class prior
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-class',
        classification: 'true_positive',
        confidence: 0.9,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      // fp-class current (class flipped)
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-class',
        classification: 'false_positive',
        confidence: 0.9,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-02T00:00:00.000Z',
      },
      // fp-provider prior
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-provider',
        classification: 'true_positive',
        confidence: 0.8,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      // fp-provider current (only provider changed)
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-provider',
        classification: 'true_positive',
        confidence: 0.8,
        rationale: 'r',
        providerLabel: 'anthropic/y',
        agentId: 'triage',
        createdAt: '2026-07-02T00:00:00.000Z',
      },
      // fp-confidence prior
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-confidence',
        classification: 'inconclusive',
        confidence: 0.9,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      // fp-confidence current (delta 0.30)
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-confidence',
        classification: 'inconclusive',
        confidence: 0.6,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-02T00:00:00.000Z',
      },
      // fp-unchanged prior
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-unchanged',
        classification: 'true_positive',
        confidence: 0.75,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-unchanged',
        classification: 'true_positive',
        confidence: 0.78,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-02T00:00:00.000Z',
      },
    ]);
    const diff = db.getVerdictDiffAgainstPrevious([
      'fp-class',
      'fp-provider',
      'fp-confidence',
      'fp-unchanged',
    ]);
    expect(diff.reclassified).toHaveLength(3);
    expect(diff.unchanged).toEqual(['fp-unchanged']);
    const byFp = new Map(diff.reclassified.map((r) => [r.fingerprint, r]));
    expect(byFp.get('fp-class')?.reason).toBe('class-changed');
    expect(byFp.get('fp-class')?.from).toBe('true_positive');
    expect(byFp.get('fp-class')?.to).toBe('false_positive');
    expect(byFp.get('fp-provider')?.reason).toBe('provider-changed');
    expect(byFp.get('fp-provider')?.fromProvider).toBe('deepseek/x');
    expect(byFp.get('fp-provider')?.toProvider).toBe('anthropic/y');
    expect(byFp.get('fp-confidence')?.reason).toBe('confidence-delta');
    expect(byFp.get('fp-confidence')?.confidenceDelta).toBeCloseTo(0.3, 5);
    db.close();
  });

  it('DG-132 A: confidence-delta threshold configurable (default 0.15 vs custom)', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    db.insertVerdictHistoryBatch([
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-x',
        classification: 'inconclusive',
        confidence: 0.9,
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-01T00:00:00.000Z',
      },
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-x',
        classification: 'inconclusive',
        confidence: 0.8, // delta 0.10 — below default 0.15, above custom 0.05
        rationale: 'r',
        providerLabel: 'deepseek/x',
        agentId: 'triage',
        createdAt: '2026-07-02T00:00:00.000Z',
      },
    ]);
    const diffDefault = db.getVerdictDiffAgainstPrevious(['fp-x']);
    expect(diffDefault.reclassified).toHaveLength(0);
    expect(diffDefault.unchanged).toEqual(['fp-x']);
    const diffLower = db.getVerdictDiffAgainstPrevious(['fp-x'], {
      confidenceDeltaThreshold: 0.05,
    });
    expect(diffLower.reclassified).toHaveLength(1);
    expect(diffLower.reclassified[0]?.reason).toBe('confidence-delta');
    db.close();
  });

  it('v0.3.24 A5a: entre dos SCA inconclusos el cambio de confianza no cuenta', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    const row = (
      fingerprint: string,
      classification: 'inconclusive' | 'false_positive',
      confidence: number,
      createdAt: string,
    ) => ({
      id: randomUUID(),
      scanId,
      fingerprint,
      classification,
      confidence,
      rationale: 'r',
      providerLabel: 'openai/x',
      agentId: 'triage' as const,
      createdAt,
    });
    const before = '2026-07-01T00:00:00.000Z';
    const after = '2026-07-02T00:00:00.000Z';
    db.insertVerdictHistoryBatch([
      // SCA INC 0.70 → INC 0.98: solo cambió la confianza → unchanged.
      row('fp-sca-inc', 'inconclusive', 0.7, before),
      row('fp-sca-inc', 'inconclusive', 0.98, after),
      // SCA FP 0.80 → INC 0.98: cambió la clase → sigue contando.
      row('fp-sca-class', 'false_positive', 0.8, before),
      row('fp-sca-class', 'inconclusive', 0.98, after),
      // SAST INC 0.70 → INC 0.98: no es SCA → sigue contando.
      row('fp-sast-inc', 'inconclusive', 0.7, before),
      row('fp-sast-inc', 'inconclusive', 0.98, after),
    ]);
    const fps = ['fp-sca-inc', 'fp-sca-class', 'fp-sast-inc'];
    const diff = db.getVerdictDiffAgainstPrevious(fps, {
      scaFingerprints: scaFingerprintSet([
        { category: 'SCA', fingerprint: 'fp-sca-inc' },
        { category: 'SCA', fingerprint: 'fp-sca-class' },
        { category: 'SAST', fingerprint: 'fp-sast-inc' },
      ]),
    });
    expect(diff.unchanged).toEqual(['fp-sca-inc']);
    const byFp = new Map(diff.reclassified.map((r) => [r.fingerprint, r.reason]));
    expect(byFp.get('fp-sca-class')).toBe('class-changed');
    expect(byFp.get('fp-sast-inc')).toBe('confidence-delta');
    // Sin la opcion, el comportamiento previo se mantiene.
    expect(db.getVerdictDiffAgainstPrevious(fps).reclassified).toHaveLength(3);
    db.close();
  });

  it('verdict_history preserva groupId + isGroupRepresentative cross-scan', () => {
    const db = ColonyDb.open(':memory:');
    const scan = makeScan();
    db.insertScan(scan);
    const scanId = String(scan['id']);
    const groupId = 'group-persist-xyz';
    db.insertVerdictHistoryBatch([
      {
        id: randomUUID(),
        scanId,
        fingerprint: 'fp-h-rep',
        classification: 'true_positive',
        confidence: 0.75,
        rationale: 'rep rationale',
        providerLabel: 'deepseek/deepseek-v4-flash',
        agentId: 'triage',
        groupId,
        isGroupRepresentative: true,
        createdAt: '2026-07-04T18:00:00.000Z',
      },
    ]);
    const history = db.getVerdictHistoryForFingerprint('fp-h-rep');
    expect(history).toHaveLength(1);
    expect(history[0]?.groupId).toBe(groupId);
    expect(history[0]?.isGroupRepresentative).toBe(true);
    db.close();
  });
});
