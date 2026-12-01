import { SCA_UNESTABLISHED_LABEL, SEVERITY_RANK } from '@synaptic-sentinel/core';
import type { Tomo, TomoFinding } from './tomo.js';

/** Severidades en orden de gravedad descendente, para presentacion. */
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'] as const;

/** Escapa los caracteres con significado en HTML (defensa anti-inyeccion). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Hoja de estilos embebida — el HTML es autocontenido, sin recursos externos. */
const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 2rem; background: #f4f5f7; color: #1a1a2e;
    font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    line-height: 1.5; }
  main { max-width: 64rem; margin: 0 auto; }
  h1 { font-size: 1.5rem; margin: 0 0 0.25rem; }
  h2 { font-size: 1.1rem; margin: 2rem 0 0.75rem; border-bottom: 1px solid #d8dade;
    padding-bottom: 0.25rem; }
  .meta { color: #5a5f6a; font-size: 0.85rem; }
  .meta code { background: #e8eaed; padding: 0.1rem 0.35rem; border-radius: 3px; }
  .chips { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.5rem 0; }
  .chip { background: #e8eaed; border-radius: 999px; padding: 0.2rem 0.7rem;
    font-size: 0.8rem; }
  .badge { display: inline-block; border-radius: 4px; padding: 0.1rem 0.5rem;
    font-size: 0.72rem; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.03em; color: #fff; }
  .sev-critical { background: #7c1d1d; }
  .sev-high { background: #c0392b; }
  .sev-medium { background: #c87f0a; }
  .sev-low { background: #2c6fbb; }
  .sev-info { background: #6b7280; }
  .ok { background: #1f7a3d; }
  .degraded { background: #c87f0a; }
  .finding { background: #fff; border: 1px solid #e0e2e6; border-left-width: 4px;
    border-radius: 6px; padding: 0.85rem 1rem; margin: 0.6rem 0; }
  .finding-head { display: flex; align-items: center; gap: 0.6rem;
    flex-wrap: wrap; }
  .finding-title { font-weight: 600; }
  .finding-loc { font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
    font-size: 0.82rem; color: #5a5f6a; }
  .finding-msg { margin: 0.4rem 0 0; }
  .lifecycle { font-size: 0.72rem; color: #5a5f6a; }
  .triage { margin: 0.45rem 0 0; font-size: 0.82rem; color: #3a3f4a; }
  .triage-tp { background: #7c1d1d; }
  .triage-fp { background: #1f7a3d; }
  .triage-inc { background: #6b7280; }
  .context { margin: 0.45rem 0 0; font-size: 0.82rem; color: #3a3f4a;
    background: #eef0f3; border-radius: 4px; padding: 0.5rem 0.7rem; }
  .context ul { margin: 0.3rem 0 0; padding-left: 1.1rem; }
  .remediation { margin: 0.45rem 0 0; font-size: 0.82rem; color: #3a3f4a;
    background: #eaf3ec; border-radius: 4px; padding: 0.5rem 0.7rem; }
  .remediation p { margin: 0.3rem 0 0; }
  .remediation pre, .plan pre { margin: 0.4rem 0 0; padding: 0.55rem 0.7rem; background: #1a1a2e;
    color: #e8eaed; border-radius: 4px; overflow-x: auto; font-size: 0.78rem;
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace; }
  .remediation.inherited { border: 1px dashed #9cc4a6; }
  .inherited-note { font-size: 0.78rem; color: #5a5f6a; }
  .plan td { vertical-align: top; }
  .plan code, .remediation code { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; }
  .plan-note { margin: 0.3rem 0 0; font-size: 0.8rem; color: #5a5f6a; }
  table { border-collapse: collapse; width: 100%; font-size: 0.88rem; }
  th, td { text-align: left; padding: 0.4rem 0.6rem; border-bottom: 1px solid #e0e2e6; }
  th { color: #5a5f6a; font-weight: 600; }
  footer { margin-top: 2.5rem; color: #5a5f6a; font-size: 0.8rem;
    border-top: 1px solid #d8dade; padding-top: 0.75rem; word-break: break-all; }
`;

/** Clase CSS de la badge de severidad. */
function severityClass(severity: string): string {
  return `sev-${SEVERITY_ORDER.includes(severity as (typeof SEVERITY_ORDER)[number]) ? severity : 'info'}`;
}

/** Etiqueta legible de una clasificacion de triage. */
function triageLabel(classification: string): string {
  if (classification === 'true_positive') return 'true positive';
  if (classification === 'false_positive') return 'false positive';
  return 'inconclusive';
}

/** Clase CSS de la badge de triage. */
function triageClass(classification: string): string {
  if (classification === 'true_positive') return 'triage-tp';
  if (classification === 'false_positive') return 'triage-fp';
  return 'triage-inc';
}

/** Renderiza los conteos de un `Record<string, number>` como chips. */
function renderChips(counts: Readonly<Record<string, number>>): string {
  const entries = Object.entries(counts);
  if (entries.length === 0) return '<p class="meta">No data.</p>';
  return `<div class="chips">${entries
    .map(([key, n]) => `<span class="chip">${escapeHtml(key)}: ${String(n)}</span>`)
    .join('')}</div>`;
}

/** Renderiza el veredicto de triage de un hallazgo, si fue triado. */
function renderTriage(finding: TomoFinding): string {
  const triage = finding.triage;
  if (triage === undefined) return '';
  // v0.3.24 A4: SCA inconcluso → afectado sin alcanzabilidad establecida.
  // Sin la confianza del modelo (se leia como certeza) y con la evidencia
  // de uso determinista.
  const reachability = finding.scaReachability;
  if (reachability !== undefined) {
    return (
      `<p class="triage"><span class="badge triage-inc">` +
      `${escapeHtml(SCA_UNESTABLISHED_LABEL)}</span> — ${escapeHtml(triage.rationale)}</p>` +
      `<p class="triage evidence"><strong>Evidence:</strong> ` +
      `${escapeHtml(reachability.evidence)}</p>`
    );
  }
  return (
    `<p class="triage"><span class="badge ${triageClass(triage.classification)}">` +
    `Triage: ${escapeHtml(triageLabel(triage.classification))}</span> ` +
    `(confidence ${triage.confidence.toFixed(2)}) — ${escapeHtml(triage.rationale)}</p>`
  );
}

/** Renderiza la explicacion de contexto de un hallazgo, si fue explicado. */
function renderContext(finding: TomoFinding): string {
  const context = finding.context;
  if (context === undefined) return '';
  return `<div class="context">
      <strong>Context:</strong> ${escapeHtml(context.summary)}
      <ul>
        <li><strong>Entry point:</strong> ${escapeHtml(context.entryPoint)}</li>
        <li><strong>Sink:</strong> ${escapeHtml(context.sink)}</li>
        <li><strong>Exposure:</strong> ${escapeHtml(context.exposure)}</li>
      </ul>
    </div>`;
}

/** `path:line` de un hallazgo. */
function locationOf(finding: TomoFinding): string {
  return `${finding.location.path}:${String(finding.location.startLine)}`;
}

/** Id de ancla HTML de la tarjeta de un hallazgo (el `id` del Finding es un UUID). */
function anchorOf(finding: TomoFinding): string {
  return `finding-${finding.id}`;
}

/**
 * Renderiza la sugerencia de remediacion de un hallazgo. Si no tiene propia
 * pero es miembro de un grupo de triage, renderiza la del representante del
 * grupo, marcada como heredada y con un link a su tarjeta: los miembros
 * nunca reciben remediacion propia (el representante hace la llamada LLM) y
 * sin esto el reporte mostraba un TP sin ningun arreglo — un agente que lo
 * siguiera podia corregir el lockfile del representante y dejar este.
 */
function renderRemediation(finding: TomoFinding, representative: TomoFinding | undefined): string {
  const own = finding.remediation;
  const inherited =
    own === undefined && finding.isGroupRepresentative === false ? representative : undefined;
  const remediation = own ?? inherited?.remediation;
  if (remediation === undefined) return '';
  const snippet =
    remediation.fixedSnippet !== undefined
      ? `<pre>${escapeHtml(remediation.fixedSnippet)}</pre>`
      : '';
  const note =
    inherited !== undefined
      ? `<p class="inherited-note">Same finding as the group representative at ` +
        `<a href="#${escapeHtml(anchorOf(inherited))}"><code>${escapeHtml(locationOf(inherited))}</code></a>, ` +
        `which carries the Brain Layer remediation for the whole group. Apply it at ` +
        `<code>${escapeHtml(locationOf(finding))}</code> as well.</p>`
      : '';
  return `<div class="remediation${inherited !== undefined ? ' inherited' : ''}">
      <strong>Remediation${inherited !== undefined ? ' (inherited from the group representative)' : ''}:</strong> ${escapeHtml(remediation.summary)}
      <p>${escapeHtml(remediation.recommendation)}</p>
      ${snippet}
      ${note}
    </div>`;
}

/** Tipo de un grupo SCA del tomo (paquete + hallazgos + version objetivo). */
type TomoGroup = NonNullable<Tomo['groups']>[number];

/** Notas de un grupo del plan: heterogeneidad y override de dependencia transitiva. */
function renderPlanNotes(group: TomoGroup): string {
  const notes: string[] = [];
  const { remediation } = group;
  if (remediation.heterogeneous) {
    notes.push(
      `<p class="plan-note">Fixes exist on several major versions (separated by “/”). ` +
        `Upgrade each installed copy to the target of its own major version; moving to another ` +
        `major version is a breaking change to evaluate separately.</p>`,
    );
  }
  const directive = remediation.overrideDirective;
  if (directive !== undefined) {
    const pinners =
      directive.pinnedBy.length > 0
        ? ` (pinned by <code>${escapeHtml(directive.pinnedBy.join(', '))}</code>)`
        : '';
    const caveat = directive.hasSiblingFixedCopy
      ? `A fixed copy already exists top-level, but a transitive dependency${pinners} pins a ` +
        `vulnerable nested copy: upgrading the top-level package alone will <strong>not</strong> ` +
        `fix it. Add this ${escapeHtml(directive.manager)} override to <code>package.json</code>, ` +
        `regenerate the lockfile and test the pinning package:`
      : `It is a transitive dependency${pinners}. A plain update may suffice; if the vulnerable ` +
        `nested copy persists, add this ${escapeHtml(directive.manager)} override to ` +
        `<code>package.json</code>, regenerate the lockfile and test the pinning package:`;
    notes.push(`<p class="plan-note">${caveat}</p><pre>${escapeHtml(directive.snippet)}</pre>`);
  }
  return notes.join('');
}

/**
 * Plan de actualizacion por paquete (grupos SCA del tomo): la version que
 * resuelve TODOS los CVE conocidos del paquete (maximo por major track). Es
 * el mismo calculo que la seccion "SCA grouped remediations" del sidebar.
 * Las remediaciones por hallazgo suelen citar el minimo de un solo CVE;
 * seguirlas una por una puede quedarse corto. Cubre tambien los hallazgos
 * inconclusos, que no reciben remediacion del Brain Layer.
 */
function renderUpgradePlan(tomo: Tomo): string {
  const groups = tomo.groups ?? [];
  if (groups.length === 0) return '';
  const rows = groups
    .map((group) => {
      const paths = [...new Set(group.findings.map((f) => f.location.path))].sort();
      const target = group.remediation.noFixAvailable
        ? 'No fix available'
        : `<code>${escapeHtml(group.remediation.display)}</code>`;
      return (
        `<tr><td><code>${escapeHtml(group.familyKey)}</code></td>` +
        `<td>${String(group.findings.length)}</td>` +
        `<td>${paths.map((p) => `<code>${escapeHtml(p)}</code>`).join('<br>')}</td>` +
        `<td>${target}${renderPlanNotes(group)}</td></tr>`
      );
    })
    .join('');
  return `<h2>Upgrade plan (${String(groups.length)} package${groups.length === 1 ? '' : 's'})</h2>
<p class="meta">One upgrade per vulnerable package: the target is the version that fixes every
known CVE of that package in this scan (highest fix per major version), so it can be higher than
the minimum quoted by an individual finding's remediation. It covers every dependency finding,
including those triaged as inconclusive.</p>
<table class="plan">
  <thead><tr><th>Package</th><th>Findings</th><th>Lockfiles</th><th>Upgrade to</th></tr></thead>
  <tbody>${rows}</tbody>
</table>`;
}

/** Renderiza un hallazgo como una tarjeta. */
function renderFinding(
  finding: TomoFinding,
  representativeByGroup: ReadonlyMap<string, TomoFinding>,
): string {
  const representative =
    finding.groupId !== undefined ? representativeByGroup.get(finding.groupId) : undefined;
  const loc = `${finding.location.path}:${String(finding.location.startLine)}`;
  const lifecycle =
    finding.lifecycleState !== 'new'
      ? ` <span class="lifecycle">(${escapeHtml(finding.lifecycleState)})</span>`
      : '';
  const refs =
    finding.complianceRefs.length > 0
      ? `<div class="chips">${finding.complianceRefs
          .map((ref) => `<span class="chip">${escapeHtml(ref)}</span>`)
          .join('')}</div>`
      : '';
  return `<article class="finding ${severityClass(finding.severity)}" id="${escapeHtml(anchorOf(finding))}">
      <div class="finding-head">
        <span class="badge ${severityClass(finding.severity)}">${escapeHtml(finding.severity)}</span>
        <span class="chip">${escapeHtml(finding.category)}</span>
        <span class="finding-title">${escapeHtml(finding.title)}</span>${lifecycle}
      </div>
      <div class="finding-loc">${escapeHtml(loc)} · ${escapeHtml(finding.scoutId)}</div>
      <p class="finding-msg">${escapeHtml(finding.message)}</p>
      ${renderTriage(finding)}
      ${renderContext(finding)}
      ${renderRemediation(finding, representative)}
      ${refs}
    </article>`;
}

/** Renderiza la tabla de metodologia (scouts ejecutados). */
function renderMethodology(tomo: Tomo): string {
  const rows = tomo.methodology.scouts
    .map(
      (scout) =>
        `<tr><td>${escapeHtml(scout.scoutId)}</td><td>${escapeHtml(scout.status)}</td>` +
        `<td>${String(scout.findings)}</td><td>${escapeHtml(scout.error ?? '')}</td></tr>`,
    )
    .join('');
  return `<table>
      <thead><tr><th>Scout</th><th>Status</th><th>Findings</th><th>Error</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/**
 * Renderiza un tomo como un documento HTML autocontenido (v0.4 §4.3).
 *
 * MVP: legible y compartible (para mostrar a un stakeholder/CISO). El HTML
 * "elaborado" (navegacion, links, copy-paste de patches) es Pro. Todo el
 * contenido dinamico se escapa: el reporte de una herramienta de seguridad
 * no debe poder inyectar HTML a partir de los hallazgos.
 */
export function renderTomoHtml(tomo: Tomo): string {
  const { metadata, summary } = tomo;
  const sorted = [...tomo.findings].sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
  );
  // Representante de cada grupo de triage, para la remediacion heredada.
  const representativeByGroup = new Map<string, TomoFinding>();
  for (const finding of tomo.findings) {
    if (finding.groupId !== undefined && finding.isGroupRepresentative === true) {
      representativeByGroup.set(finding.groupId, finding);
    }
  }
  const findingsHtml =
    sorted.length > 0
      ? sorted.map((f) => renderFinding(f, representativeByGroup)).join('\n')
      : '<p class="meta">No findings. ✓</p>';
  // Conteos de triage con etiquetas legibles; se omite la seccion sin triage.
  const triageLabeled: Record<string, number> = {};
  for (const [key, count] of Object.entries(summary.byTriage)) {
    triageLabeled[triageLabel(key)] = count;
  }
  const triageSection =
    Object.keys(triageLabeled).length > 0
      ? `<p class="meta">By triage</p>\n${renderChips(triageLabeled)}`
      : '';
  const gitSha =
    metadata.gitSha !== undefined ? ` · commit <code>${escapeHtml(metadata.gitSha)}</code>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SYNAPTIC Sentinel — Audit tome</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>SYNAPTIC Sentinel — Audit tome</h1>
<p class="meta">Project <code>${escapeHtml(metadata.scope.rootPath)}</code> ·
published ${escapeHtml(metadata.publishedAt)} ·
Sentinel ${escapeHtml(metadata.sentinelVersion)}${gitSha}</p>
<p class="meta">scan <code>${escapeHtml(summary.scanId)}</code> ·
status <span class="badge ${summary.status === 'ok' ? 'ok' : 'degraded'}">${escapeHtml(summary.status)}</span></p>
</header>

<h2>Summary</h2>
<p><strong>${String(summary.totalFindings)}</strong> finding(s) ·
<strong>${String(summary.suppressedCount)}</strong> suppressed (duplicates or known false positives)</p>
<p class="meta">By severity</p>
${renderChips(summary.bySeverity)}
<p class="meta">By category</p>
${renderChips(summary.byCategory)}
${triageSection}

<h2>Methodology</h2>
<p class="meta">Scan started ${escapeHtml(tomo.methodology.startedAt)},
finished ${escapeHtml(tomo.methodology.finishedAt)}.</p>
${renderMethodology(tomo)}

${renderUpgradePlan(tomo)}

<h2>Findings (${String(sorted.length)})</h2>
${findingsHtml}

<footer>
Integrity ${escapeHtml(tomo.integrity.algorithm)}:
<code>${escapeHtml(tomo.integrity.hash)}</code><br>
Generated by SYNAPTIC Sentinel · tome <code>${escapeHtml(metadata.tomoId)}</code>
</footer>
</main>
</body>
</html>
`;
}
