---
title: FEATURES.md is split by engine, not by section
type: decision
covers:
  - FEATURES.md @0ebc70ba220c
  - docs/features/
  - tests/helpers/featuresFiles.ts @c0124c680d65
  - tests/rules/repo/featuresReferences.unit.test.ts @3e8420f688d6
  - scripts/checks/file-size-lint.ts @1de54d73475e
edges:
  - {type: related, target: ../guides/features-compact.md}
last_verified: 2026-12-23
confidence: high
---

# FEATURES.md is split by engine, not by section

The product's specification is `FEATURES.md` and three files in `docs/features/`. `FEATURES.md`
holds sections 1 to 20: MongoDB, and what every engine shares. Sections 21 to 23 are in
`postgresql-and-clickhouse.md`, `sqlite.md` and `redis.md`. Under each of those three headings,
`FEATURES.md` keeps a link and the list of the sub-sections.

The section numbers run through all four files, so §21.6 names one heading.

## What reads it

- **The website.** `monghoul.com` reads `../monghoul/FEATURES.md` from a clone beside it.
  - `monghoul.com › scripts/claims-check.mjs` counts lists inside the file: the MCP tool names of
    section 16, the authentication modes of section 1.2 and the themes of section 13.1.
  - `monghoul.com › scripts/docs-coverage.mjs` reads every `## N.` heading. It matches each one to
    `FEATURE_SECTIONS`, a list in the website's own repository
    (`monghoul.com › src/lib/docs-nav.ts`), by the number of the heading.
- **This repository.** `tests/helpers/featuresFiles.ts` lists the files. The references test and
  `src/sidecar/mcp/__tests__/sandboxClaims.unit.test.ts` read all of them.
- **Pointers into it.** Files here and in the website cite a section by its number, such as §5.6.

## Why by engine

1. **The three engine sections are self-contained.** A reader who uses Redis needs one small file, not the whole specification. Few pointers cross between them and sections 1 to 20.
2. **The website's checks read one file.** The lists they count are in sections 1 to 20, and all 23
   headings are in `FEATURES.md`.
3. **Links from outside keep working.** `FEATURES.md#22-sqlite` lands on its heading, which links
   on.

## Why not a file for each section

Sections 1 to 20 point at each other often, and the website counts lists inside three of them. A
file for each section would make both repositories change and merge in step. With only one of the
two merged, the website's checks would read a short index and report every count as gone.

## The guard

`tests/rules/repo/featuresReferences.unit.test.ts` checks that every § inside the specification
names a heading that exists, and that a sub-section number names one heading. It checks every § and
heading link on a line, in any tracked Markdown or TypeScript file, that names one of the files. `bun run test:unit` runs
it, so CI does.

A new engine gets its own file in `docs/features/`, the next section number, and a heading with a
link in `FEATURES.md`.
