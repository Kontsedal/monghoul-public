---
title: MCP server, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/mcp/
  - src/sidecar/mcp/mcpServer.ts @e46bfe0ddc37
  - src/sidecar/mcp/mcpToolContext.ts @bbf3892177d0
  - src/sidecar/mcp/mcp.ts @a134e8f3d067
  - src/sidecar/mcp/access/mcpSettings.ts @9838bce41814
  - src/sidecar/mcp/access/mcpSettingsRepository.ts @493d2e55d858
  - src/sidecar/mcp/answers/toolAnswers.ts @b99a2c352604
  - src/sidecar/mcp/tools/workspace/uiTools.ts @d7ba5cf248b2
  - src/shared/mcp/mcpSessions.ts @dd4383b9a7f1
edges:
  - {type: uses, target: mcp-transport.md}
  - {type: uses, target: mcp-scope.md}
  - {type: uses, target: mcp-gate.md}
  - {type: uses, target: mcp-tools.md}
  - {type: uses, target: redis-ai-access.md}
  - {type: related, target: providers.md}
  - {type: related, target: sidecar-bootstrap.md}
  - {type: related, target: write-protection.md}
  - {type: related, target: ../flows/mcp-tool-call.md}
  - {type: related, target: ../flows/mcp-approval.md}
  - {type: related, target: ../flows/mcp-v2-catalog.md}
  - {type: related, target: ../pitfalls/trpc-and-mcp-share-one-runtime.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/access/__tests__/mcpSettings.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/access/__tests__/mcpSettingsRepository.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/v2Catalog.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# MCP server

Model Context Protocol (MCP) is the protocol through which an AI client calls the tools of another
program. Monghoul runs an MCP server in the sidecar, on its own HTTP port. An AI client uses it to
list connections, run queries, read results, and change tabs, panels, the sidebar and themes. Read
this page before you change a tool or what an assistant may do. It is the map of the MCP pages and
holds the rules that all of them share.

The trap: MCP and tRPC use the same instances of the provider runtime. A service or a write rule
that you add for one transport only gives the two transports different answers.

## Which page to open

| To change or understand | Open |
|---|---|
| The listener, the request checks, sessions, the SSE heartbeat, the token, what an MCP stop ends | [mcp-transport](mcp-transport.md) |
| The allowlist, the scope guard, the listings that hide rows, SQL that names another database, hidden values | [mcp-scope](mcp-scope.md) |
| The wrapper's order, tool switches, risk and permission rows, session trust, write protection, approvals, the audit trail, telemetry | [mcp-gate](mcp-gate.md) |
| The tool names, the groups, lazy exposure, the prompt, the 1.x names, the rules of single tools | [mcp-tools](mcp-tools.md) |
| What an assistant can read and write on a Redis connection | [redis-ai-access](redis-ai-access.md) |
| A call from client to answer | [mcp-tool-call](../flows/mcp-tool-call.md) |
| An approval: hold, decide, run, settle | [mcp-approval](../flows/mcp-approval.md) |
| `query_execute`, `operation_get`, `result_get`, `server_info`: operation IDs and answers | [mcp-v2-catalog](../flows/mcp-v2-catalog.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory or file | What it holds |
|---|---|
| `src/sidecar/mcp/` | The server: the transport, the wrapper, the gates, the settings, the audit trail. No barrel file: `app.ts` imports each module by name. |
| `src/sidecar/mcp/tools/` | One registrar a domain, and the helpers of the larger tools. |
| `src/sidecar/mcp/mcp.ts` | The tRPC router of the AI Access settings, the approvals and the activity reads. |
| `src/shared/mcp/` | What both sides share: the scope, the policy, the groups, the activity row, the 1.x names, the sessions. |
| `src/renderer/features/modals/system/mcpModal/` | The AI Access modal's controller: permissions, the switchboard, Limit access, the args mode. |
| `src/renderer/features/aiActivity/` | The AI Activity drawer, where the user answers an approval. |

## The rules every MCP page shares

- **One runtime.** `mcpDependencies` in `src/sidecar/app.ts` builds `MCPDependencies` from the
  provider runtime, so MCP and tRPC share one pool, one tunnel manager, one `QueryRunCoordinator`
  and one `ApprovalBroker`. A model that both transports need must reach `getRouter` and
  `mcpDependencies`. See [providers](providers.md).
- **A stop disposes nothing shared.** Stopping the MCP server closes the listener and the sessions
  and ends the unattended work of its generation. Only the graceful shutdown disposes the runtime.
- **Off by default and loaded late.** The SDK and the tool modules are slow to load. Therefore
  `MCPHttpHost.start` loads them with a dynamic `import()`, and only when MCP is on.
- **Settings are read per call.** The tools and the router share one `MCPSettingsManager`. Therefore
  a change of the policy, the scope or a switch applies to the next call. Only `enabled` and `port`
  restart the listener.
- **Strict inputs.** Each tool registers through `registerTool` with `z.strictObject`, so an
  unknown argument fails before the tool runs.
- **Tools answer, they do not throw.** A failure is an answer with `isError: true`. The shared
  answers are in `toolAnswers.ts`.
- **Fail closed.** A tool with no risk class is `destructive`, and a tool with no side reaches a
  `database`. An unreadable scope denies everything. With an unreadable token, the server refuses
  every request until the next launch. A damaged block list blocks everything it could block, and a
  damaged tool policy puts every row on Ask (`mcpSettingsSchema.ts`). A save leaves a damaged column
  alone until the user sends that field, and AI Access names it from `unreadable`.
- **Scope before approval.** The wrapper checks the scope before the policy, so a call out of
  scope does not reach an approval card. The card would name what the scope hides.
- **An assistant's work is marked.** A query tab and a toast that an assistant made carry
  `source: 'mcp'`, which shows the AI marker.

## The settings row

`mcp_settings` holds one row, and `MCPSettingsRepository.get` decides what a NULL column means. In a
row of an older version, a NULL `tool_policy` takes its value from the old review mode, and a NULL
`scope` denies everything. A fresh install gets these values:

| Setting | Fresh install | Read on |
|---|---|---|
| `enabled` | `false` | [mcp-transport](mcp-transport.md) |
| `token` | made on the first run, encrypted | [mcp-transport](mcp-transport.md) |
| `port` | `null`: a port the OS gives | [mcp-transport](mcp-transport.md) |
| `scope` | `{ mode: 'all' }` | [mcp-scope](mcp-scope.md) |
| `toolPolicy` | `workspace` allow, `appDelete` ask, `database` ask | [mcp-gate](mcp-gate.md) |
| `activityArgsMode` | `summary` | [mcp-gate](mcp-gate.md) |
| `blockedCategories`, `blockedTools`, `toolsToReview` | empty | [mcp-gate](mcp-gate.md), [mcp-tools](mcp-tools.md) |
| `skipQueryTabs` | `false` | [mcp-gate](mcp-gate.md) |

`mcp.updateSettings` drops an unknown group name and keeps an unknown tool name. An older
renderer writes back what it read, and it must not turn on a tool that it did not know.

## Tests

- Each folder under `src/sidecar/mcp/` has its own `__tests__/`. These tests check the tool lists:
  `src/sidecar/mcp/toolInfo/__tests__/toolRisk.unit.test.ts` boots the real server and checks that
  each registered tool has a risk class. `toolTouches.unit.test.ts` beside it checks that the side
  map covers the same tools. `src/sidecar/mcp/access/__tests__/toolBlocks.unit.test.ts` checks that
  the server registers exactly `TOOL_NAMES`.
- `src/sidecar/mcp/__tests__/mcpCopyDrift.unit.test.ts` checks the strings an assistant reads against retired
  names of controls.
- `../FEATURES.md` holds the user-facing description of AI Access.

## Related

- [providers](providers.md): the provider runtime both transports share
- [sidecar-bootstrap](sidecar-bootstrap.md): where `app.ts` builds the MCP dependencies
- [write-protection](write-protection.md): the protection that raises an approval
- [trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md): one runtime
