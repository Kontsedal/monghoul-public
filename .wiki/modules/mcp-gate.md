---
title: MCP call gate (blocks, permissions, approvals, the audit trail and telemetry)
type: module
covers:
  - src/sidecar/mcp/mcpServer.ts @e46bfe0ddc37
  - src/sidecar/mcp/mcpToolCall.ts @6ce255165d58
  - src/sidecar/mcp/access/toolBlocks.ts @ad4b13fa1ddc
  - src/sidecar/mcp/toolInfo/toolRisk.ts @55ddc05fd4c2
  - src/sidecar/mcp/toolInfo/toolTouches.ts @ff04e4d68450
  - src/shared/mcp/mcpApprovals.ts @2674f15e91f1
  - src/sidecar/mcp/access/sessionTrust.ts @570c43a5c530
  - src/sidecar/mcp/access/mcpWriteProtectionGuard.ts @dc42edb994e4
  - src/sidecar/mcp/access/mcpProviderGate.ts @02bc412f46de
  - src/sidecar/mcp/approval/approvalGate.ts @81c4be3383cf
  - src/sidecar/mcp/approval/approvalBroker.ts @cfec0c70a7e8
  - src/sidecar/mcp/approval/approvalExecution.ts @b1fd1b4aecda
  - src/sidecar/mcp/approval/approvalRevocation.ts @14269c817983
  - src/sidecar/mcp/approval/approvalRecords.ts @17270643f028
  - src/sidecar/mcp/approval/approvalContract.ts @35171da926dc
  - src/sidecar/mcp/answers/queryAnswer.ts @0dcc49f2a8c4
  - src/sidecar/providers/assistant/providerApprovals.ts @50231faf3f2f
  - src/sidecar/mcp/toolInfo/toolPresenters.ts @25b7c9c3df61
  - src/sidecar/mcp/toolInfo/toolSubjects.ts @d13b06f07343
  - src/sidecar/mcp/toolInfo/toolSummaries.ts @f17eb5fd82bf
  - src/sidecar/mcp/tools/query/queryTools.ts @516dcb22fed7
  - src/sidecar/mcp/tools/query/mongoQueryExecute.ts @7c425adb4ad4
  - src/sidecar/mcp/tools/query/queryOperations.ts @22ac2d5c9a4b
  - src/sidecar/mcp/mcp.ts @a134e8f3d067
  - src/sidecar/mcp/activity/mcpActivityModel.ts @32b2aef53a92
  - src/sidecar/mcp/activity/mcpActivityRepository.ts @07568ed6e87a
  - src/sidecar/mcp/activity/mcpArgsSummary.ts @47b2035bc783
  - src/sidecar/mcp/activity/trailEngine.ts @c348322f9c52
  - src/shared/mcp/mcpActivity.ts @851bc38fed6d
  - src/sidecar/mcp/tools/logTools.ts @9253c8aeaa1e
edges:
  - {type: uses, target: mcp.md}
  - {type: uses, target: mcp-scope.md}
  - {type: related, target: write-protection.md}
  - {type: related, target: ../flows/mcp-approval.md}
  - {type: related, target: ../flows/mcp-tool-call.md}
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/toolInfo/__tests__/toolRisk.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/toolInfo/__tests__/toolTouches.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/toolInfo/__tests__/toolPresenters.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/toolInfo/__tests__/toolSummaries.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/access/__tests__/toolBlocks.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/access/__tests__/sessionTrust.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/approval/__tests__/approvalTrust.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/mcp/approval/sessionTrustGrant.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/access/__tests__/mcpWriteProtectionGuard.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/approval/__tests__/approvalBroker.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/activity/__tests__/mcpActivityRepository.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/activity/__tests__/mcpArgsSummary.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# MCP call gate

This page covers what happens to a tool call between the transport and the tool's handler: the
user's tool switches, the permission rows, session trust, write protection and the approval. It also
covers the one audit row each call leaves. The scope check in the middle is on [mcp-scope](mcp-scope.md), and
the approval's full lifecycle is on [mcp-approval](../flows/mcp-approval.md). Read this page when a
tool is refused, asks when it must not, or leaves the wrong audit row.

The trap: the order of the checks is the security property. A blocked tool must not reveal through
a scope denial that a target exists. And a call out of scope must not reach an approval card that
would name the target.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/mcp/mcpServer.ts` | `createMCPServer` and the registration shim. |
| `src/sidecar/mcp/mcpToolCall.ts` | `invokeTool`, `SELF_GATED`, `NO_AUDIT_ON_SUCCESS`: one call's checks and its audit row. |
| `src/sidecar/mcp/access/toolBlocks.ts` | `toolBlockOf`: is this tool switched off. |
| `src/sidecar/mcp/toolInfo/toolRisk.ts` | `TOOL_RISK` and `riskOf`: read, write or destructive. |
| `src/sidecar/mcp/toolInfo/toolTouches.ts` | `TOOL_TOUCHES`, `touchesOf` and `tierOf`: Monghoul or a database. |
| `src/shared/mcp/mcpApprovals.ts` | `MCPToolPolicy`, `permissionTier`, `effectiveDecision`, the defaults. |
| `src/sidecar/mcp/access/sessionTrust.ts` | "Approve, and stop asking" for one session, in memory. |
| `src/sidecar/mcp/access/mcpWriteProtectionGuard.ts` | Does the call write into a write-protected target. |
| `src/sidecar/mcp/approval/approvalGate.ts` | The per-session adapter that holds a call and maps the decision. |
| `src/sidecar/mcp/approval/approvalBroker.ts` | The approvals: hold, poll, decide, expire. One per provider runtime. |
| `src/sidecar/mcp/approval/approvalExecution.ts` | The one run of an approved request: `runApproved` and `claimQuery`. |
| `src/sidecar/mcp/approval/approvalRevocation.ts` | The refusals of many waiting requests at once. |
| `src/sidecar/mcp/toolInfo/toolPresenters.ts` | The copy of an approval card. |
| `src/sidecar/mcp/activity/mcpActivityModel.ts`, `mcpActivityRepository.ts` | The audit trail's writes and its SQL. |
| `src/sidecar/mcp/activity/mcpArgsSummary.ts` | What the trail keeps of a call's arguments. |

## The order of a call

`invokeTool` wraps each handler. It reads the transport generation first, before any await, then:

1. **Block.** A tool the user switched off answers `TOOL_BLOCKED`, a blocked group answers
   `CATEGORY_BLOCKED`. The row's outcome is `denied_scope`.
2. **Scope.** `scope.rejectOutOfScope` refuses an out-of-scope target, with the outcome
   `denied_scope`. See [mcp-scope](mcp-scope.md).
3. **Provider.** `providerRefusal` answers `PROVIDER_UNAVAILABLE` for an engine this build does
   not register, and `CAPABILITY_UNAVAILABLE` for an engine the tool does not serve. It comes after
   the scope, so a hidden connection does not reveal its engine, and before the gate, so no card
   is raised and no client opens.
4. **Write protection.** `writeProtection.check` says whether the target is protected. It
   refuses nothing.
5. **Policy.** `effectiveDecision(toolPolicy, name, tierOf(name))`, read per call. Session trust
   turns an `ask` into `allow`. A protected target always gives `ask`.
6. **Gate or handler.** An `ask` goes to `approvalGate`, except for `query_execute` and
   `query_explain`, which gate themselves (`SELF_GATED`). Any other call runs the handler.
   `query_explain` is a read, and its analyze asks by `query_execute`'s policy for a read.
7. **Audit row.** Exactly one row, whose outcome is the tool's `isError` and not the HTTP status.

- A refusal of `query_execute` or `query_explain` before its handler answers in the `rejected`
  state with a code. `query_explain`'s answer has its `version` too.
  Other tools answer a JSON error.
- Tools answer and do not throw. A thrown error is recorded as `error`. A provider error is
  answered with its code, and any other error goes to the SDK.
- The registration shim gives each tool a strict input (`z.strictObject`). An unknown argument
  fails in the SDK before the wrapper, so it leaves no audit row.

## Tool switches

- `toolBlockOf` answers `unreadable` for a blocked tool while either stored list is damaged, so
  the assistant hears that the switches cannot be read, not that the user decided.
- `toolBlockOf` reads the group switch `blockedCategories` first, then the tool switch
  `blockedTools`. When the group is off the answer names the group, because the tool's answer
  says that the rest of the group still works.
- Its readers: the session start, which hides a blocked tool, and the call check. Also
  `discover_tools`, `enable_tools`, `server_info` and the reachable count of `mcp.listPermissionTiers`.
  Also the rejection of waiting requests, the run of an approved call, and `runAccess` of
  `mcpSettings.ts`.
- The call check is needed beside the hidden handle, because a session that started before the
  block keeps its handle, and `tools/list_changed` does not reach it reliably.
- The settings screen offers no switch for the essentials and meta groups, but a stored name of
  one of their tools still blocks that tool.
- `MONGHOUL_MCP_EXPOSE_ALL` does not show a blocked tool.

## Risk and the permission rows

- `TOOL_RISK` gives each tool a class: 44 read, 45 write and 9 destructive.
  `src/sidecar/mcp/toolInfo/__tests__/toolRisk.unit.test.ts` pins the counts, so a change of class is a decision.
- The destructive tools are `query_execute`, `profile_delete`, `activity_clear`,
  `operation_cancel`, `mongodb_collection_copy`, `mongodb_database_copy`, `theme_delete`,
  `favorite_remove` and `sidebar_node_remove`.
- `riskOf` fails closed: a tool with no row is `destructive`. A tool with no category stays
  enabled. A missed category costs some context, and a missed risk class costs a gate.
- `TOOL_TOUCHES` says whose data a call lands on: `monghoul` or `database`. `database` means the
  call queries, copies, dials or stops work on a server. `touchesOf` fails closed to `database`.
- `permissionTier` crosses the two. The settings have one row for each tier, and the gate reads
  `tierOf`, not `riskOf`:

| | Reversible | Permanent |
|---|---|---|
| Monghoul | `workspace` (43 tools) | `appDelete` (4 tools) |
| A database | `database` (2 tools) | `database` (5 tools) |

- A read has no tier and never asks, because the scope already bounds it.
- `profile_delete`, `profile_create` and `profile_test` are `database`. They destroy or store the
  credentials of a host, and the last two dial a host the caller chose. `operation_cancel` is
  `database`. `activity_clear` is `monghoul`, because the rows it deletes are Monghoul's.
- Without the split, a user who wants no question about a sidebar folder would have to un-gate
  `mongodb_database_copy` too.

## The tool policy

- `toolPolicy` holds `workspace`, `appDelete` and `database`, each `allow` or `ask`, and an
  optional `toolOverrides` map. An override wins over its tier in both directions.
- A fresh install gets `{ workspace: 'allow', appDelete: 'ask', database: 'ask' }`.
- A row with no policy derives one from the old `reviewModeEnabled` column: on asks for the two
  permanent rows, off allows all. `save` keeps that column equal to `toolPolicy.database ===
  'ask'`. `mcp.updateSettings` does not take `reviewModeEnabled`.
- A `toolPolicy` that `save` gets with no `toolOverrides` key keeps the stored map. `{}` clears it.
  A writer that removes one override sends the map with that entry gone.
- The switchboard's dropdown for one tool writes an override. Its Default deletes the entry, so the
  tool follows its row again.
- `MCPCategoryTool` carries a `tier` that the server computes, so the renderer does not derive the
  cross a second time.

## Session trust and write protection

- "Approve, and stop asking this session" lives in memory, keyed by the MCP session
  (`sessionTrust.ts`). It ends with the session and with an MCP stop, and it cannot be made
  durable. It applies to an approval only, never to a rejection.
- The broker is the one writer of session trust. `mcp.resolveApproval` passes `trustForSession`
  to `resolve`, which grants it inside the approve that took effect, before the waiting call
  resumes. A click on a settled request grants nothing, and neither does a destructive call, a
  protected target or a query review.
- Session trust widens the policy step only. The block list and the scope run first on every call,
  and a protected target always asks. Trust ends with the session, a `DELETE`, the idle sweep, or
  an MCP stop (`closeAllSessions`).
- A saved `toolPolicy` drops the trust of each tool whose row or override changed
  (`forgetToolTrust`, called from `mcp.updateSettings`). A tool the user sets back to Ask asks on
  its next call. A change to another row keeps the grant. The scope and the protection need no
  revoke, because both run before the policy step on every call.
- A call into a write-protected target always asks, whatever the policy says, and session trust
  cannot cover it. The card names the protection, and the user ticks a box before the button acts.
- The guard asks and does not refuse. With a refusal, an assistant could never write to a protected
  connection, and the app would offer the user no way to say yes.
- An approved call checks the tool switch, the scope and the protection again when it runs. A
  tool switched off, or a target that became protected or protected differently, during the review
  runs nothing. Switching a tool or group off also rejects its waiting requests at once
  (`rejectBlocked`, called from `mcp.updateSettings`).
- `profile_list` reports `writeProtection` for a protected connection. No tool writes the
  setting. The rules of what it names are on [write-protection](write-protection.md).

## query_execute and its tab

- `query_execute` gates itself, because its review is a tab the user reads and can edit. Its
  review asks when the policy asks or the target is protected.
- With no review, `presentation.mode` decides: `tab` opens a query tab, and `headless` runs with
  no tab. With no mode, the saved `skipQueryTabs` decides.
- The mode is read below the gate. Each call that needs a review has taken the review branch
  first, so `headless` removes a tab and never a decision.
- A headless run goes through `QueryRunCoordinator.run` with no `tabId`. It has the MCP sandbox
  with `fetch` withdrawn, the same write guard and the same operation-log row.
- An operation the registry refuses (`REQUEST_CONFLICT`, `PROVIDER_BUSY`, `OPERATION_EXPIRED`)
  answers in the `rejected` state with `error.code`.
- `result_get` and `operation_get` read the result by its operation ID, not from the tab. As a
  result, a later Run by the user cannot change what the assistant is told.
- `skipQueryTabs` is off on a fresh install, and a NULL column reads as off. The app shows an
  assistant's queries as tabs, and this switch opts out of that.
- The answers and the four states are on [mcp-v2-catalog](../flows/mcp-v2-catalog.md).

## Approvals

- A gated call waits up to 55 seconds for a decision (`DEFAULT_HOLD_MS`), then answers
  `pending_approval` for the assistant to poll. A request expires after 10 minutes
  (`DEFAULT_TTL_MS`). The broker holds 25 pending requests at most (`MAX_PENDING`).
- A request with an operation ID that the broker holds answers that request again when its
  `submittedDigest` matches. Any other input under that ID throws `RequestConflictError`.
- `mcp.resolveApproval` cannot approve a query review: the claim in the tab approves and runs it in
  one step (`claimQuery`). `mcp.rejectAllApprovals` declines all that wait.
- The card's copy comes from `toolPresenters.ts`: a title, a consequence and a verb, built from
  the redacted arguments, so a title cannot name a value the trail withheld. Its copy never says a
  risk class, and the test fails a presenter that does. A tool with no presenter answers `null`.
- `toolSubjects.ts` names the subject of a tool that takes only an ID, before the handler runs,
  because four of those tools delete their subject.
- `toolSummaries.ts` gives the switchboard one line a tool: the presenter's title for a gated
  tool, and a written line for a read.

## The audit trail

- `mcp_activity` is a SQLite table of its own. It has no CHECK constraint and no foreign key on
  `connection_id`, so "connection not found" can be recorded.
- It keeps 1000 rows (`MCP_ACTIVITY_RETENTION`), and the user cannot change it. The sweep keeps a
  `pending` row, because its decision settles that row by its ID. `rowid` breaks a tie.
- One row a call: the `session_init`, an allowed call, a denial, and the `pending` row of a gated
  call, which its decision settles in place. The renderer upserts by `id`.
- A successful `operation_get` or `result_get` writes no row (`NO_AUDIT_ON_SUCCESS`). One held
  approval makes many polls, and their rows would push other calls out of the trail. A failed poll is recorded.
- The row is awaited before the tool answers, so "run it, then read the log" sees it.
- `activity_clear` clears the operation log, not this table. No MCP tool can erase the trail.
  The Logs modal's AI view reads it through `mcp.getActivity`, and `mcp.clearActivity` clears it.
- A tool filter matches the tool's whole `toolFamily`, so a row recorded under a 1.x name matches.
- A row can carry `operationId` and `submittedDigest`, set on the `pending` row. The claim of a
  query review adds `executedDigest` and `modifiedByUser`. The two digests have different
  encodings, so a reader does not infer the edit from them.
- At startup, before MCP starts, `expireStalePending` sets each `pending` row to `expired` with
  `STALE_PENDING_TEXT`, because the broker is in memory. The row keeps its decision.
- A handler reports the tab or operation-log row it made through `mcpActivityContext.ts`.

## What the trail keeps of the arguments

| Mode | Targets | Query code | Everything else |
|---|---|---|---|
| `metadata` | verbatim | its size only | its shape |
| `summary` (default) | verbatim | verbatim, cut at 10 KiB | its shape |
| `full` | verbatim | verbatim, cut at 10 KiB | verbatim, with the denylist |

- A key that matches `SECRET_KEY` (`uri`, `password`, `token`, `secret` and the like) is
  `[redacted]` in each mode, at any depth. `full` is more detail, not consent to store secrets.
- A target value is cut at 200 characters and 20 items. The `full` blob is cut at 32 KiB.
- The code of `query_execute`, `query_explain`, `workspace_open`, `workspace_update` and `favorite_save` is
  redacted by its engine. `trailEngineOf` looks the engine up from the connection or the tab. An
  engine it cannot find keeps the code's size only, because SQL's rules would keep a Redis `AUTH`.
- `full` blanks each query parameter's value.

## Telemetry

The events are in [telemetry-tracking](../guides/telemetry-tracking.md).

- `mcp:toggled`: the user turned MCP on or off.
- `mcp:session_started`: a client opened a session.
- `mcp:tool_called`: the wrapper sends it for each call, with the tool's own `success`.
- `mcp:approval_requested`, `mcp:approval_resolved`, `mcp:approval_expired`: `approvalBroker.ts`
  sends them. `approvalExecution.ts` sends the resolved event of a claimed query review.

## How to change the common things

- **Make a tool ask.** Give it a class in `toolRisk.ts` and a side in `toolTouches.ts`, and update
  the counts in `toolRisk.unit.test.ts`. The wrapper gates it with no other change.
- **Move a tool to another permission row.** Check which half is wrong first: the row is the cross
  of `toolRisk.ts` and `toolTouches.ts`.
- **Improve an approval's words.** Add or edit the presenter in `toolPresenters.ts`. The test fails
  a gated tool with no presenter.
- **Keep a new argument in the trail.** Add its name to `TARGET_KEYS` in `mcpArgsSummary.ts`, or to
  `TARGET_ARGS` when it names a connection.

## Related

- [mcp](mcp.md): the map of the MCP pages
- [mcp-scope](mcp-scope.md): the scope check
- [mcp-approval](../flows/mcp-approval.md): hold, decide, run, settle
- [mcp-tool-call](../flows/mcp-tool-call.md): a call from client to answer
- [write-protection](write-protection.md): what a protected target is
- [logs-modal](logs-modal.md): the AI view of the trail
