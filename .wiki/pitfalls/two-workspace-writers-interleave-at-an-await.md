---
title: Two workspace writers interleave at an await
type: pitfall
covers:
  - src/sidecar/workspace/workspaceWrites.ts @e655682b00c0
  - src/sidecar/workspace/structureWrites.ts @d6f4a7d398f5
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
edges:
  - {type: related, target: ../modules/workspace.md}
  - {type: related, target: ../entities/WorkspaceRepository.md}
  - {type: related, target: ../flows/tab-save-lanes.md}
last_verified: 2026-12-22
confidence: high
---
# Two workspace writers interleave at an await

The workspace is the set of open tabs, panels and windows, and the sidecar stores it. Read this page
before you add or change code that adds, moves or closes one of them. A structural workspace write
reads rows, awaits, and then writes. Two such writes that run at the same time mix their steps. The
sidecar has one `WorkspaceModel`, and several callers reach it at once.

## What goes wrong without a lock

Writes meet in two ways. tRPC runs the calls of one batch at the same time, and "Close others" sends
all its `tab.remove` calls at once. The MCP tools run beside the renderer. Then:

- Two closes that each read the panel before the other writes leave an empty panel and an
  `activeTabId` that names a closed tab.
- Two splits, or two layout size writes, that each read the layout keep only the last layout write.
- Two tab adds read the same tab list and write one `order` twice.
- A reattach with a stale panel id writes `activePanelId`, deletes the window row and then fails on
  the tab's foreign key. The tab is then in no panel and no window.

## The rule

1. Take the lock at the `WorkspaceModel` entry point: `this.writes.run(() => ...)`. Do not take it in the helpers of `tabs/tabLifecycle.ts`, `layout/panelOperations.ts` or `layout/windowOperations.ts`. A `run` inside a `run` of the same async context calls its work at once, so a model method may call another one.
2. Put the writes of one change in one transaction (`structureWrites.ts`). The callback is synchronous, so nothing inside yields. A failure rolls back every statement before it.
3. Check what the write needs before the first change. `reattachTab` checks that the tab and the panel exist. `closeDetachedWindow` rejects the pending approval before it changes any row.
4. Keep content writes (code, result, chart, title) in the per-tab chain, `WorkspaceRepository.chainTabWork`. Work under the lock can take the chain. Work in the chain must never take the lock, because the two would wait for each other. The provider tab writes follow this rule: `addProviderTab` runs under the lock, and `saveProviderRequest` and `saveProviderView` run in the chain through `updateProviderTabData`. A run's mark and result run in the chain through `updateProviderTabRun`. The Redis tab writes in `RedisTabModel` take the lock through the same `writes.run`.

## Traps

- The lock mark closes when the holder's work settles. A callback that the holder starts and does not await goes back into the queue when it starts after the release.
- A callback that starts before the holder releases, skips the queue and can overlap the next
  holder. An event listener or a timer that fires while the holder runs is one case. No such path
  calls a locked method. A listener that writes the workspace must not start in a holder's context.
- `deletePanel` refuses a panel with an open tab (`PanelNotEmptyError`). The `tabs.panel_id` key is `ON DELETE SET NULL`, so the delete would otherwise hide the tab. Move the tabs first.
- The count of open tabs is not the next `order`, because a close does not renumber. Use the highest `order` plus one.
- A new write path that skips `WorkspaceModel` skips the lock. Call the model.

Tests: `tests/integration/routers/workspace/workspaceWrites.integration.test.ts`, `src/sidecar/workspace/__tests__/workspaceWrites.unit.test.ts` and `src/sidecar/platform/storage/__tests__/defaultWorkspace.unit.test.ts`. See [modules/workspace](../modules/workspace.md).
