---
title: Bun's mock.module is process-global and leaks across test files, so use spyOn and mockRestore
type: pitfall
covers:
  - src/sidecar/platform/__tests__/logger.unit.test.ts @d506561683ee
edges:
  - {type: related, target: bun-bson-v8-snapshot.md}
last_verified: 2026-12-22
confidence: high
---

# Bun's `mock.module` is process-global and leaks across test files

Read this page before you mock a module in a server test, or when a test fails only beside other
files.

`bun test` runs many test files in one shared process with one module registry. Under `--parallel`,
which `test:unit` uses, each worker is such a process. `mock.module(specifier, factory)` mutates
that registry **globally** for the rest of the run. There is no reliable per-file teardown:
`mock.restore()` does **not** undo a module mock, and re-applying
`mock.module(specifier, () => actual)` in `afterAll` does not dependably restore the real module
either. This was seen on Bun 1.3.14, and the `mock.restore()` half on 1.4.2. So a module mock in
file A silently changes what file B imports.

## The symptom

A file mocks the logger module with only `info`, `error`, `warn` and `debug`. Another file, such as
`src/sidecar/platform/__tests__/logger.unit.test.ts`, runs later in the same process and imports the
mock: its tests fail with `logger.child is not a function`. They pass alone and in another file
order.

## What to do instead

Spy on the real object's methods instead of replacing the module. `spyOn` is
scoped and `mockRestore()` puts the original methods back after the file's tests:

```ts
import { spyOn, beforeAll, afterAll } from 'bun:test';
import { logger } from '@sidecar/platform/logger';

const loggerSpies: Array<{ mockRestore: () => void }> = [];
beforeAll(() => {
  for (const m of ['info', 'error', 'warn', 'debug'] as const) {
    loggerSpies.push(spyOn(logger, m).mockImplementation(() => {}));
  }
});
afterAll(() => { for (const s of loggerSpies) s.mockRestore(); });
```

## Rule of thumb

- To silence or intercept a few methods on a shared singleton, such as the logger or a client, use
  `spyOn(obj, method)` and `mockRestore()`. The spy lives in one file and can be undone.
- Reach for `mock.module` only when you must swap an entire module's shape, and
  then assume it leaks. Make the replacement a **complete** stand-in and be aware any other file
  importing that specifier in the same `bun test` process gets it too.
