---
title: Code smells
type: guide
covers:
  - src/
edges:
  - {type: related, target: ui-guide.md}
  - {type: related, target: ../decisions/controller-view-pattern.md}
last_verified: 2026-12-22
confidence: high
---
# Code smells

A smell is a pattern that makes code look careless or generated. This page lists the smells of code,
and [the UI guide](ui-guide.md) holds the patterns to avoid in the UI. Avoid each item below when
you write or review TypeScript. One or two in a file is fine. A file with four or more needs another
pass.

## How to use this doc

1. When you finish a module, scan it against the checklist before calling it done.
2. When you review existing code, name each match in the review. A match you do not fix in the
   same change goes to the repository's issue tracker.
3. Prefer the project's own idioms — the constraints in "Project-specific guidance for Monghoul"
   below, existing helpers, and the good examples cited — over the generic defaults these patterns
   describe.

The core principle: generated code over-helps, with too many comments, too much
abstraction and too much defensive code. It uses enterprise patterns where a
function would do. Good code follows this codebase's constraints and idioms, and
says only what the code does not already show.

## The smells

### Comments & docs
- **Comments that restate the code or a type.** `// Get all connections` above
  `getAll()`; `// Insert in batches` above a batch loop; `// Initialize services`.
  Comment the **why** (a workaround, a driver quirk, a non-obvious rule), never
  the **what**. This is the most common smell.
- **JSDoc that only echoes the name + param types.** `/** Get theme by ID */`
  over `getById(id)`. An interface with one on every member is the strongest signal.
- **Section-divider / banner comments** (`// ===== QUERY EXECUTION =====`) used
  to navigate an over-long file. The fix is a smaller file, not a banner.
- **Stale tool directives** copy-pasted from another toolchain — e.g.
  `// eslint-disable-next-line ...` in a repo that lints with Biome.
- **Docs that have drifted** from the code they describe (worse than no doc).

### Abstraction
- **Single-implementation interfaces with no test double** — especially ones
  hoisted into a separate `interfaces/` folder, away from the one class that
  implements them. The interface adds indirection, not decoupling.
- **`I`-prefixed interface names** (`IConnectionService`). A C#/Java habit;
  idiomatic TypeScript — and Microsoft's own guidelines — drop the prefix, since
  the tooling already tells you what's a type.
- **GoF pattern names applied reflexively** — `Factory` / `Strategy` / `Manager`
  / `Builder` / `Provider` on something that is really a function or a value.
- **Static-only classes** — a class whose members are all `static` is a namespace in disguise; use a
  function or a plain module. (A `biome-ignore ... noStaticOnlyClass` that allows it is a sign of
  this smell.)
- **Pass-through layers** — a "model" whose every method just forwards to a
  repository adds a file to read and nothing else.

### Duplication & structure
- **The same lifecycle hand-rolled at N call sites** instead of one helper. Extract it. Copies drift
  apart, and bugs hide in the differences.
- **Multiple implementations of the same primitive** — three `flattenObject`s,
  two connection stacks, two "ensure the singleton row exists" routines.
- **God-files / god-functions** — one 2,000-line function registering 60 things;
  a 900-line file mixing infrastructure with the service that uses it.
- **Magic numbers repeated verbatim** (`setTimeout(..., 10000)` ten times)
  instead of one named constant.

### Naming & types
- **Generic names** — `data`, `result`, `item`, `temp`, `obj`, `res` — where a
  domain name was available.
- **Redundant annotations** the compiler already infers, or `any` reached for
  instead of a real type.

### Error handling & defense
- **`try/catch` that only rethrows**, or that logs-and-rethrows the same thing a
  caller already logs.
- **Silent empty `catch {}`** with no note on why swallowing is correct.
- **Null checks on values that can't be null**, unreachable branches, and
  over-broad defensive ceremony that buries the happy path.
- **Fire-and-forget where the `await` sits outside the `try`** — the failure to
  even start becomes an unhandled rejection.

## Project-specific guidance for Monghoul

Some things that *look* like smells here are **deliberate and must not be
"fixed"** — most are enforced by the compiler or documented in a house doc:

- **Verbose constructors** (`private x: T; constructor(x: T){ this.x = x }`) —
  `erasableSyntaxOnly` bans parameter properties. Not a smell.
- **`import type` everywhere** — `verbatimModuleSyntax`.
- **`_`-prefixed unused params** (`_connection`) — `noUnusedParameters` requires it.
- **Bracket index access** (`status['set']`) — `noPropertyAccessFromIndexSignature`.
- **camelCase file names for React components** (`footer.view.tsx`, `button.tsx`),
  no `I`-prefix on interfaces, ALL-CAPS acronyms in symbols but lowercase when they
  lead a path (`mcpModal/`) — all defined in [`naming.md`](naming.md). Follow it
  (or change that page and the code together).
- **`schema.ts` (Drizzle) mirroring the raw `CREATE TABLE` SQL** — the documented
  no-migration-framework decision, not accidental duplication.
- **tRPC and MCP wired separately** — `getRouter` and `MCPDependencies` take their services from
  the one provider runtime (`providers/providerRuntime.ts`); a new service needs both wires.

Good in-repo examples to emulate:

- **`src/sidecar/telemetry/rendererEvents.ts`** and **`src/sidecar/platform/logger.ts`** — comments
  that explain the *why* (why the renderer channel is closed at both ends, the Bun/pino
  dev-vs-prod split).
- **`src/sidecar/api.ts`** — many small sub-routers composed explicitly, rather than
  one monolith.
- **`runOuterOperation`** (`src/sidecar/operations/outerOperation.ts`) — the
  long-task lifecycle in one place instead of hand-rolled per endpoint.

The smells most likely to creep into *this* codebase are:

- Method-restating JSDoc, especially on repositories and interfaces.
- Banner dividers inside large routers.
- Hand-rolled operation/progress/cancel lifecycles (use `runOuterOperation`).
- Single-implementation `I`-interfaces added "for testability" that never get a
  second implementation or a mock.

Two rules that look like smells have their own pages. A file is capped at 800 lines, and
[where to split it](../decisions/no-source-file-over-800-lines.md) matters more than the count.
A `catch` keeps its [unreachable else-arm](../decisions/unreachable-else-arms-in-catch.md).

## Sources

- [Investigating the Smells of LLM-Generated Code — arXiv 2510.03029](https://arxiv.org/html/2510.03029v1) (abstraction smells, over-documentation)
- [AI-Generated Smells: Code & Architecture in LLM- and Agent-Driven Development — arXiv 2605.02741](https://arxiv.org/html/2605.02741)
- [Was this Python written by a human or an AI? 7 signs — DEV](https://dev.to/dev_tips/was-this-python-written-by-a-human-or-an-ai-7-signs-to-spot-llm-generated-code-3370)
- [Why You Should Avoid the 'I' Prefix for Interfaces in TypeScript — Medium](https://medium.com/@mscamargo/why-you-should-avoid-using-the-i-prefix-for-interfaces-in-typescript-f1dd2879d98f)
- [Writing Clean TypeScript: Naming Without I-Prefixes or Interface Suffixes — shaneyu.com](https://www.shaneyu.com/articles/modern-typescript-naming)
- [Do not prefix TypeScript interface names — Today I Learned (Hashrocket)](https://til.hashrocket.com/posts/cfnlyzxcrc-do-not-prefix-typescript-interface-names)
