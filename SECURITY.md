# Security policy

## Supported versions

Only the latest release line gets security fixes. When 3.1.0 is the newest release, a fix ships
as 3.1.1, and 3.0.x gets none. The in-app updater offers each new release, so keep it on.

Release candidates (`-rc.N`) are previews and get no fixes of their own. The builds in the Mac
App Store and the Microsoft Store follow the same version line as the GitHub releases.

## Report a vulnerability

Report it privately through GitHub:
[Security → Report a vulnerability](https://github.com/Kontsedal/monghoul-public/security/advisories/new).
If you cannot use GitHub, send an e-mail to **kontsedalbohdan@gmail.com** with "security" in the
subject.

Do not open a public issue, pull request or discussion for a vulnerability.

Include the Monghoul version, your operating system, the steps that show the problem, and what an
attacker can do with it. A proof of concept helps.

What to expect:

- A reply within 7 days that says whether the report is accepted.
- A fix in a patch release, as soon as it is ready and tested.
- Credit in the advisory and the release notes, if you want it.

Monghoul has one maintainer, so these times are a goal and not a promise.

## Scope

In scope:

- The desktop app: the Tauri shell, the local server that the app starts (the sidecar), and the
  user interface.
- How the app keeps saved passwords, keys and connection strings on your machine.
- The local HTTP endpoint of the sidecar and its token, and the MCP server for AI clients.
- The update path: the update manifest, its signatures and the installers on the Releases page.
- The release pipeline in this repository: the workflows and the release scripts.

Out of scope:

- A vulnerability in a database server, a driver or another dependency itself. Report it to that
  project. Tell us too when Monghoul uses the affected part, so we can update it.
- An attack that needs full control of your user account or machine already.
- A query that you run yourself and that changes or deletes your own data.
- Findings from automated scanners with no way to exploit them in Monghoul.

[`docs/security-model.md`](docs/security-model.md) says what the app protects and from whom, and
ends with its known limits. A limit on that list is known, such as the MongoDB script context,
which is not a security boundary. A way around a protection that the page says holds is in scope.

## Pull requests and CI

- A pull request runs `.github/workflows/ci.yml`, in the version the pull request contains. That
  run gets a read-only token and no secrets. A maintainer approves the CI run of a pull request
  from outside the project before it starts.
- No workflow that runs on a pull request reads a secret, asks for a write permission or uses a
  trigger that runs trusted code on pull request input. `bun run lint:workflows` checks each of
  these rules in CI.
- The release secrets live in protected GitHub environments that accept only `v*` tags. The
  release build runs merged code and its dependencies, so a change to `.github/`, `scripts/`,
  `package.json`, `bun.lock`, `src-tauri/build.rs` or `src-tauri/Cargo.*` gets a line-by-line
  review before it is merged.

[`docs/security-model.md`](docs/security-model.md#build-and-release-pipeline) states the boundary
and its limits.

## Check a download

From 3.0.0, each release has a `SHA256SUMS` file and a signed build provenance attestation for
every file. To check an installer:

```bash
gh attestation verify Monghoul_3.0.0_x64-setup.exe --repo Kontsedal/monghoul-public
sha256sum --check --ignore-missing SHA256SUMS
```

On macOS use `shasum -a 256 --check --ignore-missing SHA256SUMS`. On Windows,
`Get-FileHash <file> -Algorithm SHA256` prints the hash to compare with its line in `SHA256SUMS`.

The macOS `.dmg` builds are signed with a Developer ID and notarized by Apple. The Windows
installers are not code-signed yet.

The `.sig` files are for the in-app updater, not for you. A release has four: one beside each file
the updater downloads (the macOS `.app.tar.gz` archives, the Windows setup `.exe` and the
AppImage). Each is a minisign signature by the Monghoul updater key, and the app refuses an update
whose signature does not match. The `.deb`, `.rpm`, `.msi` and `.dmg` files have no `.sig`:
check them with `SHA256SUMS` and the attestation.

Each release also lists the npm packages and the Rust crates that ship in two CycloneDX SBOM
files: `Monghoul_<version>_sbom-npm.cdx.json` and `Monghoul_<version>_sbom-cargo.cdx.json`.
