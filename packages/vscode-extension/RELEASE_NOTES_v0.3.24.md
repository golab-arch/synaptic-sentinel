# SYNAPTIC Sentinel v0.3.24 — Dependency findings triaged with evidence

**Vulnerable dependencies are now judged by how your code actually uses them.**

- The scan records who imports each vulnerable package and whether it is loaded at runtime.
- The Triage Agent reads that evidence and, for direct dependencies, searches your code for the feature an advisory requires.
- A dependency finding can only be dismissed with deterministic evidence.
- An undecided finding says so honestly, without a misleading confidence number.

No database schema change (still v7), no configuration migration, no change to the CLI flags. **After installing, run Scan Workspace once**: the new usage evidence is computed by the scan.

Install from the Marketplace: search for **SYNAPTIC Sentinel** in the Extensions view, or

```sh
code --install-extension RealGoLab.synaptic-sentinel
```

Install from VSIX: download `synaptic-sentinel-0.3.24.vsix` below and run `code --install-extension synaptic-sentinel-0.3.24.vsix`, or use _Install from VSIX..._ in the Extensions view.

---

## What's new

### 🔎 Usage evidence for every dependency finding

Until now, the Triage Agent saw a CVE and a version number from the lockfile and nothing else, so it could only guess. For npm, Yarn, pnpm and Bun projects, the scan now records on each dependency (SCA) finding:

- whether the package is a **direct** or a **transitive** dependency, and which direct dependencies **introduce** a transitive one;
- the source files that import it, limited to that lockfile's part of the repository;
- which of those files **load it at runtime**, as opposed to type-only imports (`import type`, erased at compile time) and tests.

It is computed from your imports, with no LLM. At triage time, Sentinel also quotes a few actual usage lines from the importing files into the prompt. Those lines go to the model you configured and are not stored.

### 🧪 Feature search: "does this project even use that?"

Many advisories only apply when the project uses one specific feature: a route schema, HTTP/2 trailers, a `trustProxy` function, a custom not-found handler. For direct dependencies your code loads at runtime:

1. One extra LLM call reads the advisory and lists the conditions your own code must meet for it to apply, with the identifiers that code would have to contain.
2. Sentinel searches all your non-test JavaScript/TypeScript source files for those identifiers.
3. The Triage Agent decides with the result in front of it and must cite it.

The terminal shows one line per finding, for example `feature search: 3 condition(s), 1 with no occurrences in 165 file(s)`.

### 🛡️ Dismissals need evidence

A dependency finding is accepted as a **false positive** only when one of these holds:

- the package is not loaded at runtime outside tests;
- a complete feature search found **zero** occurrences of a condition the advisory requires. Such a dismissal is capped at 0.80 confidence.

Any other dismissal is turned into _inconclusive_, and the rationale says why (`Brain Layer guard: ...`). True positives are never touched.

### 🏷️ "Affected · reachability not established"

An undecided dependency finding is not a coin flip: the installed version **is** affected. What is not established is whether your code reaches the vulnerable part. The model's confidence on such a verdict (often 95% or more) measured how sure it was that it could not decide, and it read like certainty. It is no longer shown for these findings. They now display:

- the label **Affected · reachability not established**;
- one line of evidence instead of the confidence, e.g. `Transitive dependency, introduced by firebase-admin@13.7.0, loaded at runtime by 4 file(s) (e.g. src/storage/firestore/firestore-client.ts).`

You will see this in the sidebar, the verdict history, the Problems panel hover and the HTML report. A confidence change between two such verdicts no longer raises "Verdict changed" or counts as a re-classification.

### 🧠 The colony memory stays out of dependency triage

The colony memory used to pre-classify a dependency finding from earlier verdicts on the same CVE, without looking at your code. On the validation workspace, that put 33 true positives in place without any evidence from the project, and two of them were wrong. Dependency findings now always go to the model, with the evidence, and their verdicts are no longer learned. SAST, secrets and IaC findings keep using the memory.

### 💲 Unknown cost is shown as unknown

A model missing from the built-in price table used to show `$0.0000`, as if it were free. The triage cost summary, `cost-history` and the sidebar's cost card now:

- show `n/a` for that model;
- leave it out of the total;
- name it in a warning line.

Local models still show `$0.0000`, which is real.

---

## The numbers

Real-world workspace, 96 findings (95 dependency findings), every run with the same model:

|                                                       | v0.3.23 | v0.3.24 |
| ----------------------------------------------------- | ------- | ------- |
| Dependency true positives set by memory, no evidence  | 33      | 0       |
| Dependency findings dismissed with evidence           | 0       | 8       |
| Dependency verdicts wrong on manual review            | 2       | 0       |
| Dependency findings with usage evidence in the prompt | 0 / 95  | 95 / 95 |
| Input tokens per triage call (average)                | ~450    | ~1,500  |

All 8 dismissals are advisories against the project's web framework. Each cites a required feature with zero occurrences in the project's 165 source files. Manual review of the project confirmed every one.

---

## ⚠ Behaviour changes

- **Cost:** dependency findings are no longer pre-classified for free by the colony memory. Each SCA prompt is about 3.5× larger. Each direct dependency your code loads at runtime adds one call for the feature search.
- **Verdicts:** a dependency `false_positive` without deterministic evidence is now recorded as `inconclusive`.
- **Display:** the confidence of undecided dependency findings is hidden everywhere it was shown. It is still in the JSON tome and SARIF.
- **JSON tome:** new additive fields `sca.usage`, `sca.introducedBy`, `sca.advisoryDescription` and `scaReachability`; `cost-history --json` rows gain `priced`. Existing fields are unchanged.

---

## Known limitations

- **Most transitive dependency findings stay undecided.** Whether a library's internal code path is reached cannot be settled by searching your project, and the feature search applies only to direct dependencies loaded at runtime.
- **The feature search proves only the absence of what it looks for.** A feature built indirectly can be missed. That is why the search is limited to direct dependencies, and a dismissal based on it is capped at 0.80.
- **Model answers vary between runs.** In validation, one run dismissed 6 of 8 eligible findings and another 8 of 8. A poor choice of identifier leaves the finding undecided; it is not wrongly dismissed.
- **With Ollama the feature search does not run.** Its client forces the verdict format. Findings are triaged without a search and cannot be dismissed.
- Other ecosystems (Python, Go, ...) get no usage evidence yet.
- Group members inherit the representative's rationale even from a different lockfile, while their evidence line is their own.
- The price table reflects list prices as of 2026-05-23. Newer models are flagged as unpriced rather than given a price.

---

## Upgrade notes

1. Install, reload the window, and run **Scan Workspace** once. Dependency findings from older scans have no usage evidence. They show _"How this project uses the package was not analyzed."_ and cannot be dismissed.
2. Existing verdicts are kept: `triage` skips findings that already have one. To re-evaluate your dependency findings with the new evidence, use **Re-triage all**. It re-sends every finding of the scan to the model, so check the cost first.

---

## Verification

- `pnpm verify`: format check, lint, build, **1074 unit tests** (72 files), extension activation gate (10 commands, 16 subscriptions), manifest gate (18 checks).
- `pnpm test:integration` (real scanner binaries + built CLI): 11 passed, 3 skipped (they require real LLM provider keys).
- New tests cover:
  - the usage analysis and excerpts;
  - the feature search and its plan;
  - the dismissal guard;
  - colony memory gating;
  - the evidence line and its display in every surface;
  - the scan diff and chips for dependency findings;
  - unpriced cost formatting;
  - end-to-end triage runs that capture the real prompt.
- Validated on a real-world workspace across five triage runs with the same model, as summarized in _The numbers_.
