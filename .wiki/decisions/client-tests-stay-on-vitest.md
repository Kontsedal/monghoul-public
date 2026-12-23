---
title: The client tests stay on Vitest, measured against bun test
type: decision
covers:
  - vitest.config.ts @6da8b8673df1
  - package.json @6f46cb897c4e
edges:
  - {type: related, target: ../guides/testing.md}
last_verified: 2026-12-23
confidence: high
---

# The client tests stay on Vitest, measured against bun test

The client suite holds the renderer's tests, and every other suite runs on `bun test`. Moving the
client suite to `bun test` was tried on the whole suite with Bun 1.5 and rejected.
A move needs three facts together: every test passes unchanged or with mechanical edits, the
coverage floors can be enforced the same way, and the whole suite is faster. The first two fail, and
the third is not proven, so the suite stays on Vitest.

## What works with no edit

- `bun test` maps `import { vi } from 'vitest'`: `vi.fn`, `vi.mock`, `vi.hoisted`, `vi.spyOn`,
  `vi.stubGlobal`, `vi.waitFor` and the fake timers all resolve.
- The setup needs three mechanical files. A preload copies the globals of a happy-dom `Window`
  and loads `testSetup.ts` and `testRootDisposal.ts`. A `bunfig` names the preload, and the root
  `tsconfig.json` gets the `@renderer` alias. No test file needs a change.
- Most files pass when each one runs in its own process.

## What does not

- **Isolation.** Vitest gives each file its own module registry (`isolate`, the default). `bun test`
  loads every file into one process. In one process the module-level queries of olas, the renderer's
  state library, met a second root. Hundreds of cases failed with "Query operation is ambiguous across
  multiple roots" or "this tRPC client already belongs to a live olas root", and the run did not end.
- **Each file in its own process** is the only way to get the isolation back. Cases in 14 files still
  failed there: placement of menus and dropdowns, the tRPC links, the command palette and others. No clear
  gain in speed was left.
- **Coverage.** The floors in `vitest.config.ts` hold branches as well as lines, functions and
  statements, globally and per folder: `platform/`, `data/`, `workspace/`, `results/`,
  `features/` and `editor/`. Bun writes no branch data
  (see [testing](../guides/testing.md)), and its threshold is one global number per kind. A branch
  floor cannot be enforced at all.

## When to measure again

When `bun test` isolates each file's modules and writes branch coverage. Run the same three
steps: the preload, a sample of files against Vitest's case counts, and the whole suite.
