import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildTomo } from '../src/tomo.js';
import { escapeHtml, renderTomoHtml } from '../src/html-reporter.js';

/** Construye un Finding valido de base. */
function makeFinding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: randomUUID(),
    scanId: 'scan-1',
    scoutId: 'opengrep',
    severity: 'high',
    category: 'SAST',
    ruleId: 'rule-x',
    title: 'rule-x',
    message: 'Hallazgo de prueba.',
    location: { path: 'src/x.ts', startLine: 3 },
    complianceRefs: ['CWE-95'],
    fingerprint: `fp-${randomUUID()}`,
    lifecycleState: 'new',
    createdAt: '2026-05-21T00:00:00.000Z',
    ...overrides,
  };
}

/** Construye un ScanOutcome valido de base. */
function makeOutcome(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scanId: 'scan-1',
    status: 'ok',
    findingsCount: 1,
    suppressedCount: 2,
    scouts: [{ scoutId: 'opengrep', status: 'ok', findings: 1 }],
    startedAt: '2026-05-21T00:00:00.000Z',
    finishedAt: '2026-05-21T00:00:05.000Z',
    ...overrides,
  };
}

const meta = { rootPath: '/proyecto', sentinelVersion: '0.0.0' };

describe('escapeHtml', () => {
  it('escapa los caracteres con significado en HTML', () => {
    expect(escapeHtml('<script>"&\'</script>')).toBe(
      '&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;',
    );
  });
});

describe('renderTomoHtml', () => {
  it('renderiza un documento HTML autocontenido con el contenido del tomo', () => {
    const tomo = buildTomo(makeOutcome(), [makeFinding()], meta);
    const html = renderTomoHtml(tomo);

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('scan-1');
    expect(html).toContain('rule-x');
    expect(html).toContain('src/x.ts:3');
    expect(html).toContain(tomo.integrity.hash);
    expect(html).toContain('2</strong> suppressed'); // suppressedCount (FI-006)
    expect(html).not.toContain('<link'); // autocontenido, sin recursos externos
  });

  it('escapa el contenido dinamico de los hallazgos (anti-inyeccion)', () => {
    const tomo = buildTomo(
      makeOutcome(),
      [makeFinding({ message: '<script>alert(1)</script>', title: 'xss-test' })],
      meta,
    );
    const html = renderTomoHtml(tomo);

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('muestra un mensaje cuando no hay hallazgos', () => {
    const tomo = buildTomo(makeOutcome({ findingsCount: 0 }), [], meta);
    expect(renderTomoHtml(tomo)).toContain('No findings');
  });

  it('renderiza el veredicto de triage cuando el hallazgo fue triado', () => {
    const finding = makeFinding({ fingerprint: 'fp-t' });
    const verdict = {
      id: randomUUID(),
      scanId: 'scan-1',
      fingerprint: 'fp-t',
      classification: 'false_positive',
      confidence: 0.91,
      rationale: 'no es explotable en este contexto',
      agentId: 'triage',
      createdAt: '2026-05-21T00:00:00.000Z',
    };
    const html = renderTomoHtml(
      buildTomo(makeOutcome(), [finding], meta, { triageVerdicts: [verdict] }),
    );
    expect(html).toContain('Triage: false positive');
    expect(html).toContain('no es explotable en este contexto');
    expect(html).toContain('By triage');
  });

  it('v0.3.24 A4: un SCA inconclusive se muestra como afectado, con evidencia y sin confianza', () => {
    const sca = makeFinding({
      fingerprint: 'fp-sca',
      category: 'SCA',
      scoutId: 'trivy',
      ruleId: 'CVE-2026-1',
      location: { path: 'package-lock.json', startLine: 1 },
      sca: {
        packageName: 'fastify',
        installedVersion: '5.8.2',
        fixVersions: ['5.8.5'],
        dependencyContext: { directness: 'direct' },
        usage: {
          importerCount: 1,
          runtimeImporterCount: 1,
          importers: [{ path: 'src/api/server.ts' }],
        },
      },
    });
    const sast = makeFinding({ fingerprint: 'fp-sast' });
    const verdict = (fingerprint: string, classification: string) => ({
      id: randomUUID(),
      scanId: 'scan-1',
      fingerprint,
      classification,
      confidence: 0.97,
      rationale: `rationale ${fingerprint}`,
      agentId: 'triage',
      createdAt: '2026-05-21T00:00:00.000Z',
    });
    const tomo = buildTomo(makeOutcome(), [sca, sast], meta, {
      triageVerdicts: [verdict('fp-sca', 'inconclusive'), verdict('fp-sast', 'inconclusive')],
    });

    // Tomo/JSON: la clasificacion y la confianza persistidas no cambian.
    const scaTomo = tomo.findings.find((f) => f.fingerprint === 'fp-sca');
    expect(scaTomo?.triage).toMatchObject({ classification: 'inconclusive', confidence: 0.97 });
    expect(scaTomo?.scaReachability).toEqual({
      status: 'not_established',
      evidence: 'Direct dependency, loaded at runtime by 1 file(s) (e.g. src/api/server.ts).',
    });
    expect(tomo.findings.find((f) => f.fingerprint === 'fp-sast')?.scaReachability).toBeUndefined();

    const html = renderTomoHtml(tomo);
    expect(html).toContain('Affected · reachability not established</span> — rationale fp-sca');
    expect(html).toContain(
      '<strong>Evidence:</strong> Direct dependency, loaded at runtime by 1 file(s)',
    );
    // El SAST inconcluso conserva su etiqueta y su confianza; el SCA no muestra la suya.
    expect(html).toContain('Triage: inconclusive</span> (confidence 0.97) — rationale fp-sast');
    expect(html.match(/confidence 0\.97/g)).toHaveLength(1);
  });

  it('v0.3.24 A4: un SCA false_positive no lleva la presentacion de alcanzabilidad', () => {
    const sca = makeFinding({
      fingerprint: 'fp-sca-fp',
      category: 'SCA',
      sca: { packageName: 'fastify', installedVersion: '5.8.2' },
    });
    const tomo = buildTomo(makeOutcome(), [sca], meta, {
      triageVerdicts: [
        {
          id: randomUUID(),
          scanId: 'scan-1',
          fingerprint: 'fp-sca-fp',
          classification: 'false_positive',
          confidence: 0.8,
          rationale: 'condition absent',
          agentId: 'triage',
          createdAt: '2026-05-21T00:00:00.000Z',
        },
      ],
    });
    expect(tomo.findings[0]?.scaReachability).toBeUndefined();
    expect(renderTomoHtml(tomo)).toContain('Triage: false positive</span> (confidence 0.80)');
  });

  it('renderiza la explicacion de contexto cuando el hallazgo fue explicado', () => {
    const finding = makeFinding({ fingerprint: 'fp-c' });
    const explanation = {
      id: randomUUID(),
      scanId: 'scan-1',
      fingerprint: 'fp-c',
      summary: 'eval sobre entrada del usuario',
      entryPoint: 'el parametro req.query.expr',
      sink: 'la llamada a eval()',
      exposure: 'ejecucion de codigo arbitrario',
      agentId: 'context',
      createdAt: '2026-05-21T00:00:00.000Z',
    };
    const html = renderTomoHtml(
      buildTomo(makeOutcome(), [finding], meta, { contextExplanations: [explanation] }),
    );
    expect(html).toContain('Context:');
    expect(html).toContain('el parametro req.query.expr');
    expect(html).toContain('ejecucion de codigo arbitrario');
  });

  it('renderiza la sugerencia de remediacion cuando el hallazgo fue remediado', () => {
    const finding = makeFinding({ fingerprint: 'fp-r' });
    const suggestion = {
      id: randomUUID(),
      scanId: 'scan-1',
      fingerprint: 'fp-r',
      summary: 'reemplazar eval por un parser seguro',
      recommendation: 'usar JSON.parse en vez de eval sobre la entrada',
      fixedSnippet: 'const r = JSON.parse(req.query.expr);',
      agentId: 'remediation',
      createdAt: '2026-05-21T00:00:00.000Z',
    };
    const html = renderTomoHtml(
      buildTomo(makeOutcome(), [finding], meta, { remediationSuggestions: [suggestion] }),
    );
    expect(html).toContain('Remediation:');
    expect(html).toContain('usar JSON.parse en vez de eval');
    expect(html).toContain('JSON.parse(req.query.expr)');
  });

  it('un miembro de grupo sin remediacion hereda la del representante (con link)', () => {
    const rep = makeFinding({
      fingerprint: 'fp-rep',
      location: { path: 'package-lock.json', startLine: 1 },
    });
    const member = makeFinding({
      fingerprint: 'fp-member',
      location: { path: 'packages/web/package-lock.json', startLine: 1 },
    });
    const verdict = (fingerprint: string, isGroupRepresentative: boolean) => ({
      id: randomUUID(),
      scanId: 'scan-1',
      fingerprint,
      classification: 'true_positive' as const,
      confidence: 0.75,
      rationale: 'r',
      agentId: 'triage',
      groupId: 'g-1',
      isGroupRepresentative,
      createdAt: '2026-05-21T00:00:00.000Z',
    });
    const html = renderTomoHtml(
      buildTomo(makeOutcome(), [rep, member], meta, {
        triageVerdicts: [verdict('fp-rep', true), verdict('fp-member', false)],
        remediationSuggestions: [
          {
            id: randomUUID(),
            scanId: 'scan-1',
            fingerprint: 'fp-rep',
            summary: 'upgrade the package',
            recommendation: 'npm install pkg@^2.0.1',
            agentId: 'remediation',
            createdAt: '2026-05-21T00:00:00.000Z',
          },
        ],
      }),
    );
    // La recomendacion aparece 2 veces: propia (representante) + heredada (miembro).
    expect(html.split('npm install pkg@^2.0.1')).toHaveLength(3);
    expect(html).toContain('Remediation (inherited from the group representative):');
    expect(html).toContain(`href="#finding-${String(rep['id'])}"`);
    expect(html).toContain(`id="finding-${String(rep['id'])}"`);
    expect(html).toContain('Apply it at <code>packages/web/package-lock.json:1</code> as well.');
  });

  it('sin grupo ni remediacion no inventa una remediacion heredada', () => {
    const html = renderTomoHtml(buildTomo(makeOutcome(), [makeFinding()], meta));
    expect(html).not.toContain('inherited from the group representative');
  });
});

describe('renderTomoHtml — Upgrade plan', () => {
  const scaFinding = (pkg: string, cve: string, fixVersions: string[], lockfile: string) =>
    makeFinding({
      scoutId: 'trivy',
      category: 'SCA',
      ruleId: cve,
      title: `${pkg}: ${cve}`,
      location: { path: lockfile, startLine: 1 },
      fingerprint: `${lockfile}:${pkg}:${cve}`,
      sca: { packageName: pkg, installedVersion: '1.3.3', fixVersions },
    });

  it('lista una version objetivo por paquete que cubre todos sus CVE', () => {
    const findings = [
      scaFinding('node-forge', 'CVE-1', ['1.4.0'], 'package-lock.json'),
      scaFinding('node-forge', 'CVE-2', ['1.4.3'], 'package-lock.json'),
      scaFinding('node-forge', 'CVE-3', ['1.4.1'], 'packages/web/package-lock.json'),
    ];
    const html = renderTomoHtml(buildTomo(makeOutcome(), findings, meta));
    expect(html).toContain('<h2>Upgrade plan (1 package)</h2>');
    const plan = html.slice(
      html.indexOf('<table class="plan">'),
      html.indexOf('</table>', html.indexOf('<table class="plan">')),
    );
    expect(plan).toContain('<code>node-forge</code>');
    expect(plan).toContain('<td>3</td>');
    expect(plan).toContain('<code>1.4.3</code>');
    expect(plan).toContain(
      '<code>package-lock.json</code><br><code>packages/web/package-lock.json</code>',
    );
  });

  it('sin hallazgos de dependencias no emite la seccion', () => {
    const html = renderTomoHtml(buildTomo(makeOutcome(), [makeFinding()], meta));
    expect(html).not.toContain('Upgrade plan');
  });
});
