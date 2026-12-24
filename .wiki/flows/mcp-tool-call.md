---
title: MCP tool call (AI client → app)
type: flow
covers:
  - src/sidecar/mcp/mcpServer.ts @e46bfe0ddc37
  - src/sidecar/mcp/mcpToolCall.ts @6ce255165d58
  - src/sidecar/mcp/access/mcpSettings.ts @9838bce41814
  - src/sidecar/mcp/transport/mcpHttpHost.ts @d92c3d77257a
  - src/sidecar/mcp/transport/transport.ts @5ae2a6cca50a
  - src/sidecar/mcp/toolInfo/toolCategories.ts @4ea79a4a990c
  - src/sidecar/mcp/tools/serverInfoTool.ts @1ae8a3995689
  - src/sidecar/mcp/approval/approvalBroker.ts @cfec0c70a7e8
  - src/sidecar/mcp/activity/mcpActivityModel.ts @32b2aef53a92
  - src/sidecar/mcp/mcp.ts @a134e8f3d067
  - src/sidecar/app.ts @ba9512107000
edges:
  - {type: uses, target: ../modules/mcp.md}
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
  - {type: related, target: ../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md}
  - {type: related, target: mcp-approval.md}
  - {type: related, target: mcp-v2-catalog.md}
last_verified: 2026-12-22
confidence: high
---

# MCP tool call (AI client → app)

An AI client, such as Claude Code, can use the app through its MCP server (the Model Context
Protocol), which runs inside the sidecar. This page follows one call that needs no approval, from
the client to the answer. Read it before you add a tool or change what a call checks. The trap: a
tool outside the first groups stays hidden until the client turns it on, and a client that lost its
event stream never learns that it is there.

## Steps

1. **The user turns MCP on** in the AI Access settings (`mcpModal`). The controller calls
   `trpc.mcp.updateSettings` with `enabled: true`.
2. **`MCPHttpHost.start()` starts the server** (`src/sidecar/mcp/transport/mcpHttpHost.ts`). It binds the saved
   port. When that port is taken, it logs a warning and binds a port the OS picks, and it does not
   write that port back to the settings. `MCPSettingsManager` holds the settings, and
   `MCPSettingsRepository` stores them. A setting that cannot be read acts at its strictest until
   the user saves it again.
3. **The AI client connects** to `http://127.0.0.1:<port>/mcp` and opens a session. Telemetry:
   `mcp:session_started`.
4. **The server lists its tools, lazily.** The server registers each tool of `TOOL_NAMES`. The first
   `tools/list` shows only the tools of the `essentials` and `meta` groups
   (`TOOL_CATEGORIES` in `toolCategories.ts`). The others stay hidden until the client calls
   `enable_tools`. A tool the user blocked stays hidden in every case. `server_info` lists the tools
   the user allows, and `renamedTools` maps each 1.x tool name to the tools that replace it.
5. **The AI client calls a tool**, for example `query_execute`, `sidebar_reveal`, `toast_show`,
   `profile_list`, `pin_set` or `chart_set`. The server's instructions (`instructions.ts`) describe
   the groups.
6. **The wrapper in `mcpToolCall.ts` checks the call**: the block, the scope, the provider gate,
   write protection, the policy and the approval gate. Then it runs the tool, which usually calls the same service or tRPC
   procedure that the renderer uses. Each tool registers through `registerTool` with a strict input
   schema (`z.strictObject`). The SDK refuses an unknown or malformed argument before the wrapper
   runs, so that call has no audit row. The guards read a flat view of the arguments
   (`toolArgsView` in `mcpTargetArgs.ts`), so they see the target of a `query_execute` request.
7. **The server answers the client.**
   - Telemetry: `mcp:tool_called` with the tool name, and `success` from the tool result's
     `isError`. The HTTP status is 200 for a failed call too, so the status cannot tell success.
   - Audit: the wrapper writes one `mcp_activity` row for each call, scope denials included,
     through `MCPActivityModel`. A successful `operation_get` or `result_get` gets no row, so polls
     do not evict destructive calls from the trail. For a gated call, `approvalBroker` opens the row as `pending`, and
     the decision settles it in place. A query review settles it with its own run. See
     [flows/mcp-approval](mcp-approval.md). The row carries the operation ID and the digests. At
     startup, `app.ts` marks a row that a quit left `pending` as `expired`.

## Why it works beside the renderer

- A tool calls the same code as the renderer, so there is no second command surface to keep.
- The same checks apply to both. `profile_create` and the tRPC `providerProfiles.create` both call
  `ProviderProfilesService.create`, so a taken name fails the same way. The tool answers with an
  `isError` reply that carries the check's message.
- Telemetry names the tool (`mcp:tool_called`), so the AI's use stays apart from the user's.

## What the user sees

- The user sees each change in the window as it happens. Tabs, the sidebar, modals and toasts
  update through the sidecar's server-push events and the renderer's query invalidations.
- The tools with a visible effect (`toast_show`, `sidebar_reveal`, `tab_activate`) are how an AI
  shows the user what it does.

## Failure modes

- **A lazily enabled tool needs a live SSE stream.** `enable_tools` sends
  `notifications/tools/list_changed`, and Claude Code reads `tools/list` again on it, but only while
  the standalone SSE stream is open. Bun closes an idle stream after 255 s (`idleTimeout` in
  `transport.ts`), so a change sent in the gap is lost and the tool stays uncallable. A heartbeat
  for each session every 180 s (`MCP_SSE_KEEPALIVE_MS`, a constant in `transport.ts`) keeps the
  stream open. `MONGHOUL_MCP_EXPOSE_ALL=1` shows every allowed tool from the start. The root cause
  is on [pitfalls/mcp-lazy-tools-not-callable-in-claude-code](../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md).
- **A taken port.** The server binds another port, and the settings panel shows a port warning
  because the saved port and the active port differ. A client configured with the saved port
  cannot connect until the user frees the port or updates the client.
- **No port at all.** When the saved port and a free port both fail, the host reports the state
  `failed` with the reason. A toast says to open AI Access for the reason and Retry.

## Related

- [modules/mcp](../modules/mcp.md)
- [flows/mcp-v2-catalog](mcp-v2-catalog.md): the v2 tool contract
- [guides/telemetry-tracking](../guides/telemetry-tracking.md): the `mcp:*` events
