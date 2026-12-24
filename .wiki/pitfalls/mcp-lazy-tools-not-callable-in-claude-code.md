---
title: MCP tools enabled on demand become uncallable when the notification stream closes
type: pitfall
covers:
  - src/sidecar/mcp/transport/transport.ts @5ae2a6cca50a
  - src/sidecar/mcp/instructions.ts @539a4ff4d9fa
  - src/sidecar/mcp/mcpServer.ts @e46bfe0ddc37
edges:
  - {type: uses, target: ../modules/mcp.md}
  - {type: related, target: ../flows/mcp-tool-call.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/mcpServerLazyTools.unit.test.ts}
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-22
confidence: high
---

# MCP tools enabled on demand become uncallable when the notification stream closes

Monghoul's MCP server hides most of its tools until the assistant calls `enable_tools`. The server
then sends a notification that the tool list changed. That notification travels on a stream that
closes when it is idle, so the server keeps it alive with a heartbeat. Read this page before you
change `idleTimeout`, the heartbeat or how tools are enabled.

## Symptom without the heartbeat

`enable_tools` reports success (`{"enabled":["tab_open_markdown"], … "call them on your next
turn"}`), but the tool is still not callable next turn — Claude Code answers *"No such tool
available"* and `ToolSearch select:mcp__monghoul__<tool>` returns *"No matching deferred tools
found"*. This happens only some of the time: it works right after connecting, then fails once the
session has been idle for a few minutes.

## The cause: the notification stream closes

Claude Code follows the notification. `enable_tools` → `RegisteredTool.enable()` →
`sendToolListChanged()` → `notifications/tools/list_changed`, and Claude Code re-reads `tools/list`
on that notification, after which the tool is callable.

The fault is in the delivery. Server→client notifications travel on the **standalone GET SSE
stream**. The MCP HTTP server runs on `Bun.serve({ idleTimeout: 255 })` (`transport.ts`), so the SSE
connection is closed after ~255s of inactivity. Once it closes:

- Claude Code does **not** promptly reopen it (gaps of 4 to 40 minutes with no SSE traffic), and
- when it eventually reconnects it sends `Last-Event-ID: null`, so even an `eventStore` can't replay.
  The SDK only replays when a `last-event-id` header is present. The priming event that would
  seed it is gated to protocol ≥ `2025-11-25`, which Claude Code did not negotiate when this was
  traced.

So a `tools/list_changed` fired while the stream is idle-closed is **silently dropped** — the client
never learns the list changed, and the enabled tool stays uncallable until the next reconnect.

## The heartbeat that keeps the stream open

A per-session heartbeat sends `tools/list_changed` every `MCP_SSE_KEEPALIVE_MS` (180s in
`transport.ts`; it must stay below the 255s `idleTimeout` in the same file). The timer starts in
`onsessioninitialized`. It stops when the session closes, in the stale-session sweep and when AI
access stops (`closeAllSessions`). Each beat writes to the SSE connection, so Bun does not see it as idle. The stream stays open, and
the notification of a real `enable_tools` or `disable_tools` call arrives. Each beat also makes the client read the tool list again,
so a missed change is repaired within one interval.

### Optional fallback: expose every tool at connect

The heartbeat can't keep open a stream that doesn't exist. For a client that never opens an SSE
notification stream at all, set `MONGHOUL_MCP_EXPOSE_ALL=1`. The function `shouldExposeAllTools()`
in `instructions.ts` reads it. The variable makes `createMCPServer` (`mcpServer.ts`) skip the initial disable loop. So all
tools are in the connect-time snapshot, and `disable_tools` becomes a no-op (`tools/metaTools.ts`).
A category the settings block stays disabled even then. Tools enabled on demand are the default.

## Constraints when changing this

- `MCP_SSE_KEEPALIVE_MS` **must** stay below the Bun `idleTimeout`, both in `transport.ts`, or the
  stream closes between beats.
- Always `clearInterval` the heartbeat on session close/expiry, or timers leak per session.
- The heartbeat is in the HTTP/session path (`handleMCPRequest`), so the in-memory unit tests don't cover it. Those tests are `src/sidecar/mcp/__tests__/mcpServerLazyTools.unit.test.ts`, which drive `createMCPServer` directly. To check it, trace the SSE `GET` and the `tools/list` calls against a short `idleTimeout`. With the heartbeat there is no silent gap, and `enable_tools` after a long idle is followed by a new `tools/list`.
