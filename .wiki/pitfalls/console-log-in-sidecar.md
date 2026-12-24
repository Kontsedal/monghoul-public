---
title: Never use console.log in the sidecar or the renderer: use logger
type: pitfall
covers:
  - src/sidecar/platform/logger.ts @dee132a5104e
  - src/sidecar/
  - src/renderer/utils/logger.ts @f4207974e703
edges:
  - {type: documented-in, target: ../../AGENTS.md}
last_verified: 2026-12-22
confidence: high
---

# Never use console.log in the sidecar or the renderer: use logger

The sidecar uses pino via `src/sidecar/platform/logger.ts`. The renderer uses `src/renderer/utils/logger.ts`, which forwards to the sidecar via tRPC. Do not call `console` in either. Read this page before you add a log line or a debug print.

## Why it matters

- **The Rust shell reads the sidecar's stdout.** It waits there for the `SERVER_READY` line. A stray
  `console.log` adds lines to the stream that the shell reads.
- **Pino gives structured logs**, with levels and JSON fields, and a release build writes them to the
  log file.
- **Renderer logs need to land in the sidecar.** A `console.log` in the renderer goes to the webview
  devtools and nowhere else, so a shipped build keeps no record of it. The renderer logger sends its
  lines through tRPC to the sidecar's pino. A release build sends only `warn` and `error`.

## How to apply

- In `src/sidecar/**`: `import { logger } from '../platform/logger'` (path varies). Never `console.*`.
- In `src/renderer/**`: `import { logger } from '@renderer/utils/logger'` (or relative). Never `console.*`.
- Workers (`src/sidecar/dataTransfer/workers/`): they run in worker threads and communicate via
  `parentPort.postMessage` (see `workerUtils` in `src/sidecar/dataTransfer/workers/workerUtils.ts`),
  not via pino. The rule holds for them too, but they do not share the sidecar logger.
- For a debug print, use `logger.debug(...)`. Its lines show only when you start the app with
  `NODE_ENV=development`: see [run-and-debug](../guides/run-and-debug.md#get-more-detail).

## How to check

- `biome.json` turns on no console rule, so the lint does not catch a `console.log`.
- Grep the files you changed: `grep -n 'console\.\(log\|warn\|error\)' <file>`. Some calls are
  expected. They are the renderer logger's own, the ready line that the shell reads (`app.ts`), the
  fatal start-up error (`src/sidecar/index.ts`) and code that runs before the logger can send
  (`src/renderer/bootFailure.tsx`). A few other renderer files call `console` too. Do not copy them.
