---
title: Testing Guide
type: guide
covers:
  - vitest.config.ts @6da8b8673df1
  - vitest.integration.config.ts @602500d97535
  - .github/workflows/ci.yml @9bbe6fa1936b
edges:
  - {type: documented-in, target: ../../AGENTS.md}
  - {type: related, target: story-catalog.md}
  - {type: related, target: testing-writing.md}
  - {type: related, target: testing-running.md}
  - {type: related, target: testing-fixtures.md}
  - {type: related, target: testing-coverage.md}
  - {type: related, target: testing-ci.md}
  - {type: related, target: testing-packaged.md}
last_verified: 2026-12-24
confidence: high
---

# Testing Guide

**Five suites, three runners, and all five run in CI.** This page is the map: which
suite owns which claim, what each one costs, and what none of them can reach.

## The five suites

| Suite | File name | Runner | Command | Needs |
|---|---|---|---|---|
| **Server unit** | `*.unit.test.ts` | `bun test` | `bun run test:unit` | nothing |
| **Server integration** | `*.integration.test.ts`, in `tests/integration/` | `bun test` | `bun run test:integration` | Docker |
| **Client** | `*.client.test.ts(x)` | Vitest + happy-dom ([why not bun test](../decisions/client-tests-stay-on-vitest.md)) | `bun run test:client` | nothing |
| **Client integration** | `*.client.integration.test.ts`, in `tests/clientIntegration/` | Vitest, own config | `bun run test:client:integration` | a spawned sidecar; Docker for the Mongo-backed cases |
| **Rust host** | `src-tauri/src/tests.rs`, `tests_handshake.rs`, `tests_mas.rs` | `cargo test` | `bun run test:rust` | a Rust toolchain; a CI job on `windows-latest` |

## Which page to open

| To | Open |
|---|---|
| Add a test: its name, its folder, the suite that owns the claim, or a test that reads source | [testing-writing](testing-writing.md) |
| Run the suites, or explain a red or a slow run on your machine | [testing-running](testing-running.md) |
| Start a test server, or test a login mechanism or PostgreSQL | [testing-fixtures](testing-fixtures.md) |
| Find a coverage gap, or raise or meet a floor | [testing-coverage](testing-coverage.md) |
| Read a CI job, or learn what a lint gate checks | [testing-ci](testing-ci.md) |
| Test the compiled sidecar, a dependency's production build, or what no suite reaches | [testing-packaged](testing-packaged.md) |

## Rules every suite shares

- **A test file names its kind**, and the kind picks the runner.
- **A test waits for an event, not for a time.** A wait for a time flakes under load.
- **A failure in a full run is not a flake until it passes alone.**
- **A clean gate is zero warnings**, not exit 0.

## The story catalog is not a suite

**The story catalog** (`src/renderer/stories/`) is a sixth surface and it proves something
none of the five do: what the app LOOKS like. Every story is the whole window with a different
world of mock data behind it. `bun run shot 'Workspace/Default'` writes a PNG of any of them.
That is how a reviewer, or an agent in a terminal, sees a UI change without booting the app and
clicking to the state under discussion.

It is not a gate and should not become one: nothing here asserts. It is the only place a rendering
deviation is visible. Its console-error collector also reports faults such as a `<button>` nested
in a `<button>`, and its typed mock world reports a type declared twice. See
[story-catalog](story-catalog.md).
