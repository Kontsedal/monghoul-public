/**
 * The workspace structure query, the renderer's only source of the structure. `workspace.getShell`
 * is the light read: panels, layout, `activePanelId` and the `tabMeta` map, no tab bodies. The root
 * controller subscribes it and the whole layout reads it; tab bodies come through `tabGetQuery`.
 *
 * Structure writes go through `patchShell` (optimistic, returns a `Snapshot`) or `writeShell` (no
 * rollback). Body-only patches go to `tabGetQuery`.
 *
 * Root defaults (5 min `staleTime`, retry 1), no poll. `invalidateAll()` comes from
 * `serverPush.controller.ts`'s `workspace:invalidate` and reconnect handler, from `restoreTab` and
 * from the MCP resize, rename and delete cascade; the granular tab pushes write through
 * `writeShell`.
 */
import { defineQuery, type QueryActions, type Snapshot } from '@kontsedal/olas-core';
import type { WorkspaceShell } from '@shared/types';

export const getShellQuery = defineQuery({
  id: 'workspace.getShell',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.workspace.getShell.query(undefined, { signal })
});

/**
 * `getShellQuery` bound to one root: `bindFor(trpc, getShellQuery)` in the app, the query itself in
 * a single-root test. The two shell helpers below take it, so each caller says which root's shell
 * it patches.
 */
export type ShellActions = QueryActions<[], WorkspaceShell>;

/**
 * Optimistically patch the workspace structure. Returns the `Snapshot` so the caller rolls back on
 * error and finalises on settle. The root is always subscribed and the workspace renders only after
 * the shell loads, so `prev` is always defined; the cast on the empty branch only satisfies olas's
 * updater type.
 */
export function patchShell(
  shell: ShellActions,
  fn: (shell: WorkspaceShell) => WorkspaceShell
): Snapshot {
  return shell.setData((prev) =>
    // The empty branch is unreachable in practice (see above); the double cast only
    // satisfies olas's `updater: (prev) => T` contract without fabricating a shell.
    prev ? fn(prev) : (prev as unknown as WorkspaceShell)
  );
}

/**
 * Fire-and-forget structure write with no rollback, for the optimistic activate and the server-push
 * handlers. A canonical `write`, so no snapshot layer accumulates on this always-subscribed entry.
 *
 * `cancel()` first, or a structure change can undo itself: a `write` does not supersede a
 * `getShell` request in flight, so an answer from before the change lands after it and restores the
 * old shell (a `workspace:tab-added` push took `[t1]` to `[t1, t2]` and the stale answer put back
 * `[t1]`). The fetches that can be in flight are the reconnect's, `restoreTab`'s and the MCP
 * cascade's.
 */
export function writeShell(
  shell: ShellActions,
  fn: (shell: WorkspaceShell) => WorkspaceShell
): void {
  // Nothing cached means the first load is in flight: there is nothing to patch, and cancelling
  // would stop the workspace arriving. `Entry.setData` would also pin `status: 'success'` over no
  // data. This makes the two optimistic callers safe without repeating the guard.
  if (shell.peek() === undefined) return;
  shell.cancel();
  shell.write((prev) =>
    // Same unreachable-empty branch as `patchShell` above, same reason.
    prev ? fn(prev) : (prev as unknown as WorkspaceShell)
  );
}
