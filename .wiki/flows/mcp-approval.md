---
title: MCP approval (gated tool call → decision → audit)
type: flow
covers:
  - src/sidecar/mcp/approval/approvalBroker.ts @cfec0c70a7e8
  - src/sidecar/mcp/approval/approvalExecution.ts @b1fd1b4aecda
  - src/sidecar/mcp/approval/approvalRevocation.ts @14269c817983
  - src/sidecar/mcp/approval/approvalRecords.ts @17270643f028
  - src/sidecar/mcp/approval/approvalGate.ts @81c4be3383cf
  - src/sidecar/mcp/transport/transportGeneration.ts @baa0d22aa3e1
  - src/sidecar/mcp/mcpServer.ts @e46bfe0ddc37
  - src/sidecar/mcp/mcpToolCall.ts @6ce255165d58
  - src/sidecar/mcp/transport/mcpSessionRegistry.ts @eb6b07df6f66
  - src/sidecar/mcp/toolInfo/toolRisk.ts @55ddc05fd4c2
  - src/sidecar/mcp/toolInfo/toolPresenters.ts @25b7c9c3df61
  - src/sidecar/mcp/toolInfo/toolTouches.ts @ff04e4d68450
  - src/sidecar/mcp/tools/query/queryTools.ts @516dcb22fed7
  - src/sidecar/mcp/tools/query/mongoQueryExecute.ts @7c425adb4ad4
  - src/sidecar/mcp/tools/query/queryOperations.ts @22ac2d5c9a4b
  - src/sidecar/mcp/tools/workspace/tabTools.ts @c4d7e400adf3
  - src/sidecar/mcp/tools/workspace/tabRequestTools.ts @a81889cfd2a9
  - src/sidecar/mcp/tools/query/queryReviews.ts @8d14cf2d4728
  - src/sidecar/providers/sql/sqlApprovals.ts @7071cb9c666b
  - src/shared/providers/sql/sqlReviewDigest.ts @8629ba7f0918
  - src/sidecar/mcp/answers/queryAnswer.ts @0dcc49f2a8c4
  - src/sidecar/providers/assistant/providerApprovals.ts @50231faf3f2f
  - src/sidecar/providers/run/runAuthorization.ts @64db2d672a6b
  - src/sidecar/mcp/tools/operationTools.ts @8da79ed21f8f
  - src/sidecar/mcp/answers/operationAnswers.ts @6db99348699d
  - src/shared/mcp/mcpApprovals.ts @2674f15e91f1
  - src/renderer/features/aiActivity/mcpActivity.approvals.ts @703d00204383
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
  - src/renderer/data/serverPush/serverPush.mcp.ts @f85e96957fb5
  - src/sidecar/mcp/approval/approvalContract.ts @35171da926dc
  - src/sidecar/mcp/tools/query/sqlQueryExecute.ts @5cb268426a46
  - src/sidecar/providers/redis/assistant/redisApprovals.ts @5d70d313acd3
edges:
  - {type: uses, target: ../modules/mcp.md}
  - {type: related, target: mcp-tool-call.md}
  - {type: related, target: mcp-v2-catalog.md}
  - {type: related, target: ../decisions/event-bus-atomic-events.md}
  - {type: related, target: ../pitfalls/trpc-and-mcp-share-one-runtime.md}
  - {type: documented-in, target: ../guides/telemetry-tracking.md}
last_verified: 2026-12-22
confidence: high
---

# MCP approval (gated tool call → decision → audit)

An AI client can call the app's tools over MCP (the Model Context Protocol), and a user can set a
tool to Ask. This page covers what happens between such a call and its answer. Read it before you
change a gate, a review or the audit trail. The trap: a query under review runs only through its
approval, so any new way to run a tab's code must refuse a tab under review.

A gated call has two paths. The card path covers every gated tool except `query_execute` and
`query_explain`. The tab path covers `query_execute` for MongoDB, the SQL engines and Redis, and the
analyze of `query_explain` for the SQL engines. The ungated path is
[flows/mcp-tool-call](mcp-tool-call.md).

## The pipeline, in order

Every tool call passes the wrapper `invokeTool` in `src/sidecar/mcp/mcpToolCall.ts`. The order of
its stages is a security property.

1. **Tool switch.** `toolBlockOf` refuses a tool or a category that the user switched off. It runs
   first, so a blocked call reveals no target.
2. **Scope gate.** `scope.rejectOutOfScope(args)`. A denial records `denied_scope` and returns.
   A scope-denied call must not reach the approval UI. The allowlist is a settled decision that no
   click may overrule, and the card would name the target that the scope hides.
3. **Provider check.** `providerRefusal` refuses a tool that the connection's engine does not have.
   It runs after the scope gate, so an out-of-scope connection does not reveal its engine.
4. **Policy gate.** `effectiveDecision(mcpSettings.get().toolPolicy, name, tierOf(name))`
   (`src/shared/mcp/mcpApprovals.ts`, `src/sidecar/mcp/toolInfo/toolTouches.ts`, `src/sidecar/mcp/toolInfo/toolRisk.ts`).
   The tier is the risk class crossed with whose data the tool touches. A read is always `allow`.
   The policy is read per call, so a settings change lands on the next call. `ask` hands the call
   to the approval gate, unless the tool is in `SELF_GATED` (`query_execute` and `query_explain`).
   Those tools raise their own tab-shaped approval. A write-protected target asks whatever the
   policy says.
5. **Handler, then one audit row.** The outcome comes from the `isError` of the tool, never from
   the HTTP status.

## A retry does not become a second card

`broker.request` fingerprints every request: `kind`, `toolName`, `sessionId` and a key-sorted
serialisation of the raw arguments. When an entry with that fingerprint is still `pending`, the
broker returns that approval with `coalesced: true`. It opens no second approval, emits no event,
writes no audit row and adds nothing to the queue.

The hold window turns into a poll for a client that calls `operation_get` again, so a retry would
cost the user one card for each call. A run of identical cards teaches people to answer without
reading. The collapse is safe for three reasons:

- Only an unanswered request collapses. After a decision, the next identical call is a new ask.
- The session is in the fingerprint, so two assistants asking for one thing stay two asks.
- The card the user sees is the card the operation runs from. Nothing is hidden.

These mechanics hold it up:

- **`holders` is a count, not a flag** (`waitForDecision` in `src/sidecar/mcp/approval/approvalBroker.ts`). More than one
  caller can wait on one approval. The first caller to time out must not tell the broker that
  no caller holds, because that decides inline or fire-and-forget execution.
- **`runApproved` awaits the run in flight** (`runApproved` in `src/sidecar/mcp/approval/approvalExecution.ts`). A caller
  that arrives after `executionClaimed` awaits `entry.executing`. It does not read a `result` that
  does not exist yet.

A coalesced call writes no audit row of its own. One operation has one row, settled by the single
decision. Telemetry shows the retry: `mcp:approval_requested` carries `coalesced: true`, and the
broker logs the repeat count at info level. A request that names its own operation ID (the tab
path) does not use the fingerprint. The broker matches it by operation ID and `submittedDigest`.

## The card path (kind `tool`)

`approvalGate.gate` (`src/sidecar/mcp/approval/approvalGate.ts`) builds the request from the same redacted
summary that the audit trail keeps, so a card and a log row never disagree about what was asked.
`broker.request` opens a `pending` activity row, emits `mcp:approval-requested` and starts the TTL
timer. The card names its connection with `profileName`, which reads the profiles of every
provider.

Two sentences leave the gate, for two audiences:

- `describe()` builds the sentence for the model, for example "An AI assistant wants to clone
  database on Production." `operation_get` returns it.
- `presentTool` (`src/sidecar/mcp/toolInfo/toolPresenters.ts`) builds the sentence for the human: an action
  title, a consequence and a confirmation verb. They ride on `MCPApprovalSummary.presentation`.
  `presentTool` reads the redacted preview, so it cannot name a value that the trail withheld.
  A tool with no presenter answers `null`, and the card shows the sentence for the model.

**The hold window** is `approvalHoldMs()` in `src/sidecar/mcp/approval/approvalContract.ts`, 55 s by default.
It stays under the 60 s default request timeout of the SDK client, so a prompt decision returns the
real result on the original call. Progress pings go out every 15 s, only when the client sent
`_meta.progressToken`. They carry no `relatedRequestId`. Under `enableJsonResponse: true` the
transport drops a notification that has one. Without it, the ping rides the standalone GET SSE
stream that the 180 s keepalive (`MCP_SSE_KEEPALIVE_MS` in `src/sidecar/mcp/transport/transport.ts`) holds open.
Two cases in `tests/integration/mcp/transport/transport.integration.test.ts` pin this over real HTTP. The in-memory
transport cannot see it, because it delivers every notification on one channel.

Each decision gives one answer, as JSON in a text block, so the tool error contract holds:

| Outcome | Answer to the model |
|---|---|
| approved while holding | the real result of the tool, executed inline |
| rejected | `isError`, `status: 'rejected'` and "do not retry" |
| expired | `isError`, `status: 'expired'` and nothing ran |
| hold elapsed | `status: 'pending_approval'` with the id and the poll cadence, not an error |
| detached (client cancelled) | the approval stays pending and the card stays up |

**Deferred execution.** When the user approves and no caller holds, the broker runs the thunk
fire-and-forget and stores the result for `operation_get`. The thunk re-checks the tool switch, the
scope and the write protection at execution time, because an approval can outlive the settings it
was asked under. It asks `isBlocked` (`toolBlockOf` on the saved settings) first, so a blocked tool
reveals no target, then `scope.rejectOutOfScope`, then `writeProtection.check`. A tool switched off
after the approval answers `BLOCKED_DURING_REVIEW_TEXT` and runs nothing. The card showed the user a
protection notice or none. When the protection that applies now differs from the card's (none
before, or another `target` or `scope`), the thunk runs nothing. It answers an error with
`PROTECTION_CHANGED_TEXT`, so the assistant asks again and the user sees the new protection. A
protection that is gone since the card does not stop the call. `executionClaimed` makes inline and
deferred execution mutually exclusive, so the operation runs once.

**An operation ID for each gated call.** A gated call that is not a query gets an operation ID from
`newOperationId` in `approvalGate.ts`. The pending answer and `operation_get` show it, and the
broker keeps an index from operation ID to approval (`findByOperationId`). The broker writes its
two audit rows (the pending row and the capacity refusal) through `approvalRecords.ts`.

**`operation_get`** (`src/sidecar/mcp/tools/operationTools.ts`) answers by operation ID. It is in the
`essentials` category, so a session lists it from the start.

- A pending request answers `awaiting-review` with the summary and the arguments preview.
- A rejected or expired request answers an `isError` result with `REVIEW_REJECTED` or
  `REVIEW_EXPIRED`.
- A gated tool that is not a query returns its stored answer, or `running` until it exists.
- A query reads `operationResults`: `running`, `awaiting-review`, `completed` (read the result
  with `result_get`), `rejected`, `expired` or `unknown`.
- With no id, it lists the pending and recent requests, filtered by the access scope. That is the
  recovery path for a client whose call timed out on its side. The list is not filtered by session,
  because the bearer token is the trust boundary and the transport mints new session ids on
  auto-recovery.

## The tab path (kind `query`)

`query_execute` and `query_explain` are in `SELF_GATED` so that their approval is readable. The review half is one module
for every engine: `heldReviewAnswer` answers a retry of an ID that a review holds, and
`openQueryReview` opens a new review (`src/sidecar/mcp/tools/query/queryReviews.ts`). MongoDB's branch is in
`tools/query/mongoQueryExecute.ts`, SQL's in `tools/query/sqlQueryExecute.ts` and Redis's in
`tools/query/redisQueryExecute.ts`. `tools/query/queryOperations.ts` holds what they and `query_explain` share
for one operation ID: `exclusiveSetup`, `settledWithin` and `operationAnswer`.
Each branch calls the same two functions and passes its own tab.

The tool puts the connection-existence check first. Then it asks two questions before the tab
exists, because an unused review tab is one the user has to notice and close:

1. `checkClientId` and `findByOperationId`. A retry with the ID of a review that still waits, and
   the same `submittedDigest`, reuses the open tab and holds that review again. Another digest
   under a held ID answers `REQUEST_CONFLICT`. So does a retry with another `resultLimit`.
2. `hasCapacity`. A full queue is refused before anything is built.

`query_execute` requires the assistant to name the operation ID, `<generation>.<part>`. Calls with
one operation ID run their setup one after the other (`exclusiveSetup`), so two calls that arrive
together open one tab. One call has one deadline: the hold (`maxMs` on `approvals.hold`) and the
wait for the run share it, so a call never waits longer than its `waitMs`.

The tool creates the review tab (`source: 'mcp'`). It sets `ownsAuditRow: true` with
`setMCPActivityContext`, so the wrapper stands down. It sends the broker request with no thunk,
because the broker never runs a query. The request carries:

- `operationId`, the ID of the client, reserved by `queryRunCoordinator.reserveClientReview()`.
  The registry holds it as a `pending` entry that counts toward its bound and blocks a rotation.
  The tool reserves the ID before it opens the tab, so a full registry (`ProviderBusyError`)
  answers the assistant and opens no tab. A retry that attaches to a waiting review reserves
  nothing. The registry rules are in [modules/query-run-coordinator](../modules/query-run-coordinator.md).
- `clientOperationId: true`, which keeps the request out of the fingerprint.
- `configRevision`, the revision of the profile at request time.
- `submittedDigest`, the digest of the code the assistant sent.
- `onRefused`, which the broker calls once when the request is rejected or expires. It calls
  `releaseReview`, so the ID stays as a tombstone and never runs (`OPERATION_EXPIRED`). A request
  that coalesced, or that was refused at capacity, releases its ID at once.

After the request, the call holds like any gated call (`approvals.hold`). An approval inside the
hold waits up to `waitMs` for the run and answers `completed`. A rejection answers `rejected` with
`REVIEW_REJECTED`, and an expiry with `REVIEW_EXPIRED`. When the hold ends with no decision, the
answer is `review-required` with the `approvalId`, the `tabId` and `expiresAt`. The states are in
[flows/mcp-v2-catalog](mcp-v2-catalog.md). A completed answer carries `review`: the approval ID,
`modifiedByUser` and the two digests (`reviewOf` in `operationAnswers.ts`). `boundedAnswer` cuts the
answer to the wire limit. It projects the result again with a smaller budget before it leaves the
result out.

The `skipQueryTabs` setting cannot reach any of this. The tools read it after the gate decided, so
a query that the policy sends to `ask` always opens the review tab that the card points at. An
approval with no tab would be a decision about code that the user cannot read.

### While a review waits

The code on the tab is fixed.

- MCP `workspace_update` and the other tab tools refuse a tab under review (`TAB_UNDER_REVIEW` in
  `src/sidecar/mcp/tools/workspace/tabRequestTools.ts` and `tabTools.ts`).
- `tab.execute` fails with `UNDER_REVIEW_TEXT` (`src/sidecar/query/mongodbTabs.ts`). The SQL draft run in
  `providerTabsRun.ts` and the Redis console run in `redisTabsRun.ts` do the same.
- `tab.executePreview` fails the same way for the tab it names, before it evaluates any code
  (`src/sidecar/query/previewProcedures.ts`). Explain, the stage preview of the builder and the
  Profile candidates evaluate the code, so a write in it would run before the approval.
- An export that names a tab under review fails the same way
  (`src/sidecar/dataTransfer/export/exports.ts`).
- All of these call `approvalBroker.findByTabId` on the broker their deps carry.

Closing a tab that still waits auto-rejects its review. Rejecting leaves the tab open as an
ordinary tab.

### The approval of a MongoDB review

Approval is one server call, `providerApprovals.approveAndExecute`
(`src/sidecar/providers/assistant/providerApprovals.ts`). The renderer
(`src/renderer/features/aiActivity/mcpActivity.approvals.ts`) does this first:

1. It waits for the code lane of the tab to save the editor text (`saveLanes.flush`), so the text
   that the user edited is the text that runs. When the flush fails or conflicts, the approval
   stops, because the sidecar would run the stored code and not the code on screen. See
   [flows/tab-save-lanes](tab-save-lanes.md).
2. It computes `writeConfirmationDigest` of the shown code with the `configRevision` that the
   review captured. It calls `approveAndExecute` with `tabId`, `approvalId`, `operationId`,
   `expectedDigest` and `overrideWriteProtection`. The override is sent only for a card with a
   protection notice, and Approve stays inert until the user ticks it.

The route checks in this order. Each failure answers `NOT_FOUND`, `CONFLICT` or `FORBIDDEN` with a
fixed text, and the review stays `pending`:

1. The review exists, is a query review of this tab and has this `operationId` (`NO_REVIEW_TEXT`).
   A review that is already claimed answers `accepted` with its operation ID, never a second run.
2. The tab still targets the `connectionId` and `dbName` of the review (`TARGET_CHANGED_TEXT`).
   The toolbar can switch both while the review waits. The run and the bypass read the tab, so a
   switched tab would carry the approval to a target that the user did not approve.
3. The `configRevision` of the connection is the captured one (`STALE_REVIEW_TEXT`).
4. `queryRunCoordinator.authorize` says that AI Access is on, the review's tool
   (`approval.toolName`) is not switched off, and the scope still allows the connection and the
   database. If not, the route throws `FORBIDDEN` with `MCP_OFF_TEXT`, `MCP_TOOL_OFF_TEXT` or
   `MCP_SCOPE_TEXT`. The check does not depend on the save's reject pass: a review that reached
   the queue after the switch went off is refused here too. The user can restore the setting or
   reject the review. After the claim, the review would be spent with
   nothing running. `QueryRunCoordinator.run` asks again before it admits the run.
5. The digest of the stored code equals `expectedDigest` (`CHANGED_QUERY_TEXT`).

Then, with nothing awaited, the route calls `approvalBroker.claimQuery` (`pending` to `executing`,
once) and `queryRunCoordinator.run` under the operation ID of the review. A second click, an expiry
or a reject cannot land between the claim and the registration, and no later Run can borrow the
approval. `claimQuery` refuses a review past its `expiresAt` whose timer has not fired yet.

The run belongs to the user: sandbox origin `user` (so `fetch` works) and log origin `mcp`. The log
origin stays `mcp` because the column means "AI-authored query" and must match the badge of the
tab. `bypassWriteProtection` is on only when the review carried a protection notice and the user
ticked the override. `modifiedByUser` is true when the `reviewDigest` of the review differs from
the digest that ran. Both digests use the same encoding.

The outcome of the run settles the review. `settleClaimedQuery` moves it to `completed` or
`failed`, stores the answer and closes the audit row with what the run did. The answer comes from
`queryResultAnswer` (`src/sidecar/mcp/answers/queryAnswer.ts`). Filing `success` at approval time would be a
false green: an approved query that then failed would read as a success. A run that throws instead
of settling fails the review with `APPROVED_RUN_FAILED_TEXT`, because the thrown message may name a
host. The error goes to the app log.

`operation_get` and `result_get` answer a claimed review from the run itself, through
`operationResults`, or with `running` while it is `executing`. They never read a result that a later
run left on the tab. `mcp.resolveApproval` can only reject a query review. The `resolve` of the
broker answers `applied: false` for an approve of one.

### The approval of a SQL draft

The SQL engines (PostgreSQL, ClickHouse, SQLite) share one review path. The draft is a
`provider-query` tab with `origin: 'mcp'`. The call's row cap is stored on the draft as
`resultLimit`, because the claim runs the stored request and never the arguments of the call. A
reviewed read takes the lowest gated risk, `write`. The review needs no password: the profile view
gives the name, the revision and the default cap.

The digest is `sqlReviewDigest` (`src/shared/providers/sql/sqlReviewDigest.ts`): SHA-256 of
`[2, 'postgresql', connectionId, configRevision, database, schema, text, resultLimit]`, plus the
list `[[name, text], ...]` when the request binds values. The literal `'postgresql'` is the same
for every SQL engine. The leading 2 keeps it apart from `writeConfirmationDigest`. The tool records
it as the submitted and the review digest, and a retry must repeat it.

`approveAndExecute` reads the kind of the tab first and sends a draft to `approveSqlReview`
(`src/sidecar/providers/sql/sqlApprovals.ts`). The checks run before the claim, in this order:

1. The draft's connection and database are the review's (`TARGET_CHANGED_TEXT`).
2. The `expectedRequestRevision` is the revision that the user saw (`CHANGED_QUERY_TEXT`).
3. The run profile has its password (`PASSWORD_REQUIRED`: the user types it and approves again).
   The revision of the profile is the captured one (`STALE_REVIEW_TEXT`).
4. AI Access allows the scope (`FORBIDDEN`).
5. The digest of the stored request equals `expectedDigest`.
6. The edited text is still one supported statement (`BAD_REQUEST`). The run plans it again with
   writes, so an edit that made it a write runs by the write rules.
7. The databases that the edited text names are inside the allowlist (`FORBIDDEN`, through
   `namedScope`). A ClickHouse `{db:Identifier}` value can name another database.
8. `editRefusal` accepts the edit (`BAD_REQUEST`). It refuses a write that the card did not cover.
   A destructive text needs a `destructive` card whose `destructiveHints` hold each reason of the
   edit, so a DELETE card does not cover a DROP. A write on a protected profile needs a card with
   a notice. It also refuses a write on a read-only profile.

The claim and the run follow with nothing awaited between them. The run has the user as owner, an
MCP authorization, the `mcp` origin, the request revision and the cap of the draft, and
`reviewClaim: true`. On a write-protected profile it runs only with `overrideWriteProtection` on a
card that showed the notice. The claim of an edited review whose request binds values passes no
`executedDigest`, so `operation_get` cannot show a digest of the values of the user. The run
settles the review with the bounded v2 envelope as its stored answer (`projectSqlResult`).

A user Run of a draft under review fails with `UNDER_REVIEW_TEXT`. The user can edit the SQL and
the schema while the review waits, and the approval then says `modifiedByUser`.

The renderer calls `approveDraft` in `mcpActivity.approvals.ts`. It reads the kind of the tab from
the sidecar (`tab.get`) when this window has no record of the tab, as for an approval from the AI
panel. Before the flush it captures the editor text and the request that the window shows
(`saveLanes.shownRequest`). A draft whose text or values differ from the captured ones is refused
with `DRAFT_CHANGED_TEXT`. The call sends the `sqlReviewDigest` of the captured text and values
and the draft's `requestRevision` as `expectedRequestRevision`.

### The approval of a Redis console

A Redis review goes to `approveRedisReview` (`src/sidecar/providers/redis/assistant/redisApprovals.ts`) with the same
claim. The renderer calls `approveConsole`. The digest stays `writeConfirmationDigest` of the
console text. Each check runs before the claim, and a failure leaves the review pending. The order
is: the tab is a readable console view, the target, the request revision, the profile revision,
AI Access and the digest. Then the route plans the edited text with writes, and a refused command
answers `BAD_REQUEST` with the words of the table. Then it checks the scope for a read of the whole
server (`redisScopeRefusal`) and the reasons of a write (`redisEditRefusal`). A write on a protected profile needs the
override ticked, or the route answers `FORBIDDEN` with `REDIS_OVERRIDE_NOT_TICKED_TEXT`. An edited
review passes no `executedDigest`, because the digest can hold a value that the user typed.

## The parts every engine shares

- **The note of a review that ended with nothing run.** `mcpApprovalSettled` carries `decidedBy`.
  `createMcpApprovals` keeps `reviewEndNotes` by tab. The value is `expired`, `declined` or
  `cancelled`. `declined` is the reject of the user. `cancelled` is a reject by `system`, such as a
  narrowed scope or a deleted profile. The banner says which. An approval leaves no note.
- **`Copy to new query`** on that note (`features/aiActivity/copyReview.ts`). It opens the text on
  screen in a new tab of the user, on the same target, with no format and no `origin: 'mcp'`.
- **The lock while a review waits.** `mcpActivityController` publishes the tab IDs of its pending
  reviews (`features/aiActivity/reviewedTabs.ts`). The toolbar controllers read them. Run and Explain
  show `UNDER_REVIEW_RUN_HINT`, and the connection, database and schema selectors show
  `UNDER_REVIEW_TARGET_HINT`. A Run guard (`runs.guard`) covers the key, the palette, the tab
  strip and the margin button. The Explain key, the stage preview and the Profile candidates use
  `blockRunUnderReview`. The sidecar refuses a moved target, a direct Run and a preview anyway, so
  the lock only saves a refused click.
- **The SQL card.** The summary carries `schema`, and the card names `connection › database ·
  schema`. `presentTool` takes the class and the command of the statement, so the title reads
  `Run a write (UPDATE) on ...`. A MongoDB query keeps `Run a query on ...`.

## Settling, events, surfaces

`resolve` is idempotent and guarded by status. That settles these races: a click as the TTL fires, a
double click, and the card and the drawer deciding at once. It answers `{applied, status}` and does
not throw, because a second decision is a stale button and the renderer drops it. An approve past
`expiresAt` whose timer has not fired yet expires the request and answers `applied: false`, the same
rule `claimQuery` keeps.

"Allow for session" rides on the same step. `resolve` takes `trustForSession`, and the broker grants
session trust only inside a pending-to-approved transition, before `settle`. A stale click, a
declined, expired or cancelled request, and a query review grant nothing. The broker also grants
nothing for a destructive call, a write-protected target or a call with no session id, the calls
the card never offers it on (`trustEligible`).

The audit row keeps `outcome: 'pending'` from `request` until the operation settles. That spans
two states: waiting for the user, and approved and running. `execute` writes the decision onto the
row before the thunk starts (`execute` in `src/sidecar/mcp/approval/approvalExecution.ts`). The renderer derives the
phase from the pair, and `pending` with `approved` means running
(`src/renderer/features/aiActivity/activityPhase.ts`). `claimQuery` writes the same patch.

Every transition after pending (approved, executing, completed, failed, rejected) re-emits
`mcp:approval-resolved` with the full summary, so the renderer can upsert by id in any order.
Expiry emits `mcp:approval-expired`. The settled row is re-broadcast as a typed `mcp:activity`. All
approval state is query-backed, with no SSE replay buffer. The events are upsert and invalidate
hints (`src/renderer/data/serverPush/serverPush.mcp.ts`; see
[decisions/event-bus-atomic-events](../decisions/event-bus-atomic-events.md)).

Two faces read one controller of root lifetime and hold no state of their own:

- the `'mcp-activity'` drawer (`src/renderer/features/aiActivity/mcpActivityDrawer.view.tsx`): the
  waiting queue, the live feed, the sessions chip and a gear to settings.
- the review banner on an MCP query tab
  (`src/renderer/features/mongodbQuery/reviewBanner/reviewBanner.view.tsx`). A SQL
  draft mounts the same `ReviewBanner` above its editor
  (`src/renderer/features/sqlQuery/index.tsx`).

No floating card stack exists, because it would cover the tab that a query approval is about. The
controller opens the drawer on `events.mcpApprovalRequested`. The `aria-live` announcer and the chip
that is the one approval surface above a modal backdrop are in
`src/renderer/features/aiActivity/approvalPresence.tsx`.

## Bounds and failure modes

- **25 pending, then refuse** (`MAX_PENDING`). The next request answers `isError`. An unbounded
  queue is a panel that the user cannot clear, plus pending audit rows that retention may not evict.
  A retry cannot fill it, because coalescing runs ahead of the cap check.
- **Decline all** is the user's side of the cap: `broker.rejectAll()` behind the header of the
  queue. It is a decision (`decidedBy: 'user'`).
- **A 10-minute TTL** auto-rejects (`decidedBy: 'timeout'`). The banner shows a dismissible "This
  request timed out" note with `Copy to new query`.
- **A sidecar restart loses the pending approvals.** They live in memory. The renderer refetches
  `[]`, and `resolve` answers a stale id with `applied: false` and the status `expired`. At startup,
  `app.ts` marks the dangling `pending` audit rows `expired` (`expireStalePending`).
- **MCP disabled.** `expireAll(reason)` settles the AI side, the transport answers 403
  and the surfaces vanish. `mcp.updateSettings` calls it on a disable.
- **An MCP stop.** `endTransportGeneration(operations, approvals)` calls
  `approvals.expireGeneration(generation)`. Every request still `pending` under that transport
  generation expires, decided by `'system'`. `MCPHttpHost.stop` (`mcpHttpHost.ts`) passes the
  broker of the runtime. A request carries `transportGeneration`: the gate passes the generation
  the call arrived in, and `query_execute` passes `unattendedTransportGeneration()`. Approved work
  runs on, because it belongs to the user. A port change restarts the server and ends the
  generation too. `expireGeneration` changes every status before its first await. A request raised
  after its generation ended expires inside `request`.
- **A tab close.** `removeTab` and `closeDetachedWindow` call `rejectPendingApproval(reviews,
  tabId)` (`src/sidecar/workspace/tabs/tabLifecycle.ts`). `reviews` is the broker that
  `createProviderRuntime` bound with `WorkspaceModel.bindReviews`. The decision is `'system'` when
  an MCP call closed the tab and `'user'` otherwise.
- **A tool switched off.** A save that sends `blockedTools` or `blockedCategories` calls
  `approvalBroker.rejectBlocked`, which rejects every pending request, query reviews included,
  whose tool `toolBlockOf` now blocks, decided by `'system'`. A narrower scope does the same through
  `rejectOutsideScope`. A row or a tool set to Ask changes nothing for a waiting request, which is
  already asking. `tests/integration/mcp/approval/reviewRevoked.integration.test.ts` covers each case.
- **What the assistant hears.** A request rejected by `'system'` answers `CANCELLED_BY_APP_TEXT`
  (`operationAnswers.ts`), from the held call, `operation_get` and a query review alike, because
  the user did not decide it.
- **A profile delete.** `ProfileDeleteEffects.rejectApprovals(connectionId)` runs after
  `closeTabs`. It calls `approvalBroker.rejectForProfile(connectionId)`, which rejects every pending
  request, decided by `'system'`, whose `connectionId` is the profile or whose
  `rawArgs.targetConnectionId` is (the copy tools `mongodb_collection_copy` and
  `mongodb_database_copy`), tab-bound or not.
- **One broker for the runtime.** The tool that asks runs in the MCP transport and the click that
  answers runs in the tRPC transport. Both take the same broker from their deps.
  `createProviderRuntime` makes it with `createApprovalBroker()` and exposes it as
  `ProviderRuntime.approvalBroker`. There is no module singleton. The dispose of the runtime calls
  `approvalBroker.dispose()`, which stops the expiry timers and the sweep. See
  [pitfalls/trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md).

## Telemetry

The events are `mcp:approval_requested`, `mcp:approval_resolved` and `mcp:approval_expired`. All
three carry the tool and the risk. `requested` also carries the kind, and `coalesced` on a collapsed
retry. `resolved` also carries the decision, `inline` and bucketed `time_to_decision`. See
[guides/telemetry-tracking](../guides/telemetry-tracking.md).

## Related

- [modules/mcp](../modules/mcp.md): the module the gates live in.
- [flows/mcp-tool-call](mcp-tool-call.md): the ungated path.
