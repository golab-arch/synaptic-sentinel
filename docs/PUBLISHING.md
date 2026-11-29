# Publishing to the VSCode Marketplace

> **Phase 12 runbook — DG-080 B.** Step-by-step to publish `synaptic-sentinel-X.Y.Z.vsix` to [marketplace.visualstudio.com](https://marketplace.visualstudio.com/) under the `RealGoLab` publisher.

This runbook is **reproducible**: every step has an exact command, an expected output, and a verification step. The first time may take ~30 min because of the Azure DevOps PAT setup; subsequent releases (`v0.4.0`, `v0.5.0`, ...) take ~5 min.

## Prerequisites (one-time)

### 1. Azure DevOps account + Marketplace publisher

The VSCode marketplace publishes via `vsce` (Visual Studio Code Extensions CLI), which authenticates with an **Azure DevOps Personal Access Token** (PAT). You need an Azure DevOps account (free tier is fine) and a publisher entity under that account.

1. Sign in to [https://dev.azure.com](https://dev.azure.com) with a Microsoft account.
2. Create (or reuse) an Azure DevOps organization. Any name; this is **not** the same as the marketplace publisher.
3. Go to [https://marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) and create (or reuse) the publisher `RealGoLab` (the publisher id in `packages/vscode-extension/package.json`). The display name can be anything; the id **must** be `RealGoLab` to match the `publisher` field — a mismatch is rejected at upload time (that is what produced the v0.3.3 hotfix).

### 2. Personal Access Token (PAT) with Marketplace > Manage scope

The PAT is what authenticates `vsce publish`. **It is a secret — treat it like an API key.**

1. Go to [https://dev.azure.com/<your-org>/\_usersSettings/tokens](https://dev.azure.com/) (replace `<your-org>` with your Azure DevOps org name).
2. Click **+ New Token**.
3. Configure:
   - **Name**: `synaptic-sentinel-vsce-publish` (anything memorable).
   - **Organization**: **All accessible organizations** (this is critical — a per-org-scoped PAT won't work for marketplace).
   - **Expiration**: 1 year is the longest; pick that to avoid renewal during a release.
   - **Scopes**: click **Show all scopes** and check **Marketplace > Manage**. **Only that scope** — least privilege.
4. Click **Create**. Copy the token immediately — Azure DevOps shows it once and then hides it forever.
5. **Save the token in a secure location** (password manager, encrypted notes). You'll set it as the `VSCE_PAT` env var when publishing.

### 3. Local environment

Verify `vsce` is installed (it ships as a devDependency of `packages/vscode-extension`):

```sh
pnpm -F synaptic-sentinel exec vsce --version
```

Expected: `>= 3.0.0` (or whatever version the lockfile pins).

## Publish a release

Assuming you already have the `.vsix` produced (e.g. `synaptic-sentinel-0.3.3.vsix`). **Do not publish `v0.3.0`, `v0.3.1`, or `v0.3.2`** — `v0.3.0` had inlined-SDKs; `v0.3.1` had a residual `createRequire(import.meta.url)` issue in the CJS bundle of `colony-db.ts`; `v0.3.2` activated correctly inside VSCode (DG-079.1 + DG-079.2 fixed the activation bugs) but had the wrong `publisher` field (`GoLab` instead of the actual Marketplace publisher `RealGoLab`), so the Marketplace rejected the upload. `v0.3.3` is the **first version with the correct publisher**, ready for Marketplace publication. See `DG-079.1` (Entry #86), `DG-079.2` (Entry #87), and `DG-082.1` (Entry #90) in `BITACORA.md` for context.

### Step 1: set the PAT in your shell

**PowerShell** (Windows):

```powershell
$env:VSCE_PAT = "<your-pat-here>"
```

**bash / zsh** (Linux / macOS):

```sh
export VSCE_PAT="<your-pat-here>"
```

The PAT lives in the env var only for this shell session — it is **not** persisted to disk by these commands, and `vsce` never logs it.

### Step 2: run `vsce publish`

From the repo root:

```sh
pnpm -F synaptic-sentinel exec vsce publish --packagePath synaptic-sentinel-X.Y.Z.vsix
```

Expected output:

```text
INFO  Publishing 'RealGoLab.synaptic-sentinel vX.Y.Z' from package...
INFO  Published RealGoLab.synaptic-sentinel vX.Y.Z.
```

The publish takes ~10-30 seconds. The listing becomes searchable on the marketplace within a few minutes (the marketplace runs an indexer pass).

### Step 3: verify the public listing

Open:

```text
https://marketplace.visualstudio.com/items?itemName=RealGoLab.synaptic-sentinel
```

Verify:

- ✅ The page loads (no 404).
- ✅ The version is the one you just published (`X.Y.Z`). Never publish `0.3.0`, `0.3.1` or `0.3.2` — see `DG-079.1`, `DG-079.2` and `DG-082.1` for context.
- ✅ The README rendered matches `packages/vscode-extension/README.md`.
- ✅ The icon is the official GoLab logo (`media/icon.png`).
- ✅ The CHANGELOG tab shows the `[X.Y.Z]` entry at the top.
- ✅ The categories and keywords match `package.json`.
- ✅ The Apache-2.0 license badge is detected.

You can also verify with `vsce`:

```sh
pnpm -F synaptic-sentinel exec vsce show RealGoLab.synaptic-sentinel
```

Expected: a JSON-like dump of the listing metadata (display name, version, install count, etc.).

### Step 4: announce (optional)

The release is now publicly installable as:

```sh
code --install-extension RealGoLab.synaptic-sentinel
```

or by clicking **Install** in the marketplace page.

Optionally announce via:

- A GitHub Release `vX.Y.Z` with the `.vsix` attached and `packages/vscode-extension/RELEASE_NOTES_vX.Y.Z.md` as the notes (see _Subsequent releases_ below).
- Show HN / X / LinkedIn.
- GitHub Discussions on `golab-arch/synaptic-sentinel` (categories `Announcements` / `Show & Tell`).

## Subsequent releases

Once the publisher is set up and you have a valid PAT, the publish pipeline is:

1. Bump `packages/vscode-extension/package.json` version (Marketplace versions are immutable — a version that was ever published cannot be reused).
2. Add the `[X.Y.Z]` entry at the top of `packages/vscode-extension/CHANGELOG.md` (it becomes the Marketplace _Changelog_ tab) and write `packages/vscode-extension/RELEASE_NOTES_vX.Y.Z.md` (GitHub Release notes). Update `packages/vscode-extension/README.md` (the Marketplace page) for any user-visible change.
3. `pnpm verify` — must be green. Before a release also run `pnpm test:integration` (real scanner binaries; the first run downloads the Trivy vulnerability database and can be slow).
4. Commit and push; the `.vsix` must be built from the committed tree.
5. `pnpm -F synaptic-sentinel package` — runs the build (`vscode:prepublish`) and produces `packages/vscode-extension/synaptic-sentinel-X.Y.Z.vsix`. Always package through this script, not a bare `vsce package`: it passes `--baseContentUrl`/`--baseImagesUrl` so relative links in the README and CHANGELOG resolve to `packages/vscode-extension/` on GitHub (otherwise vsce points them at the repo root and they 404 on the Marketplace page), and `--no-gitHubIssueLinking` so internal backlog references such as `#4` are not turned into links to unrelated GitHub issues. `vsce publish --packagePath` uploads the `.vsix` as built, so the links are fixed at packaging time.
6. Smoke-test the `.vsix` locally: `code --install-extension packages/vscode-extension/synaptic-sentinel-X.Y.Z.vsix --force`, reload, run a scan.
7. `pnpm -F synaptic-sentinel exec vsce publish --packagePath synaptic-sentinel-X.Y.Z.vsix`, then verify the listing (Step 3 above).
8. Tag and publish the GitHub Release with the same `.vsix`:

   ```sh
   git tag -a vX.Y.Z -m "SYNAPTIC Sentinel vX.Y.Z"
   git push origin vX.Y.Z
   gh release create vX.Y.Z packages/vscode-extension/synaptic-sentinel-X.Y.Z.vsix \
     --title "SYNAPTIC Sentinel vX.Y.Z" \
     --notes-file packages/vscode-extension/RELEASE_NOTES_vX.Y.Z.md
   ```

The runbook is the same for every release; only the version number changes.

## Failure modes and recovery

| Symptom                                                                 | Likely cause                                                              | Fix                                                                                                                                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `Personal Access Token verification has failed`                         | PAT expired, wrong scope, or env var not set.                             | Regenerate PAT with **Marketplace > Manage** scope on **All accessible organizations**. Re-`export VSCE_PAT=...`.                  |
| `Publisher 'RealGoLab' not found`                                       | Publisher entity not created in marketplace yet.                          | Go to [https://marketplace.visualstudio.com/manage](https://marketplace.visualstudio.com/manage) and create publisher `RealGoLab`. |
| `Version 0.X.Y already exists`                                          | You're trying to publish a version that's already published.              | Bump the version in `package.json`, repackage, retry. Marketplace versions are immutable.                                          |
| `ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT`                                      | `vsce` not installed as devDependency.                                    | `cd packages/vscode-extension && pnpm install`.                                                                                    |
| `Manifest validation failed: ...`                                       | `package.json` shape issue (e.g. missing `categories`, malformed semver). | Read the error, fix `package.json`, retry. `vsce package` runs the same validation locally; you can validate before `publish`.     |
| Norton / antivirus blocks `vsce` network call (`UNABLE_TO_VERIFY_...`). | TLS interception by AV.                                                   | `$env:NODE_OPTIONS = "--use-system-ca"` before `vsce publish` (project-wide pattern L-001).                                        |

## Unpublishing (emergency only)

If a release ships with a critical bug:

```sh
pnpm -F synaptic-sentinel exec vsce unpublish RealGoLab.synaptic-sentinel <version>
```

**Caveats**:

- Unpublishing is **partially irreversible**: users who already installed the bad version keep it locally; clones / forks on GitHub survive.
- Marketplace blocks re-publishing the same version after unpublish. You have to bump the version.
- Prefer a `v0.X.Y+1` patch release with the fix over unpublishing.

## Related

- `DG-080 B` — the DG that wrote this runbook (Phase 12 opener).
- `DG-069 B` — the analogous runbook for GitHub Releases (used in Phase 9 / `v0.2.0`).
- `CHANGELOG.md` — the source of truth for what's in each `v0.X.Y` release.
- [Visual Studio Code Marketplace Publisher docs](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).
