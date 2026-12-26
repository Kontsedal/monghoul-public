---
title: Releasing Monghoul
type: guide
covers:
  - RELEASING.md @328b86a11996
  - WORKING_VERSION.txt @fbdbd31daaa3
  - scripts/release/bump-version.ts @5fb1dc2efc0c
  - scripts/checks/release-log-lint.ts @7d4321e67519
  - scripts/release/release-prepare.ts @e5f0120931d5
  - scripts/release/release-next.ts @67106c687deb
  - scripts/release/release-assemble.ts @9518c95392be
  - scripts/release/release-draft.ts @c35cddaff2c5
  - scripts/release/release-verify.ts @4df7d7c6b58b
  - scripts/lib/release/releaseDraft.ts @58481240f18b
  - src-tauri/tauri.conf.json @0347d34e3322
  - .github/workflows/release.yml @3dc8a0350693
  - scripts/release/release-build.ts @c841190fa7ca
  - scripts/lib/release/releaseBuild.ts @a926cfc593ac
  - src-tauri/tauri.local.conf.json @0c9276530c65
edges:
  - {type: uses, target: release-log-style.md}
  - {type: related, target: ../modules/tauri-shell.md}
last_verified: 2026-12-24
confidence: high
---
# Releasing Monghoul

[`RELEASING.md`](../../RELEASING.md) is the procedure of record: the release-day commands, the
jobs of `.github/workflows/release.yml`, what to do when a job fails, and the one-time GitHub
set-up. This page holds the engineering facts under that procedure, so a person who changes a
release script or a version file knows what depends on it.

The trap: the in-app updater reads the manifest of the release that GitHub marks latest. A final
release without a complete `latest.json`, or a pre-release marked latest, reaches every installed
app.

## Where the code is

| File | What it holds |
|---|---|
| `WORKING_VERSION.txt` | Line 1 is the version in development. The release scripts read it. |
| `scripts/release/bump-version.ts` | `bun run bump <version>`: writes the version into the four version files, and a final release into the AppStream files. |
| `scripts/checks/release-log-lint.ts` | `bun run lint:release-log`: the mechanical rules of a release log. |
| `scripts/release/release-prepare.ts` | `bun run release:prepare`: checks, bumps and commits on `release/<version>`. |
| `scripts/release/release-next.ts` | `bun run release:next`: opens the next version after a final release. |
| `scripts/release/release-build.ts` | Builds one leg, signs it, smoke-tests the packed sidecar, and collects the files. `scripts/lib/release/releaseBuild.ts` holds its rules. |
| `scripts/release/release-sign-updates.ts` | Signs the updater file of each leg with the real key, after it checked the file's SHA-256. |
| `scripts/release/release-assemble.ts` | Writes `latest.json`, `SHA256SUMS`, the two SBOMs and the Arch `PKGBUILD` (a final release only) into a release folder. `lib/release/archPackage.ts` fills in the `PKGBUILD`, and `verifyRelease` checks it against the deb. |
| `scripts/release/release-draft.ts` | Creates the draft release, and publishes it. |
| `scripts/release/release-verify.ts` | Checks a tag, a folder, a draft and the updater URL. Each updater signature must verify against the key in `tauri.conf.json` (`scripts/lib/release/minisign.ts`). |
| `scripts/lib/release/releaseDraft.ts` | The release repository, the updater URL, the asset names and the five updater platforms. |
| `.github/workflows/release.yml` | The tag-to-release workflow that runs these scripts. |

## The order of the commands

[`RELEASING.md`](../../RELEASING.md) explains each step. This is the order:

1. `bun run lint:release-log X.Y.Z --release`: the log is a finished note.
2. `bun run release:prepare X.Y.Z`, or `X.Y.Z-rc.N` for a release candidate. It bumps the version and
   commits on `release/X.Y.Z`.
3. Merge the pull request. Run `ci.yml` on the merged commit with the three `*_packaged` inputs, because
   `CI gate` does not wait for the macOS harness jobs. When every job of that run passed, tag the commit
   `vX.Y.Z` and push the tag. The tag starts `release.yml`, which builds each leg, signs the updates and
   makes a draft.
4. Check the draft and approve its publication.
5. `bun run release:next`, after a final release. The release submits
   the winget update; `release:winget` does it by hand.

With no GitHub Actions, the same scripts run by hand, from step 3 on:

```bash
bun run release:build -- --out dist/release              # one run a platform; Linux: release:linux:docker
bun run release:verify -- tag vX.Y.Z
bun run release:assemble -- vX.Y.Z --dir dist/release
bun run release:draft -- create vX.Y.Z --dir dist/release
bun run release:verify -- draft vX.Y.Z
bun run release:draft -- publish vX.Y.Z
bun run release:verify -- updater vX.Y.Z
```

## The version

- **Four files carry the version**: `package.json`, `src-tauri/tauri.conf.json`,
  `src-tauri/Cargo.toml` and the `monghoul` entry of `src-tauri/Cargo.lock`. `bun run bump`
  writes all four. Do not edit one by hand.
- **A final release also gets a `<release>` entry** at the top of both AppStream files,
  `src-tauri/com.monghoul.app.metainfo.xml` and its Flathub copy, dated the day of the bump
  (`scripts/lib/release/metainfoRelease.ts`). A release candidate gets none, and a second bump to the same
  version adds nothing. `release:prepare` commits both files with the version files. A software
  centre shows that date, so `RELEASING.md` says to run `release:prepare` for a final version on
  the day it is published.
- **`bump` refuses a version that is not line 1 of `WORKING_VERSION.txt`**, unless you pass
  `--force`. A mismatch means the notes of this cycle went into another version's log.
- **`package.json` holds the last released version for most of a cycle.** The app shows that
  number, so `RELEASING.md` says to bump before you capture a screenshot or a video.
- **A release candidate** such as `3.1.0-rc.1` publishes the log of `3.1.0`, as a pre-release.
  `isPrerelease` in `scripts/lib/release/releaseDraft.ts` decides it from the version.
- **One version order.** `compareParsed` in `src/shared/releaseVersions.ts` orders versions by
  semver precedence, so `3.0.0-rc.1` comes before `3.0.0`. Its callers are `releaseDraft.ts`,
  `release-log-lint.ts`, the release notes and the store backup's name. Each caller keeps its own answer for a
  value that is not a version. The release scripts throw or say "not before", and the store backup
  sorts it below every version.

## The release log

- The log of the version in development is `release-logs/<version>.md`. It is written as the work
  lands, one line for each change a user will notice. The rules are in
  [release-log-style](release-log-style.md).
- `bun run lint:release-log` checks every log. The version in development is exempt from the
  summary and highlights checks, and its bullet cap is 100, not 50, because both are release-day
  work.
- `bun run lint:release-log <version> --release` checks the version in development as a finished
  note. `release:prepare` runs it, and the `verify-tag` job checks the log again.
- The `checks` job of `.github/workflows/ci.yml` runs `bun run lint:release-log` on every pull request.
  A contributor runs it after touching a log.

## The updater manifest

- The app asks `plugins.updater.endpoints` in `src-tauri/tauri.conf.json` for an update. The one
  endpoint is `https://github.com/Kontsedal/monghoul-public/releases/latest/download/latest.json`.
- GitHub serves that URL from the release it marks latest. So every final release must carry a
  `latest.json` with all five platforms of `UPDATER_PLATFORMS`: `windows-x86_64`, `linux-x86_64`,
  `linux-x86_64-deb`, `darwin-aarch64` and `darwin-x86_64`. A platform that is
  missing gets no update. An app from the deb asks for its own entry first. The rpm has no entry, because
  rpm 6 on Fedora refuses an unsigned package: its app reads the version from `linux-x86_64` and
  opens the download page.
- `orderProblems` in `scripts/lib/release/releaseDraft.ts` decides whether a tag may go out: newer than
  every published final release and the latest mark, a release candidate included. `verify-tag`
  and `publish` both run it. A GitHub read that fails, other than a 404, refuses: `lookupOf`
  tells "none" from "could not read".
- `release-draft.ts` creates each draft with `--latest=false`. Publishing marks a final release
  latest and keeps a pre-release off it. `release:verify -- updater` then checks that the URL
  serves the final release, or does not serve the pre-release.
- `release-assemble.ts` writes the manifest from the build folder only. Nothing is copied from an
  earlier release, so a stale entry cannot carry over.
- No build leg sees the updater key. `release-build.ts --sign-updates-later` signs the build with
  a throwaway key, drops the `.sig` of each updater file of the leg and records the file's SHA-256.
  The MSI and the rpm get a throwaway `.sig` too, and `expectedAssets` never collects it, so a
  release holds a `.sig` for the five updater files only. `verifyRelease` refuses any other `.sig`.
  `release-sign-updates.ts` checks each file against that list, then signs it with
  `lib/release/updaterSign.ts`. Node's scrypt decrypts the minisign key. The key pair checks the password,
  because Node has no BLAKE2b-256 for the key's own checksum.
- `release-draft.ts` and `release-verify.ts` run in release jobs that hold a write or OIDC token
  and have no `node_modules`. They may import only Bun, Node built-ins and repository files.
  `bun run lint:workflows` follows their imports and fails on a package import.
- To pull a bad release, mark it a pre-release and mark the previous good one latest. Do not
  delete it. `RELEASING.md` has the commands.

## The updater key

- `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` is the public half of the key that signs
  every update. An installed app accepts only an update signed by the key it was built with.
- Treat it as frozen. A new key needs one release, signed with the old key, that ships the new
  public key, and a user who skips that release can only reinstall by hand.
- On Windows the updater signature covers the exact bytes of the setup `.exe`. Code signing added
  later must happen before that signature, or every Windows update fails its check.
  `RELEASING.md`, "Windows code signing", has the detail.

## macOS signing

- **The mode is one line**: `MAC_SIGNING` in the `env` of `.github/workflows/release.yml`, passed to
  `release:build` as `--mac-signing`. `developer-id` is the default and what releases use;
  `adhoc` is for after the Apple membership ends. `RELEASING.md`, "When the Apple membership ends",
  is the procedure.
- **`developer-id` never falls back.** A missing Apple secret, or the identity `-`, stops the build
  (`missingSigningEnv`). Without the secrets, `tauri build` would make an unsigned app and say nothing.
- **`adhoc` removes every `APPLE_*` variable from the build's environment** (`buildEnv`). The Tauri
  bundler imports `APPLE_CERTIFICATE` and notarizes whenever it finds the values, and an empty value
  still counts as set. The identity `-` comes in through `--config`.
- **An ad-hoc signature names one exact build.** The keychain item of the secrets key and the
  privacy permissions follow the designated requirement. So after an `adhoc` update, macOS can ask
  for them again. See [secrets-key-in-os-keychain](../decisions/secrets-key-in-os-keychain.md).
- **`bun run build:app`** builds an app for your own machine with `src-tauri/tauri.local.conf.json`:
  no updater files, because they need the release key, and an ad-hoc signature on macOS.

## Related

- [release-log-style](release-log-style.md): how a release log is written.
- [tauri-shell](../modules/tauri-shell.md): the host that runs the updater.
- [CI differs from the local check run](../pitfalls/ci-differs-from-the-local-check-run.md): why a
  check that passed here can fail on the release.
- `packaging/README.md`: the package-manager channels.
