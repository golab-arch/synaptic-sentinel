import { describe, it, expect } from 'vitest';
import { JsonParseError, runAgent } from '../src/brain-agent.js';
import type { LlmClient } from '../src/llm-client.js';
import { ScaProbeAgent, parseScaProbePlan } from '../src/sca-probe-agent.js';

function makeScaFinding(): Record<string, unknown> {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    scanId: 'scan-1',
    scoutId: 'trivy',
    severity: 'high',
    category: 'SCA',
    ruleId: 'CVE-2026-92081',
    title: 'fastify: crash via reply.trailer over HTTP/2',
    message: 'fastify 5.8.2 is vulnerable.',
    location: { path: 'package-lock.json', startLine: 1 },
    complianceRefs: ['CVE-2026-92081'],
    fingerprint: 'package-lock.json:CVE-2026-92081:fastify',
    lifecycleState: 'new',
    createdAt: '2026-05-21T00:00:00.000Z',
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
        importers: [{ path: 'src/api/server.ts' }],
        viaIntroducers: [],
      },
    },
  };
}

describe('parseScaProbePlan (v0.3.24 A2b)', () => {
  it('condiciones validas con identificadores normalizados', () => {
    const plan = parseScaProbePlan(
      '{"probes":[{"condition":"HTTP/2 is enabled","terms":["http2"]},' +
        '{"condition":"reply.trailer() is called","terms":["trailer","trailer","Trailer"]}]}',
    );
    expect(plan.probes).toEqual([
      { condition: 'HTTP/2 is enabled', terms: ['http2'] },
      { condition: 'reply.trailer() is called', terms: ['trailer'] },
    ]);
  });

  it('descarta expresiones, palabras cortas y condiciones sin terminos validos; max 4', () => {
    const plan = parseScaProbePlan(
      JSON.stringify({
        probes: [
          { condition: 'expression', terms: ['schema.body.content', 'a b', 'ab'] },
          { condition: '', terms: ['http2'] },
          { condition: 'no terms', terms: 'http2' },
          ...['one', 'two', 'three', 'four', 'five'].map((t) => ({ condition: t, terms: [t] })),
        ],
      }),
    );
    expect(plan.probes.map((p) => p.condition)).toEqual(['one', 'two', 'three', 'four']);
  });

  it('lista vacia o ausente → sin condiciones; texto no-JSON → JsonParseError', () => {
    expect(parseScaProbePlan('{"probes":[]}').probes).toEqual([]);
    expect(parseScaProbePlan('{"other":1}').probes).toEqual([]);
    expect(() => parseScaProbePlan('I cannot help with that.')).toThrow(JsonParseError);
  });
});

describe('ScaProbeAgent (v0.3.24 A2b)', () => {
  it('el prompt trae el advisory y la evidencia; el system explica la busqueda', () => {
    const prompt = new ScaProbeAgent().buildPrompt(makeScaFinding() as never);
    expect(prompt.user).toContain('- Rule: CVE-2026-92081');
    expect(prompt.user).toContain('- Advisory: Servers with HTTP/2 enabled');
    expect(prompt.user).toContain('Dependency evidence');
    expect(prompt.system).toContain('NECESSARY conditions');
    expect(prompt.system).toContain('whole words, case-insensitive');
    expect(prompt.system).toContain("never the package's own");
    // v0.3.24 A5b (A2b.1): el elemento que envuelve a una clave anidada va
    // como condicion propia, no como termino alternativo.
    expect(prompt.system).toContain('enclosing feature as its OWN separate condition');
    expect(prompt.system).toContain('met if ANY of its');
  });

  it('runAgent devuelve el plan parseado', async () => {
    const llm: LlmClient = {
      complete: () =>
        Promise.resolve('{"probes":[{"condition":"HTTP/2 is enabled","terms":["http2"]}]}'),
    };
    const plan = await runAgent(new ScaProbeAgent(), makeScaFinding() as never, llm);
    expect(plan.probes).toEqual([{ condition: 'HTTP/2 is enabled', terms: ['http2'] }]);
  });
});
