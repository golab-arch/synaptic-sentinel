# SYNAPTIC Sentinel v0.3.25 — Fixes from the v0.3.24 backlog

**Four fixes, no new setup.**

- Dependency findings are triaged with their own lockfile's evidence.
- Cost is shown for current models, past sessions included.
- Trivy's daily database update no longer costs you the dependency scan.
- The integration test suite runs reliably (development only).

No database schema change (still v7), no configuration migration, no change to the CLI flags. No rescan is needed.

Install from the Marketplace: search for **SYNAPTIC Sentinel** in the Extensions view, or

```sh
code --install-extension RealGoLab.synaptic-sentinel
```

Install from VSIX: download `synaptic-sentinel-0.3.25.vsix` below and run `code --install-extension synaptic-sentinel-0.3.25.vsix`, or use _Install from VSIX..._ in the Extensions view.

---

## What's fixed

### 🔗 Each lockfile's dependency findings are judged on their own evidence

To save calls, identical findings (same package, version and advisory) are triaged once, and the result is shared within the group. Until now, a group could span lockfiles. In a monorepo, a finding in `packages/web/package-lock.json` could take the rationale written for the root lockfile. That rationale named another introducing package, other files and another runtime. If the root finding was dismissed, the web finding inherited the dismissal without its own evidence being checked.

Groups now stay within one lockfile. On the validation workspace, the 15 affected findings now cite their own introducer:

> introduced by `firebase@12.11.0`, loaded by `packages/web/src/lib/firebase.ts`

Before, they cited `firebase-admin` and the server's Firestore files. No classification changed. The run took 104 calls instead of 89.

### 💲 Cost for current models, and for past sessions too

The price table now includes `openai/gpt-6.1-sol` and `anthropic/claude-sonnet-5-5`, both $2 / $10 per million input / output tokens. Four outdated prices were corrected against the providers' official pages:

| Model                       | Was           | Now               |
| --------------------------- | ------------- | ----------------- |
| `anthropic/claude-opus-4-7` | $15 / $75     | **$5 / $25**      |
| `openai/gpt-5`              | $5 / $30      | **$1.25 / $10**   |
| `openai/gpt-5-mini`         | $2.50 / $10   | **$0.25 / $2**    |
| `openai/gpt-5-nano`         | $0.20 / $1.25 | **$0.05 / $0.40** |

Past sessions are repriced too. `cost-history` and the sidebar cost card used to add up the cost stored when each call was made. A session run while its model had no price was stored at $0, and it would have shown as a real `$0.0000` once the model got a price. Both now compute every session from its recorded tokens with the current table. On the validation workspace, the cost card went from _cost unknown_ to **$2.10** for the last 10 sessions.

### 🛡️ Trivy's daily database update no longer costs you the dependency scan

Trivy's vulnerability database (about 140 MB) expires every 24 hours, so the first scan of the day downloads it. That download was cut off after 5 minutes. A full download took 4½ to 5 minutes in validation, and on a slower day it did not finish: every dependency finding was lost with `context deadline exceeded`.

Trivy now runs in two steps:

1. Update the database, with up to 15 minutes. This takes under a second when the database is current.
2. Scan without touching the database.

What you will see:

- **The update fails, but an earlier database is on disk:** Trivy still scans with it. Its line shows `!` instead of `✗`, with the date of that database and the reason.
- **There is no earlier database:** the line shows `✗` and says so.

On the validation workspace, a scan with an expired database downloaded it in about 5 minutes and finished with `✓ trivy 109 finding(s)`. The same scan would previously have been cut off.

---

## Upgrade notes

- **Dependency verdicts that were inherited across lockfiles are kept** until those findings are triaged again; they carry a `[group SCA:...]` tag. To replace them, use **Re-triage all**. It re-sends every finding of the scan to the model, so check the cost first.
- **Cost history is repriced automatically.** No migration is needed.

## Known limitations

- Ten price-table entries (DeepSeek, Groq, Mistral, Gemini and xAI models) still carry their 2026-05-23 prices.
- Past sessions are estimated at today's list prices, not the prices in force when they ran.
- Trivy tries its default mirror first and switches to the alternative only on an error, not on a slow download. On a slow mirror, the first scan of the day can take up to 15 minutes longer.

## Verification

- `pnpm verify`: format check, lint, build, **1094 unit tests** (73 files), extension activation and manifest gates.
- `pnpm test:integration`, with no flags and starting from an expired Trivy database: 11 passed, 3 skipped (they need real LLM provider keys).
- Validated on a real-world workspace with two lockfiles, as described above.
