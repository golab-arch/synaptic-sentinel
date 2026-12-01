import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTomo } from '../src/tomo.js';

/** Carga un fixture JSON de la carpeta tests/fixtures. */
function loadFixture(name: string): unknown {
  const path = fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8'));
}

describe('parseTomo', () => {
  it('parsea un tomo real e ignora los campos fuera del contrato minimo', () => {
    const tomo = parseTomo(loadFixture('tomo.sample.json'));

    expect(tomo.summary.scanId).toBe('scan-xyz');
    expect(tomo.summary.status).toBe('ok');
    expect(tomo.findings).toHaveLength(2);

    const first = tomo.findings[0];
    if (!first) throw new Error('se esperaba un finding');
    expect(first.severity).toBe('high');
    expect(first.location.path).toBe('src/vuln.js');
    expect(first.location.startColumn).toBe(10);
    expect(first.lifecycleState).toBe('new');
    expect(tomo.findings[1]?.lifecycleState).toBe('known');

    // metadata/integrity quedan fuera del subconjunto que valida la extension.
    expect((tomo as Record<string, unknown>)['metadata']).toBeUndefined();
    expect((tomo as Record<string, unknown>)['integrity']).toBeUndefined();
  });

  it('aplica el default lifecycleState=new si el finding no lo trae', () => {
    const tomo = parseTomo({
      summary: { scanId: 's', status: 'ok', totalFindings: 1 },
      findings: [
        {
          severity: 'low',
          category: 'SAST',
          ruleId: 'r',
          title: 't',
          message: 'm',
          location: { path: 'a.js', startLine: 3 },
          fingerprint: 'fp-x',
        },
      ],
    });
    expect(tomo.findings[0]?.lifecycleState).toBe('new');
  });

  it('conserva el veredicto de triage cuando el finding lo trae', () => {
    const tomo = parseTomo({
      summary: { scanId: 's', status: 'ok', totalFindings: 1 },
      findings: [
        {
          severity: 'high',
          category: 'SAST',
          ruleId: 'r',
          title: 't',
          message: 'm',
          location: { path: 'a.js', startLine: 1 },
          fingerprint: 'fp-1',
          triage: { classification: 'false_positive', confidence: 0.9, rationale: 'sin riesgo' },
        },
      ],
    });
    expect(tomo.findings[0]?.triage?.classification).toBe('false_positive');
    expect(tomo.findings[0]?.triage?.rationale).toBe('sin riesgo');
  });

  it('v0.3.24 A4: conserva scaReachability cuando la CLI lo emite', () => {
    const tomo = parseTomo({
      summary: { scanId: 's', status: 'ok', totalFindings: 1 },
      findings: [
        {
          severity: 'high',
          category: 'SCA',
          ruleId: 'CVE-1',
          title: 't',
          message: 'm',
          location: { path: 'package-lock.json', startLine: 1 },
          fingerprint: 'fp-1',
          triage: { classification: 'inconclusive', confidence: 0.97, rationale: 'r' },
          scaReachability: { status: 'not_established', evidence: 'Direct dependency.' },
        },
      ],
    });
    expect(tomo.findings[0]?.scaReachability).toEqual({
      status: 'not_established',
      evidence: 'Direct dependency.',
    });
  });

  it('conserva el contexto y la remediacion del Brain Layer cuando el finding los trae', () => {
    const tomo = parseTomo({
      summary: { scanId: 's', status: 'ok', totalFindings: 1 },
      findings: [
        {
          severity: 'high',
          category: 'SAST',
          ruleId: 'r',
          title: 't',
          message: 'm',
          location: { path: 'a.js', startLine: 1 },
          fingerprint: 'fp-1',
          context: {
            summary: 'eval sobre entrada del usuario',
            entryPoint: 'req.query.expr',
            sink: 'eval()',
            exposure: 'ejecucion de codigo arbitrario',
          },
          remediation: {
            summary: 'reemplazar eval por un parser seguro',
            recommendation: 'usar JSON.parse',
            fixedSnippet: 'JSON.parse(input)',
          },
        },
      ],
    });
    expect(tomo.findings[0]?.context?.sink).toBe('eval()');
    expect(tomo.findings[0]?.remediation?.summary).toContain('parser seguro');
    expect(tomo.findings[0]?.remediation?.fixedSnippet).toBe('JSON.parse(input)');
  });

  it('deja context y remediation undefined cuando el finding no los trae', () => {
    const tomo = parseTomo({
      summary: { scanId: 's', status: 'ok', totalFindings: 1 },
      findings: [
        {
          severity: 'high',
          category: 'SAST',
          ruleId: 'r',
          title: 't',
          message: 'm',
          location: { path: 'a.js', startLine: 1 },
          fingerprint: 'fp-1',
        },
      ],
    });
    expect(tomo.findings[0]?.context).toBeUndefined();
    expect(tomo.findings[0]?.remediation).toBeUndefined();
  });

  it('deja triage undefined cuando el finding no lo trae', () => {
    const tomo = parseTomo({
      summary: { scanId: 's', status: 'ok', totalFindings: 1 },
      findings: [
        {
          severity: 'high',
          category: 'SAST',
          ruleId: 'r',
          title: 't',
          message: 'm',
          location: { path: 'a.js', startLine: 1 },
          fingerprint: 'fp-1',
        },
      ],
    });
    expect(tomo.findings[0]?.triage).toBeUndefined();
  });

  it('rechaza un finding sin fingerprint', () => {
    expect(() =>
      parseTomo({
        summary: { scanId: 's', status: 'ok', totalFindings: 1 },
        findings: [
          {
            severity: 'low',
            category: 'SAST',
            ruleId: 'r',
            title: 't',
            message: 'm',
            location: { path: 'a.js', startLine: 1 },
          },
        ],
      }),
    ).toThrow();
  });

  it('rechaza un tomo cuyo finding tiene una severidad invalida', () => {
    expect(() =>
      parseTomo({
        summary: { scanId: 's', status: 'ok', totalFindings: 1 },
        findings: [
          {
            severity: 'catastrofica',
            category: 'SAST',
            ruleId: 'r',
            title: 't',
            message: 'm',
            location: { path: 'a.js', startLine: 1 },
            fingerprint: 'fp-x',
          },
        ],
      }),
    ).toThrow();
  });

  it('rechaza un tomo sin summary', () => {
    expect(() => parseTomo({ findings: [] })).toThrow();
  });
});
