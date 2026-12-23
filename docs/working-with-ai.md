# Working with AI coding agents

This repository is built and maintained with AI coding agents, directed and reviewed by a person
who owns the result. This page describes the practices that make that work, each with the file
or command that implements it here, and what each practice does not solve.

None of it is specific to one tool. An agent that can read files and run commands can follow it,
and so can a person.

## One rulebook, and a short contract for people

[`AGENTS.md`](../AGENTS.md) holds every rule: the runtimes, the commands, the rules and the gate
behind each rule, the wiki protocol, how to check a change, how to write, and how an agent works
with the person it works for. [`CLAUDE.md`](../CLAUDE.md) imports it and adds nothing of
substance, so a second tool's file cannot drift from the first.

[`CONTRIBUTING.md`](../CONTRIBUTING.md) is the short contract for a person: how to build, two
commands to check a small change, and what a pull request needs. It names the wiki and the release log as
optional for a first contribution, and links to `AGENTS.md` for the full table of checks. An agent
does all of it.

The guide is written for a reader who starts with no memory. Every rule names the command that
checks it, or says that only review does. A rule with no check is a request, and the guide says so.

**What this does not solve.** A guide is read, not executed. An agent can read a rule and still
break it, so the rules that matter most are also gates.

## Knowledge that outlives a session

An agent starts each session with no memory of the last one. The code says what it does, but not
why it is that way, which flows cross many files, or which trap cost someone a day. That knowledge
lives in the wiki, [`.wiki/`](../.wiki/).

- **Bound to source.** Each page lists the files it describes, its covers, in its front matter.
  `bun run wiki:stamp -- <page>` records the git hash of each covered file after someone checked
  the page against it. When a covered file changes, `bun run wiki:lint` reports the page as
  drifted.
- **Drift is visible, not hidden.** The lint blocks only what a contributor can fix: a link, a
  cover or a source path that names nothing, a page in no map, a made-up stamp. Drift and age are
  printed as advice. A page is not deleted or trusted because of its date, and the reader sees
  which pages nobody has checked since their code changed.
- **Queried before code.** The protocol in [`.wiki/AGENTS.md`](../.wiki/AGENTS.md) starts with
  the wiki: the router [`.wiki/index.md`](../.wiki/index.md) sends a question to one map, and the
  map names one page. `bun run wiki:for -- <path>` goes the other way, from a source file to the
  pages that describe it.
- **Navigation has a budget.** The router stays under 8 KB and each map under 12 KB, and the lint
  blocks a larger one. An agent reads a router, a map and a page, not the whole wiki. In the runs
  recorded in `.wiki/maps/README.md`, a question cost between 7 and 55 KB of reading.
- **The wiki is tested.** [`.wiki/maps/README.md`](../.wiki/maps/README.md) holds a fixed set of
  questions with the page that answers each one. Each run records whether the router reached the
  page and how many kilobytes a reader opened on the way. [`.wiki/misses.md`](../.wiki/misses.md)
  lists the times the wiki failed a reader, until the page is fixed.
- **Inference is marked.** A claim that someone inferred and did not confirm goes under
  `.wiki/candidates/`, at `confidence: candidate`, and is in no map.

**What this does not solve.** A stamp says that someone checked a page against a file. It does not
say that the check was careful. A drifted page may still be right, and a stamped page may be
wrong. The wiki shortens the search, and the code stays the authority.

## A journal per task

A task that takes more than one session keeps a journal on its branch:
`.wiki/branches/<branch>.md`, from [`_template.md`](../.wiki/branches/_template.md). It holds the
request word for word, the rules derived from it, a progress list and a short log of each
session that ends with "Next:". Another session, another agent or a person opens one file and
resumes the work.

The journal is removed in the branch's last commit, and the pull request description carries the
summary. `bun run lint:residue` fails on a tracked journal, so a pull request that still holds one
cannot merge. `bun run wiki:lint` reports a journal as advice.
[`.wiki/branches/README.md`](../.wiki/branches/README.md) has the rule.

**What this does not solve.** A journal is as good as its last entry. A session that stops without
a log entry leaves the next one to reconstruct the state from the diff.

## Gates decide, not the agent's word

An agent's "done" is a claim. A gate turns it into a fact. CI runs these on every pull request into
`main` (`.github/workflows/ci.yml`), and one required check, `CI gate`, fails when any of them fails:

- Typecheck over four TypeScript projects.
- Biome lint with `--error-on-warnings`, format, and import order. A warning fails the build,
  because a count that is allowed to grow does grow.
- An 800-line cap on source files (`scripts/checks/file-size-lint.ts`), import cycles
  (`scripts/checks/import-cycles.ts`), unused production files (knip), and an audit of the shipped
  dependencies.
- A boot budget over the renderer's chunk graph (`scripts/checks/boot-budget.ts`).
- The wiki lint, the residue lint, the workflow security lint, and the check of the generated
  third-party notices.
- Rust tests and clippy, the server unit tests, the client tests, the Docker-backed integration
  suites, and the packaged-build harnesses of PostgreSQL, ClickHouse and Redis.

[`AGENTS.md`](../AGENTS.md#check-a-change) says which gates to run for which change, and asks for
two habits: report the exit code the command returned, and never claim a gate you did not run.
A command piped into `tail` returns the exit code of `tail`, so the habit is to read `$?`.

**What this does not solve.** A gate checks what it was written to check. Green CI says that no
known rule broke. It does not say that the change is right.

## A review by a reader who did not write the change

The author of a change reads its intent into the diff, and so misses what the diff does not say.
Each change gets a review from a reader who did not write it, and the owner reviews each pull
request (`.github/CODEOWNERS`).

A review brief asks about behaviour and about what the user sees, not only about the code: does
the flow still work, does the view hold at every panel width, does the message say what happened.
Two catalogues give a review its vocabulary:

- [`.wiki/guides/code-smells.md`](../.wiki/guides/code-smells.md): patterns that make code look
  careless or generated.
- [`.wiki/guides/ui-guide.md`](../.wiki/guides/ui-guide.md): how the UI must look and behave, the
  reasons, and the patterns to avoid.

A reviewer sees a UI change without starting the app: the story catalog renders the whole app
against a typed mock world, and `bun run shot '<story>'` writes a picture of it.
`bun run layout:check` drives a browser over the catalog at several widths.

**What this does not solve.** A screenshot shows what is on the screen, not why
([`.wiki/pitfalls/a-screenshot-shows-what-not-why.md`](../.wiki/pitfalls/a-screenshot-shows-what-not-why.md)).
A reviewer who reads only the diff misses what the diff left out.

## An agent that disagrees

An agent that agrees with every request is a liability. It praises the wrong request, builds it
well, and the person learns of the cost from a user. The help a person needs most is on the request
that is wrong, and an agent that only complies gives none there.

So the agent forms a view before it writes code and says where it stands first. It disagrees
once, with evidence, and stops one step when that step risks a user's data or secrets.
[`AGENTS.md`](../AGENTS.md#work-as-a-teammate) has the short rules, and
[`docs/teammate.md`](teammate.md) the full ones with four examples. A person who contributes does
not need them.

**What this does not solve.** A guide is read, not executed, so an agent can still agree for show.
The person can still overrule the agent, and should when the reasons are theirs: a priority, a
deadline, or a matter of taste.

## Where the first answer was wrong

A change is a proposal until a check holds it. Each case below names the first approach, the
evidence that showed it was wrong, and the correction, with the file or test that holds it.

- **A wiki page stated the opposite of the code.** First: the pitfall on `tauri dev` said that a
  debug run starts the compiled sidecar. Evidence: `spawn_sidecar` in `src-tauri/src/sidecar.rs`
  runs the source once and never restarts it. Correction: the page now says so
  ([tauri-dev-does-not-restart-the-sidecar](../.wiki/pitfalls/tauri-dev-does-not-restart-the-sidecar.md)).
- **A write guard judged a value that the driver read again.** First: the guard read each live
  command, and the BSON serializer read it a second time when the driver sent it. Evidence: probes
  on the MongoDB 7.0.50 fixture, where a getter, a `Proxy` or a late `toBSON` sent a write that
  the guard saw as a read. Correction: the guard judges the copy that the driver sends
  (`src/sidecar/providers/mongodb/script/dbProxy/sentForm.ts`), and
  `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardSecondRead.unit.test.ts` holds each case.
- **A test matcher that passed alone crashed the full suite.** First: the Bun suites asserted a
  rejection with `expect(promise).rejects`. Evidence: with a second test file in the same process,
  the runner crashed 4 times in 4, and a file run alone passed. Correction: a five-line
  `rejection()` helper replaced all 155 uses, and `tests/rules/suites/rejectsMatcherBan.unit.test.ts` fails on a
  new one ([bun-rejects-matcher](../.wiki/pitfalls/bun-rejects-matcher.md)).
- **A safety rule locked users out.** First: in the `mismatch` key state, where the stored secrets
  were written under another key, the app refused to write any secret. Evidence: a profile copied
  to a new machine lands in that state, so every save dropped its password, a new connection's
  too, and the app asked for it forever. Correction: `mismatch` writes new secrets under the key it
  has and leaves the old ones as they are (`src/sidecar/platform/secrets/secrets.ts`). The case "writes new
  secrets, because it has a key to write them with" in `src/sidecar/platform/secrets/__tests__/secrets.unit.test.ts` pins
  it, and [secrets-key-in-os-keychain](../.wiki/decisions/secrets-key-in-os-keychain.md) records
  the reason.
- **A lint passed only where git tags existed.** First: `scripts/checks/release-log-lint.ts` judged a
  release log as shipped only by its `v<version>` tag, and CI did not run it. Evidence: in a clone
  with no tags, the lint judged `release-logs/1.10.0.md` as not yet published and failed it with
  "54 bullets, over 50". Run again on 2026-12-20 at the commit before the fix, it exited 0 with the
  `v1.10.0` tag and 1 without it. Correction: every version below the one in development counts as shipped, and
  CI runs `bun run lint:release-log` (`.github/workflows/ci.yml`). No unit test pins the case with
  no tags.
- **A test asserted one order of two saves that race.** First: "a display save beside a full
  save keeps both" in `tests/integration/providers/profile/profileIntentEdges.integration.test.ts` ran both saves with
  `Promise.all` and expected the name `'Later'`. Evidence: which save lands last is not fixed, and
  the full save carries the form's name, so the case held only when the display save came second.
  Correction: "a display save beside a full save loses neither write" asserts what holds in either
  order, and "a display save after a full save keeps the full save" checks the order it names.
- **Key checks did not test what a client receives.** First: server-integration cases asserted an
  absent field with `'x' in answer` or `not.toHaveProperty('x')`. Evidence: the direct tRPC caller
  keeps a key whose value is `undefined`, and the HTTP link drops it. `not.toHaveProperty` also
  passes on an answer that is `undefined`. A probe that set a tab's `result` to `undefined` failed
  the old `providerTabs.integration.test.ts` case and passed the new one. Correction: the cases assert the
  value, and `tests/rules/suites/integrationKeyPresence.unit.test.ts` and `integrationAbsentKeys.unit.test.ts` fail on
  a new key check
  ([tests-that-cannot-fail](../.wiki/pitfalls/tests-that-cannot-fail.md)).

## Mechanical changes, proven mechanically

A change that touches hundreds of files cannot be reviewed line by line. When a change claims to
change nothing but text, prove that claim with a tool, not with a reading.

- **A comment-only clean-up.** Hash each file with its comments stripped, before and after, and
  compare. Bun's transpiler, which the project already runs, strips the comments:

  ```bash
  bun -e "const code = new Bun.Transpiler({ loader: 'tsx' }).transformSync(await Bun.file(process.argv[1]).text()); console.log(new Bun.CryptoHasher('sha256').update(code).digest('hex'))" <file>
  ```

  Run it on each changed file at both commits. Equal hashes show that no code changed. The
  transpiler also drops TypeScript types, so a change to a type passes this check: run
  `bun run typecheck` as well.
- **A rename of files and constants.** Keep every identifier that is stored outside the code
  unchanged, and check it. When the migration stage files lost their prefixes, each stage's `id`,
  which every user's database stores, stayed as it was, and a comment above each id says why.
  `tests/rules/upgradeMatrix.unit.test.ts` then takes every v1 store fixture through the
  stage list.
- **A clean-up of test titles.** Mask the title strings, and compare the rest of each file before
  and after. The test count must not change. The commit that removed plan ids from the test titles
  states both facts: only title literals changed, and the test counts stayed the same.

**What this does not solve.** A mechanical proof covers only the property it compares. A rename
that keeps every stored id can still break a caller, so the full test suites still run.

## Process stays out of the code

A plan id, a ticket number, a reviewer's name or a note from a session means something only to the
person who wrote it. In a comment, a test title or a commit message, it is noise to everyone after.
The rule in [`AGENTS.md`](../AGENTS.md#do-not) is to say what the code does and why, and to keep
the process in the pull request and the journal.

Commits carry no AI attribution. The person who submits a commit is its author and answers for it.

`bun run lint:residue` (`scripts/checks/residue-lint.ts`) enforces the rule, and CI runs it on every pull
request. It fails on a planning id, a reviewer's name or a private path in a comment, a string or
a test title.

**What this does not solve.** The lint knows the shapes of id listed in it, and it does not read
Markdown. A new kind of process note passes it, so review still reads for one.

## Small files, and a seam between logic and view

A change that fits in one reader's head is one an agent can make well and a person can review well.

- The 800-line cap keeps each source file small enough to read whole. At the cap, a file splits on
  a seam: pure helpers, a child component, a sibling module. A function has a cap of 300 lines.
- In the renderer, a feature's business logic is an olas controller, and its presentation is a
  view, in one folder under `src/renderer/features/`. The file name decides the layer, and a test
  fails when a logic file imports React or a view-layer file. A controller is tested without
  rendering. A view renders what its controller gives it,
  and holds no business state: no data, no query, no write. It may hold presentational state that
  dies with it, such as a menu's anchor element, open or closed, focus, hover or a measured size.
  See
  [`.wiki/guides/client-architecture.md`](../.wiki/guides/client-architecture.md).
- The sidecar is organized by domain, and each router gets its dependencies as arguments, so a test
  builds a router with fakes. See
  [`.wiki/decisions/router-factory-dependency-injection.md`](../.wiki/decisions/router-factory-dependency-injection.md).

**What this does not solve.** A line count is a crude proxy. A 300-line file can be harder to read
than an 800-line table, and the cap cannot tell them apart.

## Tests that run without a person

Each suite runs in CI with no person at the keyboard.
[`.wiki/guides/testing-writing.md`](../.wiki/guides/testing-writing.md) says which suite owns which claim.

| Suite | What it proves | Command |
|---|---|---|
| Server unit | one part of the sidecar in isolation | `bun run test:unit` |
| Client | controllers with fake dependencies, views rendered in happy-dom | `bun run test:client` |
| Server integration | the routers and the drivers against real databases in Docker | `bun run test:integration` |
| Client integration | the real renderer tree against a sidecar the harness starts | `bun run test:client:integration` |
| Per-engine suites | PostgreSQL, ClickHouse and Redis against their fixtures | `bun run test:postgres` and the like |
| Packaged-build harnesses | the compiled sidecar with PostgreSQL, ClickHouse and Redis, per platform | `scripts/harness/` |
| Rust host | the shell's handshake and helpers | `bun run test:rust` |

A test that passes the first time it runs has proved nothing yet. Break the code on purpose and
watch the test fail. [`.wiki/pitfalls/tests-that-cannot-fail.md`](../.wiki/pitfalls/tests-that-cannot-fail.md)
lists the shapes of a test that cannot fail.

**What this does not solve.** happy-dom computes no layout, and no suite clicks through the
packaged app. A rendered test cannot see a clipped label, and a user's first run of a release build
is still a check of its own.

## The limits

- An agent's "done" is a claim until a gate or a reader confirms it.
- A wiki page is a claim until someone checks it against its covers.
- A green build proves that the known rules hold, not that the change is right.
- None of this removes the need to understand the change. The person who submits it answers for
  every line, whoever typed it.
