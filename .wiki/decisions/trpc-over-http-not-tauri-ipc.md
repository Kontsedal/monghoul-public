---
title: The renderer calls the sidecar over HTTP and tRPC, not over Tauri IPC
type: decision
covers:
  - src/sidecar/trpc.ts @6753b7f70132
  - src/renderer/platform/client.ts @86bc0f8e5944
edges:
  - {type: related, target: ../decisions/architecture-stack.md}
  - {type: related, target: ../overview.md}
last_verified: 2026-12-22
confidence: high
---

# The renderer calls the sidecar over HTTP and tRPC, not over Tauri IPC

The renderer, which is the React interface, gets its data from the sidecar (the Bun process) over
HTTP and tRPC, not over Tauri's native IPC channel. Read this page before you add a call from the renderer to
anything outside it. Only renderer↔shell calls (file dialogs, windows) go through Tauri IPC.

## Why HTTP

- **Renderer can be developed in a plain browser.** Run the sidecar standalone and point the React app at it with the `?port=` and `?token=` query params of the page that `src/renderer/platform/bridge.ts` reads. The page reads them once, and every call then sends the token in a header. That is a full dev loop without spawning Tauri. Browser devtools, React devtools, Vite HMR all work.
- **The tRPC client is the ordinary web one.** The renderer uses the vanilla client, and Olas does the caching, invalidation and optimistic updates on top of it.
- **Debuggable from outside.** When a tRPC call misbehaves, call the procedure directly with `curl` and the per-startup token in `Authorization: Bearer`. No Tauri layer in the way. The sidecar refuses a token in the URL.
- **Webview-process isolation.** Renderer crashes can't take the sidecar with them because they are
  separate processes.

## Trade-offs

- An HTTP round-trip per call vs in-process function call. Negligible at typical UI cadence; would matter for streaming or extreme rates.
- The sidecar must listen on a local port. Port allocation, CORS, and graceful shutdown all need handling.
- Two transports to think about: tRPC for data, Tauri IPC for shell concerns.

## Boundary cheatsheet

| Concern | Transport |
|---|---|
| DB queries, MongoDB operations, mutations | tRPC |
| File dialogs, window controls | Tauri plugin (`@tauri-apps/plugin-dialog`, `@tauri-apps/api/window`) |
| Deep links (`monghoul://...`) | The shell alone (`tauri-plugin-deep-link`). A link brings the app to the front and carries no action |
| Logging (renderer → sidecar) | tRPC (`src/renderer/utils/logger.ts`) |

## Where the code is

- `src/sidecar/trpc.ts` — server tRPC setup.
- `src/renderer/platform/client.ts`: the one tRPC client, vanilla. Its link chain is `src/renderer/platform/trpcLinks.ts` (`appLinks`, `abortLink`), shared with the client integration harness.
