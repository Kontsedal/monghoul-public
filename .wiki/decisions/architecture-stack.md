---
title: Why Tauri + Bun sidecar + React
type: decision
covers:
  - src-tauri/
  - src/sidecar/
  - src/renderer/
edges:
  - {type: related, target: ../overview.md}
  - {type: documented-in, target: ../../AGENTS.md}
last_verified: 2026-12-22
confidence: medium
---

# Why Tauri + Bun sidecar + React

Monghoul is three programs in three languages. The first is a Rust shell (Tauri). The second is a
server process that runs on Bun (the sidecar). The third is a React interface in the system's
webview (the renderer). This page says why
each one was chosen and what the split costs. Read it before you propose another shell, server
runtime or transport. The reasons are inferred from the code and from `AGENTS.md`, because the
repository holds no record of the original choice ([questions](../questions.md)).

## The choices

- **Rust shell (Tauri v2)** rather than Electron. It gives smaller binaries, better native API access, no
  per-app Chromium bundle. Tauri's plugins cover what the app needs, such as dialogs and windows.
- **Bun sidecar** rather than running JS inside the Rust process. It is a Node-compatible runtime with the MongoDB driver, mature npm ecosystem, fast startup. Sidecar process isolation means a JS crash doesn't take down the shell.
- **React 19 renderer** in Tauri's webview. It is a standard SPA. It communicates with the sidecar over HTTP + tRPC, **not** Tauri IPC. So the renderer is independent of the shell and can be developed and tested as a plain web app.
- **Tailwind v4** — atomic CSS, no runtime cost.

## Trade-offs

- Three runtimes mean three build pipelines and three places where things can go wrong.
- Sidecar startup adds a small delay vs. in-process JS.
- Renderer↔sidecar HTTP boundary is overhead vs. native IPC, but makes the renderer trivially debuggable in a normal browser.

## Related

- [client-architecture](../guides/client-architecture.md): how the renderer splits logic from views.
