# Releasing Monghoul

This is the maintainer's guide to a release. A release is one tag, one run of
[`.github/workflows/release.yml`](.github/workflows/release.yml), and one GitHub release in
`Kontsedal/monghoul-public`. The download page, the package managers and the in-app updater all
read that release.

```
release:prepare ─▶ pull request ─▶ merge ─▶ git tag vX.Y.Z ─▶ git push origin vX.Y.Z
                                                                     │
  verify-tag ─▶ build (4 legs) ─▶ sign-updates ─▶ assemble ─▶ draft ─▶ verify-draft ─▶ publish (you approve) ─▶ distribute
```

| Job | What it does |
|---|---|
| `verify-tag` | Checks that the tag is on `main`, that `package.json`, `tauri.conf.json` and `Cargo.toml` name its version, that the release log reads as a finished note, and that the version is new. |
| `build` | Builds, signs and smoke-tests macOS arm64, macOS x64, Linux and Windows, each on a pinned runner image. The files go to workflow artifacts. No leg can write to the repository. A throwaway key signs the build: no leg sees the updater key. Each macOS leg runs the build code of every dependency with the Apple certificate and notary key in its environment. |
| `sign-updates` | Checks each of the four updater files against the SHA-256 its leg recorded, then signs them with the updater key. It installs nothing: it runs pinned actions and `scripts/release/release-sign-updates.ts`, under `bun --no-install`. |
| `assemble` | Writes `latest.json`, `SHA256SUMS` and two SBOMs, checks the folder, and uploads it as the artifact `assembled-release`. It installs the dependencies, so its token is read-only. |
| `draft` | Attests every file and creates one complete draft. It holds the OIDC and write tokens, so it installs nothing: it runs the pinned actions and `scripts/release/release-draft.ts` only. |
| `verify-draft` | Checks the draft: the exact file set, the manifest, every signature, every checksum and the notes. A release holds a `.sig` for the four updater files only, and each must verify against the public key in `tauri.conf.json`, as the app checks it. Any other `.sig` stops the release. |
| `publish` | Waits for your approval, checks the draft again, and checks again that its version is newer than every published final release. Then it publishes, checks the latest mark and checks the updater URL. The publish jobs of all tags run one at a time. |
| `distribute` | Submits a final release to winget. A failure here does not fail the release. |

The scripts behind the jobs are `scripts/release/release-*.ts`. They run the same way on your machine, so
the by-hand path at the end of this page uses the same checks as CI.

---

## Version numbers

Monghoul follows [Semantic Versioning](https://semver.org/):

- **Major** (`3.0.0`): a change that breaks something a user relies on. A saved file, a setting
  or a workflow that stops working is a major change. 3.0.0 is the open-source release: the paid
  tier goes and the licence changes to Apache-2.0, so it is a major release.
- **Minor** (`3.1.0`): a release with a `## New` bullet, which is something a user can now do that
  they could not do before.
- **Patch** (`3.0.1`): fixes and small improvements only.
- **Release candidate** (`3.1.0-rc.1`): a rehearsal of the release that has the same number
  without the suffix. It is published as a pre-release and the updater never offers it.

`WORKING_VERSION.txt` names the version in development on line 1, and its release log
`release-logs/<version>.md` is written as the work lands. The contents decide the number, so
check line 1 when the cycle gets its first `## New` bullet. If the number is wrong, rename line 1
and the log file together. A release candidate has no log of its own: `3.1.0-rc.1` publishes
`release-logs/3.1.0.md`.

`package.json` holds the last released version for most of a cycle. The footer, the About
drawer, every screenshot and every video show that number, so run `bun run bump <version>` before
you capture an asset for the site. `bun run shot` and `bun run video` warn when the two differ.

`bun run readme:shots` takes the README's pictures in `assets/` again, from the `Readme`,
`Marketing`, `Query Tab` and `Tab Views` stories. It needs no bump: it starts its own Storybook, which stamps line 1 of
`WORKING_VERSION.txt` in the status bar. Run it before the release when the interface in a picture
has changed, and look at each picture before you commit it.

---

## Release day

The example version is `3.1.0`.

### 1. Finish the release log

Edit `release-logs/3.1.0.md` by hand. The rules are in `.wiki/guides/release-log-style.md`.

1. Check each bullet against what ships.
2. Merge the bullets about one surface, and drop the small ones. Never drop a fix for data loss,
   a silent failure, security, a crash or a breaking change.
3. Write the summary: 60 to 120 words of prose under the title. The summary also becomes the
   `notes` of `latest.json`.
4. Write 5 to 7 highlights when the note has 10 or more bullets.

`bun run lint:release-log 3.1.0 --release` must come out clean.

### 2. Prepare the release branch

```bash
git switch main && git pull
bun run release:prepare 3.1.0          # or 3.1.0-rc.1 for a release candidate
git push -u origin release/3.1.0
gh pr create --fill --base main
```

`release:prepare` checks the version, the log, the working tree and the tags, then runs
`bun run bump 3.1.0` and commits the version files and the log on `release/3.1.0`. It tags
nothing and pushes nothing. `--dry-run` runs the checks only.

The bump dates the AppStream `<release>` entry of a final version with the day it runs, and a
software centre shows that date. So run `release:prepare` for a final version on the day you
publish it. A release candidate gets no entry, so a rehearsal some days before changes no date.

Merge the pull request when the `CI gate` check passes.

`CI gate` does not wait for the macOS harness jobs, because GitHub often has no free macOS runner.
So run them on the merged commit before you tag it:

```bash
gh workflow run ci.yml --ref main -f postgres_packaged=true -f clickhouse_packaged=true -f redis_packaged=true
```

Every job of this run must pass, not `CI gate` alone: `gh run watch <run id> --exit-status` fails when
one did not. When a job got no runner, `gh run rerun <run id> --failed` starts it again. Tag only the
commit that this run passed on.

### 3. Tag the merged commit

```bash
git switch main && git pull
git tag -s v3.1.0 -m "Monghoul 3.1.0"    # -a if you do not sign tags
git push origin v3.1.0
```

The tag must point at a commit on `main`. A squash merge makes a new commit, so tag `main`, not
the release branch. The push starts the workflow. Follow it with `gh run watch`.

**A tag never moves.** If the build finds a problem in the code, fix it on `main` and release
the next number (`3.1.1`, or `3.1.0-rc.2`). A tag ruleset blocks a moved or deleted tag.

### 4. Check the draft and approve

When `verify-draft` passes, the run waits at `publish`. Before you approve:

1. Open the draft (Releases page, or `gh release view v3.1.0`) and read the notes.
2. Download the installer for your own system, install it, and start it.
3. Approve the `publish` deployment in the run.

`publish` checks the draft again, because an approval can come days later. Then it publishes. A
final release becomes the latest release, and the job waits until
`https://github.com/Kontsedal/monghoul-public/releases/latest/download/latest.json` names it. A
release candidate is never the latest, and the job checks that the updater URL does not serve it.

### 5. Open the next version, and do the stores

```bash
git switch main && git pull
bun run release:next                    # 3.1.1; or: bun run release:next -- --next 3.2.0
```

It sets line 1 of `WORKING_VERSION.txt`, starts the next release log and commits both. Push them
in a pull request.

The stores need the published release and are not automatic:

| Where | How |
|---|---|
| winget | The `distribute` job. By hand: `bun run release:winget`. |
| Mac App Store | `bun run scripts/release/mas-icu.ts --arch universal` once per Bun version, then `bun run release:mas -- --build-number <n> --profile <path>`. Upload with Transporter. See "The Mac App Store profile" below. |
| Microsoft Store | `bun run release:store` on Windows. Upload the `.msix` in Partner Center. |
| Flathub, Homebrew, AUR | `packaging/README.md`. The cask, the `PKGBUILD` and the Flathub manifest name a version and its checksums, which exist only once the release is published. Bring the one you submit up to it, as "On every release" there says. |

#### Texts outside this repository

A store or a package manager keeps its own copy of the app's description. Nothing copies a change
in `packaging/` to it, so when a description changes, update each published copy by hand:

| Where | What to update |
|---|---|
| winget, `microsoft/winget-pkgs` | The locale manifest, from `winget/winget-locale.en-US.yaml`: `License`, `LicenseUrl`, `ShortDescription`, `Description` and `Tags`, and no `PurchaseUrl`. The `distribute` job keeps what winget already has. The published 2.3.0 manifest still has the paid version's `License` value and a `PurchaseUrl`. |
| Microsoft Store, Partner Center | The Store listing's description and screenshots. `AppxManifest.xml` carries only the short description. |
| Mac App Store, App Store Connect | The description, the promotional text, the keywords and the screenshots. |
| Homebrew, AUR, Flathub | Each one once it is submitted: the cask's `desc`, the `pkgdesc` of the `PKGBUILD` and its `.SRCINFO`, and the AppStream file in `flathub/com.monghoul.app`. |

The deb, the rpm and the AppImage ship the AppStream file and the desktop entry of `src-tauri/`, so
a release carries those changes by itself.

#### The Mac App Store profile

The Mac App Store build embeds a provisioning profile for `com.monghoul.app`. The profile is not
in the repository, and `.gitignore` refuses any `*.provisionprofile`. Download it from the Apple
developer portal, keep it outside the repository with the signing certificates, and pass its path:
`--profile <path>`, or the `MAS_PROVISIONING_PROFILE` environment variable. `release:mas` stops
before the build when it has neither. A `--local` build needs no profile.

### Checklist

Copy it into the release's pull request, and replace `X.Y.Z`.

Before the tag:

- [ ] Line 1 of `WORKING_VERSION.txt` is `X.Y.Z`, and the number matches the contents: a `## New`
      bullet makes a minor release.
- [ ] `release-logs/X.Y.Z.md` is checked against what ships, cut, and has its summary and
      highlights.
- [ ] `bun run lint:release-log X.Y.Z --release` is clean.
- [ ] `bun run release:prepare X.Y.Z` (or `X.Y.Z-rc.N`) made the `release/...` branch.
- [ ] The pull request into `main` passed `CI gate` and is merged.
- [ ] A `ci.yml` run on the merged commit, with the three `*_packaged` inputs, passed every job.
- [ ] The tag `vX.Y.Z` is on the merged commit on `main`, and it is pushed.

The run:

- [ ] `verify-tag`, all four `build` legs, `sign-updates`, `assemble`, `draft` and `verify-draft` passed.
- [ ] The draft's notes read right.
- [ ] One installer from the draft installs and starts.
- [ ] `publish` is approved and passed, and its updater check passed.
- [ ] A final release: `distribute` submitted the winget update, or `bun run release:winget` did.

After the release:

- [ ] A final release: `bun run release:next`, pushed in a pull request.
- [ ] Mac App Store: `bun run release:mas -- --profile <path>`, uploaded with Transporter.
- [ ] Microsoft Store: `bun run release:store`, uploaded in Partner Center.
- [ ] Flathub, Homebrew and AUR: the version and checksums of each one you submit, as
      `packaging/README.md` says.
- [ ] The site shows the new version and its download sizes.

The day of 3.0.0 has these steps as well:

- [ ] The website is updated and deployed with the release.
- [ ] The licence server and its admin console are shut down, and their repositories archived.
- [ ] The day-one issues are filed:
  - each larger refactor, as its own issue;
  - the origin check of the local server on macOS and Linux: refuse an `unmeasured` origin
    there too, once the rehearsal has recorded the webview's origin.
- [ ] The rehearsal passed, and each sentence under "After the rehearsal" is removed or updated.
- [ ] The descriptions in the stores and in winget are the ones in `packaging/`, as "Texts outside
      this repository" says.
- [ ] The site's copy of `legal/PRIVACY_POLICY.md` is the same as this repository's.

---

## The first release: rehearse with `v3.0.0-rc.1`

The rehearsal ran on 2026-12-24. `v3.0.0-rc.1` and `v3.0.0-rc.2` each stopped at a fault that is now
fixed, and `v3.0.0-rc.3` was built, checked and published. `3.0.0-rc.2` upgraded an earlier install
on Windows, and `3.0.0-rc.3` ran on Windows and macOS. Points 11 to 14 are still open on macOS and Linux. The rehearsal must show:

1. macOS signing and notarization work in CI, and Gatekeeper accepts both apps.
2. The x64 sidecar smoke test runs on the Intel image, and the arm64 one on the arm image.
3. The Windows leg builds the NSIS installer of a release candidate, with no MSI.
4. The Linux leg builds the deb, rpm and AppImage of a release candidate, and the rpm gets its
   release name. Tauri may write a pre-release rpm version with `~`, and the collector renames it.
5. The npm SBOM and the Rust SBOM are not empty, and the attestations exist:
   `gh attestation verify <file> --repo Kontsedal/monghoul-public`.
6. `draft` gets the whole folder from the `assembled-release` artifact, and its log shows no
   install. It attests and creates the draft with no `node_modules`.
7. Each `build` leg logs "A throwaway key signs this build", and `tauri build` accepts that key
   although it is not the one in `plugins.updater.pubkey`. The leg uploads no `.sig` at all, and
   its `hashes-<target>` artifact holds the SHA-256 of its updater file. `sign-updates` signs the
   four files, and `verify-draft` then checks every signature against the updater key.
8. `publish` waits in the `release-publish` concurrency group and then for your approval. Its log
   shows the order check, the `gh api --paginate --slurp` list of releases, and the latest mark
   still on the last final release after the candidate.
9. After `publish`, the updater URL still serves the last final release, not the candidate.
10. Installing the candidate over 2.3.0 works, and so does its own update check.
11. The `Origin` that the webview sends to the local server on macOS and on Linux is recorded,
    so the origin check there can be tightened (see "Checklist"). Start the installed app, open a
    tab, and read `app.log`: on macOS `~/Library/Logs/monghoul/app.log`, on Linux
    `~/.local/state/monghoul/logs/app.log` (or under `$XDG_STATE_HOME`). The sidecar logs each
    distinct `Origin` once, with no URL and no token: `tRPC origin seen` with `verdict: allow`
    means the documented origin matched. `served until measured` names an origin to add to
    `WEBVIEW_ORIGINS` in `src/sidecar/platform/httpServer.ts`. `request refused` with the webview's
    origin means the app cannot reach its sidecar on that platform: stop the release.
12. The Content Security Policy holds in each real webview. On Windows, macOS and Linux, the
    installed app boots, opens a query tab and runs a query, shows a chart and exports it, opens
    the aggregation builder and flags a stage with a missing value, opens the Database Map, the
    settings drawer, the AI access set-up, Operation Logs and the theme editor, and opens a tab in
    its own window. Then search `app.log` for `Content Security Policy violation`: there must be
    none. A line names the directive and the blocked address. Missing styles, a blank panel or a
    stage that is never flagged are the same failure without a line. `bun run csp:check` covers
    Chromium only. On Windows, the app must not show "Server connection lost": that is Chromium's
    Local Network Access check refusing the loopback sidecar
    ([webview-content-security-policy](.wiki/decisions/webview-content-security-policy.md)).
13. The trimmed sidecar passes its smoke test, the user-script stage included, on macOS arm64,
    macOS x64 and Linux. The installed app on each opens a MongoDB tab, runs a query and exports a
    file. The Mac App Store build (`bun run release:mas`) is trimmed too: run its sidecar on a Mac
    once, with a query that formats a German date. See `.wiki/decisions/sidecar-trim.md`.
14. A person walks the window steps of [`docs/first-run.md`](docs/first-run.md), steps 3 and 4, in
    the installed app on one system, from a fresh clone's SQLite demo. Nobody has walked them yet.
15. The installed app shows the release notes after the update from 2.3.0, loads a remote image in
    a Markdown preview after Load, and keeps a saved password on macOS, where the keychain key
    must be the one 2.3.0 wrote.

Turn on immutable releases (see below) only when the rehearsal has passed.

### After the rehearsal

These sentences are true until the open points above are done. Then remove or update each one:

| File | Sentence |
|---|---|
| `RELEASING.md`, "The first release" | "Points 11 to 14 are still open on macOS and Linux." |
| `docs/security-model.md`, the tRPC token | "the token is then the only gate, until the origin there is measured." |
| `docs/security-model.md`, the Content Security Policy | "The logs of WKWebView and WebKitGTK are not read yet." |
| `docs/first-run.md`, "What this page's evidence is" | "Nobody has walked steps 3 and 4 in the app's window for this page yet." Walk them in the installed app or with `bun run dev`, then name the date and the platform. |
| `docs/security-model.md`, the known gaps | "On macOS and Linux the tRPC server takes an origin from this machine, a custom scheme and `null`, until the webview's origin there is measured." |

The rehearsal measures the origin, but the check stays open until the day-one issue in "Checklist"
tightens it. Until then, the two origin sentences name that issue in place of the rehearsal.

## The first CI run on the public repository

`ci.yml` has not run in this form on GitHub's runners. Open a small pull request first, and check:

1. `client-integration` runs the suite twice, from source and against the compiled Linux sidecar
   at `src-tauri/binaries/server-x86_64-unknown-linux-gnu`, and both pass. On Windows the
   compiled run passed 732 of 732 cases. One full run there lost a ClickHouse cancel race once,
   and the same file then passed three times alone: watch `clickhouseDraft.client.integration.test.ts`.
2. `browser-journey` finds the image's Chrome with `--channel chrome` and passes every step. It
   ran only in Edge on Windows so far. A failure leaves the `csp-shots` artifact.
3. After the merge, `visual` starts Storybook on the `windows-2025` runner, captures the 43
   scenes, and uploads `visual-diffs`. Its baselines come from one Windows machine. Software
   rendering on the runner may differ by more than the 0.05% tolerance: read the diffs before you
   trust a red or a green.
4. `CI gate` waits for the two new jobs and lists them as `INFORMATIONAL`: a failure there is a
   warning, not a red gate. After five green runs in a row, move `browser-journey`'s result to
   `REQUIRED`. Move `visual`'s to `OPTIONAL` once its diffs on the runner are empty, because it
   skips on a pull request. Each move is one line in the gate's `env`.

When this run passes, delete the first sentence of this section, which says that `ci.yml` has not
run on GitHub's runners.

---

## When something goes wrong

**A job failed before `publish`.** Nothing is public. Fix the cause, then use "Re-run failed jobs"
in the run, or run the whole workflow on the tag again:

```bash
gh workflow run release.yml --ref v3.1.0
```

`draft` deletes the draft a failed run left for the tag. It refuses to delete a published
release. If the fix is in the code, release a new number instead.

**`publish` failed on the updater check.** The release is public. Check that it is marked latest
(`gh release view v3.1.0`) and that `latest.json` is one of its assets. GitHub's CDN can take a
few minutes, so open the URL again before you change anything.

**`distribute` failed.** The release is fine. Re-run the job, or run `bun run release:winget`.

### Hotfix

A hotfix is a patch release. Branch from `main`, fix, open a pull request, add the line to the
release log of the patch version, and release it as above. There are no fixes for older release
lines: only the latest release line gets fixes (`SECURITY.md`).

### Pull a bad release

Do not delete a published release. Users and package managers link to it, and with immutable
releases on, its tag can never be used again. Instead:

1. Stop new downloads and updates of it. Mark it a pre-release, and mark the previous good
   release the latest. The updater URL then serves the previous version, so no other user moves
   to the bad one.

   ```bash
   gh release edit v3.1.0 --prerelease --latest=false
   gh release edit v3.0.2 --latest
   ```

2. Add one line at the top of its notes that says what is wrong and which version to use.
3. Release the fix as the next patch. Users who have the bad version get the fix as an update.

The updater never offers an older version, so step 1 does not move anyone back.

---

## By hand, when GitHub Actions is down

The same scripts run on your machines. A release made this way has no attestations, because
they need the Actions OIDC token, so prefer to wait for Actions when you can.

On each machine, check out the tag and build its legs into one folder name:

```bash
git fetch --tags && git switch --detach v3.1.0 && bun install --frozen-lockfile
bun run release:build -- --target mac-arm64 --out dist/release    # on a Mac
bun run release:build -- --target mac-x64 --out dist/release      # on a Mac (smoke test only on Intel)
bun run release:build -- --out dist/release                       # on Windows
bun run release:linux:docker && cp packaging/linux-build/out/* dist/release/   # Linux, in Docker
```

The signing keys come from `.env.prod`. A build by hand collects only the updater file's `.sig`,
and `release:assemble` refuses any other. The Docker build is not smoke-tested. Copy every file
into one `dist/release/` folder on one machine, then:

```bash
bun run release:verify -- tag v3.1.0                    # on main, files agree, newer than latest
bun run release:assemble -- v3.1.0 --dir dist/release   # needs cargo-cyclonedx on PATH
bun run release:draft -- create v3.1.0 --dir dist/release
bun run release:verify -- draft v3.1.0
bun run release:draft -- publish v3.1.0
bun run release:verify -- updater v3.1.0
```

`release:assemble` stops on a missing or misnamed file. `release:draft -- create` checks the folder
again before it uploads anything.

---

## One-time GitHub set-up

Only the repository owner can do these, in the settings of `Kontsedal/monghoul-public`. Together
with the workflow files they keep a pull request away from the release secrets:
[`docs/security-model.md`](docs/security-model.md#build-and-release-pipeline) states the boundary.
`bun run lint:workflows` checks what the workflow files can promise, and runs in CI. It cannot
read a repository setting, so each item below is the owner's to check.

| What | Who checks it |
|---|---|
| No `pull_request_target`, `workflow_run` or `issue_comment` trigger | `lint:workflows` |
| No secret, `environment:` or `id-token: write` in a workflow that runs on pull requests | `lint:workflows` |
| A `permissions:` block on every workflow and job, and no write permission on pull requests | `lint:workflows` |
| Every action pinned to a full commit SHA | `lint:workflows`, and the "Allowed actions" setting below |
| No cache, no stored checkout token and no other run's artifacts in a workflow with secrets | `lint:workflows` |
| No event text pasted into a `run:` script, no self-hosted runner | `lint:workflows` |
| Every job that reads a secret is bound to an environment | `lint:workflows` |
| Everything in the sections below | the owner |

### Rulesets

Settings → Rules → Rulesets → New ruleset.

- **Branch `main`**: require a pull request before merging, require the status check
  **`CI gate`**, block force pushes, and block deletion. Set 0 required approvals while there is
  one maintainer: GitHub does not let an author approve their own pull request. For the same
  reason, do not turn on "Require review from Code Owners" yet. `.github/CODEOWNERS` already asks
  the owner to review every pull request from someone else.
  Add `CI gate` after it has passed once: GitHub's list offers only checks that have run.
- **Tags `v*`, creation**: restrict creations, with the Repository admin role as the only bypass.
  With an empty bypass list nobody can create a release tag, the owner included. Add no app or
  other token: it could start a release.
- **Tags `v*`, updates and deletion**: a second ruleset that blocks both, with an empty bypass list.
  A release tag then never moves. A bypass covers a whole ruleset, so the two cannot share one.

### Environments

Settings → Environments. For each environment, under "Deployment branches and tags", choose
"Selected branches and tags" and add the tag rule `v*`. A job bound to the environment then gets
its secrets only on a release tag.

| Environment | Protection | Secrets |
|---|---|---|
| `updater-signing` | Deployment tags `v*` only. No required reviewer. | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Only `sign-updates` uses it, and that job installs nothing |
| `release-signing` | Deployment tags `v*` only. No required reviewer. | `APPLE_CERTIFICATE` (the `.p12`, base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY` (the key ID), `APPLE_API_KEY_CONTENT` (the `.p8` text), and the optional `MIXPANEL_TOKEN` for official builds |
| `publish` | Required reviewer: the repository owner. Leave "Prevent self-review" off, or the owner cannot approve. Deployment tags `v*` only. | none |
| `distribution` | Deployment tags `v*` only. | `WINGET_TOKEN`, a classic token with `public_repo` |

A required reviewer on `release-signing` would stop a tag that the owner did not push before the
signing keys are used. The tag rulesets already let only the owner push a `v*` tag, so the
reviewer would be the same person who just pushed it, and every build leg would wait for them.
Add one when a second person can push release tags.

Keep no release secret at the repository level. Delete any repository secret that no
environment above names. Keep the two `TAURI_SIGNING_*` secrets out of `release-signing`: the build
legs read that environment, and they must not see the updater key.

`MIXPANEL_TOKEN` is not secret from users: `build-server.ts` bakes it into every shipped sidecar,
where anyone can read it. It stays in `release-signing` so that pull request and local builds
send no telemetry, not to keep it hidden.

### Actions

Settings → Actions → General.

- **Actions permissions**: "Allow OWNER, and select non-OWNER, actions and reusable workflows".
  Tick "Allow actions created by GitHub", and list the two third-party actions the workflows use:
  `oven-sh/setup-bun@*` and `dtolnay/rust-toolchain@*`. Tick "Require actions to be pinned to a
  full-length commit SHA". Dependabot updates the pins once a month. A new third-party action
  needs a line here as well as in the workflow.
- **Approval for running fork pull request workflows from contributors**: "Require approval for
  all external contributors". The weaker "first-time contributors" setting runs every later pull
  request of someone whose first one was merged. A run has no secrets, but it still runs their
  code on GitHub's runners in the project's name, so read the workflow diff before you approve.
- **Workflow permissions**: "Read repository contents and packages permissions". Leave "Allow
  GitHub Actions to create and approve pull requests" off. Each job asks for more itself.
- The "Fork pull request workflows" settings, such as "Send write tokens" and "Send secrets",
  exist only for private repositories. On a public repository GitHub never sends secrets or a
  write token to a run from a fork.

### Security

Settings → Advanced Security.

- Secret scanning and push protection: on.
- Private vulnerability reporting: on. `SECURITY.md` sends reports there.
- Dependabot alerts and security updates: on.
- **Immutable releases**: on, after the `v3.0.0-rc.1` rehearsal has passed. Then a published
  release's tag and files can never change, and `gh release verify-asset` can check a download.
  Titles, notes and the latest mark stay editable, so the steps in "Pull a bad release" still work.

### Each pull request from outside the project

Read these files line by line before you approve a run or merge. The release build runs them with
the signing keys: anything under `.github/`, `scripts/`, `package.json`, `bun.lock`,
`bunfig.toml`, `patches/`, `src-tauri/build.rs`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`,
`src-tauri/tauri.conf.json` and `vite.config.ts`. A new dependency adds its build code too.

---

## How a user checks a download

Each release has `SHA256SUMS` and a signed build provenance attestation for every file.
These two are what a user checks.

```bash
gh attestation verify Monghoul_3.1.0_x64-setup.exe --repo Kontsedal/monghoul-public
sha256sum --check --ignore-missing SHA256SUMS        # macOS: shasum -a 256 --check --ignore-missing SHA256SUMS
gh release verify-asset v3.1.0 Monghoul_3.1.0_x64-setup.exe   # once immutable releases are on
```

On Windows without `gh`: `Get-FileHash .\Monghoul_3.1.0_x64-setup.exe -Algorithm SHA256`, and
compare the hash with its line in `SHA256SUMS`.

The four `.sig` files are for the in-app updater: one beside each macOS `.app.tar.gz`, the Windows
setup `.exe` and the AppImage. `tauri build` signs the `.deb`, `.rpm` and `.msi` too, but with the
leg's throwaway key, so `release-build.ts` leaves those `.sig` files out: no published key could
verify them. 2.3.0 and older releases carry them, signed by the updater key. Each release also has
`Monghoul_<version>_sbom-npm.cdx.json` and `Monghoul_<version>_sbom-cargo.cdx.json`, CycloneDX
lists of the npm packages and the Rust crates that ship.

---

## The updater key

Every installed app accepts an update only when it is signed by the private key whose public half
is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.

- **It can never change in practice.** An app trusts only the key it was built with. A new key
  needs one release, signed with the old key, that ships the new public key, and a user who skips
  that release can no longer update and must reinstall by hand.
- **If it is lost**, no update can reach an installed app again.
- **If it leaks**, someone can sign an update. They still need to serve it from the release URL.
- **Where it lives**: the `updater-signing` environment secret, `.env.prod` on the release
  machine, and your password manager. Keep one offline copy too, such as an encrypted USB drive
  in a safe place, with its password kept apart from it.

---

## Windows code signing

The Windows installers are not code-signed yet, so SmartScreen shows "More info, Run anyway" until
the download builds a reputation. Azure Trusted Signing is the planned fix.

The updater `.sig` is a signature over the exact bytes of the setup `.exe`. Code signing changes
those bytes. So code signing must happen before the updater signature: a `signCommand` in
`bundle.windows` does that, because the bundler signs the installer and then makes the `.sig`. A
signing step that runs after `tauri build` must sign the updater file again
(`bunx tauri signer sign`) and replace the `.sig`, or every Windows update fails its check. The
`SHA256SUMS` and the attestations come later, in `assemble` and `draft`, so they always describe
the final files.

---

## When the Apple membership ends

Today the macOS legs sign in `developer-id` mode: a Developer ID signature, notarization and a
stapled ticket. When the paid Apple Developer membership ends, the macOS builds switch to `adhoc`
mode: an ad-hoc signature, no notarization, and no Apple account. Apple silicon runs no unsigned
code, and an ad-hoc signature is enough for it to run. The Tauri updater signature does not
change, so every installed app keeps accepting updates.

| | `developer-id` | `adhoc` |
|---|---|---|
| Signature of the app and the sidecar | Developer ID, hardened runtime | ad-hoc (`-`), hardened runtime |
| Notarization and stapling | yes | no |
| Check after the build | `spctl --assess` | `codesign --verify --deep --strict`, and `Signature=adhoc` |
| `APPLE_*` secrets | required; a missing one stops the build | none is read |
| The `.dmg` | signed | not signed (the Tauri bundler skips a disk image for `-`) |
| Updater signature, file names, `latest.json` | the same | the same |

Apps signed with the Developer ID keep running after the membership ends, and users can still
download and install them. Only new versions need the membership.

### The switch, in order

1. Ship the last `developer-id` release while the certificate is valid.
2. Check the `adhoc` build on a Mac that has the last signed release installed, before any user
   gets it. See "What the first `adhoc` release must show" below.
3. In `.github/workflows/release.yml`, change the one line `MAC_SIGNING: developer-id` to
   `MAC_SIGNING: adhoc`, in a pull request. For a build by hand, pass
   `bun run release:build -- --mac-signing adhoc`.
4. Delete these secrets from the `release-signing` environment: `APPLE_CERTIFICATE`,
   `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_API_ISSUER`, `APPLE_API_KEY`
   and `APPLE_API_KEY_CONTENT`. Remove them from the "Environments" table on this page.
5. Stop the Mac App Store pack. Remove its row from "Open the next version, and do the stores".
6. Edit each file that says the macOS build is signed, notarized or in the Mac App Store:
   - `README.md`: the macOS row of the install table and the "macOS" note. The text to paste is
     below.
   - `SECURITY.md`: "Supported versions" (the Mac App Store) and "Check a download" (Developer ID
     and notarization).
   - `docs/security-model.md`: "Updates", the line about signed and notarized `.dmg` builds.
   - `packaging/README.md`, "Homebrew cask", and `packaging/homebrew/monghoul.rb`: the official
     cask is not possible any more (see below).
   - This page, "Checklist": the Mac App Store line.
   - `FEATURES.md`: the two lines about the Mac App Store build.
   - `legal/PRIVACY_POLICY.md`, section 1.6: remove it when the store listing is gone.
   - `.wiki/guides/releasing.md`, and the monghoul.com download page and docs.
7. Post the notice: a "Before you update" bullet in the release log of the first `adhoc` release,
   and a pinned Discussions post. Say what users see, as below.

### What users see

**An update from inside the app.** The updater checks only its own signature, then swaps the app
bundle in place. It sets no quarantine attribute, and the app does not ask macOS to quarantine the
files it writes. So Gatekeeper does not stop the updated app, and it starts as before.

**The keychain prompt.** The app keeps its secrets key in the login keychain, as the generic
password `monghoul` with the account `db-secret-key`. macOS lets the app that created the item read
it, and it knows that app by its designated requirement. A Developer ID requirement names the team,
so it matches every signed release. An ad-hoc requirement names the exact build. So:

- The first `adhoc` version asks once: "Monghoul wants to use your confidential information stored
  in "monghoul" in your keychain". The user enters the login password and clicks "Always Allow".
- Each later `adhoc` update can ask again, because it is a different build to macOS. Measure this
  on step 2 and say it in the notice.
- If the user clicks "Deny", or does not answer within 30 seconds, the app starts with no key.
  Saved passwords cannot be read, new ones are not saved, and nothing stored is changed. The
  settings drawer says "Saved credentials cannot be read on this device". The next start asks
  again, and "Always Allow" brings everything back. The app never makes a new key in this case.

**Other permissions.** macOS also tracks privacy permissions by the designated requirement. A
permission the user gave to the signed app, such as access to the Documents folder, can be asked
for again after an `adhoc` update.

**A new download.** The `.dmg` and the app in it carry the quarantine attribute, so macOS blocks
the first start of the app. The user opens it once, then goes to System Settings, Privacy &
Security, and clicks "Open Anyway" (it is there for about an hour). If macOS says the app "is
damaged and can't be opened", this removes the quarantine attribute:

```bash
xattr -dr com.apple.quarantine /Applications/Monghoul.app
```

### What stops for good

- Notarization, and the Apple secrets of the `release-signing` environment.
- The Mac App Store build: `scripts/release/mas-pack.ts`, `scripts/release/mas-icu.ts` and `release:mas`,
  `src-tauri/tauri.appstore.conf.json`, `src-tauri/entitlements/`, the `mas` cargo feature and its
  code, and the provisioning profile kept outside the repository. Installed store copies keep
  their own keychain entry, and no new store version ships.
- An official Homebrew cask. A cask in `homebrew/cask` must pass Homebrew's Gatekeeper checks
  ([Acceptable Casks](https://docs.brew.sh/Acceptable-Casks)). A cask in our own tap is still
  possible, and its users open the app as a new download.

### What the first `adhoc` release must show

On a clean Apple silicon Mac and on an Intel Mac, with the last signed release installed:

1. The `adhoc` legs pass in CI: the signature check and the sidecar smoke test, on both chips.
2. The in-app update installs the `adhoc` build, and it starts with no Gatekeeper dialog.
3. The keychain prompt appears once, and "Always Allow" keeps the saved passwords.
4. A second `adhoc` update: whether the keychain prompt comes back.
5. A browser download of the new `.dmg`: which Gatekeeper dialog appears, and that "Open Anyway"
   or the `xattr` command opens it.

### The README text after the switch

The macOS row of the install table:

```markdown
| macOS, Apple silicon or Intel | The `.dmg` for your chip from [Releases](https://github.com/Kontsedal/monghoul-public/releases/latest). Read the macOS note below first. |
```

The "macOS" note under the table:

```markdown
- **macOS.** The `.dmg` builds are not notarized by Apple, so macOS blocks the first start of a
  downloaded copy. Open the app once, then go to System Settings, Privacy & Security, and click
  "Open Anyway". If macOS says the app "is damaged and can't be opened", run
  `xattr -dr com.apple.quarantine /Applications/Monghoul.app`. You can also build the app
  yourself, as "Build from source" shows. An update from inside the app needs neither step. After
  an update, macOS can ask once for the "monghoul" keychain item: enter your login password and
  click "Always Allow", or the saved passwords stay locked until the next start.
```

---

## Known build problems

- **macOS: "can't find crate for `phf_macros`"**: the real error is a dyld refusal of a proc-macro
  dylib. `src-tauri/Cargo.toml` keeps build-time code unstripped for this reason.
- **macOS: the DMG step fails with "AppleEvent timed out (-1712)"**: an older Monghoul disk image
  is still mounted. Eject it (`hdiutil info`, then `hdiutil detach`).
- **Linux: "failed to run linuxdeploy"**: read the line above it. The `.desktop` file must say
  `Icon=monghoul`. The build sets `APPIMAGE_EXTRACT_AND_RUN=1` and `NO_STRIP=true`. To see the
  reason, run `bun x tauri bundle --bundles appimage --verbose` after the build. "Failed to run ldd"
  means that `patchelf` broke a program: the build sets `PATCHELF` to the system's, because the
  0.18.0 inside linuxdeploy breaks the trimmed sidecar.
- **The macOS smoke test exits with no code and no output**: it ran an unsigned copy of the
  sidecar. It must run the one inside `Monghoul.app`.
