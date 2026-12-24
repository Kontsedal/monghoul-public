---
title: A gate covers the whole repo, and recomputes every number it claims
type: decision
covers:
  - scripts/checks/import-cycles.ts @f891619daeb3
  - biome.json @53e483deb57b
  - package.json @6f46cb897c4e
  - .github/workflows/ci.yml @16ad9550b025
edges:
  - {type: related, target: boot-critical-path.md}
last_verified: 2026-12-24
confidence: high
---

# A gate covers the whole repo, and recomputes every number it claims

This page says what two checks cover and why: Biome, the linter, runs over every tracked file, and
`bun run cycles` counts the import cycles. Read it before you exclude a file from the linter, or
when the cycle check fails. The reason behind both is the same: a check that looks total and is not,
and a number that nothing recomputes, hide the same kind of gap.

## 1. Biome runs over `.`, not over a list of directories

A list such as `src tests scripts .storybook` reads like "everything" and leaves out every file at
the repository root: `vite.config.ts`, `vitest.config.ts`, the `tsconfig*.json` files, `biome.json`
and `.vscode/`. A longer list misses whatever is added at the root next. So `biome.json` sets
`vcs.useIgnoreFile: true` and the scripts and CI pass `.`, which makes the scope every file git
tracks.

`biome.json` excludes:

- `**/*.svg`, because Biome applies the JSX a11y rules to a standalone asset (`noSvgWithoutTitle`
  fails a logo).
- `**/*.md`, `**/*.yml` and `**/*.yaml`, because Biome formats them by default. None of that is
  code, and `FEATURES.md` and the release logs are read from outside this repo and have their own
  gate (`lint:release-log`).
- `benchmarks/`, and the output folders `dist`, `out` and `build`.

Some rules are off in some folders, because they are wrong there:

- `noComponentHookFactories` is off for `tests/**` and `**/__tests__/**`. It reads a capitalised or
  `use`-prefixed function defined inside another one as a component or a hook. A `Wrapper` defined
  once per test cannot cause the remount the rule guards against.
- `useDomNodeTextContent` is off for `scripts/**`. Its fix turns Playwright's `Locator.innerText()`
  into `textContent()`, a different method that can return `null`.

The fix of `useMathMinMax` turns a comparison of two strings into `Math.max(a, b)`, which is `NaN`,
so `mapLayout.ts` suppresses the rule. Run typecheck before `--write` takes an unsafe fix.

## 2. `scripts/checks/import-cycles.ts` computes the cycle number

A count of import cycles written in prose cannot be re-derived without reading every import.
`bun run cycles` walks `src/`, resolves relative and aliased specifiers, and runs Tarjan. It
answers with two numbers, gated differently, because the two kinds of cycle are not the same bug:

| kind | definition | gate | count |
|---|---|---|---|
| **runtime** | at least one edge imports a *value* | any is a build failure | 0 |
| **type-only** | every edge is `import type` / `export type` / an all-`{ type X }` list | held at a module-membership baseline | 4 cycles, 9 modules |

A runtime cycle makes module initialization order part of correctness: whichever member the
bundler evaluates first sees the other's bindings uninitialized. A cycle that is inert while each
side touches the other's binding only at call time breaks when someone moves a call to module
scope. A type-only cycle is erased before anything runs: it is coupling, not a hazard.

The type gate counts modules, not cycles. An edge that fuses two components into one takes the
cycle count down while the coupling goes up, so a cycle count would score it as an improvement.

The 9 modules form four rings: `shared/events.ts` with `shared/types.ts`; `connectionsModel`,
`connectionsRepository` and `connectionSerialization`; `atlasUserProvider` with `usersService`; and
`resultViewer.controller` with `resultViewer.documentActions.ts`.

`import()` is not an edge: a dynamic import is evaluated when it is awaited, so making one side lazy
is a valid way to break a cycle this script reports.

## Not a duplicate of the boot budget

`scripts/checks/boot-budget.ts` also checks cycles, between chunks, after bundling. Rolldown merges
hundreds of modules into one chunk, so a source cycle inside a chunk is invisible to it. A chunk
cycle can exist between modules that never import each other. Both run in CI, and neither
substitutes for the other. See [boot-critical-path](boot-critical-path.md).

## If you need to change a baseline

`bun run scripts/checks/import-cycles.ts --update` rewrites `TYPE_CYCLE_MODULE_BASELINE` to what is
there. Lowering it needs no explanation. Raising it needs a sentence in the commit message that says
which ring grew and why.
