# Changelog

All notable changes to the SYNAPTIC Sentinel extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.25] - 2026-12-02

**Four fixes from the v0.3.24 backlog.**

- A dependency finding is triaged only with findings from the same lockfile, so its rationale matches its own evidence.
- The price table covers current models, and past sessions are repriced.
- Trivy's daily database update no longer costs the dependency scan.
- The integration test suite runs reliably with no manual steps.

No database schema change (still v7), no configuration migration, no change to the CLI flags. No rescan is needed.

### Fixed

- **Dependency findings are no longer grouped across lockfiles.** A dependency finding is still triaged together with identical findings (same package, version and advisory), but only within the same lockfile. Before, a finding in one lockfile could take the verdict and rationale of the same advisory in another lockfile. That rationale named another introducing package and other files than the finding's own evidence. If the other finding was dismissed, the dismissal was copied without checking this finding's evidence. On the validation workspace, all 15 grouped dependency findings had this mismatch. Each lockfile's findings are now triaged with their own evidence. This can add triage calls in monorepos with several lockfiles.
- **Prices for current models, and past sessions repriced.** The built-in price table now includes `openai/gpt-6.1-sol` ($2 / $10 per 1M input / output tokens) and `anthropic/claude-sonnet-5-5` ($2 / $10). Four outdated prices were corrected against the providers' official pages on 2026-12-02:
  - `anthropic/claude-opus-4-7`: $5 / $25 (was $15 / $75);
  - `openai/gpt-5`: $1.25 / $10 (was $5 / $30);
  - `openai/gpt-5-mini`: $0.25 / $2 (was $2.50 / $10);
  - `openai/gpt-5-nano`: $0.05 / $0.40 (was $0.20 / $1.25).

  `cost-history` and the sidebar cost card now compute each session's cost from its recorded tokens with the current table, instead of adding up the cost stored when the call was made. Before, a session run while its model had no price was stored at $0, and it would have shown as a real `$0.0000` once the model got a price. Failed calls without output are still not charged. The other entries in the table keep their 2026-05-23 prices.

- **Trivy's daily database update no longer fails the dependency scan.** Trivy's vulnerability database (about 140 MB) expires every 24 hours, so the first scan of the day downloads it. The download was cut off after 5 minutes, both by Trivy's own timeout and by the per-scanner time limit of the scan. A full download took 4 min 35 s in validation; on a slower day it was cut off at 5 minutes, and every dependency finding was lost with `context deadline exceeded`. Trivy now runs in two steps:
  1. Update the database, with up to 15 minutes. When the database is current, this step takes under a second.
  2. Scan without touching the database.

  Trivy gets 20 minutes in total; the other scanners keep 5. If the update fails and an earlier database is on disk, Trivy scans with it. Its line then shows `!` instead of `✗`, with the date of that database and Trivy's reason. If there is no earlier database, the line shows `✗` with a message that says so. As with any scanner that does not finish `ok`, the scan summary then reads `degraded`.

### Changed

- **Integration tests (`pnpm test:integration`) run one file at a time, after a single Trivy database update.** This affects development only. In parallel, the real scanners competed for CPU and disk, and the Gitleaks test timed out after 30 s although it scans a single file. With an expired Trivy database, the Trivy and CLI tests also spent their 120 s on the download. A global setup now updates the database once, with the scanner's own arguments; it takes under a second when the database is current.

### Upgrade notes

- **Dependency verdicts that were inherited across lockfiles stay as they are** until the findings are triaged again. They carry a `[group SCA:...]` tag in their rationale. To replace them with verdicts based on each finding's own evidence, use **Re-triage all** (`triage --re-triage`). On the validation workspace, that added 15 calls to a run of 89.
- **Cost history is repriced automatically.** `cost-history` and the sidebar cost card compute every past session with the current price table. No migration is involved: the token counts were already stored.

### Known limitations

- Ten entries of the price table (DeepSeek, Groq, Mistral, Gemini and xAI models) still carry the 2026-05-23 prices and were not re-checked.
- The cost of a past session is estimated at today's list prices, not at the prices in force when it ran.
- Trivy still tries its default mirror (`mirror.gcr.io`) first and falls back to `ghcr.io` only on an error, not on a slow download. On a slow mirror, the first scan of the day can take up to 15 minutes longer.

### Verification

- `pnpm verify`: format check, lint, build, **1094 unit tests** (73 files), extension activation gate (10 commands, 16 subscriptions) and manifest gate (18 checks) pass.
- `pnpm test:integration`, with no flags and starting from an expired Trivy database: 11 passed, 3 skipped (they need real LLM provider keys). The setup downloaded the database in 41.5 s; the Gitleaks test took 4.9 s.
- New tests cover lockfile-scoped grouping, the verified prices, repricing from billable tokens, the scanner's own time budget, Trivy's two steps and all three outcomes, and the `!` line for a partial scanner.
- Validated on a real-world workspace (96 findings, 95 of them SCA, two lockfiles):
  - **Grouping:** before, there were 15 groups, all spanning both lockfiles, and 15 of 15 members cited another lockfile's introducer (`firebase-admin` for a finding introduced by `firebase`). After, there are no groups: 104 triage calls instead of 89, and each of those 15 findings cites its own introducer and files. The classifications did not change.
  - **Cost:** the sidebar card shows $2.10 for the last 10 sessions (the last triage alone: $0.4263) instead of `cost unknown`. An unknown model still shows `n/a`.
  - **Trivy:** with an expired database, the scan downloaded it in about 5 min 05 s and finished in 5 min 48 s, with `✓ trivy 109 finding(s)`. The updated database added 12 advisories, and none disappeared. Before this release, the same scan would have been cut off at 5 minutes with no dependency findings.

## [0.3.24] - 2026-12-01

**Dependency (SCA) findings are now triaged with evidence from your code instead of a guess.** The scan records how your project uses each vulnerable package. The Triage Agent reads that evidence, and for direct dependencies it can search your code for the feature an advisory requires. A dependency finding can only be dismissed with deterministic evidence. A finding that stays undecided is shown as _affected, reachability not established_, with the evidence instead of a misleading confidence. The colony memory no longer pre-classifies dependency findings. A model missing from the price table now shows its cost as unknown instead of `$0.0000`. No database schema change (still v7), no configuration migration, no change to the CLI flags. **Run Scan Workspace once after upgrading**: the usage evidence is computed by the scan.

### Added

- **Usage evidence for dependency findings.** For npm, Yarn, pnpm and Bun lockfiles, the scan now records on each SCA finding how the project uses the vulnerable package. It is computed deterministically from the project's imports, with no LLM:
  - whether it is a **direct** or a **transitive** dependency, and for a transitive one the **direct dependencies that introduce it** (up to 10);
  - the source files that import it, limited to that lockfile's part of the repository (up to 10 listed; the total is counted);
  - which of those files **load it at runtime**, as opposed to files that import only types (`import type`, erased at compile time) or tests;
  - the advisory's description (up to 1,200 characters).

  Other ecosystems (for example Python, where the import name differs from the package name) are not analyzed, rather than reporting a false "not used".

- **The Triage Agent receives that evidence.** For each SCA finding, the prompt includes the package, the installed and fixed versions, the CWE, the advisory description, the dependency path and the importing files, plus up to 5 lines of actual usage from up to 3 files, read from disk at triage time. The usage lines are sent to the model only; they are not stored. The prompt asks the model to cite the path and the evidence in its rationale.
- **Feature search for direct dependencies loaded at runtime.** Many advisories only apply when the project uses a specific feature (an option, a method, a schema keyword, a protocol). For these findings, one extra LLM call lists up to 4 conditions the project's own code must meet for the advisory to apply, each with the identifiers that code would have to contain. When a condition is a key nested inside a larger feature (for example `body.content` inside a route schema), the enclosing feature (`schema`) is listed as a condition of its own. Sentinel then searches every non-test JavaScript/TypeScript source file in the lockfile's scope for those identifiers: whole words, case-insensitive, ignoring `node_modules` and comment-only lines. The counts and sample lines go into the triage prompt. The terminal shows one line per finding: `feature search: N condition(s), M with no occurrences in F file(s)`. If a file larger than 2 MB is skipped, the search is marked incomplete.
- **The JSON tome carries the new data** (additive fields): `sca.usage`, `sca.introducedBy` and `sca.advisoryDescription` on SCA findings. SCA findings triaged as inconclusive also get `scaReachability: { status: "not_established", evidence }`. Existing fields, including the triage `classification` and `confidence`, are unchanged; SARIF output is unchanged.

### Changed

- **A dependency finding can be dismissed as a false positive only with evidence.** The model's `false_positive` verdict on an SCA finding is kept only if one of these holds:
  - the package (or, for a transitive one, every direct dependency that introduces it) is not loaded at runtime outside tests;
  - a **complete** feature search found **no occurrence** of a condition the advisory requires. In this case the confidence is capped at 0.80.

  Otherwise the verdict becomes inconclusive (confidence 0.5), with a rationale that starts with `Brain Layer guard:`. True-positive and inconclusive verdicts are not changed.

- **The colony memory no longer applies to dependency findings.** It used to pre-classify an SCA finding from verdicts on the same package and CVE in earlier runs, without looking at this project's code. Dependency findings now always go to the model, and their verdicts are no longer learned. Existing SCA patterns stay in `colony.db` but are ignored. SAST, secrets and IaC findings use the memory as before. **This makes a normal triage of dependency findings cost more LLM calls than before.**
- **An undecided dependency finding is shown as "affected · reachability not established".** The installed version _is_ in the advisory's affected range; what is not established is whether your code runs the vulnerable part. The model's confidence on such a verdict measures how sure it is that it cannot decide, and read as certainty, so it is no longer shown. Instead, one line of evidence is shown, for example `Transitive dependency, introduced by firebase-admin@13.7.0, loaded at runtime by 4 file(s) (e.g. src/storage/firestore/firestore-client.ts).` This applies to:
  - the sidebar card;
  - the verdict history (_Previously_);
  - the Problems panel message and hover;
  - the HTML report.

  SAST, secrets and IaC verdicts, and dependency findings triaged as true or false positives, keep their confidence. The sidebar sections, the `INC` badge and the triage counts are unchanged.

- **Confidence changes between two undecided dependency verdicts no longer count as re-classifications.** This applies to:
  - the "Verdict changed since last scan" banner;
  - the scan diff line (terminal and sidebar);
  - the sidebar's `reclassified` chips;
  - `synaptic-sentinel diff --json`.

  A change of classification or provider still counts.

- **A model missing from the price table shows its cost as unknown, not `$0.0000`.** This applies to the end-of-triage cost summary, `synaptic-sentinel cost-history` and the sidebar's cost card:
  - the row shows `n/a`;
  - the total adds up only the models that have a price, or reads `cost unknown` when none has one;
  - a line names the models that are missing: `Cost unknown for <provider>/<model>: not in the pricing table, so not included in the total.`

  Local providers (Ollama, LM Studio, vLLM) still show `$0.0000`, which is real. `cost-history --json` rows gain a `priced` boolean.

### Upgrade notes

- **Run Scan Workspace (or `synaptic-sentinel scan`) once.** Usage evidence is computed by the scan. Dependency findings from a scan made with an earlier version have none, so they cannot be dismissed. Their evidence line reads _"How this project uses the package was not analyzed."_
- **Existing verdicts are kept.** `triage` skips findings that already have a verdict, including dependency verdicts the colony memory set in earlier versions. To re-evaluate them with the new evidence, use **Re-triage all** (`triage --re-triage`). It sends every finding of the scan to the model.
- **Cost note:** dependency findings now go to the model instead of being pre-classified by the memory. Each SCA prompt is larger: on a real-world workspace, input tokens per call grew about 3.5×, while output did not change. Each direct dependency loaded at runtime adds one call for the feature search.

### Known limitations

- **Most transitive dependency findings stay undecided.** Deciding them would require analyzing the library's own code. Searching the project's code cannot show whether a library's internal call path is reached. The feature search applies only to direct dependencies loaded at runtime.
- **The feature search proves absence only of what it looks for.** A feature built indirectly, for example a schema imported from a variable defined elsewhere under a different name, may not be found. That is why the search is limited to direct dependencies, a dismissal based on it is capped at 0.80 confidence, and the guard rejects a dismissal when no searched condition had zero occurrences.
- **Model answers vary between runs.** In the validation below, the same workspace dismissed 6 of 8 eligible findings in one run and 8 of 8 in another. When the model picks a poor identifier, the finding stays undecided; it is not wrongly dismissed.
- **The feature search plan needs a provider that can answer free-form JSON.** With Ollama the plan fails, because that client forces the triage verdict format. Findings are then triaged without a search, and the guard prevents their dismissal.
- The importing-files sample is capped at 10. When it is truncated, the runtime count in the evidence line falls back to the total, which can include test files.
- Group members inherit the representative's rationale even when they sit in a different lockfile. Their evidence line is their own, so the two can name different introducing dependencies.
- The price table still reflects public list prices as of 2026-05-23. Newer models are now flagged as unpriced instead of shown as free. Sessions recorded before a model is added to the table keep a stored cost of 0.

### Verification

- `pnpm verify`: format check, lint, build, **1074 unit tests** (72 files), extension activation gate (10 commands, 16 subscriptions) and manifest gate (18 checks) pass.
- `pnpm test:integration` (real scanner binaries + built CLI): 11 passed, 3 skipped (they need real LLM provider keys).
- New tests cover:
  - the usage analysis (importers, type-only and test imports, introducers, lockfile scope, ecosystems) and the usage excerpts;
  - the feature search (terms, whole-word matching, comment lines, size and incomplete limits) and the plan parser;
  - the guard's three outcomes;
  - colony memory gating for SCA;
  - the evidence line;
  - the display in the sidebar, history, banner, chips, Problems panel and HTML report;
  - the scan diff for SCA;
  - unpriced cost formatting in the CLI and the cost card;
  - end-to-end `triage` runs that capture the real prompt.
- Validated on a real-world workspace: 96 findings, 95 of them SCA, all runs with the same model.
  - **Before (v0.3.23):** 33 dependency findings were pre-classified as true positives by the colony memory, without evidence. Two of them were wrong: the project does not use the fastify features those advisories require.
  - **After (v0.3.24):** all 8 fastify advisories were dismissed. Each cites a required feature with zero occurrences in the project's 165 source files (`schema`, `trustProxy`, `setNotFoundHandler`, `http2`/`trailer`, `$async`). Manual review of the project confirmed every one.
  - No dependency finding outside fastify was dismissed, and no verdict was wrong on manual review.
  - The remaining 87 dependency findings, mostly transitive, are shown as _affected · reachability not established_ with their evidence line.

## [0.3.23] - 2026-11-29

**Reports you can export from the IDE, a provider panel that lists real models and validates real keys, remediation that recovers after a misconfigured agent, a sidebar you can filter, and a sturdier Brain Layer: newer OpenAI models work, Re-triage can no longer wipe your verdicts, and a provider that cannot succeed is stopped after its first failure.** No database schema change (still v7), no configuration migration, no breaking change to the CLI flags (see _Changed_ for two behaviour changes and one output change).

### Added

- **Export Report — sidebar button and `SYNAPTIC Sentinel: Export Report...` command.** Exports the latest scan as **HTML** (a readable audit report), **SARIF 2.1.0** (GitHub Code Scanning, Azure DevOps) or **JSON** (the raw tome) from the **Export report** button in the sidebar summary (next to _Re-triage all_, shown whenever there are findings) or from the Command Palette: pick a format, choose where to save it (defaults to `.sentinel/sentinel-report-<date>.<ext>`), then open it (HTML opens in the browser, SARIF/JSON in the editor) or reveal it in the file explorer. The report is rebuilt from the scan already stored in `colony.db` — **no scanners run and no LLM tokens are spent** — and includes the triage verdicts, context explanations and remediation suggestions that were persisted for that scan. If the workspace has never been scanned, the command reports that a scan is required first.
- **HTML report: an upgrade plan and the remediation of every true positive.** The HTML report (from Export Report, `scan --export-html` or `show --export-html`) now opens its findings with an **Upgrade plan**: one row per vulnerable package with the number of findings, the affected lockfiles and the version that fixes **every** known CVE of that package (highest fix per major version) — the same targets as the sidebar's _SCA grouped remediations_, and higher than the per-CVE minimum an individual remediation may quote. Rows add a note when fixes span several major versions, and the ready-to-paste npm/yarn/pnpm override (with the package that pins the vulnerable copy) for transitive dependencies. The plan also covers findings triaged as inconclusive, which get no Brain Layer remediation. In addition, **group members now show the remediation of their group representative**, marked as inherited, with a link to the representative's card and the location where it must also be applied: previously they appeared as true positives without any fix, so following the report could leave, for example, a second lockfile vulnerable. The result can be handed to a reviewer or to an AI coding agent as a work list.
- **CLI: `synaptic-sentinel show --export-html <file>` and `--export-sarif <file>`**, in addition to the existing `--export <file>` (JSON). `show` rebuilds the latest scan's tome without re-scanning, so CI jobs and scripts can now produce HTML/SARIF reports from a previous scan + triage at zero cost. Without any export flag, `show` keeps printing the JSON tome to stdout.
- **Model picker in "Configure Brain Layer Providers".** Each agent row (Triage / Context / Remediation) now has a second drop-down listing the chat models the selected provider currently offers, fetched live with your API key — no more looking up model ids on the web and typing them by hand. Picking a model fills the model field, which stays editable for ids that are not listed. How each provider is queried:
  - OpenAI, Groq, DeepSeek, Mistral, Together, Fireworks, xAI: `GET <base URL>/models` (OpenAI-compatible).
  - Perplexity: `GET https://api.perplexity.ai/v1/models`.
  - Anthropic: `GET https://api.anthropic.com/v1/models` (newest models first).
  - Gemini: the native `v1beta/models` endpoint, keeping only models that support `generateContent`.
  - Ollama: the models pulled into your local daemon (`/api/tags`, as before).
  - AWS Bedrock and Azure OpenAI: no listing (they depend on your region / deployment) — type the model or deployment name.

  Embedding, audio, image, moderation and re-ranking models are filtered out. Requests are made by the extension host: **API keys never reach the webview**, only model names do. Results are cached while the panel is open and refreshed when you save or delete that provider's key.

- **Sidebar chip filter.** When the latest triage has diff activity or grouped findings, the sidebar summary shows filter chips with live counts: `new`, `reclassified`, `unchanged`, `grouped` and `untriaged`. Activating `reclassified` reveals sub-chips — `class`, `confidence`, `provider` — that narrow it to one reason (confidence uses the same 0.15 delta threshold as the "Verdict changed" banner). Diff-status chips combine with OR; `grouped` combines with AND. A `×` button clears the filter, and sidebar sections with no visible finding are hidden. The filter applies to the current view only and is not persisted.
- **Triage backfills missing context and remediation.** When a previous run classified findings as true positives but the Context or Remediation agent failed (for example, a provider/model combination the provider does not recognise), those findings used to stay without an explanation or a fix forever, because `triage` skips already-triaged findings — the only way out was a full **Re-triage all**. Now every `triage` run first looks for current true positives that lack a context explanation and/or a remediation suggestion and generates **only the missing pieces**, without re-triaging them or changing their verdict. The backfill respects `--limit` (default 25; the next run continues with the rest), skips known false positives, and skips non-representative members of a group (they inherit from the group representative, which preserves the token savings of grouping).
- **Triage stops an agent that cannot succeed.** If the Triage, Context or Remediation agent gets an error that affects every call — a rejected API key (401/403), an account without credit or quota, a model that does not exist or the key cannot access — it is stopped after that **first** failure; for any other error it is stopped after **three identical failures in a row** (a success resets the count). Its remaining calls in the run are skipped and one line says so (`! triage agent stopped: the model does not exist or this key has no access to it. Its remaining calls are skipped in this run (nothing is deleted).`). Previously the same error was repeated once per finding — dozens of identical lines and API calls that were bound to fail. Nothing is deleted: skipped findings keep their current state, the colony memory keeps pre-classifying the patterns it knows, and the next run picks up where this one stopped. Isolated transient errors (timeouts, rate limiting) still go through the SDK's own retries and never stop an agent by themselves.
- **Failure summaries quote the provider's actual error.** At the end of `triage`, a stopped Triage agent and a failing Context or Remediation agent each get one summary line with the affected count, the provider/model and the provider's error message, e.g. `! remediation failed for ALL N/N true positive(s) (+M skipped after the agent was stopped) (provider: <provider>/<model>). Provider error: <message>. Fix the cause (model, API key or account ...); the next triage run backfills the missing remediation without re-triaging.` Previously each failure only printed one line per finding, which was easy to miss when every call failed.
- **A run that makes no LLM call now says so.** When every finding was skipped or pre-classified by the colony memory, `triage` ends with `No LLM calls in this run (N finding(s) pre-classified from colony memory; nothing else to triage or backfill). Estimated cost: $0.` instead of stopping silently after the scan diff, which looked like a hang. In the sidebar, the cost card adds _"The last triage made no LLM calls — this is the most recent session with LLM calls."_ so an older session (possibly another provider) is not mistaken for the one that just ran.

### Changed

- **The "Test" button in Managed Credentials now validates the key against the provider.** It used to only check that a key was stored and always reported "tested". It now makes an authenticated, free request (listing the provider's models): a valid key shows `tested` and `Key accepted by <provider> — N chat models available`; an invalid key or a network problem shows `error` with the actual reason (`HTTP 401: the API key was rejected`, `request timed out`, network error, ...). xAI answers `HTTP 400` for an invalid key; that is reported as `request rejected — check the API key`. AWS Bedrock and Azure OpenAI cannot be validated this way and now stay `configured` with an explanatory message instead of a misleading `tested`. Each Test makes a fresh request and, on success, also refreshes the model picker.
- **Re-triage skips the colony memory.** `triage --re-triage` (the sidebar's **Re-triage all**) exists to have the configured model re-evaluate the findings, typically after a provider change, but patterns already known to the colony memory were still pre-classified without asking the model. They now go to the model as well; the memory keeps learning from the new verdicts and is used again by normal runs. **This makes a re-triage cost more LLM calls than before**; the confirmation dialog and the CLI help say so.
- **Re-triage replaces verdicts one finding at a time.** It used to delete every verdict, context explanation and remediation of the scan **before** calling the model. A finding's previous data is now replaced only when its new verdict arrives; a finding whose triage fails keeps what it had. The run starts with `Re-triage requested: N finding(s) are re-evaluated ...` and ends with `Re-triage outcome: X finding(s) got a new verdict; Y kept their previous verdict because their triage failed ...`.
- **Triage log lines are all written to stdout.** Per-finding failures, inconclusive fallbacks and failure summaries used to go to stderr while everything else went to stdout, so they appeared out of order in the extension's terminal. Only the CI gate messages (`--fail-on-new-tp-*`) still use stderr. Scripts that read triage failures from stderr need to read stdout instead.
- `@synaptic-sentinel/core`: `ColonyDb.open(path, options?)` accepts optional `onWarning`, `staleLockThresholdMs` and `now`; the constant `STALE_LOCK_THRESHOLD_MS` is exported. Existing `ColonyDb.open(path)` calls are unaffected.
- `@synaptic-sentinel/agents`: `OPENAI_COMPAT_DEFAULT_BASE_URLS` is exported, so the model picker queries exactly the endpoints the LLM clients use.

### Fixed

- **"database is locked" left behind by an interrupted run.** `colony.db` is opened through `node-sqlite3-wasm`, which implements SQLite locking by creating a `colony.db.lock` directory and removing it on unlock. If a Sentinel process was killed while holding the lock (for example, VS Code closed in the middle of a scan), that directory stayed behind and every later scan, triage or sidebar refresh failed with `database is locked` until the user found and deleted it by hand. Now:
  - a lock directory **older than 5 minutes with no `colony.db-journal` next to it** is removed automatically, and a warning is printed (`Recovered a stale colony.db lock left by an interrupted Sentinel run (N days old): removed "<path>".`). All database access in Sentinel is synchronous, so a lock held by a live process lasts milliseconds to seconds;
  - a **recent** lock, or a lock **with** a journal file (an interrupted write SQLite still needs to roll back), is never touched; the error now names the exact lock folder, its age and what to do, and warns not to delete the journal.
- **Newer OpenAI models failed every call.** The OpenAI-compatible client only treated `gpt-5*` as a reasoning model, so `gpt-6*` and the o-series received `max_tokens` and `temperature: 0` and were rejected with `400 Unsupported parameter: 'max_tokens' is not supported with this model`. Reasoning models are now recognised as `gpt-5` and any later major version plus the o-series (`o1`, `o3-mini`, `o4-mini`, ...), and get `max_completion_tokens` (8192 by default, leaving room for reasoning tokens) without `temperature`. For model names the pattern does not cover, a `400 Unsupported parameter: 'max_tokens'` or `Unsupported value: 'temperature'` reply makes the client correct that parameter, retry once and keep the correction for the rest of the run. `gpt-4o`, `gpt-4.1`, `gpt-oss-*` and the other providers' models are unchanged.
- **A failed re-triage deleted every verdict of the scan.** Because re-triage cleared all data before calling the model, a run where every call failed (for example, a model the account cannot access) left the whole scan untriaged. See _Re-triage replaces verdicts one finding at a time_ above.
- **After Triage Findings, the sidebar could show a different scan than the one triaged.** The extension refreshed the sidebar by silently running all five scanners again — minutes without any terminal output when a scanner was slow, and a **new** scan whose findings could differ from the triaged one (for example, a full scan replacing a degraded one). The sidebar is now rebuilt from `colony.db` with `show`, as on activation: the exact triaged scan, in seconds, with no scanner run. If that refresh fails, a warning says the triage completed and suggests running _Scan Workspace_.
- **The scan diff after a triage could repeat the previous run's changes.** It compared every finding sent to triage, including those whose triage failed and therefore still had their old verdict, so a run that persisted nothing could print the previous run's reclassifications as its own. It now covers only the findings that got a new verdict in this run and is omitted when there are none; the `--fail-on-new-tp-*` CI gate evaluates the same set. Each reclassified line now names the finding by title and location instead of a 12-character fingerprint prefix (which, for lockfile findings, read `package-lock` every time).
- **The actionable "could not open colony.db" message never appeared for locks.** The driver does not take the lock when the database object is created; the error surfaces on the first statement (the schema), which ran outside the error handler. The first statement is now covered, so the diagnostic message is shown instead of the bare SQLite error.

### Upgrade notes

- Nothing to migrate. Install the new version and reload the window.
- **Cost note:** because of the backfill, the first `triage` run after upgrading can make Context and Remediation calls even when there is nothing new to triage — one call per missing piece, for up to `--limit` true positives (25 by default). The terminal announces it beforehand (`Backfill: N true positive(s) from a previous run are missing context and/or remediation ...`) and the usual cost summary at the end of the run includes those calls. Lower `--limit` (or the `synaptic-sentinel.triageLimit` setting) to cap it.
- **Cost note (re-triage):** **Re-triage all** / `--re-triage` now sends to the model the findings the colony memory used to pre-classify for free, so the same re-triage makes more LLM calls than in v0.3.22.
- **Scripts:** triage failures are now written to stdout (see _Changed_). The exit codes are unchanged.
- If triage results in your workspace show true positives **without** context or remediation (typically after a provider/model mismatch in `.sentinel/agents.yaml`), fix the agent configuration — the new model picker helps — and run **Triage Findings** once. The missing pieces are generated for up to `--limit` findings per run (25 by default); the Remediation section then appears in the sidebar and in exported HTML reports.

### Known limitations

- The model picker and the Test button always query the provider's **default** endpoint; a custom `baseUrl` set in `.sentinel/agents.yaml` is not used for listing or validation.
- The non-chat filter is name-based for providers that do not report a model type; an occasional non-chat model may appear, or a chat model may be hidden. The model field stays editable.
- A model being listed by a provider does not guarantee it handles the Brain Layer's prompts and structured JSON output well.
- A valid key with an exhausted quota can still pass Test (listing models does not consume quota) and fail later during triage.
- **Export Report** always exports the latest scan. The JSON tome carries the same data as the HTML upgrade plan (`groups`) and the group links (`groupId`, `isGroupRepresentative`), but does not copy the representative's remediation into each member; SARIF results are unchanged.
- Group members never get a context explanation or remediation of their own (unchanged since v0.3.22); the group representative carries them.
- The chip filter is not persisted across sessions.
- **Cost estimates for models missing from the built-in price table show `$0`** (unchanged behaviour, but easier to hit now that the model picker offers the newest models). The table reflects public list prices as of 2026-05-23; token counts are still accurate, only the USD figure is affected.
- **Dependency (SCA) findings often come back inconclusive, even with a high confidence.** The Triage Agent sees the package and version from the lockfile but not whether the code reaches the vulnerable function, so many models decline to classify them. Unchanged behaviour; the sidebar's SCA grouped remediation (upgrade target) does not depend on the verdict.
- An exhausted OpenAI quota (HTTP 429) cannot be told apart from rate limiting, so it stops the agent after three identical failures rather than after the first.
- The sidebar's `untriaged` chip counts findings that have never had a verdict, based on the verdict history; a finding whose current verdict was removed by an earlier version's failed re-triage can show as untriaged in the summary and the "Triage N untriaged" button while not being counted by that chip.
- A process that legitimately holds the `colony.db` lock for more than 5 minutes (for example, paused in a debugger) could have it recovered by another run. A stale lock **with** a journal file still requires deleting the lock folder by hand.

### Verification

- `pnpm verify`: format check, lint, build, 965 unit tests (67 files), extension activation gate (10 commands, 16 subscriptions) and manifest gate (18 checks) pass. The activation gate was updated for the new `exportReport` command.
- `pnpm test:integration` (real scanner binaries + built CLI): 11 passed, 3 skipped (the skipped tests need real LLM provider keys).
- New tests cover: report export from `show` (HTML + SARIF 2.1.0) and its extension runner; stale / recent / journal lock handling; per-provider model listing (request shape, response parsing and filtering, error mapping, the API key never appearing in error messages); the Test outcome mapping; the Stage 4 backfill selection and failure warning; reasoning-model parameters for `gpt-6*` / o-series and the adaptive `max_tokens` / `temperature` correction; re-triage bypassing the colony memory and keeping the previous verdict of a finding whose triage fails (including a run where every call fails); the per-agent stop (fatal error classification, three-in-a-row rule, skipped counts, summaries quoting the provider error); the "No LLM calls" line and the cost card's earlier-session notice; the scan diff restricted to new verdicts; the HTML upgrade plan and the inherited remediation of group members; the sidebar's Export report button; and syntax checks of the provider panel's and the sidebar's inline scripts.
- Manually validated in the Extension Development Host on a real-world workspace (96 findings): sidebar refresh after triage without a re-scan; backfill of 18 true positives; `gpt-6.1-sol` triage, context and remediation; re-triage with a non-existent model (1 call instead of 81, all 25 previous verdicts kept); a triage where all three agents were stopped after one call each while the colony memory kept classifying; an HTML report from the sidebar button with a 15-package upgrade plan and a remediation for all 33 true positives (9 of them inherited from their group representative).
- The model-listing endpoints were probed without credentials: all ten respond with an authentication error (401, or 400 for xAI), none with 404.

## [0.3.22] - 2026-07-05

**FASE III "trust cross-session" complete — three empirically validated DGs delivering per-fingerprint verdict persistence, cross-finding correlation via grouping, and diff-aware CI/CD integration.** (Cycles 116-118, DG-130 A + DG-131 A + DG-132 A + hotfixes DG-131.0.1/.0.2 + DG-130.0.1 preemptive). Users now **visually see cross-scan verdict drift, provider shifts, confidence deltas, and grouping propagation** with reason categorization + delta metrics — the "trust cross-session" behavior the FASE III roadmap set out to build is empirically REALIZED across 5-baseline trajectories.

**Empirical validation trajectory across 3 baselines (SYNAPTIC_SAAS + SENTINEL regression)**:

- **Baseline-14** — DG-130 A Sub-A2 PASS categorical. Banner heuristic 3-path validated cross-baseline: (a) `Different provider` triggered (agent.ts:62 SQL injection FP 0.95 deepseek → FP 0.75 colony-memory); (b) `Verdict reclassified` unit-tested; (c) `Confidence changed significantly` deferred to Baseline-15 empirical.
- **Baseline-15** — DG-131 A Sub-A2 PASS categorical (post-hotfixes DG-131.0.1 placebo + DG-131.0.2 real). Grouping 12 group(s) covering 24 finding(s); 20 solitary. LLM calls saved by grouping: 12. Confidence downgrade math verified (75%→68%, 90%→81%). Banner `Confidence changed significantly (Δ X)` empirically triggered on 5 findings — completing the 3-path banner heuristic validation.
- **Baseline-16** — DG-132 A Sub-A2 PASS categorical. Breakdown line `Scan diff vs previous triage: 1 new, 9 re-classified (0 class, 9 confidence, 0 provider), 34 unchanged` empirically observable in terminal + sidebar. Institutional lesson learned reinforced: initial anomaly (`0 provider-changed` vs pre-ship dogfood `10 provider-changed`) resolved via empirical DB inspection revealing a "mystery" user triage at 03:11 with `deepseek-v4-pro` — reason precedence (class > provider > confidence) working 100% correctly.

**Cross-provider reproducibility gap EMPIRICALLY COLLECTED**: `fast-xml-parser CVE-2026-41650` trajectory cross-5 scans: INC 0.5 (v4-flash) → INC 1.0 (v4-flash) → INC 0.9 (v4-flash) → INC 1.0 (v4-pro) → INC 0.0 (v4-pro JsonParseError). Same finding, same code, drastically different verdicts across provider swaps — validates the North Star principle + FASE III design goals.

### Added

- **DG-130 A — Sub-A2 Balanced: per-fingerprint verdict persistence + reproducibilidad cross-provider** (Cycle 116, backlog #4). New `verdict_history` table in `colony.db` (schema v6, append-only cross-scan) — invariante crítico: `clearTriageDataForFingerprints` does NOT touch `verdict_history` (verified with dedicated test + empirically in production). `TriageVerdictHistoryRecordSchema` extends the triage verdict record with `providerLabel` (necessary for the banner heuristic "same/different provider"). New colony-db helpers: `insertVerdictHistoryBatch`, `getVerdictHistoryForFingerprint`, `getVerdictHistoryByFingerprints` (batch map), `getVerdictDiffAgainstPrevious`.

  New CLI diff-aware line post-triage: `Scan diff vs previous triage: N new, M re-classified, K unchanged.`. Sidebar summary card mirrors this line. Per-finding **⚠ Verdict changed since last scan** banner emit when previous verdict differs, with reason heuristic (precedence: provider > class > confidence): `Different provider (X → Y) — cross-provider agreement is not guaranteed.` / `Verdict reclassified — likely new context signals available.` / `Confidence changed significantly (Δ 0.XX).`

  New sidebar collapsible **Previously (N prior verdicts)** section per-finding with timestamps + `providerLabel` (colony-memory / real LLM label) + full rationale preserved cross-scan. Users can inspect the trajectory of any finding across all triage runs.

- **DG-131 A — Sub-A2 Balanced: R20 cross-finding correlation via grouping + shared verdict + confidence downgrade** (Cycle 117, backlog #5). Schema v7 (aditivo backward-compat): `group_id` + `is_group_representative` columns in `triage_verdicts` + `verdict_history`. New module `packages/core/src/coordinator/triage-grouping.ts` (~170 lines) with `findingGroupKey` (SCA:`packageName@installedVersion:ruleId` or `category:ruleId`), `groupPendingFindings`, `deriveDowngradedConfidence` (factor 0.9), `formatMemberRationaleTag` (with 80-char truncation), constants `MIN_GROUP_SIZE = 2` and `GROUP_MEMBER_CONFIDENCE_DOWNGRADE_FACTOR = 0.9`.

  Reduces LLM cost significantly in workspaces with many SCA duplicates (empirical Baseline-15: 22 protobufjs findings across 2 lockfiles → 1 LLM call per rule/version pair via group representative + N-1 members propagated). Empirical Baseline-15: 12 LLM calls saved by grouping, 20% total cost reduction ($0.0011 vs $0.0013).

  Sidebar renders new **GROUPED REP** badge (purple #8b5cf6) on group representatives and **GROUPED** badge (purple #6b46c1) on member findings with tooltip explaining semantics. Member rationale gets appended with `[group SCA:pkg@ver:CVE, member N of M]` suffix. New CLI flag `--no-group` globally bypasses grouping (escape hatch for per-finding autonomy). Terminal emit: `Grouping (DG-131 A R20): N group(s) covering M finding(s); K solitary. LLM calls saved by grouping: X.`

- **DG-132 A — Sub-A2 Balanced: R22 diff-aware mode enhancement (breakdown + CI/CD gates + JSON export)** (Cycle 118, backlog #7). `getVerdictDiffAgainstPrevious` extended with `confidenceDeltaThreshold` option (default 0.15, matching banner heuristic). Reclassified entries now include `reason: 'class-changed' | 'provider-changed' | 'confidence-delta'` + `confidenceDelta` + `fromConfidence` + `toConfidence` + `fromProvider` + `toProvider`. Reason precedence: class > provider > confidence.

  Terminal + sidebar summary card **breakdown line**: `Scan diff vs previous triage: N new · M re-classified (X class, Y confidence, Z provider) · K unchanged`. Attacks the empirical gap of Baseline-15 where 5 findings with confidence delta ≥ 0.15 counted as "unchanged" in the summary line despite the banner. Now counted correctly as `reclassified.confidence-delta`.

  New CLI command `synaptic-sentinel diff --json [--path <dir>] [--confidence-delta-threshold <n>]` — structured JSON output for CI/CD tooling downstream. Contract: `{ scanId, summary, reclassifiedByReason, newFindings[], reclassified[], unchanged[] }`. Read-only (no re-triage). Empirically dogfood-tested pre-ship on real user DB revealing historical cross-provider evidence (10 findings all as `provider-changed` from a deepseek-v4-flash → v4-pro cycle).

  New CLI gate flags on `triage`: `--fail-on-new-tp-critical <n>`, `--fail-on-new-tp-high <n>`, `--fail-on-new-tp-medium <n>` — exit code 1 if the number of NEW true-positive findings (first-time triaged OR class-reclassified-to-TP) at that severity exceeds the threshold. Use e.g. `--fail-on-new-tp-critical 0 --fail-on-new-tp-high 3` for zero-tolerance critical + tolerate up to 3 high per PR.

### Hotfixes

- **DG-130.0.1 — Preemptive schema v6 migration on colony.db open** (Cycle 116 preemptive). PRAGMA-guarded ALTER TABLE ADD COLUMN with explicit `table_info` check before mutation. Idempotent for fresh DBs (columns exist from CREATE TABLE) and existing DBs (columns added via ALTER). Later reinforced by DG-131.0.1 + DG-131.0.2 during FASE III grouping migration path.

- **DG-131.0.1 — PRAGMA table_info replace try-catch swallow for schema v7 migration** (Cycle 117 reactive placebo). Attempted to fix empirical Baseline-15 first-attempt scan failure (`ERROR: no such column: group_id`) by replacing the silent-error try-catch in `ALTER TABLE ADD COLUMN` with explicit PRAGMA check. **Placebo** — the fix was in a code path that never executed because of the root cause fixed by DG-131.0.2. Documented as institutional lesson learned: `SIEMPRE empirical inspection FIRST before speculative fixes.`

- **DG-131.0.2 — Real root cause: schema.sql `CREATE INDEX ON group_id` removed** (Cycle 117 reactive real). Root cause identified via `node + node-sqlite3-wasm` inspection of the real user's `SYNAPTIC_SAAS` `colony.db`: schema.sql had `CREATE INDEX IF NOT EXISTS idx_*_group_id ON <table>(group_id)` statements running BEFORE the ALTER TABLE in JS (schema.sql executes first via `db.exec(readFileSync)`). On existing v6 DBs, `CREATE TABLE IF NOT EXISTS` skipped (table exists without column), then `CREATE INDEX ON group_id` failed with "no such column" aborting the whole migration path. Fix: remove those CREATE INDEX statements from schema.sql; keep them only in colony-db.ts JS after the PRAGMA-guarded ALTER. Empirically verified pre-ship on a clone of the real user's v6 DB: schema `6→7` bumped cleanly, 49 verdicts preserved, columns + indexes created without errors.

### Changed

- `TomoScanDiffSchema` extended with `reclassifiedByReason?: { classChanged, confidenceDelta, providerChanged }` optional — additive backward-compat. Legacy tomos without this field remain valid.
- `TomoFindingSchema` extended with `previouslyVerdicts?: TomoPreviousVerdict[]` + `groupId?: string` + `isGroupRepresentative?: boolean` — all optional additive.
- `ExtensionFindingSchema` mirrors the tomo extensions (extension parses a minimal subset).
- Extension webview `renderCard` now emits: `renderGroupedBadge(finding)` (GROUPED REP / GROUPED), `renderVerdictChangedBanner(finding)` (⚠ banner if history[0] differs from history[1] with reason heuristic), `renderPreviouslySection(finding)` (collapsible details section with N prior verdicts). New CSS classes: `.grouped-badge`, `.grouped-representative`, `.grouped-member`, `.verdict-changed-banner`, `.previously`, `.prev-list`, `.scan-diff`, `.diff-reclassified`.
- CLI `triage` command flow: split `toTriage` into `groups` + `solitary` (or all solitary if `--no-group`); 1 LLM call per group representative; POST-loop propagation of N-1 members with downgraded confidence + rationale suffix + `groupId` + `isGroupRepresentative=false`; post-triage breakdown line with reason categorization + CI gate evaluation.

### Known Issues / Honest tradeoffs (anti-optimism active)

- **User's `agents.yaml` config bug persistent** (side observation, not FASE III related) — `context=Anthropic` + `remediation=Anthropic` with `model: deepseek-v4-pro` (or `v4-flash`) triggers 404 "model: deepseek-v4-flash not_found_error" on 46 calls per scan (23 context + 23 remediation). Documented since Baseline-13. User-side fix pending — better error messages could help discovery (candidate for follow-up).
- **Sidebar interactive chip filter NOT implemented in v1** — deferred to Sub-A2 v2 (DG-132.0.1 reactive if user feedback). Users who want to filter by diff status (new/reclassified/unchanged) must scroll the sidebar. The CLI `diff --json` command is available as escape hatch for programmatic filtering.
- **Group representative choice = `members[0]`** (order of appearance in the Coordinator) — deterministic but not necessarily "best" (highest severity + reachability). Trade-off acceptable for v1; refinement candidate (DG-131.0.5 reactive if empirical evidence emerges).
- **`findingGroupKey` uses literal `ruleId`** — 2 distinct CVEs on the same package do NOT group. Trade-off vs semantic grouping (that would cross-CVE if same package/version). More cautious posture — acceptable v1.
- **Context + Remediation only for group representative** — members inherit the triage verdict but sidebar shows "no context" + "no remediation" sections for members. Trade-off vs N-1 duplicate agent calls. The GROUPED badge signals to the user that the semantics live in the representative.
- **Confidence downgrade factor 0.9 is opinionated** — matches DG-131 A design goal (epistemic honesty: high confidence on the group, medium confidence on each member individually). Users who want a different weight should file a follow-up.
- **Migration test coverage gap** — no unit test for the v6→v7 schema migration path (requires manual setup: create v6 DB, upgrade, verify). Empirical pre-ship testing on real user DB clone was the workaround. Follow-up candidate.
- **Cost varies significantly across providers** — Baseline-16 with `deepseek-v4-pro` cost 4× Baseline-15 with `deepseek-v4-flash` on identical workload; v4-pro also produced 3 JsonParseError degradations vs 0 for v4-flash. User-side cost/quality trade-off (BYOK design preserves user choice).
- **N=1 empirical sample per baseline** — extrapolation across workspaces requires further validation. 5 baselines in a single workspace is strong evidence but not conclusive.
- **FASE III took 5 vsix updates** (step-130-1 + step-131-1 broken + step-131-2 placebo + step-131-3 real + step-132-1) — user install fatigue moderate. Trade-off vs correctness.

### Notes

- **Empirical validation trajectory across 3 baselines**: Baseline-14 (DG-130 A) → Baseline-15 (DG-131 A post-hotfixes) → Baseline-16 (DG-132 A). Total FASE III duration: 3 days (2026-07-03 to 2026-07-05) vs estimate 4-6 weeks. Velocity high due to incremental scope + strong empirical validation loops + institutional lesson learned reinforced.
- `pnpm verify` VERDE: **70 test files / 894 tests / 3 skipped** + manifest gate + activation gate (9 commands + 15 subscriptions). Test growth from v0.3.17 (779 tests) to v0.3.22: **+115 tests** cumulative across all FASE III DGs (17 DG-130 A + 18 DG-131 A + 9 DG-132 A + others).
- `vsce publish` to the VS Code Marketplace is **not** part of this release. The Marketplace listing remains on v0.3.3; **19 GitHub-only releases** now accumulate (v0.3.4 → v0.3.22) — new maximum skip range. To install in VS Code, download `synaptic-sentinel-0.3.22.vsix` from the GitHub Release and use `code --install-extension` or _Install from VSIX..._. Marketplace publish planned as a separate cycle (BYOK PAT + `vsce publish` stay user-side per project policy).
- **Roadmap next**: FASE IV backlog attack. Priority candidates (empirically motivated): (a) R25 sidebar interactive chip filter (DG-132.0.1 reactive — completes Sub-A2 v2 promise from Baseline-16 user friction); (b) Better `agents.yaml` config validation error messages (help users discover their model/provider mismatch faster); (c) R21 SBOM export (SPDX / CycloneDX) for compliance workflows.

## [0.3.17] - 2026-07-01

**Interaction Graph Layer (R18 v1) infrastructure + telemetry + critical TypeScript ESM resolver fix** (Cycle 111, DG-123 A + DG-123.0.1 + DG-123.0.2). Adds a file-level Interaction Graph to the Coordinator — every Finding in a supported language (TS/TSX/JS/Python) now carries `fileContext` (role + imports/importedBy) and `symbolContext` (top-level symbols) that the Brain Layer receives as part of the Triage prompt. Ships with Output-channel telemetry to observe the graph, plus a critical hotfix for the resolver that made it useful for TypeScript ESM projects (specifiers ending in `.js`).

**Empirical classification (Baseline-8d in SENTINEL workspace)**: **H1.5-implicit**. The graph builds correctly with rich data (e.g. `colony-db.ts role=library imports=1 importedBy=3 symbols=14`), the LLM (Sonnet-4.6 via deepseek-v4-flash) produces sophisticated rationales, but does NOT explicitly cite the graph section keywords (`imported by`, `exports`, `library`, `entry`). Interpretation: for intra-file findings (like SENTINEL's `eval-usage` and `taint-command-injection`), the graph context is structurally redundant — the verdict depends on local API usage. R18 v1's real value would surface on cross-module findings; symbol-level cross-file resolution (R18 v2) is documented backlog.

### Added

- **DG-123 A — R18 v1 Interaction Graph Layer** (Cycle 111). New module `@synaptic-sentinel/core` `packages/core/src/coordinator/interaction-graph.ts` (~560 lines): `SUPPORTED_LANGUAGES` = `['typescript', 'tsx', 'javascript', 'python']` + `FileContextSchema` (`language` + `inferredRole` (`entry`/`library`/`test`/`leaf`) + `imports` + `importedBy`) + `SymbolContextSchema` (`definedSymbols` + `exportedSymbols`) + `buildInteractionGraph(rootPath)` two-pass walker (WASM parsing via `web-tree-sitter@0.20.8` + `tree-sitter-wasms@0.1.13` for the 4 grammars, +5.87 MB uncompressed / +750 KB gzipped vsix bloat accepted for real AST fidelity). Skip segments inherited from DG-117 A. Fallback graceful — if WASM fails to load, the graph is empty and findings keep their pre-DG-123 A behavior.

  New Coordinator Stage 1.5b (`runScan`): between the exclude-list filter and Stage 2 dedup, `buildInteractionGraph` is called once per scan; each Finding whose `location.path` matches a graph node gains `fileContext` + `symbolContext` (opt-in, additive). Findings in unsupported languages (Rust, Go, `package-lock.json`, `.yml`, `Dockerfile`) or with parse errors keep both fields `undefined`. The Triage Agent and Context Agent user prompt gain a new "**File interaction context (DG-123 A — system-as-graph)**" section formatted by `formatInteractionContext(finding)`, with caps `MAX_LISTED_IMPORTS_IN_PROMPT = 8`, `MAX_LISTED_IMPORTERS_IN_PROMPT = 8`, `MAX_LISTED_SYMBOLS_IN_PROMPT = 12` (defensive against prompt bloat in hub files).

- **DG-123.0.1 — Interaction Graph telemetry via ScanOptions callbacks** (Cycle 111 sub-hotfix). Coherent with the existing `onScoutSettled` pattern: two new optional `ScanOptions` fields `onInteractionGraphBuilt?: (stats: InteractionGraphStats) => void` and `onFindingEnriched?: (event: FindingEnrichedEvent) => void` — best-effort (try/catch defensive), so callback throws never break the scan. The CLI wires both to `spinner.log('[DG-123 A] ...')` lines that surface in the extension's terminal output. Enables observability of the graph state per scan: `[DG-123 A] graph built: N node(s), M/K finding(s) enrichable, Xms` + per-finding `[DG-123 A] enriched <path> role=<role> imports=N importedBy=M symbols=K`. Without this, silent structural failures of the graph (WASM load errors, path resolution bugs) would be invisible.

- **DG-123.0.2 — Critical resolver fix for TypeScript ESM imports** (Cycle 111 sub-hotfix). Baseline-8c in SENTINEL identified that `resolveImportPath` pre-fix treated file extensions as additive suffixes (e.g. `foo.js` + `.ts` = `foo.js.ts` — inexistent) instead of substitutes for the TypeScript ESM idiom `import { X } from './foo.js'` (where the source file on disk is `foo.ts`, the `.js` only exists post-build in `dist/`). Effect on SENTINEL Baseline-8c: **100% of relative imports failed to resolve** → all 4 enrichable findings showed `imports=0 importedBy=0 role=entry` (cascade of `inferRole` returning `'entry'` when `importedByCount === 0`). New `EXTENSION_SUBSTITUTES` table maps: `.js → [.ts, .tsx, .jsx]`, `.mjs → [.mts]`, `.cjs → [.cts]`, `.jsx → [.tsx]`. `resolveImportPath` refactored into 4 cases with early return. Semantics preserved for all cases that already worked. Baseline-8d confirmed empirically: `colony-db.ts` and `cli-runner.ts` now show `imports=1 importedBy=3 role=library` in the telemetry.

### Changed

- `FindingSchema` extended with optional `fileContext?: FileContext` + `symbolContext?: SymbolContext`. Additive + backward-compatible: findings persisted in `colony.db` before DG-123 A remain valid with both fields `undefined`.
- `ScanOptions` extended with optional `onInteractionGraphBuilt?` + `onFindingEnriched?` callbacks (DG-123.0.1). Additive — callers not passing them see unchanged behavior.
- `packages/vscode-extension/scripts/copy-cli-assets.mjs` now packages 5 additional WASM files (`tree-sitter.wasm` runtime + 4 grammars from `tree-sitter-wasms@0.1.13`, Unlicense/public domain). `web-tree-sitter` added to `externalDeps` and to `--external:` in the esbuild bundle commands. Fail-loud on missing WASM.
- New exports from `@synaptic-sentinel/core`: `SUPPORTED_LANGUAGES`, `FileContextSchema`, `SymbolContextSchema`, `FileSymbolSchema`, `buildInteractionGraph`, `detectLanguage`, `getInteractionContextForPath`, `InteractionGraphStats`, `FindingEnrichedEvent`.

### Known Issues / Honest tradeoffs (anti-optimism active)

- **LLM utilization is workload-dependent** — Baseline-8d in SENTINEL classified as **H1.5-implicit**: with rich graph data (`imports=1 importedBy=3 role=library` for `colony-db.ts` + `cli-runner.ts`), the LLM produces sophisticated FP rationales (`spawn env option, no shell` / `conditionally access __filename`) but does NOT explicitly cite the graph section keywords. The 4 SENTINEL findings are intra-file (verdict depends on local API usage, not module relationships), so the graph context is structurally redundant. R18 v1's real value would surface on **cross-module findings** (e.g. SYNAPTIC_SAAS `agent.ts` calling `agentLoop.execute()` defined in another file) — but v1 only does file-level, not symbol-level cross-file. Symbol-cross-file is documented backlog (R18 v2 in the competitive research doc §12.5).
- **Only 4 languages in v1** — TS/TSX/JS/Python. Findings in Rust, Go, Java, Ruby, C#, Swift, etc. get `fileContext` + `symbolContext` = `undefined` (graceful degradation). Adding grammars is straightforward but each adds 2-3 MB to the vsix; deferred until user demand emerges.
- **Only relative static imports resolve** — bare imports (`react`, `zod`, `express`, `@synaptic-saas/core`) explicitly return `null`. Cross-package internal imports in a pnpm workspace count as bare unless the specifier uses relative paths. Observable effect: `imports=1` for files with 8+ actual imports because 7 are bare. Bare imports as informational metadata is a future refinement (R18 v1.1 candidate).
- **`role='leaf'` semantics ambiguity** — `inferRole` returns `'leaf'` when `importedByCount === 1` (after the `>= 2 → library` check). Conventionally "leaf" implies zero importers. Rough heuristic that works for the intended goal (rough role labels for the LLM) but a purist might refine in v1.1.
- **First-scan latency +500ms-2s** — WASM init cost + graph build cost. SENTINEL (~1200 files) takes ~500-1400ms; larger monorepos can take 5-30s. Not cached across scans (each `runScan` rebuilds). Cache-by-content-hash is a future optimization if user reports pain.
- **Provider intermittent empty responses** (non-DG-123 issue, side observation): during Baseline-8c and 8d, the LLM provider `deepseek-v4-flash` occasionally returned `Respuesta OpenAI-compatible sin texto en choices[0].message.content` for specific findings (`Security check suppressed` persistently 2/2, `CORS` flipped success → failure across runs). Not a graph bug — reproducible with the same provider outside of R18 v1. Separate follow-up if it persists (DG-125 A candidate).
- **`role=library` cascade fixed by DG-123.0.2** — files that pre-fix showed `role=entry` (because `importedByCount === 0` was cascade from the resolver bug) now correctly report `role=library` (importedByCount ≥ 2). Users of step8.vsix / step9.vsix who saw all `role=entry` in the telemetry Output should re-install this release to see accurate roles.

### Notes

- **Empirical validation trajectory**: Baseline-8 in SENTINEL (colony memory pre-cached FP for 4 findings → LLM not invoked) → Baseline-8b in SYNAPTIC_SAAS (single enrichable finding with sparse data attributed at the time to Fastify autoload — later revealed to be part of the DG-123.0.2 resolver bug) → Baseline-8c in SENTINEL post-clear-learning_records (H2-late confirmed with root cause identified: `imports=0 importedBy=0` for all TS findings) → Baseline-8d in SENTINEL post-DG-123.0.2 fix (rich data confirmed: `imports=1 importedBy=3 role=library` for `colony-db.ts` and `cli-runner.ts`; H1.5-implicit classification).
- `pnpm verify` VERDE: 63 test files / **779 tests** + manifest gate + activation gate (9 commands + 15 subscriptions). Test growth from v0.3.16: **+16 tests** (763 → 779), of which **+13** are the interaction-graph fixture matrix (DG-123 A) + **+3** the resolver fix (DG-123.0.2 `.js → .ts / .tsx / .jsx`, `.mjs → .mts`, negative regression).
- `vsce publish` to the VS Code Marketplace is **not** part of this release. The Marketplace listing is on v0.3.3; **15 GitHub-only releases** now accumulate (v0.3.4 → v0.3.17) — new maximum skip range of the project. To install in VS Code, download `synaptic-sentinel-0.3.17.vsix` and use `code --install-extension synaptic-sentinel-0.3.17.vsix` or _Install from VSIX..._ in the Extensions view.
- **Roadmap next**: R18 v1.1 (bare imports as informational metadata + symbol count refinement for entry/library edge cases); R18 v2 (symbol-level cross-file — resolve `agentLoop.execute()` to the defining file's context); DG-125 A (provider intermittent-empty follow-up if it persists).

## [0.3.16] - 2026-05-31

**Noise reduction + TP/risk split UX win** (Cycle 108-109, DG-117 A + DG-117.0.1 + DG-118 A). Cuts ~80% of the structural noise from scout output (test fixtures, build artifacts, scanner installer assets) and splits the LLM **confidence%** away from a new **`priorityScore`** that combines severity with the triage classification — fixing the empirical user-confusion "the TP% reads as priority alongside severity" reported in the SENTINEL evaluation handoff.

### Added

- **DG-117 A — Scout exclude-list post-hoc filter in Coordinator pre-stage-2 (Cycle 108)**. New `DEFAULT_EXCLUDED_PATH_SEGMENTS` + `isPathExcluded(path, excluded?, filenameSubstrings?)` util in `@synaptic-sentinel/core`. The Coordinator now drops findings whose `location.path` contains exactly one of the noise segments **before** stage 2 (dedup + fp_known) — the descarded ones count as `suppressedCount`. Initial segment set (9): `fixtures`, `__fixtures__`, `node_modules`, `dist`, `build`, `out`, `coverage`, `vendor`, `__pycache__`. Decision deliberada: **NO `test`/`tests` segment** (over-reach would silence legitimate security tests of auth/validation). Applies to ALL 5 scouts via Coordinator (not per-scout flags) — simpler, no per-binary flag-syntax conversion.

- **DG-117.0.1 hotfix decimal — Empirical extension (Cycle 108)**. Baseline-6 in the SENTINEL workspace revealed 3 noise patterns the initial set missed: `tests/benchmark/ground-truth.json` (benchmark test data), `.scanners/<scanner>/...` (CLI-installer artifacts of scanner OSS binaries), and `*.test.*` / `*.spec.*` filename suffixes (test code with intentional vulnerable patterns). The exclude logic extended with: 2 new segments (`benchmark`, `.scanners`) + new constant `DEFAULT_EXCLUDED_FILENAME_SUBSTRINGS = ['.test.', '.spec.']` matched against the last path segment via substring containment. `isPathExcluded` signature extended to 3 args (backward-compatible — 2-arg callers still work). Result on SENTINEL: 34 findings → 19 → **4** (-30 suppressed = -88% noise; only 2 real-code FPs + 2 meta-noise survive).

- **DG-118 A — TP/risk split (Cycle 109, backlog #5 from the user-handoff)**. New field `Finding.priorityScore?: 'urgent' | 'high' | 'medium' | 'low' | 'noise'` computed deterministically by `computePriorityScore(severity, triageClassification?)`. The algorithm (Sub-option B, user-approved):
  - `TP × severity` → severity directly mapped (`critical → urgent`, `high → high`, ..., `info → low` floor)
  - `INC × severity` → severity DEMOTED one step (uncertainty)
  - `Untriaged × severity` → severity directly (pessimistic: could-be-TP)
  - `FP × any` → `noise` (LLM dismissed, deemphasis visual)

  The sidebar now renders TWO badges side-by-side at the head of each card (severity + priority, deliberately different colors) plus a state badge on the right showing only `TP`/`INC`/`FP`/`NEW` — **the confidence% is moved to a secondary line in the brain section** with the explicit label `LLM confidence: N%`. This separates "how sure the LLM is of its verdict" (confidence%) from "how urgent is action" (priorityScore) — the empirical confusion that motivated the split.

  Cross-workspace validation in `SYNAPTIC_SAAS` (Baseline-7): **37 findings**, all 5 priority tiers present (urgent=2, high=16, medium=15, low=2, noise=2), `priorityScore` populated 37/37, sanity matrix PASS across `noise ⇔ FP`, `urgent ⇔ critical+TP`, `(low, inconclusive) → low (floor)`, `(medium, inconclusive) → low (demote)`, `(high, inconclusive) → medium (demote)`.

### Changed

- `FindingSchema` extended with optional `priorityScore?`. Additive + backward-compatible: findings persisted in `colony.db` from earlier scans accept the absence; the UI falls back gracefully to severity-only rendering when missing.
- `ScanOutcome.suppressedCount` now aggregates path-excluded findings (DG-117 A) + dedup + `fp_known` suppression (stage 2). User sees the total; the per-bucket breakdown is internal.
- Sidebar `state-badge` no longer includes the confidence% — that lived alongside the state label (`TP 95%` → just `TP`). The confidence% moved to the brain section line with the explicit `LLM confidence: N%` label.

### Known Issues / Honest tradeoffs

- **`priorityScore` is per-finding; SCA grouped remediations (DG-113 A) show 1 action per package family**. Observed during Baseline-7: `high=16` priority counts in SYNAPTIC_SAAS is dominated by ~14 protobufjs CVEs that collapse to **one** `Upgrade protobufjs to 7.5.8 / 8.2.0` remediation action via the existing DG-113 A grouping. The two views disagree on "how much work." Surfacing priority at the group level is a future improvement candidate (tracked as `DG-future-group-priority`).
- **Severity ↔ priority divergence is by design**, not a bug — that is the point of the split. E.g. `(medium, inconclusive) → low` priority. The UI distinguishes them via different colors + position; if the visual distinction proves insufficient, the priority badge can be re-styled (e.g. explicit "PRIO:" prefix) in a follow-up.
- **The exclude-list is hardcoded** (no `.sentinelignore` yet). If you have a project with a directory legitimately named `fixtures` / `benchmark` / `vendor` (used for production code, not test data), findings there are silenced. User-configurable exclude is deferred to a future sub-DG if demand emerges.
- **The exclude post-hoc filter doesn't save scout CPU** — Trivy/OpenGrep/etc. still scan the noise paths; the Coordinator just discards the findings afterwards. Acceptable for current workspace sizes; if very large monorepos surface scan-time issues, a future hotfix can push exclude flags to the scout binaries (`trivy --skip-dirs`, OpenGrep `--exclude`, etc.).
- **Inconclusive-but-well-reasoned SAST taint verdicts** (carried over from v0.3.15) — unchanged. `inconclusive`-well-reasoned remains success by design for findings whose sink implementation lives in another file.

### Notes

- Empirical validation: SENTINEL workspace (Baseline-6 / 6.1 / 7) confirmed exclude effectiveness; SYNAPTIC_SAAS workspace (Baseline-7 cross-workspace) confirmed `priorityScore` algorithm correctness with diverse data (TP/INC/FP across all 5 severity levels).
- `pnpm verify` VERDE: 62 test files / **763 tests** + manifest gate + activation gate (9 commands + 15 subscriptions). Test growth from v0.3.15: **+56 tests** (707 → 763), of which **+15** are the exclude-list matrix (DG-117 A) + **+12** the hotfix extension (DG-117.0.1) + **+29** the priority-score 20-case matrix and webview render assertions (DG-118 A).
- `vsce publish` to the VS Code Marketplace is **not** part of this release. The Marketplace listing is on v0.3.3; **14 GitHub-only releases** now accumulate (v0.3.4 → v0.3.16) — the largest skip range of the project. To install in VS Code, download `synaptic-sentinel-0.3.16.vsix` and use `code --install-extension synaptic-sentinel-0.3.16.vsix` or _Install from VSIX..._ in the Extensions view.

## [0.3.15] - 2026-05-30

**prismjs misleading remediation fix** (Cycle 107, DG-115 A + DG-115.1 A G7). Resolves the **🚨 prismjs** Known Issue called out in the v0.3.14 release notes and verified empirically against the SYNAPTIC_SAAS web lockfile. For SCA findings where the vulnerable package is a transitive copy pinned by a parent, the sidebar now emits an `overrideDirective` (npm `overrides` / yarn `resolutions` / pnpm `pnpm.overrides`) instead of — or in addition to — the misleading "upgrade to X" recommendation that a top-level bump alone does NOT honor.

### Added

- **DG-115 A — `overrideDirective` for transitive nested-pinned SCA findings** (from report §4 #15). Trivy v0.70.0 already exposes `Result.Packages[]` with full dep graph + `PkgIdentifier.UID` for 1:1 vulnerability↔package matching; the normalizer now consumes it. For each finding the new `sca.dependencyContext { directness: 'direct' | 'indirect' | 'root' | 'unknown', pinnedBy: string[], hasSiblingFixedCopy: boolean }` is computed. When a `FindingGroup` contains at least one `indirect` finding and the package manager is known (`npm`/`yarn`/`pnpm`), the remediation now carries an `overrideDirective` with: `manager`, `packageName`, `versionRange` (`^X.Y.Z` of the recommended fix major track), a copy-pasteable `snippet`, `hasSiblingFixedCopy`, and a deduped `pinnedBy` list. The sidebar renders the directive as a dominant block above the children, with a Copy button (clipboard API + `getSelection().selectAllChildren` fallback), and cites the pinner by name in the risk caveat plus a conservative-alternative exact-version recommendation.

- **DG-115.1 A G7 — STRONG / SOFT visual hierarchy in the sidebar (webview-only refinement)**. Reserves the prominent red treatment for the only case that demands it (`hasSiblingFixedCopy: true` — a fixed copy already exists top-level, e.g. prismjs 1.30.0 top-level + 1.27.0 nested under refractor → **a top-level bump alone will NOT fix this**). The SOFT case (`hasSiblingFixedCopy: false`, ~8 findings per scan: protobufjs / node-forge / fast-uri / uuid / etc.) is now collapsed by default inside a `<details>` block with a one-liner summary "**Transitive (via `<pinnedBy[0]>`) — plain bump usually works; override if it persists (`<manager>`)**". Expanding the block reveals the same full body (caveat + plain bump line + snippet + Copy + risk caveat) as before. CSS uses VS Code semantic variables (`--vscode-editorError-foreground` / `--vscode-editorWarning-foreground` and the matching `inputValidation-*Border`) for theme coherence in dark / light / high-contrast. Data of the tomo is unchanged — `overrideDirective` is still computed and persisted for both SOFT and STRONG cases; only the render is refined.

### Changed

- `TrivyResultSchema` extended with optional `Type?` (`npm`/`yarn`/`pnpm`) and `Packages?: TrivyPackage[]` (the full dep graph with `Relationship`, `DependsOn`, `Identifier.UID`). Additive — older Trivy versions that don't emit these fields degrade gracefully (no `dependencyContext`, no `overrideDirective`).
- `ScaMetadataSchema` extended with optional `packageManager?: string` and `dependencyContext?: DependencyContext`. Additive + backward-compatible — older Findings persisted in `colony.db` are accepted unchanged.
- `RemediationTargetSchema` extended with optional `overrideDirective?: OverrideDirective`. Re-scan to populate.
- New dependency: `semver` in `@synaptic-sentinel/scouts` (used to compare package versions for `hasSiblingFixedCopy` detection).

### Known Issues

> The 🚨 prismjs warning from v0.3.14 release notes is **retired**. Override directives are now emitted for any transitive nested-pinned SCA finding, with a strong / soft caveat graduation. For the prismjs case specifically, the sidebar surfaces the override block prominently — a manual `npm ls prismjs` is no longer required to discover the misleading bump path.

- **Parent/child SCA correlation** (e.g. `@protobufjs/utf8` finding listed as a separate group from its parent `protobufjs`) remains deferred. The exact-match family key in Step 4 is a deliberate trade-off to avoid over-merging unrelated scoped packages. A proper dep-graph-aware family resolver is tracked as `DG-future-SCA-dep-graph`.
- **Reachability framework-level** (e.g. config-gated CVEs like fastify `trustProxy`) remains deferred. The new `sca.dependencyContext` and `sca.packageManager` fields are the data foundation for it — implementation is the next major SCA feature beyond DG-115.
- **Inconclusive-but-well-reasoned SAST taint verdicts** as documented in v0.3.14 — unchanged. `inconclusive`-well-reasoned remains success by design for the class of finding where the sink expression's implementation lives in another file.

### Notes

- DG-115 A and DG-115.1 A G7 were both verified empirically against the SYNAPTIC_SAAS web lockfile (`pnpm-lock.yaml` with `react-syntax-highlighter@15.6.6 → refractor@3.6.0 → prismjs@1.27.0` chain + `prismjs@1.30.0` top-level). The capture vsixes (`step5.vsix` for DG-115 A, `step5b.vsix` for the G7 refinement) are bundled into this v0.3.15 release.
- Trivy `DependsOn` lists **resolved** versions, not the **constraint ranges** the pinner declared (`^` vs `~` vs exact). SENTINEL therefore cannot decide automatically whether a plain top-level bump satisfies the pinner's constraint; the SOFT / STRONG split uses `hasSiblingFixedCopy` (binary) as a safe over-approximation. The deferred parent/child + reachability features will need a manifest-aware input source for full constraint reasoning.
- `pnpm verify` VERDE: 60 test files / 707 tests + manifest gate + activation gate (9 commands + 15 subscriptions).
- `vsce publish` to the VS Code Marketplace is **not** part of this release. The Marketplace listing is on v0.3.3; the **12 GitHub-only releases** (v0.3.4 → v0.3.15) accumulate user-side publishing operations. To install in VS Code, download `synaptic-sentinel-0.3.15.vsix` and use `code --install-extension synaptic-sentinel-0.3.15.vsix` or _Install from VSIX..._ in the Extensions view.

## [0.3.14] - 2026-05-30

**Brain Layer + SCA major release** — packages 5 cycles of work (Cycles 99-105, DG-110 → DG-113.1 A) responding to the SENTINEL-EVALUATION-REPORT empirical evaluation against a real codebase.

> **⚠️ Safety-critical upgrade**. The previous release v0.3.13 (and the v0.3.3 currently on the Marketplace) contains a temporal-cutoff bug that causes the Brain Layer to dismiss real 2026 CVEs as "fabricated" with high confidence — burying a serious vulnerability with a confident false-positive. Step 2 of this release fixes that bug with a 3-layer defense in depth. **Upgrade strongly recommended for any user on v0.3.3 or v0.3.13.**

### Added

- **Step 1 (DG-110 A) — Determinism**: `temperature: 0` hardcoded in `AnthropicLlmClient.completeWithUsage`. The Anthropic client was running at the default `1.0`; the OpenAI-compatible client already pinned `0` for security-tool determinism. Aligns both adapters under the same explicit policy.

- **Step 2 (DG-111 A) — Temporal-cutoff bug fix (BLOCKER from the report §4 #1)**. 3-layer defense in depth against the LLM dismissing real, scanner-confirmed CVEs as "fabricated"/"non-existent"/"future":
  - **Capa 1 (prompt)**: `SYSTEM_PROMPT` rewrite — Software Composition Analysis (SCA) explicitly modeled (was only SAST/secrets); NEW `GROUND TRUTH` section fixing scanner-provided metadata (CVE IDs, package names, versions, advisory dates) as authoritative; explicit instruction: "Your training cutoff is NOT the authoritative source of CVE existence — the scanner's CVE feed is"; criteria for `false_positive` expanded with a negative rule: "Do NOT classify as `false_positive` on the basis that a CVE, version, release, or advisory date does not exist, is fabricated, is fictional, is future-dated, or similar".
  - **Capa 2 (date injection)**: NEW `TriageAgentOptions.currentDate` (defaults to today's UTC ISO date); user prompt now starts with `Current date (real-world authoritative): <YYYY-MM-DD>`. Defense in depth: even if the model strips/caches the system prompt, the user prompt asserts the real-world temporal frame on every call.
  - **Capa 3 (deterministic guard)**: NEW `guardAgainstFabricatedDismissals(verdict, category)` overrides `false_positive` to `inconclusive` (confidence 0.5) when the rationale contains dismissal patterns (`fabricated`, `fictional`, `spurious`, `non-existent`, `not a real`, `future-dated`, `future cve/release/version/advisory`). Overrides preserve the original rationale (truncated to 200 chars) for audit.

- **DG-111.1 A — Chain-of-Thought schema field order**: the JSON shape in the `SYSTEM_PROMPT` now lists `rationale` BEFORE `classification` and `confidence`. The LLM emits fields in the order shown, so writing the rationale first forces it to reason through the scanner-confirmed facts before committing to a verdict. Fixes verdict↔rationale contradictions observed in multi-branch fix cases (e.g. `agentLoop.execute()` rationales concluding "this appears to be a true positive" while the verdict said `false_positive`).

- **DG-111.2 A — Guard precision (scope to SCA)**: the temporal-cutoff guard now only applies to findings of `category: 'SCA'`. Avoids misfire on Secrets/SAST/IaC/VibeCoded/BusinessLogic findings whose legitimate FP rationales may contain words like "not a real production secret" (test fixtures) — a regression observed in the real-world re-scan of v0.3.13.

- **Step 3 (DG-112 A) — SAST taint dataflow trace (from report §4 #3)**. OpenGrep's `dataflow_trace` (emitted by `mode: taint` rules) is now captured by the normalizer, canonized to a new optional `Finding.dataflowTrace` field (additive, backward-compatible), and included in the Triage Agent's user prompt as `Dataflow trace (source → intermediate → sink)`. Defensive caps on the prompt section: max 25 intermediate steps (middle elided with a marker if more), max 200 chars per step `content` (truncated with `…`). Resolves "sink not visible" hedging — the LLM can now reason about the real `agentLoop.execute(orchestrationRequest)` sink instead of just the rule-match snippet.

- **Step 4 (DG-113 A) — SCA correlation/dedup (from report §4 #4)**. SCA findings are now grouped by package family (exact package-name match — `protobufjs` ≠ `@protobufjs/utf8`) in the tomo output. Each group includes the unified remediation target as the **MAX semver per major track** of all known fix versions in the group (e.g. `{"7": "7.5.8", "8": "8.2.0"}` with display `"7.5.8 / 8.2.0"`), with a heterogeneity flag when the fix set crosses multiple major tracks. Captures cross-lockfile (root + web/server) + intra-package (multiple CVEs against the same package) duplications. The sidebar renders an expandable "SCA grouped remediations" section above the individual findings. Parent/child resolution (e.g. `@protobufjs/utf8` ↔ `protobufjs`) requires a dep-graph traversal and is **deferred — see Known Issues**.

- **DG-113.1 A — Discard downgrade tracks**: `computeRemediationTarget` now filters major tracks below the MIN installed major across the group. Empirical trigger from a real-world re-scan: `fast-xml-parser` 5.5.6 was being recommended `4.5.5 / 5.7.0` — `4.5.5` is a major-version downgrade that would break user code. Post-fix the same input yields `5.7.0` only.

### Changed

- `FindingSchema` extended with optional `dataflowTrace?` (Step 3) and `sca?` (Step 4) sub-objects. Additive + backward-compatible: Findings persisted in `colony.db` from earlier scans are accepted unchanged; re-scan to populate the new fields.
- `TomoBodySchema` extended with optional `groups?: FindingGroup[]`. The canonical integrity hash includes `groups`, so tomos before and after this release have different hashes by design.
- New dependency: `semver` in `@synaptic-sentinel/core` (for `RemediationTarget` semver math).

### Known Issues

> **🚨 prismjs CVE-2024-53382 — false sense of remediation (deferred from report §4 #15)**. The Brain Layer correctly identifies `prismjs` 1.27.0 as a true positive and recommends "upgrade to 1.30.0". However in many repos the top-level `prismjs` is already 1.30.0 — the vulnerable 1.27.0 is nested under `refractor` pinned to `~1.27.0`. **A naive top-level bump does NOT fix the vulnerability**. Resolving this requires `npm:resolutions` / `yarn:resolutions` overrides or dep-graph-aware remediation, which is deferred to a future release (tracked as `DG-future-SCA-dep-graph` in the project). **For any prismjs advisory, verify manually with `npm ls prismjs` after applying the recommended bump** — and apply an `overrides` directive if a transitive copy remains.

- **Parent/child SCA correlation** (e.g. `@protobufjs/utf8` finding listed as a separate group from its parent `protobufjs`). The exact-match family key in Step 4 was a deliberate trade-off to avoid over-merging unrelated packages (`@types/node` + `@types/lodash` etc. would be wrongly clustered by a naive scope-strip). Resolving parent/child correctly requires a dep-graph, deferred to the same future release.
- **Inconclusive-but-well-reasoned SAST taint verdicts**: even with the dataflow trace, the LLM sees the sink _expression_ but not its _implementation_ (which lives in another file). For sinks like `agentLoop.execute()`, an `inconclusive` verdict with a well-reasoned rationale about the visible sink is the expected ceiling without AST cross-file resolution. **`inconclusive`-well-reasoned is success by design** for this class of finding; FP is a bonus when the sink expression is recognizable as non-vulnerable in itself.

### Notes

- The previous release v0.3.13 saw 2 hotfix iterations (DG-111.1, DG-111.2) discovered empirically during real-world re-scans. Both are folded into this v0.3.14 release. Step 4 added a third hotfix (DG-113.1, downgrade-track filter).
- `pnpm verify` VERDE: 60 test files / 679 tests + manifest gate + activation gate (9 commands + 15 subscriptions).
- `vsce publish` to the VS Code Marketplace is **not** part of this release. The Marketplace listing is on v0.3.3; the 11 GitHub-only releases (v0.3.4 → v0.3.14) are user-side publishing operations. To install in VS Code, download the `.vsix` and use `code --install-extension synaptic-sentinel-0.3.14.vsix` or _Install from VSIX..._ in the Extensions view.

## [0.3.13] - 2026-05-28

**Re-triage controls + cost card freshness timestamp** (DG-107 A). Closes 2 UX issues reported in empirical feedback after installing v0.3.12 and running Sentinel on a real workspace where the user changed the Brain provider mid-flow (in `.sentinel/agents.yaml`). The `feedback backlog vacío` milestone declared in v0.3.12 release notes lasted **~30 minutes** — a strong validation of the explicit anti-optimismo declared back then ("the feedback received is not exhaustive; other users could uncover new UX issues").

### Added

- **Re-triage all button in the sidebar** (DG-107 A, Issue #1) — when there are already triaged findings in the current scan, a new `Re-triage all` button appears in the sidebar summary card, next to the existing `Triage N untriaged` button (DG-101 A). Clicking it shows a modal warning dialog with the exact count of verdicts that will be overwritten, plus a caveat about LLM cost being incurred again, and explicit reassurance that **false positives marked manually (`mark-fp`) and the cost history rollup are preserved**. The button is styled with `var(--vscode-button-secondaryBackground)` so it visually distinguishes from the primary `Triage N untriaged` button. Use case: after changing the Brain provider in `.sentinel/agents.yaml` (e.g. `deepseek/v4-flash` → `anthropic/claude-sonnet-4-6`), click `Re-triage all` to re-evaluate the same findings with the new provider — otherwise the previous run's verdicts would silently skip every finding (since they're already triaged).
- **`synaptic-sentinel triage --re-triage` CLI flag** (DG-107 A, Issue #1) — equivalent to the sidebar button at the CLI level: clears all existing triage verdicts + context explanations + remediation suggestions for the scan's findings (transactional, with batches of 500 for large workspaces), then runs the full triage pipeline as if from scratch. Preserves `fp_known` (manual false positives) and `triage_token_usage` (cost history). Use for scripting / CI workflows where you want to re-benchmark a provider change without dropping the database.
- **Cost card freshness timestamp** (DG-107 A, Issue #2) — the cost card in the sidebar now shows `as of YYYY-MM-DD HH:MM` (UTC) in its header when there's at least one record in `triage_token_usage`. This timestamp comes from the latest session in the database, **not** from the run that just finished. Surfaces the case where the current triage run made 0 LLM calls (e.g. provider changed and everything was already triaged), and the cost card would otherwise look "fresh" even though it's showing data from a previous session with a different provider. The format uses pure regex parsing without `new Date()` to avoid timezone conversion — the displayed time matches what was persisted, deterministic cross-OS.

### Notes

- Scope only DG-107 A. No changes to the Scout Layer, Brain Layer adapters, benchmark runner, sidebar layout, or `colony.db` schema.
- The destructive `Re-triage all` action **only** clears the 3 enrichment tables (`triage_verdicts` + `context_explanations` + `remediation_suggestions`) for the fingerprints in the current scan. It does NOT touch:
  - `fp_known` (manual false positive marks survive)
  - `triage_token_usage` (cost history accumulates across re-triages — useful for comparing providers)
  - `learning_records` (colony memory persists)
- The MODAL warning dialog is opt-in (the user must explicitly click `Re-triage all` and then confirm). There is no "soft mode" / preview of which verdicts will be overwritten — the count is shown but not the per-finding breakdown.
- **Anti-optimismo**: the IMPACT validates empirically only by reproducing the flow (see below). Recommended 5-step validation in the next section.
- **Deferred — provider-reported badge per-row**: same deferral as v0.3.12. The cost card now has an `as of` freshness timestamp (this release) and the workflow ordering (v0.3.12), but still doesn't distinguish per-row whether the tokens came from the provider's own `usage` field (real) or the `chars/4` fallback proxy. Surfacing it per-row requires a `triage_token_usage` v5 → v6 schema migration; will land if there's empirical demand. Open an issue if you need it sooner.

### How to validate empirically

If you have a workspace with previous scan + triage data in `<workspace>/.sentinel/colony.db` (e.g. the project where you ran v0.3.12):

1. **Uninstall the previous version** (Ctrl+Shift+P → `Extensions: Uninstall Extension`, pick SYNAPTIC Sentinel; or `code --uninstall-extension RealGoLab.synaptic-sentinel`)
2. **Install v0.3.13**:
   - Download `synaptic-sentinel-0.3.13.vsix` from this release
   - `code --install-extension synaptic-sentinel-0.3.13.vsix` (or use _Install from VSIX..._ in the Extensions view)
3. **Edit `<workspace>/.sentinel/agents.yaml`** and switch the triage agent provider (e.g. from `deepseek/v4-flash` to `anthropic/claude-sonnet-4-6`, or vice versa)
4. **Reload the VS Code window** (`Ctrl+Shift+P` → `Developer: Reload Window`) so the sidebar rehydrates from cache (DG-103 A)
5. **In the SYNAPTIC Sentinel sidebar**, you should see the `Re-triage all` button in the summary card (because findings are triaged). Click it → confirm the MODAL → the triage pipeline runs again with the new provider. Inspect the cost card after: the `as of` timestamp updates to the new session, and the new provider/model appears in the breakdown.

### Known Issues

The Known Issues section is unchanged from v0.3.12 — **1 caveat structurally closed**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, DG-095 A structured in v0.3.7). External citation remains blocked until the corpus reaches ≥ 10 human-reviewed entries.

## [0.3.12] - 2026-05-28

**Cost card agent ordering fix** (DG-105 A). Closes a small but persistent user-feedback item from the v0.3.9 capture: the Brain Layer cost card in the sidebar was showing agents in a counter-intuitive order. Root cause was on the CLI/core side — `getCostHistory` ordered rows by `estimated_cost_usd DESC`, which is fine for "which agent is the most expensive" reporting but feels wrong as a primary signal in a sidebar card that's organized around the **workflow** of the Brain Layer.

### Changed

- **Cost card agents are now ordered by Brain Layer workflow** (DG-105 A) — `triage → context → remediation`, instead of by descending cost. The new SQL order in `getCostHistory` is `CASE agent_id WHEN 'triage' THEN 1 WHEN 'context' THEN 2 WHEN 'remediation' THEN 3 ELSE 99 END, provider_label`. Within each agent, rows are stable-sorted alphabetically by `provider_label`, so multi-provider setups (e.g. 3 providers × 3 agents = 9 rows) render in a predictable order. This affects:
  - The cost card in the **SYNAPTIC Sentinel sidebar** (after `Triage Findings`)
  - The CLI table output of `synaptic-sentinel cost-history`
  - The JSON output of `synaptic-sentinel cost-history --json`

### Notes

- Scope only DG-105 A. No changes to the Scout Layer, Brain Layer adapters, benchmark runner, sidebar layout, schema, or activate path.
- **Anti-optimismo**: this is a 1-line SQL change covered by 2 new unit tests. The IMPACT validates immediately after install — open any workspace with a previous triage in `.sentinel/colony.db` and confirm the cost card shows `triage → context → remediation` (alphabetical by `provider_label` within each agent for multi-provider).
- **Deferred — provider-reported badge per-row**: the cost card surfaces a `~estimated USD` caveat at the card header (since v0.3.9 / DG-099 A), but doesn't yet distinguish per-row whether the tokens came from the provider's own `usage` field (real) or the `chars/4` fallback proxy. That breakdown lives in the `synaptic-sentinel triage` terminal output today. Surfacing it per-row in the sidebar requires a small schema migration (`triage_token_usage` v5 → v6 to persist `usage_source`); will land in a future release if there's empirical demand. Open an issue if you need it sooner.

### Known Issues

The Known Issues section is unchanged from v0.3.11 — **1 caveat structurally closed**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, DG-095 A structured in v0.3.7). External citation remains blocked until the corpus reaches ≥ 10 human-reviewed entries.

## [0.3.11] - 2026-05-28

**Sidebar hydration on activate** (DG-103 A). Closes a real-world UX bug reported in feedback after using v0.3.10 on a 105-finding project: when you closed the workspace and reopened it later, the SYNAPTIC Sentinel sidebar always showed the empty state (`Run "Scan Workspace" to see findings here`) — as if no scan had ever run — even though the previous scan + triage + cost data was sitting right there in `<workspace>/.sentinel/colony.db`. After v0.3.11, the sidebar **rehydrates automatically on activate** from the cached `colony.db`, with cost: 0 (no scanners re-run, no LLM re-invoked).

### Added

- **Sidebar hydration on activate** (DG-103 A) — when the extension activates in a workspace whose `.sentinel/colony.db` (or legacy `.synaptic-sentinel/colony.db`) already contains a previous scan, the sidebar restores **silently**:
  - All findings from the latest scan grouped into the four buckets (`To fix · TP` / `Inconclusive` / `Untriaged` / `Already false positive`)
  - The triage verdict + context explanation + remediation suggestion on every previously-triaged finding (joined by stable fingerprint)
  - The **cost card** from the last triage session (loaded via the existing `cost-history --json` mechanism from DG-099 A)
  - Diagnostics in the editor (squiggly underlines in vulnerable files) and the status bar counter (`Sentinel: N finding(s)`)
- **`synaptic-sentinel show` CLI command** (DG-103 A) — reconstructs the tome of the latest scan from `colony.db` **without running scanners or LLM** (cost: 0). Used internally by the extension for the hydration above; also exposed as a regular CLI command for scripting:
  - `synaptic-sentinel show --path <dir>` → JSON tome to stdout
  - `synaptic-sentinel show --path <dir> --export <file>` → JSON tome to a file
  - Exit 0 on success, 1 if `colony.db` is missing or has no scans yet

### Notes

- Scope only DG-103 A. No changes to the Scout Layer, Brain Layer adapters, benchmark runner, sidebar layout, or `colony.db` schema.
- The hydration is **best-effort defensive**: if `colony.db` is missing, corrupted, has a schema mismatch, or any other read failure, the sidebar falls back to the empty state (`Run "Scan Workspace"...`) silently. A hydration failure will never crash the extension activation — the `try/catch` is doubled (helper + handler).
- The hydration is **async after** `activate()` returns, so it does NOT delay the extension being ready. There can be a brief moment (sub-second on small workspaces) where the sidebar shows the empty state and then snaps to the hydrated view.
- The hydration runs **once per activation** (not on file change, not on workspace folder change). If you edit code outside the extension and want a fresh scan, run `Scan Workspace` as usual.
- **Anti-optimismo**: the IMPACT validates empirically only by reproducing the flow. Recommended 4-step validation in the section below.

### How to validate empirically

If you already have a workspace with previous scan + triage data in `<workspace>/.sentinel/colony.db` (e.g. the project where you ran v0.3.10):

1. **Uninstall the previous version** (Ctrl+Shift+P → `Extensions: Uninstall Extension`, pick SYNAPTIC Sentinel; or `code --uninstall-extension RealGoLab.synaptic-sentinel`)
2. **Install v0.3.11**:
   - Download `synaptic-sentinel-0.3.11.vsix` from this release
   - `code --install-extension synaptic-sentinel-0.3.11.vsix` (or use _Install from VSIX..._ in the Extensions view)
3. **Close the project folder entirely** (File → Close Folder)
4. **Reopen the same folder** (File → Open Folder)

What you should see in the SYNAPTIC Sentinel sidebar **without running anything**:

- Summary card with the previous breakdown (e.g. `105 findings · 52 TP · 36 INC · 17 FP`)
- Cost card with the last triage session's spending
- The four bucketed sections with all your previous findings + triage verdicts + contexts + remediations
- Diagnostics squiggles in the editor
- `Sentinel: N finding(s)` in the status bar

### Known Issues

The Known Issues section is unchanged from v0.3.10 — **1 caveat structurally closed**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, DG-095 A structured in v0.3.7). External citation remains blocked until the corpus reaches ≥ 10 human-reviewed entries.

## [0.3.10] - 2026-05-28

**Triage cap controls** (DG-101 A). Closes the last silent UX trap from the v0.3.x backlog. Before this release the `Triage Findings` command silently capped at **25 findings per run** (the CLI default), skipping the rest with only a one-line note in the pseudoterminal that was easy to miss. If you ran `Triage Findings` on a workspace with 38 findings, the sidebar would show 25 classified plus 13 sitting in the `Untriaged` bucket — with no obvious next step. v0.3.10 surfaces the cap, makes it configurable, and gives you a one-click way to triage the remainder.

### Added

- **`synaptic-sentinel.triageLimit` setting** (DG-101 A) — open VS Code Settings (Ctrl+,), search for `SYNAPTIC Sentinel`, and adjust the cap to any value between 1 and 10000. The default stays at **25** to limit the cost of the first triage on a new workspace; raise it (e.g. 100, 500) when you want every finding triaged in one go. The setting only applies when you invoke `Triage Findings` from the Command Palette or the status bar — the new `Triage Remaining` button (below) intentionally ignores it.
- **`Triage N untriaged` button in the sidebar** (DG-101 A) — appears in the summary card of the **SYNAPTIC Sentinel** webview whenever there are findings sitting in the `Untriaged` bucket (the `NEW` pill in the breakdown is > 0). One click runs the Brain Layer on **all** untriaged findings — not just the next 25 — so the bucket clears in a single pass. The button uses VS Code's native button theming (`var(--vscode-button-*)`) so it blends with whatever dark/light theme you use.

### Notes

- Scope only DG-101 A. No changes to the Scout Layer, Brain Layer adapters, benchmark runner, cost card, or `colony.db` schema.
- The new command `synaptic-sentinel.triageRemaining` is deliberately **not** exposed in the Command Palette. The intent is to surface it contextually only when there's something to do — in the sidebar, next to the count of untriaged findings. If you'd prefer a palette entry too, open an issue.
- The button uses an internal cap of 9999 (rather than reading `triageLimit`) because it says `Triage N untriaged` where N is the exact bucket count — limiting it to the configured cap would be misleading. If your workspace has 10000+ pending findings, fall back to running `synaptic-sentinel triage --limit <N>` from the terminal.
- **Anti-optimismo**: the IMPACT validates empirically only by reproducing the cap. The quickest way: open VS Code Settings, set `synaptic-sentinel.triageLimit` to `5`, run `Scan Workspace` then `Triage Findings` on a project with ≥ 6 findings, and confirm that (a) only 5 get triaged, (b) the sidebar shows the rest under `Untriaged · run Triage Findings`, and (c) the `Triage N untriaged` button appears in the summary card.

### Known Issues

The Known Issues section is unchanged from v0.3.9 — **1 caveat structurally closed**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, DG-095 A structured in v0.3.7). External citation remains blocked until the corpus reaches ≥ 10 human-reviewed entries.

## [0.3.9] - 2026-05-26

**Sidebar Cost Visibility** (DG-099 A). Closes the last UI value-prop gap from Phase 11: the Brain Layer cost summary (tokens + cost USD + latency, per `(provider/model, agent)`) was previously printed only in the pseudoterminal after each `Triage Findings` run — useful in the moment, invisible once the terminal was closed or scrolled. v0.3.9 surfaces it as a persistent **cost card** in the SYNAPTIC Sentinel sidebar, right between the findings summary (introduced in v0.3.8 / DG-097 A) and the bucketed findings sections.

### Added

- **Cost card in the sidebar** (DG-099 A) — every time you run `Triage Findings`, the sidebar refreshes with a new cost card showing:
  - Title `Brain Layer cost · last session` (or `· last N sessions` if you raise the limit in a future iteration) plus the `~estimated USD` caveat.
  - A compact table per `(provider/model, agent)` row: `calls`, `input tokens`, `output tokens`, `cost USD`, `avg latency ms`. Numeric columns use `tabular-nums` so the digits align across rows regardless of length.
  - A total line below the table: `Total: N calls · X input · Y output · $Z`.
  - When no triage has run yet in the workspace (empty `triage_token_usage` table or missing `colony.db`), the card collapses to a minimal `Brain Layer cost — run Triage Findings to start tracking cost` instead of disappearing.
- **`synaptic-sentinel cost-history --json` flag** (DG-099 A) — the existing `cost-history` sub-command keeps emitting the human-readable table by default; `--json` opt-in emits a typed JSON payload (`{ limit, rows: CostHistoryRow[], totals: { calls, inputTokens, outputTokens, estimatedCostUsd } }`) to stdout. The extension consumes this JSON instead of parsing terminal output, so the contract between the CLI and the IDE is now structured and validated by a Zod schema.

### Notes

- This release contains only the DG-099 A feature — no changes to the Scout Layer, Brain Layer adapters, benchmark runner, or `colony.db` schema.
- Tokens and cost remain `~estimated` (DG-078 B / DG-085 A caveats): when the provider exposes real `usage` (Anthropic, OpenAI-compat, Ollama native) the counts are real; when it doesn't, a `chars/4` proxy fallback applies. The cost card does not yet distinguish provider-reported vs proxy at the row level — the existing `(provider-reported)` / `~estimated` badge keeps appearing in the pseudoterminal output for that signal.
- The cost card sits below the findings summary and above the bucketed sections deliberately: "what to fix" (the triage state breakdown) is the primary signal, "how much it cost" is secondary scan information. If you'd prefer it elsewhere, file an issue.
- **Anti-optimismo** (continuing the v0.3.8 acknowledgement): the unit tests cover the renderer + JSON parsing (549 tests, +11 vs v0.3.8 baseline), but they cannot tell us how the card actually scales with multi-provider runs (3 providers × 3 agents = 9 rows) or how it feels on light themes. Feedback welcome.

### Known Issues

The Known Issues section is unchanged from v0.3.8 — **1 caveat structurally closed**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, DG-095 A structured in v0.3.7). The 26 entries in `tests/benchmark/ground-truth.json` remain `reviewedBy: 'ai-draft'`. External citation remains blocked until the corpus reaches ≥ 10 human-reviewed entries.

## [0.3.8] - 2026-05-26

**Sidebar triage state visibility** (DG-097 A). The first **UI-visible improvement** to the SYNAPTIC Sentinel sidebar panel since v0.3.0: findings are now grouped by their triage state (TP / INC / Untriaged / FP) rather than rendered as a flat list, so the value of the Brain Layer triage actually surfaces in the IDE primary UI. Parallel small fix: deprecation warnings from Node internals (notably `DEP0040 punycode`) are no longer printed in the Sentinel pseudoterminal — they were noise the user couldn't act on.

### Added

- **Triage state grouping in the sidebar** (DG-097 A) — the **SYNAPTIC Sentinel** webview in the Explorer sidebar now organizes findings into four buckets, in this order, with a section header per non-empty bucket:
  1. **To fix · true positive** (●) — findings the Brain Layer confirmed as real issues.
  2. **Inconclusive · agent could not decide** (?) — findings where the agent reported low confidence.
  3. **Untriaged · run Triage Findings** (○) — new findings from the scan that have not been triaged yet.
  4. **Already false positive** (✓) — findings the Brain Layer dismissed; rendered with reduced opacity (0.55, full on hover) so they de-emphasize without disappearing.
- **State badge on every finding card** showing the triage label + confidence percentage as a scan-fast signal: `TP 95%`, `INC 50%`, `FP 95%`, or `NEW` (for untriaged, since there is no confidence yet). The full rationale + context + remediation remain in the expanded card body as before.
- **Summary card at the top** of the sidebar replaces the previous `N finding(s) · click to open in the editor` meta line. New format: `N findings · X TP · Y INC · Z NEW · W FP` with colored pills per bucket. Only pills for non-empty buckets appear. Singular/plural handled correctly.

### Changed

- **Node deprecation warnings suppressed in the pseudoterminal** (DG-097 A) — the extension now spawns the bundled CLI with `NODE_NO_WARNINGS=1` in the environment. The most visible effect is that `(node:NNNN) [DEP0040] DeprecationWarning: The 'punycode' module is deprecated...` no longer prints three times per scan in the **SYNAPTIC Sentinel** pseudoterminal. This was Node-internal noise that nobody — neither the user nor Sentinel — could act on; it just diluted the actual scan output.

### Notes

- This release contains only the DG-097 A feature — no changes to the Scout Layer, the Brain Layer adapters, the benchmark runner, the CLI, or `colony.db` schema.
- The sidebar grouping is **fixed** (triage state first, severity within). If you'd like a toggle to group differently (by severity / category / file), open an issue — that would be a future sub-DG.
- **Anti-optimismo**: the unit tests cover the rendering logic (538 tests, +13 vs v0.3.7 baseline), but they cannot tell us how the new colors and opacity actually feel under your VS Code theme — light themes in particular may make the dimmed FP cards harder to read than intended. Feedback on theme-specific issues is welcome.
- The `untriaged` badge says `NEW` rather than `UNTRIAGED` because it communicates "pending action" more directly and fits the narrow badge slot. The text in the section header still uses the longer `Untriaged · run Triage Findings` for clarity.

### Known Issues

The Known Issues section is unchanged from v0.3.7 — **1 caveat structurally closed**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, **DG-095 A structured** in v0.3.7). The 26 entries in `tests/benchmark/ground-truth.json` remain `reviewedBy: 'ai-draft'`. The path forward (per-layer criteria, threshold-driven disclaimer scaling) lives in `tests/benchmark/README.md`. External citation remains blocked until the corpus reaches ≥ 10 human-reviewed entries.

## [0.3.7] - 2026-05-26

**Ground truth review structure** (DG-095 A). Closes the last v0.3.0 "Known Issues" caveat **structurally**: the AI-drafted ground truth corpus still requires an AppSec engineer pass, but the caveat is no longer opaque — the benchmark report now scales its disclaimer in three levels based on how many entries have been human-reviewed, and `tests/benchmark/README.md` documents an operational flow with per-layer review criteria. **5 caveats closed + 1 structured = 100% of the v0.3.0 backlog treated.**

### Added

- **3-level disclaimer in the benchmark report** (DG-095 A) — `renderBenchmarkReport` now branches on `humanReviewed = confirmedCount + correctedCount` against the new exported constant `HUMAN_REVIEW_THRESHOLD = 10`:
  - **`humanReviewed === 0`** → strong disclaimer (unchanged from v0.3.6): _"Anti-optimismo ilusorio: all N entries are `ai-draft` (NO human-AppSec review); internal-comparative only — do NOT cite externally."_
  - **`0 < humanReviewed < 10`** → new mid-level disclaimer: _"⚠️ Limited human review (N of M entries reviewed; threshold for high-confidence external citation: 10)"_ followed by _"Ground truth review status: X confirmed + Y corrected + Z draft."_
  - **`humanReviewed >= 10`** → no strong disclaimer; the report emits _"Ground truth review status: ... (W ≥ 10 threshold — aggregate numbers are acceptable for external citation; mention the mix when reporting)"_.
- **Operational flow for ground truth revision** (DG-095 A) — `tests/benchmark/README.md` "How to revise" section rewritten with 8 concrete steps (clone → branch → pick entry → open fixture → apply criteria → update `reviewedBy` + `humanNotes` → bump `reviewedAt` → `pnpm test:unit` → PR), a "What to validate, per capa" subsection with explicit criteria for each agent (Triage: `is_true_positive` verifiable from the CWE + fixture; Context: 3 keywords ≥80% appear naturally, no fabricated tech terms; Remediation: code suggestion compilable, addresses the CWE, `risk_score` calibrated 0–100), and a "Disclaimer thresholds" table mirroring the three-level logic above.

### Notes

- This release contains only the DG-095 A feature — no changes to the Scout Layer, the Brain Layer adapters, the benchmark runner, the CLI, the extension UI, or `colony.db` schema.
- The `HUMAN_REVIEW_THRESHOLD` constant is exported from `packages/cli/src/benchmark/report.ts` so callers (tests, downstream tools) can reference it without hardcoding the number.
- **Anti-optimismo**: this release does **not** close the underlying caveat — the corpus is still 100% `ai-draft`. What it closes is the **opacity**: before, "ground truth ai-draft" was a caveat without a path forward; now it is a caveat with a threshold + a documented flow + per-layer criteria. External citation of the benchmark numbers **remains blocked** until the corpus reaches ≥ 10 human-reviewed entries — at which point the report itself will start emitting the softer disclaimer automatically.
- No CLI helper for ground truth review was added (deliberate scope decision). Editing the JSON file directly + running `pnpm test:unit` + opening a PR is sufficient and avoids over-engineering. If a CLI helper becomes useful later, it would be a separate sub-DG.

### Known Issues

The Known Issues section is **structurally closed** for v0.3.x:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado, **DG-095 A structured**). The 26 entries in `tests/benchmark/ground-truth.json` are still `reviewedBy: 'ai-draft'`. The path forward is now explicit: human-review entries with the criteria in `tests/benchmark/README.md`, bump `reviewedBy` to `'human-confirmed'` or `'human-corrected'`, and re-run the benchmark — the report will scale its disclaimer automatically as the corpus is reviewed.

## [0.3.6] - 2026-05-26

**Two structural fixes** accumulated from sub-DGs `DG-092 A` and `DG-093 A`. Both came directly from real user feedback while running v0.3.5 locally: an opaque `unable to open database file` error during a `Scan Workspace` (DG-092 A) and a follow-up observation that the workspace had two distinct directories — `.sentinel/agents.yaml` and `.synaptic-sentinel/colony.db` — which felt inconsistent (DG-093 A).

### Added

- **`ColonyDb.open()` now emits actionable error messages** (DG-092 A) — the previous opaque `unable to open database file` from `node-sqlite3-wasm` is now wrapped with a multi-line diagnostic that lists the three common causes observed in real reports: (a) a stale lockfile from another Sentinel CLI run still in flight (close other VS Code windows or kill stale node processes); (b) Norton / Defender / corporate antivirus blocking the write (add the workspace path to your AV exclusions); (c) the workspace is read-only or your user lacks write permissions. The original SQLite error is preserved at the end of the message for stack-trace correlation. A pre-flight also checks that the parent directory exists before delegating to the driver, so a missing dir fails fast with the absolute path in the message. Defensive only — no behavior change when things work; the diagnostic appears when the underlying driver throws.

### Changed

- **Workspace data directory unified to `.sentinel/`** (DG-093 A) — `colony.db` now lives in `<workspace>/.sentinel/colony.db`, the same directory where `.sentinel/agents.yaml` has been written since v0.3.0 (Phase 11 DG-073 B). Previous versions wrote it to `<workspace>/.synaptic-sentinel/colony.db`, which created two distinct directories side by side in your repo. **Backward-compat is preserved by dual-read**: if your workspace has `.synaptic-sentinel/colony.db` from v0.3.5 or earlier, the CLI keeps reading it and emits a log informativo suggesting you move it to `.sentinel/colony.db` when convenient. **No automatic file migration** — the CLI never moves your data; you decide when. Zero risk of data loss from this release.
- **Per-user scanner cache path unchanged** — `~/.synaptic-sentinel/scanners/` keeps its legacy name (workspace and per-user home are distinct namespaces; migrating both would only force users to re-download binaries with no upside).

### Notes

- The CHANGELOG of v0.3.4 has a similar "release with N accumulated fixes" pattern; v0.3.6 follows the same operational model: 2 GitHub Releases accumulated since the last Marketplace publish (v0.3.4 and v0.3.5 were both GitHub-only). The Marketplace listing may go from v0.3.3 directly to v0.3.6 — semver permits skipping intermediate versions on marketplace releases.
- The new `resolveColonyDbPath(projectRoot)` helper is exported from `@synaptic-sentinel/core`. Third-party integrations that open the colony DB programmatically should switch to it from hardcoded `join(root, '.synaptic-sentinel', 'colony.db')` calls.
- `.gitignore` users who versioned their old `colony.db`: see `docs/colony-db.md` for the updated section listing both `.sentinel/colony.db*` and the legacy `.synaptic-sentinel/colony.db*`.
- Anti-optimismo: 524 unit tests pass + both verify gates pass + `vsce package` produces a valid `.vsix`. The end-to-end flow (open a project, scan, observe the new `.sentinel/colony.db` written) was validated empirically in DG-092 A's bug report — the v0.3.5 run that triggered DG-092 A also confirmed that `Scan Workspace` + `Triage Findings` work end-to-end in a real installation. The migration to `.sentinel/` is unit-tested through the `resolveColonyDbPath` helper covering all four branches of its decision tree, plus a `mark-fp` integration test that exercises the dual-read with a legacy seed.

### Known Issues

The Known Issues section is unchanged from v0.3.5 — **1 caveat open**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado). The 26 entries in `tests/benchmark/ground-truth.json` are `reviewedBy: 'ai-draft'`. The schema supports `'human-confirmed' | 'human-corrected'` for entries that pass through an AppSec engineer review, but no entry has gone through review at this point. The benchmark report still ships with an "internal-comparative only, do NOT cite externally" disclaimer for any session where all entries are `ai-draft`.

## [0.3.5] - 2026-05-26

**Editable provider selector in the Settings panel** (DG-090 A). Until v0.3.4 the "Active Configuration" section of the **Configure Brain Layer Providers** panel was a read-only display — you could save / delete / test API keys for any of the 12 providers, but the only way to choose **which provider runs each agent** (Triage / Context / Remediation) was to edit `.sentinel/agents.yaml` by hand or pass `--agent-provider` flags to the CLI. This UX gap was reported by a user testing v0.3.4 locally. v0.3.5 closes it: each agent row now has a provider dropdown + model input + an **Apply** button that writes `.sentinel/agents.yaml` from the panel.

### Added

- **Editable provider/model selector per agent** (DG-090 A) — in the "Active Configuration" section, each of the three agents (Triage / Context / Remediation) gets:
  - A `<select>` dropdown listing the providers that are **actually usable in your environment**: providers whose API key is `configured: true` in the OS SecretStorage, plus `ollama` if the daemon responds at `localhost:11434`. The provider currently active is always included in the dropdown even if its key isn't configured — so you can see exactly what the system is using right now.
  - A `<input type="text">` for the model name, prefilled with the active model and HTML-escaped against injection from the webview state.
  - An **Apply** button that writes `.sentinel/agents.yaml` in your workspace root via the same `writeAgentsYamlFromUI` helper the CLI reads. The file format is unchanged — the panel and the YAML are now two equivalent ways to configure the same thing.
- **Helpful hint when no provider is configured** — if you haven't saved any API key and Ollama isn't running, the panel shows a "Tip: configure at least one API key below (or start Ollama locally) to make more providers available in the dropdowns above." message under the agent rows.

### Notes

- This release contains only the DG-090 A feature — no changes to the Scout Layer, the Brain Layer adapters, the benchmark runner, or the CLI. The `.sentinel/agents.yaml` file that the editable selector writes is the **same format** the CLI has read since v0.3.0 (Phase 11 DG-073 B). If you've been editing the YAML by hand, the panel is a strict superset of that workflow — your existing files keep working unchanged.
- The validation layer behind the Apply button (`mergeAgentConfig` helper) rejects invalid combinations defensively: it returns `null` (and the UI shows a warning toast) if the `agentId` isn't one of `triage / context / remediation`, if the `provider` isn't in `PROVIDER_NAMES`, or if the model field is empty after trimming — guards against malformed `postMessage` payloads from the webview.
- Anti-optimismo: the end-to-end flow (click Apply → file written → next `triage` uses the new provider) is covered by 13 new unit tests on the renderer and the merge helper, but the stateful `writeAgentsYamlFromUI` call from the message handler isn't under test — manual F5 / installed-vsix validation is what closes that loop. If you find the Apply button doesn't update the YAML, please file an issue.

### Known Issues

The Known Issues section is unchanged from v0.3.4 — **1 caveat open**:

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado). The 26 entries in `tests/benchmark/ground-truth.json` are `reviewedBy: 'ai-draft'`. The schema supports `'human-confirmed' | 'human-corrected'` for entries that pass through an AppSec engineer review, but no entry has gone through review at this point. The benchmark report still ships with an "internal-comparative only, do NOT cite externally" disclaimer for any session where all entries are `ai-draft`.

## [0.3.4] - 2026-05-26

**Six accumulated improvements** from sub-DGs `DG-083 A` through `DG-088 A`. No new features removed; six caveats from the v0.3.0 "Known Issues" section are now resolved (5 of 6 originals = **83% of the v0.3.0 backlog closed**). The remaining caveat (ground truth `ai-draft` review) requires a human AppSec engineer and is left documented and structured. The verify gate is now **cumulative with 2 release-blocker prevention steps** that retro-actively cover the 3 hotfixes that produced v0.3.1 / v0.3.2 / v0.3.3.

### Added

- **`scripts/verify-manifest.mjs` gate** (DG-083 A) — 18 assertions on `packages/vscode-extension/package.json` (publisher, name, license, main, semver version, engines.vscode minimum, icon field + file exists, displayName, description, categories, keywords, repository URL, homepage, bugs URL, activationEvents, contributes.commands ≥ 5). Wired into `pnpm verify` chain. Catches the class of bug that produced the `DG-082.1` hotfix (publisher mismatch rejected at Marketplace upload), retro-actively.
- **Ollama heavy-model warning + "Don't remind me again" toggle** (DG-087 A) — in the Settings panel ("Configure Brain Layer Providers"), each Ollama model now shows its disk size; models > 5 GB get a `⚠ heavy` badge and the panel shows a warning explaining the RAM-saturation caveat observed during the `DG-077` benchmark (Gemma 4 at 9.6 GB / `gpt-oss:20b` at 13 GB saturated user RAM after ~2 hours of sustained inference). The user can dismiss the warning with "Don't remind me again" — the flag persists cross-workspace in `vscode.globalState`. README updated with a table of recommended ≤3 GB models (`gemma3:4b`, `qwen2.5-coder:7b`, `llama3.2:3b`).
- **Real LLM usage propagation** (DG-085 A) — the `LlmClient` contract now has an optional `completeWithUsage(req): Promise<LlmCompletionResult>` method that returns `{ text, usage: TokenUsage | null }`. The three real adapters (Anthropic / OpenAI-compat / Ollama) extract `usage` from the provider response (`usage.input_tokens` + `usage.output_tokens` for Anthropic; `choices.usage.prompt_tokens` + `completion_tokens` for OpenAI-compat; `prompt_eval_count` + `eval_count` for Ollama native). `TokenTrackingLlmClient` prefers provider-reported counts when available and falls back to the `chars/4` proxy only when the provider doesn't expose usage. The CLI `triage` summary now shows `(provider-reported)` instead of `~estimated` when all calls reported real usage. **Backward-compat**: existing fake `LlmClient`s in tests (which only implement `complete`) keep working unchanged.
- **`QuotaExhaustedError` typed + benchmark provider skip + "Providers throttled this run" report section** (DG-088 A) — exported class in the `LlmClient` contract with `providerLabel` / `httpStatus` / `retryAfterSeconds` fields. The three adapters wrap HTTP 429 / rate-limit / quota-exhausted responses in this typed error (with permissive regex detection covering provider variations). The benchmark runner tracks consecutive quota errors; after 2 in a row, it sets `quotaExhausted = true` on the `ProviderResult` and skips the remaining runs for that provider. The report now distinguishes "quota exhausted (operational)" from "model broken" via a `⚠️ throttled` badge in the summary table and a dedicated `## Providers throttled this run` section.

### Changed

- **`gpt-5*` `max_completion_tokens` default 1024 → 8192** (DG-086 A) — only for the `gpt-5*` family. Empirical: in the `DG-077` 3rd benchmark run cloud-only, `gpt-5-nano` returned `content=null` 100% of the time because its internal reasoning tokens consumed the full `max_completion_tokens` budget at 1024 before emitting visible text. 8192 is the empirical-defensive sweet spot (4096 leaves too little margin; 16384 over-allocates). Non-`gpt-5*` models (`gpt-4o`, Llama, Mistral, DeepSeek, etc.) keep the cross-provider 1024 default. Caller overrides via `request.maxTokens` are always respected. **Cost implication**: the cap does NOT multiply the real cost — the provider charges for tokens _generated_, not for the cap configured. The cap only widens the worst case.
- **Benchmark synthetic findings now use anonymized paths** (DG-084 A) — `buildSyntheticFinding` no longer leaks the fixture path to the LLM. New helper `anonymizeFixturePath` strips the `packages/scouts/tests/.../fixtures/vulnerable/` prefix and renders the path as `src/<lang>/<file>` (or `src/<file>` when the parent isn't a language). Empirical: the `--verbose` probe in DG-077 revealed that Anthropic Haiku was meta-reasoning over `tests/.../fixtures/vulnerable/` and classifying as `inconclusive` instead of `true_positive` — root cause of the 1.3% Triage PASS persistently observed for Anthropic. The fix removes the meta-signal; empirical validation of the PASS rate improvement is deferred until the next real benchmark run.

### Known Issues

The Known Issues section is now **1 caveat** (down from 6 in v0.3.0):

1. **Ground truth dataset is AI-drafted** (DG-075 caveat heredado). The 26 entries in `tests/benchmark/ground-truth.json` are `reviewedBy: 'ai-draft'`. The schema supports `'human-confirmed' | 'human-corrected'` for entries that pass through an AppSec engineer review, but no entry has gone through review at this point. The benchmark report still ships with an explicit "internal-comparative only, do NOT cite externally" disclaimer for any session where all entries are `ai-draft`.

The other five caveats from v0.3.0 are **resolved** in this release: path leak (DG-084 A), tokens-as-proxy (DG-085 A), `gpt-5*` reasoning tokens (DG-086 A), Ollama RAM (DG-087 A), free-tier quotas (DG-088 A).

### Notes

- The verify gate is now **cumulative with 2 release-blocker prevention steps**: `scripts/verify-extension-activate.mjs` (DG-081 B, catches the `activate()` runtime class that produced DG-079.1 / DG-079.2) + `scripts/verify-manifest.mjs` (DG-083 A, catches the manifest-validity class that produced DG-082.1). The verify gate is **CUMULATIVE not PREVENTIVE complete** — each new class of release-blocker discovered by real human action adds a step; the gate doesn't and can't anticipate all classes.
- 502 unit tests pass + both verify gates pass + `vsce package` produces a valid `.vsix`. The remaining empirical validation (the real benchmark against providers with the user's API keys + the actual Marketplace upload) is deferred to the user side — same pattern as DG-080 B / DG-082 A.

## [0.3.3] - 2026-05-24

**Marketplace publish hotfix**: the v0.3.2 `.vsix` rejected by the Visual Studio Marketplace upload with `Publisher ID 'GoLab' provided in the extension manifest should match the publisher ID 'RealGoLab' under which you are trying to publish this extension.` Root cause: the publisher field in `package.json` was set to `"GoLab"` (a follow-up cosmetic change after `DG-065`), but the actual Azure DevOps publisher under the user's account is `RealGoLab` (URL: `marketplace.visualstudio.com/manage/publishers/realgolab`). v0.3.3 corrects the mismatch — no code or feature changes.

### Fixed

- **`packages/vscode-extension/package.json` `"publisher"`** changed from `"GoLab"` (never published anywhere; mismatch with the actual Marketplace publisher) to `"RealGoLab"` (the correct ID under the user's `golab.develop@gmail.com` Azure DevOps account, aligned with the sibling `RealGoLab.synaptic-vscode-extension` already published).
- **Extension marketplace identifier changes**: from `GoLab.synaptic-sentinel` (in v0.3.0 / v0.3.1 / v0.3.2 `.vsix` files — none of which were ever accepted by the Marketplace) to **`RealGoLab.synaptic-sentinel`** (v0.3.3+). The CLI to install from Marketplace is now `code --install-extension RealGoLab.synaptic-sentinel`.

### Notes

- v0.3.0, v0.3.1, and v0.3.2 `.vsix` files are all **GitHub-only release artifacts** that were installable locally via `code --install-extension <file.vsix>` (with the broken `GoLab.synaptic-sentinel` identifier in the metadata) but **never accepted by the Visual Studio Marketplace**. v0.3.3 is the **first version intended for Marketplace publication**.
- If you installed v0.3.2 (or earlier) locally via the `.vsix` from GitHub Release: that's `GoLab.synaptic-sentinel` in your VSCode. To upgrade to v0.3.3 from the Marketplace, you need to **uninstall the old identifier first** (`code --uninstall-extension GoLab.synaptic-sentinel`) and then install from Marketplace (`code --install-extension RealGoLab.synaptic-sentinel`). The IDs are different so VSCode does NOT auto-upgrade between them.
- Anti-optimismo lesson: the headless extension-host simulator added in `DG-081 B` validates `activate()` runtime but does NOT validate the manifest against the actual Marketplace publisher. The publisher mismatch was caught only when the user attempted the real upload. Future cycle: extend `scripts/verify-extension-activate.mjs` (or split into a separate `verify-manifest.mjs`) to assert the manifest's `publisher` matches a value documented somewhere reproducible.

## [0.3.2] - 2026-05-24

**Second hotfix**: v0.3.1 was insufficient. The bundle externals fix from `DG-079.1` reduced the bundle size and the inlined SDK refs from 178 → 2, but **`activate()` was still throwing silently** because of a different root cause inside `@synaptic-sentinel/core`: `colony-db.ts` used `createRequire(import.meta.url)` (an ESM pattern), which esbuild leaves as `createRequire(undefined)` when bundling to CJS — and `createRequire(undefined)` throws `TypeError: The argument 'filename' must be a file URL object, file URL string, or absolute path string. Received undefined`. The exception killed `activate()` at module-load time, before any command could register.

### Fixed

- **`packages/core/src/colony/colony-db.ts`** is now bundle-safe. New helper `bundleSafeModuleUrl()` tries `import.meta.url` first (ESM context), and falls back to reading `__filename` from the CJS module wrapper via `eval` when running inside a CJS bundle. Both `createRequire(...)` and `new URL('./schema.sql', ...)` now use this helper instead of `import.meta.url` directly. The headless test (`node -e "...mock vscode... require('dist/extension.cjs')"`) used to find this regression now reports `SUCCESS — activate completed`.

### Notes

- v0.3.0 and v0.3.1 are **both superseded by v0.3.2**. The v0.3.0 release had the externals bug (`DG-079.1`). The v0.3.1 release fixed that but had this second bug surfaced at runtime. v0.3.2 fixes both classes. Users should download v0.3.2.
- Anti-optimismo lesson: this is the second consecutive cycle where the verify gate (format + lint + build + 463 unit tests) and `vsce package` validation green-lit a `.vsix` that **cannot activate inside VSCode**. The fix this time was found by writing a **headless extension-host simulator** (mock `vscode` module + `require(dist/extension.cjs)` + invoke `activate()`) — a one-line diagnostic that reproduced the user's bug in seconds. This pattern is what a `vscode-test` integration would automate, and is now the highest-priority sub-DG for the next cycle.

## [0.3.1] - 2026-05-24

**Hotfix**: the v0.3.0 `.vsix` installed but **no extension command was reachable** (`Command 'synaptic-sentinel.installScanners' not found`). Root cause discovered during local validation of v0.3.0 (DG-079.1).

### Fixed

- **Bundle externals**: the extension bundle script in `package.json` only marked `vscode` as `--external`. The new dependency on `@synaptic-sentinel/agents` (added in DG-073 B / DG-074 B for the multi-provider Settings panel) transitively pulled `@anthropic-ai/sdk`, `openai` and `node-sqlite3-wasm` into the extension bundle. esbuild **inlined** those SDKs into `dist/extension.cjs`, but they contain dynamic `require()` patterns that throw when the VSCode extension host evaluates them. The exception killed `activate()` silently **before** any `vscode.commands.registerCommand(...)` ran — so the extension appeared "installed" but every command returned `Command not found`. The fix adds `--external:@anthropic-ai/sdk --external:openai --external:node-sqlite3-wasm` to the extension bundle script (same externals the CLI bundle already had); these packages are resolved at runtime from `dist/node_modules/` (already shipped in the `.vsix`).

### Notes

- v0.3.0 is **superseded by v0.3.1**. Anyone who downloaded the v0.3.0 `.vsix` from GitHub Release should upgrade.
- All v0.3.0 features (multi-provider Brain Layer, Settings panel, cost visibility, benchmark plumbing, the 6 Known Issues) are unchanged in v0.3.1 — this release is bundle-only.
- Anti-optimismo lesson: the `pnpm verify` gate (format + lint + build + unit tests) and `vsce package` validation are necessary but not sufficient for VSCode extensions. The extension activation in a real VSCode host is the only test that catches this class of bundling bug. Future cycles may add a `vscode-test` integration step to the verify gate.

## [0.3.0] - 2026-05-24

**Phase 11 closes: SYNAPTIC Sentinel is now provider-agnostic by design.** The Brain Layer no longer assumes Anthropic — every agent (Triage / Context / Remediation) can run against any of 14+ providers via a config file, a CLI flag, or the new in-IDE Settings panel. BYOK any provider you trust, switch between them per-agent, and see exactly how much each session costs.

### Added — Multi-provider Brain Layer

- **Three LLM adapters covering 14+ providers**: `AnthropicLlmClient` (native, with prompt caching/extended thinking preserved), `OpenAiCompatibleLlmClient` (generic adapter for OpenAI / Groq / DeepSeek / Mistral / Together / Fireworks / Perplexity / xAI / Gemini / Bedrock / Azure / LM Studio / vLLM), and `OllamaLlmClient` (Ollama-native `/api/chat` with XGrammar opt-in for `~99%` JSON validity on local models).
- **`.sentinel/agents.yaml`** — versionable per-agent config. Triage can run on DeepSeek v4-flash (cheap), Context on Anthropic Haiku (quality), Remediation on Ollama locally. Mix-and-match by cost / quality / privacy.
- **`SYNAPTIC Sentinel: Configure Brain Layer Providers`** — new in-IDE Settings panel with three sections: Active Configuration (which provider runs each agent), Managed Credentials (Save/Delete/Test for 12 providers, keys never cross to the webview in plain text), and Local Models with Ollama auto-discovery.
- **CLI flag `--agent-provider <agent>=<provider>/<model>`** — repeatable override for the `triage` command.
- **`vscode.SecretStorage` namespaced per provider** — `sentinel.anthropic.apiKey` / `sentinel.openai.apiKey` / ... with automatic migration from the legacy `synaptic-sentinel.anthropicApiKey` slot.

### Added — Cost visibility

- **Summary block at the end of every `triage` session** — tokens consumed + estimated USD + average latency, grouped by `(provider/model, agent)`. The 25x cost difference between Anthropic Haiku and DeepSeek v4-flash on your own findings becomes visible.
- **New sub-command `synaptic-sentinel cost-history [--limit N]`** — rollup of the last N triage sessions across provider+agent, total tokens, total estimated USD.
- **New `colony.db` table `triage_token_usage`** (schema v5, additive) persists every LLM call with `triage_session_id` + provider label + agent id + token counts + estimated USD + latency.

### Added — Cross-provider benchmark plumbing

- **`pnpm benchmark:run` CLI script** — runs the three Brain Layer agents against a ground truth dataset of 26 entries covering 13 deliberately-vulnerable fixtures (SAST / Secrets / IaC / Vibe-Coded), measures JSON validity, classification accuracy, latency, tokens (proxy), estimated USD and cross-run determinism.
- **Verbose / filter flags** — `--verbose` (one log line per LLM call with 200-char raw sample), `--entries <ruleIds>` (filter ground truth), `--providers <names>` (filter providers). Useful for manual single-call probes when debugging prompt failures.
- **AI-draft ground truth dataset** at `tests/benchmark/ground-truth.json`. Keywords support synonym arrays (`["code injection", "RCE", "remote code execution", "arbitrary code"]`) so the scorer matches what real LLMs actually say. **Caveat**: all 26 entries are `reviewedBy: "ai-draft"` — not authoritative for external claims until human-AppSec review.

### Changed

- **OpenAI-compatible adapter quirks for gpt-5\* family**: switches automatically to `max_completion_tokens` and omits `temperature` (gpt-5\* only accepts default=1). Sends `response_format: { type: "json_object" }` to every OpenAI-compat backend — dramatically improves Gemini JSON adherence without harming other providers.
- **DeepSeek default model `v3.2` → `v4-flash`** in the benchmark runner (`v3.2` is now deprecated by DeepSeek).
- **Pricing table** moved from `tests/benchmark/pricing.json` (deleted) to `packages/core/src/config/pricing.ts` as a TypeScript const — single source of truth between the benchmark and the cost visibility summary. Includes 16 cloud models and 3 local providers ($0).
- **Backward compatibility preserved**: users with only `ANTHROPIC_API_KEY` set continue to work identically (implicit fallback to Anthropic Haiku 4.5 for all three agents — the v0.2.0 behavior).

### Known Issues

The first real benchmark runs against five cloud providers + Ollama exposed several limitations. These are documented in `tests/benchmark/README.md` and tracked as sub-DGs for future cycles:

1. **Synthetic finding paths leak the fixture origin** — `buildSyntheticFinding` uses real paths like `tests/.../fixtures/vulnerable/eval.js`. LLMs read the path, notice the word "vulnerable" + "fixtures", and meta-reason "this looks like a test fixture, probably intentional" → classify as `inconclusive` instead of `true_positive`. The cost visibility and ranking by quality work; the Triage PASS rates in the benchmark report are an artifact of this path leak. Real user code is unaffected — only the synthetic benchmark.
2. **OpenAI gpt-5\* reasoning-token budget** — `max_completion_tokens=1024` is too small for gpt-5-nano's internal reasoning + visible JSON output; the model returns empty content. Raise the cap or wait for a future cycle that does so per-model.
3. **Local LLM batching can saturate RAM** — Gemma 4 (9.6 GB) and gpt-oss:20b (13 GB) on consumer hardware freeze after long sequential inference batches. Use models ≤3 GB (e.g. `gemma3:4b`, `qwen2.5:3b`, `llama3.2:3b`) for benchmark batches; for normal `triage` sessions on a handful of findings the larger models are fine.
4. **Free-tier quotas** — Groq's TPD limit (100K tokens/day) and Gemini's RPM limit get exhausted after one full benchmark + one recalibration run on the free tier. Not a code issue; for production benchmark runs use the paid tier or wait 24h.
5. **Tokens are proxies (`chars/4`)** — the contract `LlmClient.complete()` returns only text; the cost visibility summary estimates tokens with `Math.ceil(text.length / 4)` (±15-20% vs the provider's billed `usage`). Cost numbers are marked `~estimated` everywhere they appear.
6. **Ground truth is AI-draft** — all 26 entries were written by Claude based on reading the fixtures + the OpenGrep ruleset. Not authoritative for external claims. The benchmark report carries a strong disclaimer.

### Notes

- This release wraps **Phase 11 — Multi-Provider Brain Layer** (cycles 63 → 72, ten sub-increments DG-070 → DG-079). The product is now provider-agnostic at the architecture level, with three adapters, a config registry, an in-IDE Settings panel, an empirical benchmark and cost visibility, all shipped under Apache-2.0.
- BYOK any provider you trust. Keys never leave the user's machine — direct provider calls, no Synaptic backend.
- The marketplace listing `RealGoLab.synaptic-sentinel` is updated by Phase 12 (`vsce publish`); meanwhile, the `.vsix` is downloadable as a GitHub Release asset. (Note: the v0.3.0 / v0.3.1 / v0.3.2 `.vsix` files actually shipped with the placeholder `GoLab.synaptic-sentinel` identifier — fixed in v0.3.3, see that entry.)

## [0.2.0] - 2026-05-23

Strategic pivot: SYNAPTIC Sentinel is repositioned as **"the vibe-coding security sentinel"** and all capabilities are unified under a single open-source license. No more dual OSS / premium tiering.

### Changed

- **All packages are now Apache-2.0**, including `packages/agents` (the three LLM Brain Layer agents). The previous "Pro" framing is dropped: there is no premium tier, no proprietary gating, no separate commercial license. Source code is fully redistributable.
- **Positioning sharpened around vibe-coding security:** the README, the marketplace pitch, and the onboarding now lead with the vibe-coding lens — Vibe-Detect scout, taint analysis tuned for AI-assisted code, LLM-driven triage of AI-generated anti-patterns.

### Removed

- `LICENSE-PRO` (placeholder commercial EULA that was never finalized).
- `[PRO]` marker from `packages/agents/src/index.ts` JSDoc header.
- Mentions of "Brain Layer is proprietary" / "premium tier" / "Pro components" from public-facing documentation.

### Notes

- No code or feature changes in this release — every capability shipped in `v0.1.0` is preserved exactly. The change is **legal and editorial**: the same product, with the legal substrate aligned and the discourse honest about what the user gets.
- BYOK Anthropic remains the model: your API key goes directly to the model provider; there is no Synaptic backend.
- The Brain Layer's three agents (Triage / Context / Remediation) are unchanged and continue to run inside the `.vsix` bundle.

## [0.1.0] - 2026-05-22

First marketplace-ready release. SYNAPTIC Sentinel is the security companion of the SYNAPTIC family (sibling of SYNAPTIC Expert), focused on shipping AI-assisted code with traceable audits: deterministic scanners catch the syntactic problems, a Brain Layer (BYOK Anthropic) decides what really matters and how to fix it, and everything happens in the IDE — and over CI, via SARIF.

### Added

- **Five scouts running in parallel** — each best-in-class for its category, vendored binaries downloaded on-demand from official GitHub Releases with SHA-256 verification.
  - **OpenGrep** (SAST) with 17 curated rules: 11 pattern-based + 6 taint (CWE-22/78/79/89/95/327/502) covering JS/TS and Python; taint mode follows `request.*`/`req.*`/`sys.argv`/`os.environ` to dangerous sinks (`exec`, `innerHTML`, `cursor.execute`, `open`, …) with sanitizers known (`DOMPurify`, `escapeHtml`, `secure_filename`, `os.path.basename`).
  - **Gitleaks** (Secrets) — credentials/keys/tokens, redacted in output.
  - **Trivy** (SCA) — vulnerable dependencies.
  - **Checkov** (IaC) — Dockerfile / Terraform / k8s misconfigurations, runs as a standalone binary (no Python toolchain needed on the client).
  - **Vibe-Detect** (native TypeScript, no binary) — six heuristic detectors for AI-generated code anti-patterns.
- **Brain Layer (BYOK Anthropic):** three LLM agents wired into the scan flow — **Triage** (true / false positive / inconclusive + confidence + rationale), **Context** (entry point → propagation → sink → exposure), **Remediation** (proposed fix + code snippet).
- **Memory of the swarm:** a learning store (`learning_records` in `colony.db`) pre-classifies known patterns on subsequent scans without spending an LLM token (evidence threshold of 3, no self-feeding loop).
- **Living tome side panel:** findings grouped by severity, clickable to jump straight to the code.
- **Inline UX:** diagnostics in the editor, hover with the full Brain Layer detail, Code Actions for "mark false positive" and "copy suggested remediation".
- **Pseudoterminal:** the scan/triage CLI output streams to a native VSCode pseudoterminal — verbose feedback in real time.
- **Turnkey "Install Scanners" command:** downloads and verifies the five scout binaries to a per-user cache (`~/.synaptic-sentinel/scanners`) — one-time setup from the Command Palette, no shell required.
- **CI-native exports:** the CLI bundle (also runnable standalone) exports the tome to JSON, HTML (an audit report), and SARIF 2.1.0 (GitHub Code Scanning, Azure DevOps). `--fail-on <severity>` turns the scan into a CI gate (exit code 2).

### Architecture

- TypeScript strict monorepo (pnpm workspaces, 7 packages: shared, core, scouts, cli, reporters, vscode-extension, agents).
- **spawn-CLI architecture:** the extension stays a thin UX layer; the security pipeline runs in a child Node process via the bundled CLI (`process.execPath`, so the `.vsix` does not assume `node` in the user's PATH).
- **SQLite driver: `node-sqlite3-wasm` (WebAssembly, no native binary)** — the `.vsix` is ABI-independent; runs in any VS Code extension host without rebuild ceremony.
- **LLM client:** official `@anthropic-ai/sdk` behind a thin `LlmClient` contract — retries, rate-limiting and streaming handled by the SDK; agents stay testable with injected fakes.
- **Memory of the swarm:** `colony.db` (SQLite, schema v4) with five aditive tables — `scans`, `pheromones`, `triage_verdicts`, `context_explanations`, `remediation_suggestions`, `learning_records`.

### Privacy

- The deterministic scans run **entirely on the local machine**. The five scout binaries are downloaded from their official GitHub Releases, SHA-256 verified, and cached per-user.
- The Brain Layer (optional, BYOK) sends each finding's context **directly** to Anthropic. No proxy, no middleman. The API key is stored in `vscode.SecretStorage`, encrypted by the OS.
- The audit memory lives in your repo at `.synaptic-sentinel/colony.db`. You decide whether to commit it.

### Known constraints

- The Brain Layer requires an Anthropic API key (BYOK). Other providers are not supported in this release.
- The five scout binaries are downloaded over HTTPS from GitHub Releases. If your environment intercepts TLS (corporate proxy / antivirus), set `NODE_OPTIONS=--use-system-ca` in the integrated terminal before running "Install Scanners".

### Licenses

- The extension UI, the CLI, the Scout Layer, the deterministic pipeline, and the three Brain Layer agents (`packages/agents`) are all licensed under **Apache-2.0** as of v0.2.0 (see strategic pivot above). In v0.1.0 the Brain Layer was framed as a proprietary tier; that framing was retired in DG-066 B (2026-05-23).
