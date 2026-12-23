---
title: Operation IDs, kept outcomes and run results
type: module
covers:
  - src/sidecar/providers/run/operationRegistry.ts @205668169d17
  - src/sidecar/providers/run/requestDigest.ts @444151b6ea79
  - src/sidecar/providers/run/runAuthorization.ts @64db2d672a6b
  - src/sidecar/providers/run/operationResults.ts @1653f0c799a8
  - src/sidecar/providers/assistant/resultProjection.ts @80590f93d566
  - src/sidecar/providers/providerUnavailable.ts @0e9f7fe49b34
  - src/sidecar/providers/run/queryRunCoordinator.ts @2a0f7f04a0de
  - src/sidecar/query/runErrors.ts @bb8859ec4ca7
  - src/shared/providers/resultEnvelope.ts @e9dd1b76f180
  - src/shared/providers/mongodb/mongoResult.ts @c2f062b4fb28
  - src/shared/query/queryResultStorage.ts @26836d1cd3cd
  - src/shared/types.ts @4a404e55f71b
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
  - src/sidecar/workspace/workspaceRepository.ts @73aace176f90
edges:
  - {type: uses, target: query-run-coordinator.md}
  - {type: uses, target: workspace.md}
  - {type: related, target: mcp.md}
  - {type: related, target: ../flows/mcp-v2-catalog.md}
  - {type: related, target: ../pitfalls/a-result-reaches-the-renderer-only-through-storage.md}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/operationRegistry.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/requestDigest.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/runAuthorization.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/operationResults.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/assistant/__tests__/resultProjection.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/queryRunCoordinatorResults.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/mongodbResultCodec.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Operation IDs, kept outcomes and run results

This page covers what the query run coordinator keeps about a run: its operation ID and its kept
outcome. It also covers the AI Access check, the tab's stored result and the reader that
`result_get` uses. Read it when an ID is refused or a result is missing. The lifecycle of a run is
on [query-run-coordinator](query-run-coordinator.md).

The trap: an operation ID runs one time only. A reused ID answers from its own run or throws, and
an evicted identity could run twice, so a full registry evicts no identity.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/run/operationRegistry.ts` | `OperationRegistry`: the IDs, their digests, the reviews and the kept outcomes. |
| `src/sidecar/providers/run/requestDigest.ts` | The execution digest of each provider's run. |
| `src/sidecar/providers/run/runAuthorization.ts` | `createRunAuthorizer`: the AI Access check of an MCP run. |
| `src/sidecar/providers/providerUnavailable.ts` | `RequestConflictError`, `OperationExpiredError`, `ProviderBusyError`, `InvalidOperationIdError`. |
| `src/sidecar/query/runErrors.ts` | `runErrorToTRPC`: the registry's errors as tRPC errors. |
| `src/sidecar/providers/run/operationResults.ts` | `createOperationResults`: the one reader of an operation's result. |
| `src/sidecar/providers/assistant/resultProjection.ts` | `projectResult`, `projectSqlResult`, `projectRedisResult`: the MCP budget. |
| `src/shared/providers/resultEnvelope.ts` | `ResultEnvelope`, `RESULT_API_VERSION`, `MCP_RESULT_BUDGET_BYTES`. |
| `src/sidecar/workspace/workspaceModel.ts` | `setTabExecuting`, `setTabResult`, `latestOperationId`, `findResultOfOperation`. |
| `src/sidecar/workspace/workspaceRepository.ts` | `updateTabResult` and the per-tab chain `chainTabWork`. |
| `src/shared/providers/mongodb/mongoResult.ts` | `withResultVersion` and `decodeStoredResult`. |
| `src/shared/query/queryResultStorage.ts` | `stripResultDocuments` and `restoreResultDocuments`. |

## Operation identity

- The coordinator owns one `OperationRegistry` a runtime. Each run is admitted by its operation ID
  and its execution digest before anything else. The digest is SHA-256 of a fixed array.
- The MongoDB digest holds the connection, the revision, the request, the result cap and the
  policy. The tab and the operation ID are not in it (`mongoDigestTuple`).
- A reused ID with the same digest gets its own run back: the running promise, or the kept
  outcome. It does not start a second run.
- A reused ID with another digest throws `RequestConflictError` (`REQUEST_CONFLICT`). A reused ID
  whose outcome is gone throws `OperationExpiredError` (`OPERATION_EXPIRED`).
- A query review reserves its ID (`reserveReview`). The entry is `pending`, counts toward the
  bound and blocks a rotation.
- Only the claim may take a reserved ID. The run input carries `reviewClaim: true`, and `admit`
  refuses any other run under that ID with `RequestConflictError`.
- A reject or an expiry calls `releaseReview`. The ID becomes a tombstone that answers
  `OPERATION_EXPIRED` for any digest.
- A full registry holds 10,000 identities or 16 MiB (`IDENTITY_LIMIT`, `IDENTITY_BYTES_LIMIT`).
  It evicts no identity, because an evicted identity could run twice.
- With no active or pending entry, a full registry rotates to a new generation. The rotation drops
  each settled identity and each kept outcome.
- With work active, a new ID in a full registry throws `ProviderBusyError` (`PROVIDER_BUSY`).
- `forget(id)` drops a settled identity with no kept outcome. An `ephemeral` run, such as an
  import's batch, uses it, and its receipt answers a repeat.

## Generations and the IDs the server makes

- The server makes IDs as `<generation>.<random>`. A generation is `nanoid(10)` and lasts one
  sidecar process, or until a rotation.
- An ID of another generation is refused by its tag with `OperationExpiredError`, so an ID of an
  earlier process cannot run again.
- A renderer's own UUID has no generation, so a rotation forgets it. The renderer makes a new UUID
  for each Run and does not send a settled one again.
- `newToolOperationId()` makes `<generation>~<nanoid>` for a gated MCP call that is not a query.
  No client ID has a `~`, so no client can choose it.
- `runErrorToTRPC` maps the three registry errors to `CONFLICT`, `TOO_MANY_REQUESTS` and
  `NOT_FOUND`. The `cause` carries the code to the renderer as `appCode`.
- The MCP `query_execute` tool answers them in its `rejected` state with `error.code`, so the
  assistant reads the reason.

## An ID the client chooses

- An MCP client may name its own operation ID. `checkClientId` holds the form before any work:
  `<generation>.<part>`, where the part has 1 to 64 of `A-Z a-z 0-9 _ -`.
- The generation must be the 10 characters of `nanoid(10)`. An ID of another generation throws
  `OperationExpiredError`, so a retry after a restart cannot run again.
- Any other form throws `InvalidOperationIdError` (`INVALID_OPERATION_ID`). Its message gives the
  form and does not repeat the ID, which can be any text.
- `reserveClientReview(id, submission)` checks the form, then reserves the ID with the
  fingerprint of what the client submitted.
- A known ID with another submission, or with none, throws `RequestConflictError`. The same
  submission of a review that was refused or expired throws `OperationExpiredError`.
- Otherwise the call answers `existing`, and the caller returns that review or its run and starts
  nothing.
- A run with no review checks its client ID through the coordinator's `checkClientId`.

## Run authorization

- `createRunAuthorizer` reads the AI Access settings on each call, so a change applies to the next
  run. A `user` run is allowed with no check.
- An `mcp` run is refused with `MCP_OFF_TEXT` when AI Access is off. It is refused with
  `MCP_TOOL_OFF_TEXT` when its `toolName` is switched off or the switches cannot be read, and with
  `MCP_SCOPE_TEXT` when the connection or the database left the scope.
- `app.ts` passes it as `authorizeRun`, over `MCPSettingsManager.runAccess()`, and the runtime
  gives it to the coordinator as `authorize`. `createTestApp` wires the same with
  `authorizeRuns: true`.
- `QueryRunCoordinator.run` asks before it admits a new ID or a pending review. A denial releases
  the ID and answers the text, as a refused review does.
- The claim routes of `providerApprovals.ts`, `sqlApprovals.ts` and `redisApprovals.ts` ask
  through `queryRunCoordinator.authorize` before they claim, and throw `FORBIDDEN`.
- The review then stays `pending`, and the user can restore the scope or reject it. After the
  claim, the review would be spent with nothing running.

## Kept outcomes

- Each settled run keeps its outcome, a tab run too. `result_get` reads an operation's own result
  there, so a later run of the tab cannot replace what an earlier one returned.
- The budgets are 5 minutes, 100 outcomes and 32 MiB, oldest first. The identity stays after the
  outcome goes, so the ID cannot run again. An outcome over 32 MiB is not kept.
- `estimateHeapBytes` sizes an outcome at 2.5 times its UTF-8 JSON length. Parsed
  documents are objects, so they take more than twice the memory of their JSON.
- A tab run's outcome is evicted before an outcome that is the only holder of its result
  (`evictFirst`), because the tab row still holds the tab run's result.
- Each `CoordinatedOutcome` carries `target: RunTarget`: `providerId`, `connectionId`,
  `database`, `configRevision` and `tabId`. The MCP scope check reads it for each provider.
- `runningTarget(id)` gives the target of a run in flight, because the operations list does not
  hold the database.
- `forgetResults({ tabId })` and `forgetResults({ connectionId })` drop the kept outcomes of a
  closed tab or a deleted profile and keep their identities.
- `WorkspaceModel.removeTab` calls it through `bindResults`. An operation of a closed tab then
  answers `expired`.

## The tab's stored result

- `WorkspaceRepository.updateTabResult(tabId, next)` reads the stored result and writes the next
  one inside the tab's chain (`chainTabWork`). It refuses a closed or missing tab and answers false.
- `softDeleteTab` and `restoreTab` run in the same chain. This way a late run cannot write a result
  back between the close and the delete of the result row.
- `setTabExecuting`, `setTabResult` and `saveChartConfig` all use it. A chart saved during a run
  and the run's result then do not overwrite each other.
- `setTabResult` stamps `operationId`, the run that wrote the result, and `runTarget`, where it
  ran. A later switch of the tab's target cannot move `runTarget`.
- `setTabExecuting` stamps `executingOperationId`, the run in flight.
- `latestOperationId(tabId)` answers the run in flight, else the run that wrote the result. A
  later run replaces both IDs, so an older ID finds no tab and reads its kept outcome.
- `tab:execute-complete` carries the `operationId` of the run that wrote, so the toolbar clears
  its Stop only for its own run.
- Each write stamps `version: 1` (`withResultVersion`). `decodeStoredResult` reads an absent
  version and `1` as they are.
- Any other version reads as an unavailable result with `UNAVAILABLE_RESULT_TEXT`. The row stays
  as it is until the next write to the tab.
- `stripResultDocuments` is a keep-list. It keeps `version`, `autoRunStopped`, `error`,
  `outcome`, `operationId`, `executingOperationId`, `runTarget`, `selection` and the other fields
  that hold no document. It drops a field it does not name.
- Therefore a tab still says why its auto-run stopped after a restart, and Load more still runs the
  selection.
- The strip marks the row `documentsWithheld` when it took documents or printed output out, so a
  reader can tell `suppressed` from an empty result. `restoreResultDocuments` takes the mark off.

## Operation results

`createOperationResults` is the one reader of an operation's own result. The runtime exposes it as
`operationResults`, and the MCP tools `result_get` and `operation_get` read it.

| Kind | When |
|---|---|
| `running` | The registry holds the run. It carries the run's own `target`. |
| `awaiting-review` | A query review reserved the ID, and nothing runs under it yet. |
| `available` | A kept outcome, a tab that still holds the result, or a write's receipt. |
| `expired` | The ID is known, and nothing holds its result. |
| `unknown` | No such ID. |

- `available` names the `providerId`, the `target` and a `payloadAvailability`. It is `live`,
  `stored`, `suppressed` or `expired`.
- `suppressed` means the connection keeps documents off disk and the session no longer holds
  them. `expired` on an `available` read is a write's receipt with no rows.
- The read takes the kept outcome first. Then `findResultOfOperation` finds the query tab whose
  stored result carries the ID. Then come the Redis tab, the SQL draft and a write's receipt.
- `findResultOfOperation` answers only the target the run wrote (`runTarget`), and not the tab's.
- A provider tab clears its result when its target moves, so a tab that holds the run's result
  has the run's target. It keeps no configuration revision, so its `target` has none.
- The read hides the rows of `ROW_CHANGES_COMMAND` and `TABLE_IMPORT_COMMAND` runs from MCP,
  because their errors can quote a value.
- The read does not run anything again and does not write.
- A reader narrows a kept outcome by `target.providerId`. A provider it does not know answers
  `unknown`.

## The envelope and the MCP budget

- `envelope` builds the v2 envelope (`ResultEnvelope`, `RESULT_API_VERSION` 2). The native payload
  `version` is a separate number.
- `projectResult` fits a MongoDB payload to `MCP_RESULT_BUDGET_BYTES`, 1 MiB of compact UTF-8
  JSON. `toMongoPayload` makes the payload from a `QueryResult`.
- It leaves out the printed logs first and counts them in `omittedLogs`, because printed output
  can outweigh the documents.
- It then keeps whole items from the start and drops the `exactTypes` marks of the items it left
  out. It gives an empty list when no item fits.
- It leaves the result out when its fields alone pass the budget.
- `projectSqlResult` drops whole rows from the end and counts them in `omittedItems`. It keeps the
  payload's own `completeness`, because that describes the run and not this answer.
- A script's kept results go first, counted in `omittedResults`.

## How to change the common things

- **Change a registry budget.** Edit the constants at the top of `operationRegistry.ts`. Add the
  cases to `src/sidecar/providers/run/__tests__/operationRegistry.unit.test.ts`.
- **Add a field to a stored MongoDB result.** Add it to `QueryResult` in `src/shared/types.ts`.
  Name it in `stripResultDocuments` when it holds no document, or the strip drops it.
- **Add a provider to the reader.** Add a branch for its kept outcome and its tab in
  `operationResults.ts`, and a projection in `resultProjection.ts`.
- **Add a field to a digest.** Change the tuple in `requestDigest.ts` and its fixtures in
  `src/sidecar/providers/run/__tests__/requestDigest.unit.test.ts`. A changed digest refuses a retry of an old ID.

## Related

- [query-run-coordinator](query-run-coordinator.md): the life of a run
- [mcp](mcp.md): the `query_execute` tool
- [mcp-v2-catalog](../flows/mcp-v2-catalog.md): `result_get` and `operation_get`
- [postgresql-writes](postgresql-writes.md): the write receipts that answer an old ID
- [workspace](workspace.md): the tabs and their stored results
