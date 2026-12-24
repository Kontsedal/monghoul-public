---
title: What CI runs, and what each gate checks
type: guide
covers:
  - .github/workflows/ci.yml @fd19ec07cddd
  - scripts/fixtures/check-test-services.ts @6203649cae4d
edges:
  - {type: part-of, target: testing.md}
  - {type: related, target: ../decisions/gates-cover-the-whole-repo.md}
last_verified: 2026-12-24
confidence: high
---

# What CI runs, and what each gate checks

The lint gates, the jobs of `ci.yml`, and why the jobs run where they do. The map of the testing pages
is [testing](testing.md).

## The gates, and what each one actually checks

`bun run lint` is `biome lint`, `bun run format` is `biome format`, and **neither runs the
assist/organize-imports subsystem**. Only `bun run check` (`biome check`) sees all three. All
four scripts and all three CI steps take `.`, the whole repository, because `biome.json` sets
`vcs.useIgnoreFile: true`. Do not narrow them to a directory list, because every root config file
then sits outside all three and drifts unseen. See
[decisions/gates-cover-the-whole-repo](../decisions/gates-cover-the-whole-repo.md).

A clean gate is **zero warnings**, not exit 0. A Biome warning is a finding.

## The CI jobs

`.github/workflows/ci.yml`, on **PRs into `main`**, on every push to `main`, and on demand. The
push run checks `main` after a merge, because two PRs can each pass and still break when both are
in. `CI gate` is the one required check for `main`: it fails when a required job did not pass
or an optional job failed. Still **rebase a PR on `main` before merging it**, so the break shows on the PR and not
on `main`. Bun is pinned (`BUN_VERSION`, 1.5.0), and `release.yml`, `audit.yml` and `coverage.yml` pin
the same value. Keep them in step: an unpinned `latest` lets a Bun that no test has run under
build the shipped artifact.

| Job | Runs | Docker |
|---|---|---|
| `checks` | typecheck (4 projects) · `biome lint --error-on-warnings .` · `biome format .` · `biome check .` · Storybook build · `bun run cycles` · the renderer boot budget · `bun run wiki:lint` · `bun run deadcode:prod` · `bun run lint:filesize` · `bun run lint:functionsize` · `bun run lint:residue` · `bun run lint:release-log` · `bun run lint:workflows` · `bun run lint:tokens` · `bun run audit:prod` · `bun run lint:deps-age` | no |
| `rust` | `cargo fmt --check`, `cargo test --lib`, `cargo clippy` and `bun run notices -- --check` on `windows-latest` | no |
| `rust-changes` | decides whether the Rust host changed (pull requests only) | no |
| `rust-linux` | `cargo clippy` on `ubuntu-22.04`, when `rust-changes` finds a change under `src-tauri/` or in `ci.yml` | no |
| `server-unit` | `bun run test:unit` | no |
| `client` | `bun run test:client:coverage`: the suite and its coverage floors in one run. Then the two SQL completion timing tests, which skip under coverage | no |
| `server-integration` | `bun run test:integration` | plain, SCRAM, X.509, replica, the SSH pair, the SOCKS proxy |
| `server-integration-enterprise` | the Kerberos, LDAP and OIDC suites only | KDC + Kerberos, OpenLDAP + LDAP, the two OIDC services |
| `client-integration` | `bun run test:client:integration` from source, the packaged smoke, then the suite again against the compiled Linux sidecar | `mongodb-plain` + `mongodb-scram`, the PostgreSQL fixture and the ClickHouse fixture |
| `postgres` | the PostgreSQL fixture, `bun run test:postgres`, then the Linux PostgreSQL harness | PostgreSQL 15 and 18, PgBouncer |
| `postgres-changes` | decides whether the driver changed (pull requests only) | no |
| `postgres-packaged`, `postgres-packaged-macos` | the PostgreSQL harness on Windows x64, and on macOS arm64 and x64 | no |
| `clickhouse`, `clickhouse-changes`, `clickhouse-packaged`, `clickhouse-packaged-macos` | the same jobs for the ClickHouse fixture (`bun run test:clickhouse`, the ClickHouse harness) | ClickHouse |
| `redis`, `redis-changes`, `redis-packaged`, `redis-packaged-macos` | the same jobs for the Redis fixture (`bun run test:redis`, the Redis harness) | Redis |
| `browser-journey` | `bun run csp:check -- --channel chrome`: the built renderer under the app's policy, in the runner's Chrome. Listed as `INFORMATIONAL` in `CI gate`: a failure warns, and uploads screenshots | no |
| `visual` | `bun run visual:check` on `windows-2025`, after a merge or on a dispatch with `visual_check`. Listed as `INFORMATIONAL` in `CI gate`; it uploads the captures and diffs | no |
| `ci-gate` | `CI gate`, the one required check. A required job must pass; an optional job (`rust-linux`, the `*-changes` and the `*-packaged` jobs) may be skipped; `browser-journey` and `visual` only warn; it does not wait for the `*-packaged-macos` jobs | no |

The `postgres` job builds the Linux harness with `build-server.ts --postgresql-harness`, moves it
out of the checkout, deletes `node_modules`, and runs it through `run-harness.sh` against 18, 15 with verified
TLS, and PgBouncer. `test:postgres` sets `MONGHOUL_PG_REQUIRED=1`, so a fixture that does not start
fails the job.

The `postgres-packaged` jobs cost macOS minutes. They run on a dispatch with the input
`postgres_packaged`, or on a pull request that changes the driver, its packaging, the fixture or the
workflows. `postgres-changes` makes that decision. The runners are `windows-latest`, with the image's
PostgreSQL 17, `macos-latest` for arm64 and `macos-15-intel` for x64. On macOS
`scripts/fixtures/postgresql-native-server.sh` serves the seed: Homebrew's PostgreSQL 18 on arm64, and
a build of the pinned source on Intel, because Homebrew has no built packages for an Intel Mac. The
Redis script does the same. Each job builds its harness natively, deletes `node_modules`, and runs the harness
from outside the checkout with `HARNESS_POSTGRESQL_USER` and `HARNESS_POSTGRESQL_PASSWORD`.

GitHub often has no free macOS runner. A job then waits up to half an hour and ends as cancelled, and
`timeout-minutes` counts only from the start of a job. So `CI gate` does not wait for the macOS harness
jobs. They show on the pull request, and `RELEASING.md` asks for a run in which every job passed on the
commit before its tag.

What the names of these steps do not say:

- **CI lints in check mode, not `bun run lint`.** That script is `biome lint --write`: it fixes in
  place and would report a clean tree it had rewritten.
- **The boot budget is a byte count, not a test.** `scripts/checks/boot-budget.ts` asserts a ceiling on
  the JavaScript the webview must parse before it can draw. Monaco or ECharts can slip into the entry
  chunk's static closure and add megabytes, and typecheck, lint and tests do not see it. See [pitfalls/vite-monaco-optimize-chunk](../pitfalls/vite-monaco-optimize-chunk.md).
- **`audit:prod` is a gate, and `audit.yml` runs it weekly.** It audits the production graph: the
  one that ships, and the one that will not go permanently red on a dev tool. The reachability
  method is on [decisions/dependency-overrides](../decisions/dependency-overrides.md), and it
  matters more than the advisory count.
- **`wiki:lint` and `deadcode:prod` are gates.** A check that runs only by hand degrades: stale
  references pile up, and a red result starts to read as a standing condition.
- **Container liveness is verified before a green run is trusted.** Every integration suite gates
  itself on `describe.skipIf(!(await isServiceUp(port)))`. That is right for a developer running two
  containers. It is a trap in CI, where a half-started compose would produce a green run in which
  most of the suite never executed. `scripts/fixtures/check-test-services.ts` fails loudly instead:

  ```bash
  bun run scripts/fixtures/check-test-services.ts                       # all of them
  bun run scripts/fixtures/check-test-services.ts MONGODB_PLAIN MONGODB_SCRAM
  ```

**The Docker matrix is split in two jobs.** One compose of all the services on a 4-core runner fails
in varying ways, and in one job the flaky enterprise-auth images mask everything else. Both jobs
block. The enterprise services (Kerberos, LDAP and OIDC) are separate because those images are far
heavier than the core ones.

**The Rust tests run on `windows-latest`, and the runner is the whole decision.** `cargo test
--lib` links the `tauri` crate, which on Linux needs `libwebkit2gtk-4.1-dev` and friends. And
installing apt packages on these runners costs more than 16 minutes a job. That leaves the two runners needing no apt, and
`windows-latest` bills at 2× a minute against `macos-latest` at 10×. WebView2 is on the Windows
image, so the job installs nothing; its only real cost is a cold `tauri` build, and the cargo
cache is keyed on `Cargo.lock`.

**Clippy also runs on Linux, but only when the host changes.** Windows compiles items that
Linux and macOS do not, so a function only Windows code calls is dead code there, and `-D warnings`
fails. The Windows job cannot see it. The
`rust-linux` job pays the apt step, so `rust-changes` runs it only for a change under `src-tauri/`
or in `ci.yml`. No clippy job runs on macOS: a macOS minute bills at 10x, and no code is gated on macOS
alone, only on macOS with the `mas` feature. So Linux compiles the same items as a default macOS
build.

**Run them yourself anyway if you touch `src-tauri/`.** CI checks a PR into `main` and a push to
`main`, not a branch with no PR, so the job is not a substitute for a 6-second command.
