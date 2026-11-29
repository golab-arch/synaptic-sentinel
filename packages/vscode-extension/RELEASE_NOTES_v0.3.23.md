# SYNAPTIC Sentinel v0.3.23 — Reports from the IDE, a smarter provider panel, and self-healing remediation

**Export HTML / SARIF / JSON reports from the Command Palette, pick models from a live list, validate API keys for real, recover remediation after a misconfigured agent, filter the sidebar — and a Brain Layer that handles newer OpenAI models, never loses verdicts on a failed re-triage, and stops a provider that cannot succeed after its first failure.**

No database schema change (still v7), no configuration migration, no change to the CLI flags. Two behaviour changes in re-triage and one output change are described below. Install the update and reload the window.

Install from the Marketplace: search for **SYNAPTIC Sentinel** in the Extensions view, or

```sh
code --install-extension RealGoLab.synaptic-sentinel
```

Install from VSIX: download `synaptic-sentinel-0.3.23.vsix` below and run `code --install-extension synaptic-sentinel-0.3.23.vsix`, or use _Install from VSIX..._ in the Extensions view.

---

## What's new

### 📄 Export Report — one click from the sidebar

The new **Export report** button in the sidebar summary (next to _Re-triage all_), or **SYNAPTIC Sentinel: Export Report...** in the Command Palette, saves the latest scan as:

| Format          | Use it for                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------- |
| **HTML**        | A readable audit report for a reviewer or an AI coding agent — opens in your browser.        |
| **SARIF 2.1.0** | GitHub Code Scanning, Azure DevOps and any other SARIF consumer.                             |
| **JSON**        | The raw audit tome (findings + triage + context + remediation + upgrade groups) for tooling. |

Pick a format, choose where to save it (the default is `.sentinel/sentinel-report-<date>.<ext>`), then open it or reveal it in the file explorer.

The report is rebuilt from the scan already stored in `.sentinel/colony.db`: **no scanners run and no LLM tokens are spent**. It includes every triage verdict, context explanation and remediation suggestion persisted for that scan.

The HTML report is built to be acted on:

- **Upgrade plan** — one row per vulnerable package: how many findings, which lockfiles, and the version that fixes **every** known CVE of that package (highest fix per major version). That can be higher than the minimum an individual remediation quotes for a single CVE. Rows note when fixes span several major versions, and include the ready-to-paste npm / yarn / pnpm override — naming the package that pins the vulnerable copy — for transitive dependencies. Inconclusive findings, which get no Brain Layer remediation, are covered too.
- **Every true positive carries a remediation.** Group members (same CVE and version in another lockfile) show their group representative's remediation, marked as inherited, linked to the representative and with the location where it must also be applied.

The same capability is available to scripts and CI:

```sh
synaptic-sentinel show --path . --export-html report.html --export-sarif report.sarif --export report.json
```

`show` already existed (JSON only); `--export-html` and `--export-sarif` are new.

### 🧭 Model picker in "Configure Brain Layer Providers"

Each agent row now has a second drop-down with the chat models the selected provider offers **right now**, fetched live with your API key. Pick one and it fills the model field. The field stays editable for ids that are not listed.

| Provider                                                  | How models are listed                                       |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| OpenAI, Groq, DeepSeek, Mistral, Together, Fireworks, xAI | `GET <base URL>/models` (OpenAI-compatible)                 |
| Perplexity                                                | `GET https://api.perplexity.ai/v1/models`                   |
| Anthropic                                                 | `GET https://api.anthropic.com/v1/models` (newest first)    |
| Gemini                                                    | native `v1beta/models`, models supporting `generateContent` |
| Ollama                                                    | models pulled into your local daemon                        |
| AWS Bedrock, Azure OpenAI                                 | not listed (region / deployment specific) — type the name   |

Embedding, audio, image, moderation and re-ranking models are filtered out. **Your API keys never reach the webview**: listing runs in the extension host and only model names are sent to the panel.

### ✅ "Test" now really tests your key

The **Test** button in _Managed Credentials_ used to confirm only that a key was stored. It now makes an authenticated, free request to the provider:

- valid key → `tested` · `Key accepted by <provider> — N chat models available.`
- invalid key or network problem → `error` · `Test failed: HTTP 401: the API key was rejected.` (or the timeout / network error)

AWS Bedrock and Azure OpenAI cannot be validated this way; they stay `configured` with an explanatory message instead of a misleading `tested`.

### 🩹 Remediation recovers after a misconfigured agent

If the Context or Remediation agent failed in an earlier run — a common cause is a provider/model combination the provider does not recognise — those true positives used to stay **without a remediation forever**, because `triage` skips findings that already have a verdict. The only way out was a full **Re-triage all**.

Now every triage run first **backfills** what is missing:

```text
Backfill: N true positive(s) from a previous run are missing context and/or remediation — generating only the missing pieces (no re-triage).
  ↻ backfill  <finding title> — <file>:<line> (missing context + remediation)
```

Only the missing pieces are generated; verdicts are not re-triaged or changed. The backfill respects `--limit` (default 25, the next run continues), skips known false positives, and skips group members (they inherit from the group representative, preserving the token savings of grouping).

### 🛑 A provider that cannot succeed is stopped after the first failure

A rejected API key, an account without credit, or a model that does not exist used to produce the same error once per finding — dozens of identical lines and API calls bound to fail. Now:

- an error that affects every call (401/403, no credit or quota, model not found or not accessible) stops that agent after the **first** failure;
- any other error stops it after **three identical failures in a row** (a success resets the count); isolated timeouts and rate limiting still go through the SDK's retries;
- the run says so once, keeps going with the other agents and the colony memory, and **deletes nothing** — the next run picks up where it stopped.

```text
  ! triage failed for "<finding title>": 404 The model `<model>` does not exist or you do not have access to it.
  ! triage agent stopped: the model does not exist or this key has no access to it. Its remaining calls are skipped in this run (nothing is deleted).
...
! triage agent stopped (...; provider: <provider>/<model>) — N LLM call(s) skipped, those findings keep their current state. Provider error: 404 The model `<model>` does not exist or you do not have access to it. Fix the cause (model, API key or account) and run triage again.
```

The Context / Remediation summaries quote the provider's error too, instead of always blaming the provider/model:

```text
! remediation failed for ALL N/N true positive(s) (+M skipped after the agent was stopped) (provider: <provider>/<model>). Provider error: <message>. Fix the cause (model, API key or account — ...); the next triage run backfills the missing remediation without re-triaging.
```

### 🤖 Newer OpenAI models work

Only `gpt-5*` was treated as a reasoning model, so `gpt-6*` and the o-series failed every call with `400 Unsupported parameter: 'max_tokens' is not supported with this model`. Reasoning models are now recognised as `gpt-5` and any later major version plus `o1` / `o3-mini` / `o4-mini` / ..., and receive `max_completion_tokens` without `temperature`. For names the pattern does not cover, the first `Unsupported parameter: 'max_tokens'` or `Unsupported value: 'temperature'` reply makes the client fix that parameter, retry once and remember it for the rest of the run.

### 🔁 Re-triage: really re-evaluates, and never wipes your verdicts

- **It skips the colony memory.** Re-triage exists to have the configured model re-evaluate the findings (typically after a provider change), but known patterns were still pre-classified without asking it. They now go to the model too — so a re-triage makes more LLM calls than before.
- **It replaces verdicts one finding at a time.** It used to delete every verdict, context and remediation of the scan before calling the model, so a run where every call failed left the whole scan untriaged. Now a finding's data is replaced only when its new verdict arrives:

```text
Re-triage outcome: 0 finding(s) got a new verdict; 25 kept their previous verdict because their triage failed (run Re-triage again once the provider issue is fixed).
```

### 🧾 Clearer end of run

- A run that makes no LLM call ends with `No LLM calls in this run (...). Estimated cost: $0.` instead of stopping silently, and the sidebar cost card marks an older session as such.
- The scan diff covers only the findings that got a new verdict in this run (and is omitted when there are none), and names each reclassified finding by title and location.

### 🏷️ Sidebar chip filter

When the latest triage has diff activity or grouped findings, the sidebar summary shows chips with live counts — `new`, `reclassified`, `unchanged`, `grouped`, `untriaged`. `reclassified` expands into `class` / `confidence` / `provider` sub-chips to isolate one reason. Diff-status chips combine with OR, `grouped` with AND, and `×` clears the filter. The filter applies to the current view and is not persisted.

---

## Fixed

### After Triage Findings, the sidebar could show a different scan than the one triaged

After a triage, the extension refreshed the sidebar by silently running all five scanners again: minutes without terminal output when a scanner was slow, and a **new** scan whose findings could differ from the triaged one. The sidebar is now rebuilt from `colony.db` (as on activation): the exact triaged scan, in seconds, with no scanner run.

### "database is locked" after an interrupted run

Sentinel stores its data in `.sentinel/colony.db` through `node-sqlite3-wasm`, which implements SQLite locking by creating a `colony.db.lock` **directory** and removing it on unlock. If a Sentinel process was killed while holding the lock — for example, VS Code closed in the middle of a scan — the directory stayed behind and every later scan or triage failed with `database is locked` until someone found and deleted it by hand.

- A lock **older than 5 minutes** with **no** `colony.db-journal` file is now removed automatically, with a warning:
  `Recovered a stale colony.db lock left by an interrupted Sentinel run (N days old): removed "<path>".`
  All database access in Sentinel is synchronous, so a lock held by a live process lasts milliseconds to seconds.
- A **recent** lock, or a lock **with** a journal file (an interrupted write SQLite must still roll back), is never touched. The error now names the exact lock folder, its age and what to do — and warns not to delete the journal.

The helpful "could not open colony.db" diagnostic also never showed up for locks: the driver reports the lock on the first statement, which ran outside the error handler. That is fixed too.

---

## ⚠ Behaviour changes

- **Cost — backfill:** the **first `triage` run after upgrading can make Context and Remediation calls even when there is nothing new to triage** — one call per missing piece, for up to `--limit` true positives (25 by default). The terminal announces it before it starts, and the cost summary at the end of the run includes those calls. To cap it, lower `--limit` on the CLI or the `synaptic-sentinel.triageLimit` setting in VS Code.
- **Cost — re-triage:** **Re-triage all** / `--re-triage` now sends to the model the findings the colony memory used to pre-classify for free.
- **Output:** all triage log lines, including per-finding failures and failure summaries, are written to stdout so they keep their order in the terminal. Only the CI gate messages (`--fail-on-new-tp-*`) still use stderr. Exit codes are unchanged.

---

## Known limitations

- The model picker and **Test** always use the provider's **default** endpoint; a custom `baseUrl` in `.sentinel/agents.yaml` is not used for listing or validation.
- The non-chat filter is name-based for providers that do not report a model type: an occasional non-chat model may appear, or a chat model may be hidden. The model field stays editable.
- A model being listed does not guarantee it handles the Brain Layer's prompts and structured JSON output well.
- A valid key with an exhausted quota can pass **Test** (listing models consumes no quota) and still fail during triage.
- **Cost estimates for models missing from the built-in price table show `$0`** — that means _unknown_, not free. The table reflects public list prices as of 2026-05-23; token counts are unaffected. This is not new, but it is easier to hit now that the picker offers the newest models.
- **Export Report** always exports the latest scan. In the JSON tome, group members reference their representative (`groupId`) instead of repeating its remediation; SARIF results are unchanged.
- Group members never get their own context or remediation; the representative carries them.
- The chip filter is not persisted across sessions.
- Dependency (SCA) findings often come back _inconclusive_ even with a high confidence: the model sees the package version from the lockfile, not whether your code reaches the vulnerable function. The sidebar's SCA upgrade guidance does not depend on the verdict.
- An exhausted OpenAI quota (HTTP 429) looks like rate limiting, so it stops the agent after three identical failures rather than the first.
- A process that legitimately holds the database lock for more than 5 minutes (for example, paused in a debugger) could have it recovered by another run. A stale lock **with** a journal file still has to be removed by hand.

---

## Upgrade notes

- Nothing to migrate.
- Seeing true positives **without** context or remediation? Fix the agent's provider/model (the model picker helps) and run **Triage Findings** once. The missing pieces are generated, and the Remediation section then appears in the sidebar and in exported HTML reports.

---

## Verification

- `pnpm verify`: format check, lint, build, **965 unit tests** (67 files), extension activation gate (10 commands, 16 subscriptions), manifest gate (18 checks).
- `pnpm test:integration` (real scanner binaries + built CLI): 11 passed, 3 skipped (they require real LLM provider keys).
- New tests cover report export (HTML + SARIF 2.1.0), stale / recent / journal lock handling, per-provider model listing and filtering, error mapping (the API key never appears in error messages), the Test outcome, the Stage 4 backfill and its failure warning, reasoning-model parameters and their adaptive correction, non-destructive re-triage without colony memory, the per-agent stop, the "No LLM calls" line, the scan diff restricted to new verdicts, the HTML upgrade plan and inherited remediation, the sidebar's Export report button, and syntax checks of the provider panel's and the sidebar's inline scripts.
- Validated by hand on a real-world workspace (96 findings), including a re-triage against a non-existent model (1 call instead of 81, every previous verdict kept) and an HTML report with a 15-package upgrade plan and a remediation for all 33 true positives.
- The ten model-listing endpoints were probed without credentials: all answer with an authentication error (401, or 400 for xAI), none with 404.

Full details: [CHANGELOG.md](https://github.com/golab-arch/synaptic-sentinel/blob/main/packages/vscode-extension/CHANGELOG.md).

---

SYNAPTIC Sentinel is open source under the **Apache License 2.0**. Issues and contributions: [github.com/golab-arch/synaptic-sentinel](https://github.com/golab-arch/synaptic-sentinel).
