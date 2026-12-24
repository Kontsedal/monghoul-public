# Contributing to Monghoul

Thank you for your interest. This page is the short contract for a person: how to build, what to
check, and what a pull request needs. [`AGENTS.md`](AGENTS.md) holds every rule, the full table of
checks, and the guide for coding agents. You do not need to read it for a small change.

## Before you start

- **A bug fix or a small change**: open a pull request. Link the issue if there is one.
- **A larger change**, such as a new feature, a new engine, or a change to how something works:
  open an [issue](https://github.com/Kontsedal/monghoul-public/issues/new/choose) or a
  [discussion](https://github.com/Kontsedal/monghoul-public/discussions) first. Agree on the
  approach before you write the code, so that the work is not lost.
- **A vulnerability**: do not open an issue. Follow [`SECURITY.md`](SECURITY.md).

## Build

You need Bun 1.5.0, Rust through rustup, Node.js LTS and the Tauri prerequisites for your system.
[`docs/building-from-source.md`](docs/building-from-source.md) lists them for each platform.

```bash
git clone https://github.com/Kontsedal/monghoul-public.git
cd monghoul-public
bun install --frozen-lockfile
bun run dev
```

No `.env` file is needed, and a build from source sends no telemetry.
[`docs/first-run.md`](docs/first-run.md) checks a set-up with no Docker, and says how long each
step took.

## Check a small change

Run these two before you open a pull request, and see each one exit 0:

```bash
bun run verify                   # the type check, then Biome: lint, format and import order
bun run test:client -- <name>    # or: bun run test:unit, for a change under src/sidecar/
```

`<name>` is part of a test file's name, such as `preferenceCopy`. CI runs every other check on the
pull request, and its one required check is `CI gate`. To run more yourself,
["Check a change" in `AGENTS.md`](AGENTS.md#check-a-change) is the one table of which checks each
kind of change needs. The suites that need database servers start them in Docker:
[`docs/testing-with-fixtures.md`](docs/testing-with-fixtures.md) has the commands.

## A small change, start to finish

One real case: a new label for the "Show contextual tips" setting.

1. **Find the code.** Each setting's wording lives once, in
   `src/renderer/workspace/settings/preferenceCopy.ts`. The settings drawer and the first-run
   screen both read it, so the change is one line.
2. **Change the test with it.** `src/renderer/workspace/settings/__tests__/preferenceCopy.client.test.ts` pins
   each label on purpose. This command runs it and the tests of the two views, 9 files, in 8
   seconds on the machine in [`docs/first-run.md`](docs/first-run.md):

   ```bash
   bun run test:client -- preferenceCopy appMenuDrawer noConnections
   ```

3. **Run** `bun run verify`.
4. **Update [`FEATURES.md`](FEATURES.md)** where it names the setting, in sections 19.4 and 19.5.
5. **Commit** with a [Conventional Commit](https://www.conventionalcommits.org/):
   `git commit -m "fix(settings): name the tips setting by what it shows"`.

## What a pull request needs

- **CI passes.** `CI gate` is green.
- **A change in behaviour has a test** that fails without the change.
- **The description says how you verified the change**: the commands you ran, and what you
  checked in the app. The [pull request template](.github/pull_request_template.md) asks for it.
- **A change to what the app does updates [`FEATURES.md`](FEATURES.md)**, or the engine's file in
  [`docs/features/`](docs/features/), in the section it belongs to.
- **The commits follow Conventional Commits**, such as `fix(query): keep the cursor after a reload`.
- **The code follows the project's conventions**, such as the split between controller and view in
  the renderer. A reviewer asks for what is missing, and
  [`AGENTS.md`](AGENTS.md#conventions-that-review-enforces) lists them.

A change under `.github/`, `scripts/`, `src-tauri/build.rs`, `src-tauri/Cargo.*`, `package.json`
or `bun.lock` gets a line-by-line review, because the release build runs that code with the
signing keys. Such a change is easier to accept in a pull request of its own. CI on your pull
request starts after a maintainer approves the run, with a read-only token and no secrets.

## Optional for a first contribution

A maintainer does these before the merge when you do not:

- **The wiki.** A page in [`.wiki/`](.wiki/) that describes a file you changed may need an update.
  `bun run wiki:for -- <path>` lists those pages, and [`AGENTS.md`](AGENTS.md#the-wiki) has the
  steps.
- **The release log.** A change a user will notice gets one line in `release-logs/<version>.md`.
  [`AGENTS.md`](AGENTS.md#conventions-that-review-enforces) says when, and how.

## Using an AI assistant

AI help is welcome. The project itself is built with coding agents, and
[`docs/working-with-ai.md`](docs/working-with-ai.md) describes how.

- **You are responsible for every line you submit.** Read it and understand it first. A reviewer
  asks you about the code, not about the tool.
- **Say how the change was verified, not which tool wrote it.**
- **Add no AI attribution**: no `Co-Authored-By` trailer for a tool, and no "generated with"
  footer. The commit is yours.
- **Point your agent at [`AGENTS.md`](AGENTS.md).** Claude Code reads it through `CLAUDE.md`, and
  other agents read it directly. It holds the rules for an agent's conduct too.

## Where to ask

- A question about a change: the issue or the pull request, or
  [Discussions](https://github.com/Kontsedal/monghoul-public/discussions).
- A problem with conduct: kontsedalbohdan@gmail.com. Everyone who takes part follows the
  [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence of contributions

Monghoul is licensed under the [Apache License 2.0](LICENSE), and section 5 of that licence
licenses a contribution you submit under the same terms, with no additional terms. You must have
the right to submit the change: you wrote it, or its licence lets you contribute it here.
