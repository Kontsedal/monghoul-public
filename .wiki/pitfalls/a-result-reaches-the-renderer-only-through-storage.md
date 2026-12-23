---
title: A query result reaches the renderer only through storage, so anything that strips the row empties the grid
type: pitfall
covers:
  - src/shared/query/queryResultStorage.ts @26836d1cd3cd
  - src/sidecar/workspace/tabs/sessionResults.ts @c61b927581de
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
edges:
  - {type: related, target: ../modules/workspace.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: tested-by, target: ../../tests/integration/routers/query/queryExecution.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/queryTab.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A query result reaches the renderer only through storage, so anything that strips the row empties the grid

Read this page before you change what a run stores about its result, or how a tab is read. A MongoDB
query runs through the `tab.execute` procedure, and its reply holds nothing the client uses. The
result the user sees arrives through the tab's row in the app's own database.
`WorkspaceModel.setTabResult` writes the row, reads the whole tab back, and broadcasts that
read-back as `tab:execute-complete`. The write runs inside the tab's update chain
(`WorkspaceRepository.updateTabResult`). It answers `false` for a closed tab and then broadcasts
nothing, and the broadcast carries the `operationId` of the run that wrote. Every later read is
`tab.get`, which is the same row again.

A SQL tab of any engine follows the same rule with its own overlay.
`ProviderTabRuns.setResult` writes the envelope without its rows, marked `rowsWithheld`, when the
profile keeps them off disk. It holds the whole result in `providerSessionResults.ts`.
`readTab` puts it back, so the event and `tab.get` carry the rows.
A Redis console does the same (`RedisTabRuns.setResult`). Without it, the reply would show once from
the run's event and then read as not saved.

So the row is not a copy of the result. It IS the result, for every reader: the result viewer, a
detached window, export, and the MCP tool's read-back. **A rule about what may be stored is
therefore a rule about what may be seen, unless something puts the difference back.**

## The example: `storeResultDocs: 'off'`

`storeResultDocs: 'off'` is a per-connection setting that keeps result documents out of
`tab_results.result` and `operation_logs.query_response`. `setTabResult` strips the documents before
the write, on the executor's `storesDocuments` verdict. The strip keeps the `version` field, the
`autoRunStopped` flag, the operation IDs of the stored result and a selection Run's `selection`,
which Load more needs after a restart. It also marks the row `documentsWithheld` (a
`StoredQueryResult`) when it took documents out. That mark is how `result_get` tells `suppressed`
from a result that was empty.

The intended behaviour is that after a restart the tab comes back with an empty result, and the user
runs it again. A strip alone does more than that. It takes the documents out of their only path to
the screen, so the grid is empty for a query the user ran a moment ago. A test that reads `tab.get`
and asserts that `result.value` is undefined writes that defect down as the expectation.

## How the documents come back

The documents live in the sidecar for the session and are put back on the way out.

- `sessionResults.ts` holds one entry per tab, replaced on each run and dropped when the tab closes.
  A restart empties it, which is the promised behaviour.
- `restoreResultDocuments(stored, live)` is `{ ...live, ...stored }` minus the `documentsWithheld`
  mark. The stored row wins every field the strip kept, so `executing` and a chart edited after the
  run are not rolled back, and the
  live copy fills only the holes. It needs no field list of its own, so a field that joins the drop
  list later is restored with the rest.
- `WorkspaceModel.readTab` applies it, and it is the one read path. With no live copy it still
  removes the `documentsWithheld` mark, so no reader of a tab sees the mark. `getTab`, `getQueryTab`
  and both execute broadcasts go through it. A writer reads the repository's `getTab` instead, which
  is what stops an overlaid document being written back to the disk it was kept off.
- `result_get` reads the stored row through `findResultOfOperation`, which keeps the mark, and puts
  the session's documents back itself.

## The rule to take away

**The repository is what is on disk. The model is what the session sees. Do not merge the two.**

When you add a rule about what may be stored, ask the second question as well: what does this
remove from the screen? If the answer is "the thing the user asked for", the rule needs a place to
keep the difference. The privacy promise is about the file on disk, not about the person at the
keyboard.
