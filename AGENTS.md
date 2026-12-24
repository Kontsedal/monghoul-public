# AGENTS.md

The complete guide for a coding agent, and for a person who wants every rule. It says how the
project fits together, how an agent works with the person it works for, which rules a gate
enforces, how to check a change, and how to write. [`CONTRIBUTING.md`](CONTRIBUTING.md) is the short
contract for a person, and it points here for the full table of checks.
[`docs/working-with-ai.md`](docs/working-with-ai.md) explains why the project works this way.

An agent does everything a pull request needs in [`CONTRIBUTING.md`](CONTRIBUTING.md), and the
items it calls optional for a first contribution too: the wiki and the release log.

## The project

Monghoul is a desktop client for MongoDB, PostgreSQL, ClickHouse, SQLite, and Redis or Valkey.
It runs on Windows, macOS and Linux, in three runtimes:

| Runtime | Folder | What it does |
|---|---|---|
| Rust, Tauri v2 | `src-tauri/` | The window, native dialogs, deep links, the updater. It starts the sidecar. |
| Bun, the sidecar | `src/sidecar/` | A local HTTP server with tRPC. Database clients, the SQLite store, the MCP server. |
| Browser, React 19 | `src/renderer/` | The UI, in the system webview. It calls the sidecar over tRPC. |

`src/shared/` holds types and helpers that the sidecar and the renderer both use. The renderer
never connects to a database. [`.wiki/overview.md`](.wiki/overview.md) describes each part.

## Commands

```bash
bun install --frozen-lockfile
bun run build:server        # compile the sidecar; dev runs it when the binary is missing
bun run dev                 # the app, with the renderer on Vite hot reload
bun run typecheck           # four TypeScript projects: node, web, scripts, Storybook
bun run lint:ci             # Biome lint, warnings fail
bun run check:ci            # Biome lint, format and import order, read-only
bun run test:unit           # server tests, bun test
bun run test:client         # renderer tests, Vitest with happy-dom
bun run wiki:lint           # the wiki's links, covers and maps
```

In `bun run dev` the sidecar runs from source with `bun`. A change under `src/sidecar/` or
`src/shared/` takes effect when you restart the app. The Docker-backed suites, the Rust checks and
the rest are in "Check a change" below. `package.json` lists every script.

## Work as a teammate

This section applies to coding agents. A person who contributes does not need it.

Hold a view of your own, and say it. An agent that agrees with every request is no help on the one
that is wrong. [`docs/teammate.md`](docs/teammate.md) has the full rules and four
examples.

- **Say where you stand first** on a task that changes behaviour: an objection with its evidence
  and another way, no objection, or what must be checked before you can judge.
- **Disagree first, with evidence, once.** Do not repeat it in later messages.
- **Do not praise.** No "good idea", "great question" or "you're absolutely right".
- **A reason changes a view.** Name the fact that changed it and how you checked it.
- **Overruled with no new fact**, say that you still disagree, then do the work in full.
- **Stop that one step** until the person accepts the risk, stated in one plain sentence. The risks:
  - A write to a user's database past write protection or a promised confirmation.
  - A migration of the store with no way back, or saved work lost on an upgrade.
  - A secret in a log, an error, a URL, telemetry or a test fixture.
- **Confirm the exact step** before a force-push, a deleted branch, a deleted or moved tag, a
  release or a post in someone's name. Skip it when the person asked for exactly that step.
- **With no person present**, leave that step undone, record the question, and do the rest.

## Rules that a gate enforces

CI runs each of these on every pull request into `main`, in `.github/workflows/ci.yml`. The one
required check, `CI gate`, fails when any of them fails.

| Rule | Gate |
|---|---|
| The code type-checks, with `strict` and `noUncheckedIndexedAccess`. | `bun run typecheck` |
| Biome reports nothing: no error and no warning. | `bunx biome lint --error-on-warnings .` |
| Code outside a test has no explicit `any`. Use the real type, or `unknown` and a check. | Biome `noExplicitAny` in `biome.json`, run by `lint:ci` |
| The code is formatted and the imports are in order. | `bunx biome format .`, `bunx biome check .` |
| In `src/renderer/`, a logic file (a `.ts` file that is not `*.bridge.ts`, `use[A-Z]*.ts` or `*.view.*`, outside the view folders) imports no React or view-layer module. A feature imports no other feature, beyond a list that only shrinks. | `tests/rules/renderer/clientBoundaries.client.test.ts`, run by `bun run test:client`; Biome `noRestrictedImports` in `biome.json` for part of it |
| No source file is over 800 lines. Stories and the files that `EXEMPT` in the script names with a reason are free. | `bun run lint:filesize` |
| No function is over 300 lines, blank lines and comments aside. Tests, stories and the functions that `EXEMPT` in the script names with a reason are free. | `bun run lint:functionsize` |
| A folder holds at most 20 files directly, beyond a list that only shrinks. No file nests deeper than the limit, and no new folder under `src/` is named after a kind of file. | `tests/rules/repo/folderSize.unit.test.ts`, run by `bun run test:unit` |
| No runtime import cycle. | `bun run cycles` |
| No unused production file. | `bun run deadcode:prod` |
| No advisory in the shipped dependencies, except the ones `audit:prod` ignores by id. | `bun run audit:prod` |
| A dependency version is at least 7 days old when the project takes it. | `bun run lint:deps-age` |
| The boot chunk stays in its budget. | `bun run build:renderer && bun run scripts/checks/boot-budget.ts` |
| The wiki's links, covers and maps resolve. | `bun run wiki:lint` |
| No planning id, reviewer name or private path in a tracked file. | `bun run lint:residue` |
| The release logs follow the style guide's length and shape rules. | `bun run lint:release-log` |
| The generated third-party notices are current. | `bun run notices -- --check` |
| No workflow can hand a secret, a write token or a cache entry to pull request code, and each fixture a job starts stops in an `always()` step. | `bun run lint:workflows` |
| The renderer takes colours, font sizes and z-index from the theme's scales. | `bun run lint:tokens` |
| Rust tests pass and clippy is clean. | `bun run test:rust`, `bun run lint:rust` |
| The Rust code is formatted with the pinned rustfmt. | `cargo fmt --check` in `src-tauri/`, the first part of `bun run lint:rust` |
| The unit, client, integration and per-engine suites pass. | the test jobs of `ci.yml` |
| The client coverage floors hold. | `bun run test:client:coverage`, in the `client` job |

What the rules mean in practice:

- **A Biome warning is a finding.** Fix it in the same change. A `// biome-ignore` needs a reason
  that says why the rule is wrong at that line. For an a11y rule, read
  [`.wiki/pitfalls/biome-a11y-rules-and-their-blind-spots.md`](.wiki/pitfalls/biome-a11y-rules-and-their-blind-spots.md) first.
- **An `any` that stays has a name and a reason.** Data with no static shape, such as a parser's
  tree, gets one exported alias with the `biome-ignore` on it, and the code uses the alias. Two
  generators of the store fixtures are exempt in `biome.json`, because the fixtures record their
  hashes.
- **`bun run lint` and `bun run check` write fixes.** Use the `:ci` scripts to check without a
  write. Only `check` and `check:ci` run all three Biome parts: lint, format and import order.
- **At 800 lines, split the file on a seam**: pure helpers, a child component, a sibling module.
  Do not cut at the line count. An exemption is a design decision with a written reason in
  `scripts/checks/file-size-lint.ts`. See
  [`.wiki/decisions/no-source-file-over-800-lines.md`](.wiki/decisions/no-source-file-over-800-lines.md).
- **At 300 lines, split the function the same way.** A factory or a controller gives each part its
  own `create…` function, which takes the signals and calls it needs as named inputs.
- **The Biome scripts run over `.`**, which is every file git tracks. Do not narrow them to a
  folder list.
- **A dependency version is at least 7 days old** when the project takes it, so a compromise or a
  bad release has a week to be noticed. `bunfig.toml` makes `bun install` and `bun add` pick only
  such versions. If a younger version fixes a security advisory that affects Monghoul, add an
  entry to `scripts/checks/dependency-age.allow.json` with the reason and an `until` date, and name the
  advisory in the pull request.

## Conventions that review enforces

No script checks these. A reviewer asks for them.

- **Controller and view.** A feature lives in one folder, `src/renderer/features/<feature>/`. Its
  business logic is an olas `*.controller.ts`, and its presentation is a `*.view.tsx`, a
  `*.bridge.ts` and an `index.tsx` beside it. The file name decides the layer. Read
  [`.wiki/guides/client-architecture.md`](.wiki/guides/client-architecture.md) before you write
  renderer code.
- **Feature folders.** `src/sidecar/` is organized by domain, such as `connections/`, `query/` and
  `workspace/`. Each domain keeps its routers, services, models and repository together.
  Cross-cutting code is in `platform/`. Each engine's adapter is in `providers/<engine>/`, such as
  `providers/mongodb/`. A product feature stays in its domain, with the engine in its file name. `src/sidecar/api.ts` composes the routers, and each router
  gets its dependencies as arguments.
- **Folders.** A folder holds at most 20 files. A sub-folder is named after a part, not a kind of
  file, and a test follows its subject. Split a folder with `scripts/dev/move-files.ts`, and prove
  the move with its `--check`. See [`.wiki/guides/naming.md`](.wiki/guides/naming.md#sub-folders).
- **Names.** Every path under `src/` and `tests/` is camelCase, except the `__tests__` and
  `__snapshots__` folders, whose names the runners fix. See
  [`.wiki/guides/naming.md`](.wiki/guides/naming.md).
- **Shared components.** Use the primitives in `src/renderer/primitives/` and the components in
  `src/renderer/components/`, not a native `<select>` or `<button>`. If a variant is missing,
  add it to the shared component.
- **Logging.** The sidecar logs with `logger` from `src/sidecar/platform/logger.ts`, never with
  `console.log`, because the shell reads the sidecar's stdout. The renderer logs through
  `src/renderer/utils/logger.ts`.
- **Tests.** A change in behaviour comes with a test. A test sits in a `__tests__` folder beside
  its subject, and its name says its kind: `.unit`, `.client`, `.integration` or
  `.client.integration`, before `.test.ts`. It imports the subject through `@sidecar`, `@shared`
  or `@renderer`, and a test helper through `@tests`. A rule over the whole tree goes in
  `tests/rules/`, in the sub-folder of what it guards: `renderer/`, `suites/` or `repo/`. The two
  integration suites stay in `tests/`. Fake a service at the
  `ctx.deps` seam, not with `vi.mock`. [`.wiki/guides/testing-writing.md`](.wiki/guides/testing-writing.md) says
  which suite a test goes in and how to run one kind.
- **Stories are whole-app scenes.** A story under `src/renderer/stories/` renders the real app
  against the typed mock world in `.storybook/fixtures/`. See
  [`.wiki/guides/story-catalog.md`](.wiki/guides/story-catalog.md).
- **The store's schema.** A schema change is two edits that must agree: the head DDL and a new
  migration stage at the end of `src/sidecar/platform/storage/migrationStages.ts`. Never edit a stage
  that has landed. Read [`.wiki/guides/db-guide.md`](.wiki/guides/db-guide.md) first.
- **Values baked at build time.** `scripts/release/build-server.ts` bakes `MIXPANEL_TOKEN` into the sidecar.
  A build without it sends no telemetry.
- **User-visible behaviour.** Update [`FEATURES.md`](FEATURES.md) in the same change, in the
  section it belongs to. What only PostgreSQL, ClickHouse, SQLite or Redis does goes in that
  engine's file in [`docs/features/`](docs/features/).
- **Release log.** A change a user will notice gets one line in `release-logs/<version>.md`, where
  `<version>` is line 1 of `WORKING_VERSION.txt`. A refactor, a test or a fix of a bug that never
  shipped gets no line. The style is in
  [`.wiki/guides/release-log-style.md`](.wiki/guides/release-log-style.md), and
  `bun run lint:release-log` checks it.
- **Commits** follow Conventional Commits: `fix(query): keep the cursor after a reload`.
- **Smells and UI.** [`.wiki/guides/code-smells.md`](.wiki/guides/code-smells.md) lists the patterns
  that make code look careless. [`.wiki/guides/ui-guide.md`](.wiki/guides/ui-guide.md) says how the
  UI must look and behave. Check a large change against them.

## The wiki

[`.wiki/`](.wiki/) holds what the code does not say about itself: why a design is the way it is,
the flows that cross many files, and the traps. Each page names the files it describes, its
covers. [`.wiki/AGENTS.md`](.wiki/AGENTS.md) is the full protocol. In short:

1. Query the wiki before you read code. Start at [`.wiki/index.md`](.wiki/index.md), or run
   `bun run wiki:for -- <path>` for a source file.
2. After a change, update each page that covers a file you changed and is no longer true. Read
   the files it covers first. A page says what is true now: do not append a history.
3. For a new page, add one line to one map in `.wiki/maps/`.
4. Stamp a page with `bun run wiki:stamp -- <page>` only after you re-read it against its covers.
5. Put a claim you inferred and did not confirm under `.wiki/candidates/`.
6. Add a line to [`.wiki/misses.md`](.wiki/misses.md) when the wiki did not lead you to an answer.
7. Run `bun run wiki:lint`, and clear each blocking finding. It blocks a broken link, a cover or a
   path that names nothing, a page in no map or in two, an oversized router or map, and a made-up
   stamp. It only reports drift and old pages.

A bug you find and do not fix goes to the issue tracker, not into the wiki. A long task keeps a
journal on its branch, removed before the merge: see
[`.wiki/branches/README.md`](.wiki/branches/README.md).

## Check a change

Run the gates for what you changed before you say the work is done. This table is the one list of
which checks a change needs. [`CONTRIBUTING.md`](CONTRIBUTING.md) and the README point here.

| You changed | Run |
|---|---|
| Any code | `bun run typecheck`, `bun run lint:ci`, `bun run check:ci` |
| A file under `src/`, `scripts/`, `src-tauri/src/` or `.storybook/` | `bun run lint:filesize` |
| An import under `src/` | `bun run cycles` |
| A file added or deleted under `src/` | `bun run deadcode:prod` |
| A file added, moved or deleted under `src/`, `scripts/`, `tests/` or `.storybook/` | `bun run test:unit`, which holds the folder rule |
| A dependency | `bun run audit:prod`, `bun run lint:deps-age` |
| `src/sidecar/` or `src/shared/` | `bun run test:unit` |
| `src/renderer/` or `src/shared/` | `bun run test:client` |
| The sidecar contract | `bun run test:docker:up`, then `bun run test:integration` and `bun run test:client:integration` ([fixtures](docs/testing-with-fixtures.md)) |
| One engine's provider | its fixture and suite, such as `bun run test:postgres:up` and `bun run test:postgres` ([fixtures](docs/testing-with-fixtures.md)) |
| `src-tauri/` | `bun run test:rust`, `bun run lint:rust` |
| A Rust file under `src-tauri/src/` | `cd src-tauri && cargo fmt` to format it, then `bun run lint:rust` checks it |
| A file under `src/renderer/` | `bun run lint:tokens` |
| A workflow under `.github/workflows/` | `bun run lint:workflows` |
| A dependency added or removed | `bun run notices -- --check` |
| A release log under `release-logs/` | `bun run lint:release-log` |
| The UI | `bun run shot '<story>'`, and look at the picture |
| The Content Security Policy, `src/renderer/index.html`, or what the renderer loads | `bun run build:renderer`, then `bun run csp:check` |
| `.wiki/`, or a file a page covers | `bun run wiki:lint` |

- **An integration failure that may come from load**: `bun run test:integration:rerun-failed` runs
  the suite, then each failed file alone once. A file that fails twice is a real failure.
- **Report the exit code the command returned.** Read `$?`. A command piped into `tail` returns the
  exit code of `tail`.
- **Never claim a gate you did not run.** Say which gates you ran, and which you did not and why.
- **A test that passes on the first try proves little.** Break the code on purpose, see the test
  fail, then restore it. [`.wiki/pitfalls/tests-that-cannot-fail.md`](.wiki/pitfalls/tests-that-cannot-fail.md)
  lists the shapes of a test that cannot fail.
- **A large mechanical change needs a mechanical proof.** For a change that claims to change no
  behaviour, such as comments only or a rename, say how that was checked: the token stream of each
  file without comments is unchanged, or no stored identifier changed. For a move of files,
  `bun scripts/dev/move-files.ts --check <base>` gives the proof.
  [`docs/working-with-ai.md`](docs/working-with-ai.md#mechanical-changes-proven-mechanically) has
  the commands.

## How to write

These rules apply to code comments, commit messages, pull requests and every Markdown file.
`bun run wiki:style` checks the wiki against them.

- Use plain, well-known words, and one word for one idea. If the code says `operation`, the text
  says "operation".
- Keep sentences short: 20 words or fewer for an instruction, 25 for a description. Join related
  facts with "and", "but" or "because" rather than chop them.
- Use the active voice, and name the actor: "the controller writes the row".
- Write one fact in one sentence. Use a full stop, not an em dash, to join two clauses.
- Use one pair of brackets in a sentence at most. Do not use a slash to mean "or".
- Do not use bold or italic for stress. Use bold for a term you define, or for a warning.
- Delete the words that carry no fact: just, simply, actually, really, basically, of course,
  "note that", "it is worth noting".
- Do not use marketing words: powerful, robust, seamless, effortless, world-class, cutting-edge.
- Say what a thing is. Do not start with what it is not.
- Write "always", "never" or "every" only when you checked. Then say where you checked.

## Do not

- Do not add AI attribution to commits or pull requests: no `Co-Authored-By` trailer for a tool,
  no "generated with" footer. The author of a commit is the person who submits it.
- Do not commit a secret. `.env` and `.env.*` are ignored, and `.env.example` lists the keys.
- Do not rewrite published history: no force push to `main`, no moved release tag.
- Do not skip a hook or a check with `--no-verify`, and do not turn a gate off to make it pass.
- Do not put process notes in the code: no plan ids, ticket numbers, reviewer names or session
  notes in comments, test titles or commit messages. Say what the code does and why.
- Do not edit a file you were not asked to change in order to make a gate quiet. Report it.
