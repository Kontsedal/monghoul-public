# The wiki: agent protocol and page schema

This page is for a coding agent, and for a person who wants the exact rules. [README.md](README.md)
is the short introduction. The writing rules are in the repository's
[`AGENTS.md`](../AGENTS.md), section "How to write".

## Protocol

1. **Query the wiki before you read code.** Open [index.md](index.md), follow the one map it names,
   open the page whose line asks your question, then read the files in its `covers`. When you
   start from a source file, run `bun run wiki:for -- <path>` instead. Search the code only for
   what the pages did not answer.
2. **Log a miss.** When the router led nowhere, the page was wrong, or the page was too long to
   use, add one line to [misses.md](misses.md).
3. **After a change, update the pages that cover it.** Run `bun run wiki:for -- <path>` for each
   source file you changed, and correct each page it prints. A page says what is true now: rewrite
   the rule in its place, and do not append a history.
4. **Stamp only what you re-read.** `bun run wiki:stamp -- <page>` writes the hash of every cover
   and today's date. Run it only after you checked the page against every covered file. If you
   checked part of a page, leave its stamps as they are.
5. **Stage what you inferred.** A claim you inferred from code and did not confirm goes in a page
   under `candidates/`, with `confidence: candidate`. Promote it when a test, the person you work
   with, or a second source confirms it.
6. **Keep each content page in one map.** A new page gets one line in one map. A deleted page
   loses its line.
7. **Run `bun run wiki:lint` before you finish**, and clear each blocking finding.
8. **Open work goes to the issue tracker.** A bug or a task you find and do not fix is an issue in
   the repository's tracker. The wiki holds what is true, not a to-do list.

A non-trivial task also keeps a journal on its branch. See [branches/README.md](branches/README.md).

## Layout

```
.wiki/
├── README.md     the introduction for a person
├── AGENTS.md     this page: the protocol and the schema
├── index.md      the router: a question to one map
├── maps/         one map an area; README.md holds the question set
├── misses.md     one line each time the wiki failed a reader
├── overview.md   the app's parts, one page
├── glossary.md   the app's own words
├── modules/      what a part of the code holds and the rules it keeps
├── entities/     one class or type that many modules use
├── flows/        a path through several files, step by step
├── decisions/    why the code is this way, and what was rejected
├── pitfalls/     a trap, its symptom, and how to avoid it
├── guides/       how to do a task: change the schema, release, name a file
├── candidates/   pages nobody confirmed yet
└── branches/     README.md and _template.md; journals live on their branches
```

## Front matter

Each content page starts with this block. The parser reads only this shape.

```yaml
---
title: The query run coordinator
type: module
covers:
  - src/sidecar/providers/run/queryRunCoordinator.ts @c34949a8922e
  - src/sidecar/providers/mongodb/script/
edges:
  - {type: uses, target: query.md}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/__tests__/mongoKernel.unit.test.ts}
last_verified: 2026-12-19
confidence: high
---
```

| Key | Value |
|---|---|
| `title` | the page title. Required. |
| `type` | `overview`, `glossary`, `module`, `entity`, `flow`, `decision`, `pitfall` or `guide`. Required. |
| `covers` | the source files the page describes, one a line. A list, or `[]`. |
| `edges` | typed links to other pages or to tests. A list, or `[]`. |
| `last_verified` | the date of the last check against the code, `YYYY-MM-DD`. Required. |
| `confidence` | `high`, `medium` or `candidate`. Required. |

No other key is allowed. A comment line starts with `#`.

**A cover** is a repository path. A file cover carries a stamp: a space, `@`, and the first 12 hex
digits of the file's git blob hash. Do not write the hash by hand. Write the bare path, check the
page, and run `bun run wiki:stamp`. A folder cover ends with `/` and has no stamp, because git
gives a folder no blob. Keep a page to the files it describes, about 10 to 35. A line range and
the old `- path:` block are not cover forms. The linter refuses them.

**An edge** is `{type: <type>, target: <relative path>}`. The types:

| Type | Meaning |
|---|---|
| `uses` | the code this page covers depends on the code the target covers |
| `part-of` | this page is one part of the target, which maps the parts |
| `tested-by` | the target test checks the claims of this page |
| `supersedes` | this page replaces the target |
| `contradicts` | the two pages disagree, and someone must decide which is right |
| `documented-in` | the target is the guide for the task this page describes |
| `related` | none of the above fits. Use it rarely. |

**In the body**, cite a source file by its repository path (`src/sidecar/api.ts`) and a page by a
relative link. The linter checks both. A path that is meant to be gone ("there is no `models/`
folder any more") is written without the `src/` prefix, so it does not read as a citation.

## The shape of a page

A module page says what is true now:

1. **The opening**: three to six lines on what the page covers. Then one line that starts
   "The trap:" with the thing most likely to bite a person who changes this code.
2. **Where the code is**: a table of file and what it holds.
3. **Sections by subject**, with plain names. Each holds the rules that hold now, as short bullets.
   A rule keeps its reason when a person could break the rule without it.
4. **How to change the common things**: a few recipes that name the files to edit.
5. **Related** pages.

A flow, a decision, a guide and a pitfall keep their own structure. On every page: state
what is true and not how it came to be, and use no internal step codes or ticket numbers. Write no
date, no change log and no story of how a thing was found: git holds those. Keep the lesson and its
reason. Name no person. A page
over 40 KB has two subjects. Split it, and make the old page a hub that maps the parts, as
[modules/redis.md](modules/redis.md) does.

## The router and the maps

- [index.md](index.md) holds an "I want to…" list. Each item sends a question to one map. It
  stays under 8 KB.
- A map lists every content page of one area. A map line is a link, then the question the page
  answers or the fact it holds, in 110 characters at most:
  `- [query](../modules/query.md): what runs the user's JavaScript?`
- A map stays under 12 KB. A map has no front matter and no covers, because it is navigation.
- Each content page is in exactly one map. A candidate is in none.
- [maps/README.md](maps/README.md) holds a fixed question set. Run it before and after a change to
  the router or the maps, and log each detour and miss in [misses.md](misses.md).

## The linter

```bash
bun run wiki:lint                  # the audit: blocking findings fail, advisory ones print
bun run wiki:lint --strict         # advisory findings fail too
bun run wiki:lint --drift          # the audit, with the changed files of each drifted page
bun run wiki:for -- <path>…        # the pages whose covers hold a file or folder
bun run wiki:inbound -- <page>…    # the router, maps and pages that link to a page
bun run wiki:stamp -- <page>…      # record a check: stamps and last_verified
bun run wiki:style                 # the prose checks, opt-in
```

| Blocking (exit 1) | Advisory (printed) |
|---|---|
| front matter that does not read, a key or value outside the schema | `last_verified` older than 180 days |
| a link or edge that names nothing | a drifted cover |
| a cover or a body source path that names nothing | a file cover with no stamp |
| a content page in no map or in two, a map line to a page that is not content | a page over 40 KB |
| `index.md` over 8 KB, a map over 12 KB | a page that no other content page links to |
| a stamp that names no blob in the repository | a line range in the body past the end of its file |
| a date or struck-through text in the prose of a page | a map line over 110 characters, a branch journal |

**Why 180 days, and why only advice.** A date proves nothing about the code. A page checked a year
ago against an untouched file is still right, and a page checked yesterday is wrong if its file
changed today. Drift is the real signal, so the date only reminds a maintainer to look at pages
nobody has read for half a year.

**A stamp that names no blob** is a made-up or mistyped hash, so it blocks. In a shallow clone the
old blobs are missing, so the linter reports it as advice there. After a fresh start of the
history, run `bun run wiki:stamp -- --clear-unknown`. It turns each stamp whose blob is gone back
into a bare path. A bare path is the honest state of a page not checked against the new
history.

**Files the linter treats in their own way.** `README.md`, `AGENTS.md`, `misses.md` and
`maps/README.md` are about the wiki and carry no front matter, but their links are checked. A file
whose name starts with `_` is a template. Files in `branches/` other than `README.md` and
`_template.md` are journals: advice by default, blocking under `--strict`. `bun run lint:residue`
fails on a tracked journal in CI.

`scripts/lib/wiki/__tests__/wikiLint.unit.test.ts` holds a fixture for each rule. Change a rule and its test
together.
