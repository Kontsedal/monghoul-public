---
title: An approved MCP query runs on a different path, so pass every parameter through both
type: pitfall
covers:
  - src/sidecar/mcp/tools/query/queryTools.ts @516dcb22fed7
  - src/sidecar/mcp/tools/query/mongoQueryExecute.ts @7c425adb4ad4
  - src/sidecar/query/mongodbTabs.ts @0a839453a49c
  - src/sidecar/providers/assistant/providerApprovals.ts @50231faf3f2f
  - src/shared/types.ts @4a404e55f71b
  - src/sidecar/workspace/workspaceRepository.ts @73aace176f90
  - src/sidecar/workspace/tabs/tabRowEncoder.ts @0aa6e6e47291
  - src/sidecar/workspace/tabs/tabRowDecoder.ts @b085269af036
edges:
  - {type: related, target: ../modules/mcp.md}
  - {type: related, target: trpc-and-mcp-share-one-runtime.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# An approved MCP query runs on a different path, so pass every parameter through both

`query_execute` is the MCP tool that runs an AI assistant's MongoDB query. It has **two** execution
routes, and the tool's own call stack holds only one of them. Read this page before you add an
option to the tool.

- **Direct**: the policy allows the call, so the tool runs it itself through
  `queryRunCoordinator.run(mongoRunInput(...))` and can hand it whatever options it likes. It runs
  in a tab the user can watch, or with no tab when the call asks for `headless`. The setting to skip
  query tabs makes `headless` the default.
- **Approved**: the call is gated, so the tool creates a tab, raises an approval, and answers
  `state: 'review-required'`. It never executes anything. When the user approves the card, the sidecar
  runs the stored tab itself, in `providerApprovals.approveAndExecute`. The renderer does not run
  the tab.

The second route is deliberate: an approved query keeps `fetch` in its sandbox, because the user ran
it. The trap: **the approval route never sees the tool call**. It reads the stored tab and nothing
else.

## What goes wrong

A parameter such as `resultLimit` that travels only in the tool's arguments works on the direct
route and is dropped on the approved one. The run then falls back to `connection.resultCap ??
DEFAULT_RESULT_CAP`. A caller that asks for 2 documents receives up to 1000, and the answer reports a
`resultLimit` the caller never sent.

This is easy to miss, because a call is gated only when the database tier is `ask` or write
protection holds the query. With the tier set to `allow` and no write protection, each call takes
the direct route, and the parameter works there. A fresh
install sets the tier to `ask` (`defaultMCPToolPolicy` in `src/shared/mcp/mcpApprovals.ts`), so the
approved route is the one a new user takes.

## The rule

**A per-call execution option must travel on the TAB, not in the tool's arguments alone.** The approved
route reads nothing else. `QueryTab.mcpResultLimit` is the pattern:

- written at creation in the review branch and in the direct branch that opens a tab, both in
  `mongoQueryExecute.ts`,
- named in `encodeTabData` in `tabRowEncoder.ts`, which `WorkspaceRepository.createTab` calls. A
  field missing there is silently dropped, see [db-tab-fields](../guides/db-tab-fields.md). It is
  also named in `tabRowDecoder.ts`'s Zod schema, which has a compile-time parity guard that fails `typecheck` if
  you forget,
- read as a fallback in `tab.execute`: `req.input.resultLimit ?? tab.mcpResultLimit`, so an
  explicit caller value still wins, and read in `approveAndExecute`, which has no caller value and
  uses `tab.mcpResultLimit` alone,
- **write-once**, kept out of `TAB_DATA_FIELDS` (in `tabRowEncoder.ts`) for the reason `origin` is. It records
  what the user approved, and an update that could raise it would widen a cap after the fact.

## The same rule for an Explain

`query_explain`'s analyze takes this review too, and the claim plans the stored text with
no Explain. So the review tab holds the text that runs, prefix and all: `EXPLAIN (ANALYZE, FORMAT
JSON) SELECT ...`, and the submitted digest covers that text. A tab that held the bare statement
would run the statement itself on approval, and answer rows where the assistant asked for a plan.

## How to check

Set the database tier to `ask` before testing anything about `query_execute`'s arguments. Under
`allow` the approved route runs only for a query that write protection holds.
