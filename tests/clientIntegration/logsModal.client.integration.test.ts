/**
 * The operation-logs browser.
 *
 * **Every row this file filters, selects, diffs, exports and deletes was written by the sidecar
 * because the test DID something**: a query execution logs a `query` row (success or error),
 * `tab.executeGenerated` logs an `other` row carrying its own code, `createCollection` logs a
 * `create` and `deleteCollection` a `delete` (every writer goes through the log owner,
 * `operations/operationLogsService.ts`). So the feature is **S** almost end to end (the six
 * subscriptions, the seven filters that key them, the settings writes and the three destructive
 * mutations all run against real rows), with **P** for the modal itself and for the Report Issue
 * open, **C** for `confirm` / `clipboard` / `dialog` and the two `system` file procedures, and
 * **F** for the arms no real condition reaches here: a delete, a clear, a settings write and a
 * file procedure that reject, and a log file that reads empty. Each rejection shows an error
 * toast, and the refused settings write also leaves the stored value on screen.
 *
 * Four mechanics worth knowing before adding cases here:
 *
 *  1. **The row set is shared and every case must leave it intact**, except the last two, which
 *     bulk-delete and clear. `generateRows()` re-seeds what a destructive case consumed.
 *  2. **The search filter is debounced by 300ms**, and the debounced value is what resets the
 *     pager. So a search case waits for the LIST to re-key, not for the field.
 *  3. **Auto-select is a write, not a fallback** (the controller's own note): once a row is
 *     selected the 5s poll must not move it, so the sticky case re-fetches with a NEWER row on
 *     top and asserts the selection did not follow.
 *  4. **`handleOpenReportIssue` disposes this controller.** The modal stack renders only its top,
 *     so opening Report Issue on top of Logs unmounts Logs: the documented behavior, and the
 *     reason those two cases run last and reopen.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CtrlApi } from '@kontsedal/olas-core';
import type { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import type { ActivityRow } from '@shared/activity';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember
} from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/** The controller exports no api alias, so name one here rather than casting to `any`. */
type LogsModalApi = CtrlApi<typeof logsModalController>;

const COLLECTION = 'orders';
const SCRATCH = 'scratch';
const coll = (name: string) => `db.collection('${name}')`;

const SEED = [
  { _id: 'o1', region: 'eu', amount: 10 },
  { _id: 'o2', region: 'us', amount: 20 }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;
let modal: LogsModalApi;
let tempDir: string;

const open = async (): Promise<LogsModalApi> =>
  await openModal<LogsModalApi, 'logs'>(harness, 'logs', {});

/** Close and reopen, for the cases that are about construction or disposal. */
async function reopen(): Promise<void> {
  harness.fakes.deps.modals?.close('logs');
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal disposed' });
  modal = await open();
  await waitFor(() => modal.logs.data.peek() !== undefined, { label: 'the log list' });
}

/** How many times the link has seen `path` — the "did this reach the wire" assertion. */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

function rows(): ActivityRow[] {
  return modal.logs.data.peek()?.rows ?? [];
}

/** A record's type as the filter takes it: `category.action`. */
const kind = (row: ActivityRow) => `${row.category}.${row.action}`;

/** A MongoDB record's collection, from its target snapshot. */
function collectionOf(row: ActivityRow): string | undefined {
  const target = row.targetSnapshot;
  return target.kind === 'saved' && target.native?.providerId === 'mongodb'
    ? target.native.collection
    : undefined;
}

/**
 * One Document change row (`mutation.apply`) per call, carrying `code` as its stored request —
 * the cheapest honest row this app produces, and the one the search case keys on.
 *
 * It has to be `executeGenerated` (the procedure behind the result viewer's document actions):
 * `executePreview` runs the same sandbox but writes **no** operation log at all (`previewFeature.ts`), so
 * a fixture built on previews leaves the modal empty.
 */
async function generated(code: string): Promise<void> {
  await harness.trpc.tab.executeGenerated.mutate({
    connectionId: target.connectionId,
    dbName: target.dbName,
    code
  });
}

/**
 * The row set every case reads: two successful queries, one failed one, a `create`, a `delete`,
 * and three `other` rows with searchable code. Re-runnable, because the destructive cases at the
 * bottom of the file consume it.
 */
async function generateRows(): Promise<void> {
  await executeQueryTab(harness, tabId, {
    code: `${coll(COLLECTION)}.find({})`,
    until: () => queryTabMember(harness, tabId).queryTab.peek()?.result?.executing === false,
    label: 'a logged query',
    // In a `beforeAll`, so it can have more than `executeQueryTab`'s own 20s (which is bounded by
    // `testTimeout`); `hookTimeout` is 90s. This is the call that timed out at the old 10s on a
    // cold serial CI runner and took all twenty of the file's cases with it (2026-08-19).
    timeoutMs: 45_000
  });
  await executeQueryTab(harness, tabId, {
    code: `${coll(COLLECTION)}.countDocuments({})`,
    until: () =>
      queryTabMember(harness, tabId).queryTab.peek()?.code.includes('countDocuments') === true,
    label: 'a second logged query'
  });
  // A `query` row with `status: 'error'` — the sidecar logs the failure, not just the success.
  await executeQueryTab(harness, tabId, {
    code: `${coll(COLLECTION)}.findWithMagic()`,
    until: () => !!queryTabMember(harness, tabId).queryTab.peek()?.result?.error,
    label: 'a failed query'
  });
  await harness.trpc.connectionTree.createCollection.mutate({
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    collectionName: 'logs-scratch'
  });
  await harness.trpc.connectionTree.deleteCollection.mutate({
    connectionId: target.connectionId,
    dbName: fixture.dbName,
    collectionName: 'logs-scratch'
  });
  await generated(`${coll(SCRATCH)}.find({ marker: 'alpha' })`);
  await generated(`${coll(SCRATCH)}.find({ marker: 'beta' })`);
  await generated(`${coll(COLLECTION)}.find({ marker: 'gamma' })`);
}

beforeAll(async () => {
  fixture = await seedDatabase('logsmodal', { [COLLECTION]: SEED, [SCRATCH]: [{ _id: 's1' }] });
  tempDir = mkdtempSync(join(tmpdir(), 'monghoul-logs-'));
  await installModalCatalog();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'logs-modal',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  await generateRows();
  modal = await open();
  await waitFor(() => modal.logs.data.peek() !== undefined, { label: 'the log list' });
}, 180_000);

/**
 * Twenty cases over ONE member, so every case starts from the unfiltered list with no mode on.
 * Resetting here rather than in each case's tail is what keeps a failing case from handing the
 * next one a filter it never set — the first draft of this file failed six times for that reason
 * alone.
 */
beforeEach(async () => {
  harness.faults.clear();
  harness.fakes.confirm.answer = true;
  if (harness.root.api.modal.api.peek() === null) await reopen();
  modal.exitMultiSelect();
  modal.exitDiffMode();
  modal.resetFilters();
  await waitFor(() => modal.logs.data.peek() !== undefined, { label: 'the unfiltered list' });
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
  rmSync(tempDir, { recursive: true, force: true });
});

/**
 * Did `flag` go true while the handler was in flight?
 *
 * Both destructive handlers `await confirm.ask(...)` first, so the mutation — and its
 * `isPending` — only starts a microtask later. Polling microtasks catches it: `run()` sets the
 * flag synchronously and then awaits real HTTP, which is many microtasks wide.
 */
async function sawPending(flag: { peek: () => boolean }): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (flag.peek()) return true;
    await Promise.resolve();
  }
  return false;
}

describe('what the modal reads', () => {
  it('lists real rows with their counts, storage size and settings', async () => {
    await waitFor(() => rows().length > 0, { label: 'rows' });
    // Newest first, and every row is an operation this file performed.
    const types = new Set(rows().map(kind));
    expect(types).toContain('query.execute');
    expect(types).toContain('administration.create');
    expect(types).toContain('administration.drop');
    expect(types).toContain('mutation.apply');

    await waitFor(() => modal.totalCount.data.peek() !== undefined, { label: 'the count' });
    expect(modal.totalCount.data.peek()).toBe(rows().length);
    expect(modal.totalPages.peek()).toBe(1);

    await waitFor(() => (modal.storageSize.data.peek() ?? 0) > 0, { label: 'the storage size' });
    await waitFor(() => modal.retentionLimit.data.peek() !== undefined, { label: 'retention' });
    await waitFor(() => modal.responseConfig.data.peek() !== undefined, { label: 'the config' });
    expect(modal.responseConfig.data.peek()?.mode).toBeTruthy();
  }, 60_000);

  it('derives its dropdown options from the connection list and the current page', () => {
    // Two options: "All Connections" plus the one connection, carrying its colour field.
    expect(modal.connectionSelectOptions.peek()[0]).toEqual({
      value: 'all',
      label: 'All Connections'
    });
    expect(modal.connectionSelectOptions.peek()).toHaveLength(2);
    expect(modal.connectionSelectOptions.peek()[1]).toMatchObject({
      value: target.connectionId,
      label: 'logs-modal'
    });
    expect(Object.keys(modal.connectionColors.peek())).toEqual([target.connectionId]);

    // Collections come off the PAGE, not the server — the documented limitation.
    const options = modal.collectionOptions.peek().map((o) => o.value);
    expect(options[0]).toBe('all');
    expect(options).toContain(COLLECTION);
    expect(options).toContain(SCRATCH);
    // Sorted, and the collection-less rows (a failed query has none) contribute nothing.
    expect(options.slice(1)).toEqual([...options.slice(1)].sort());
  });

  it('auto-selects the first row and then leaves the selection alone', async () => {
    await reopen();
    await waitFor(() => modal.selectedLogId.peek() !== null, { label: 'the auto-selection' });
    const first = rows()[0];
    expect(modal.selectedLogId.peek()).toBe(first?.logId);
    expect(modal.selectedLog.peek()?.logId).toBe(first?.logId);

    // The detail record is a separate subscription, gated on there being a selection.
    await waitFor(() => modal.selectedLogDetail.data.peek()?.activity.logId === first?.logId, {
      label: 'the detail record'
    });
    // The list row carries the start of the request; the detail carries all of it.
    expect(modal.selectedLogDetail.data.peek()?.request?.text).toBe(first?.requestPreview);

    // A newer row arrives (the poll's job, driven here by a refetch): the selection is STICKY,
    // which is why auto-select is an effect that writes rather than a computed fallback.
    await generated(`${coll(SCRATCH)}.find({ marker: 'newest' })`);
    await modal.logs.refetch();
    await waitFor(() => rows()[0]?.logId !== first?.logId, { label: 'a newer row on top' });
    expect(modal.selectedLogId.peek()).toBe(first?.logId);
  }, 60_000);
});

describe('the filters', () => {
  it('narrows by type, status, connection and collection', async () => {
    const all = rows().length;

    modal.handleOperationTypeChange('administration.create');
    // `every()` on an EMPTY list is true, and a re-keyed subscription reads empty for a beat —
    // so the length is part of the predicate or the wait passes before the filter has applied.
    await waitFor(
      () => rows().length > 0 && rows().every((row) => kind(row) === 'administration.create'),
      { label: 'the create rows' }
    );
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(all);
    expect(modal.activeFilterCount.peek()).toBe(1);
    expect(modal.hasActiveFilters.peek()).toBe(true);

    modal.handleOperationTypeChange('all');
    modal.handleStatusChange('error');
    await waitFor(() => rows().length > 0 && rows().every((row) => row.state === 'error'), {
      label: 'the failed rows'
    });
    // The failed query is a `query` row with an error message the sidecar stored.
    expect(rows()[0]?.error?.message).toBeTruthy();

    modal.handleStatusChange('all');
    modal.handleCollectionChange(SCRATCH);
    // The collection filter is the EQUALITY its dropdown implies: the options are exact
    // collection names, but the sidecar filtered with `like(collectionName, '%scratch%')`,
    // so picking `scratch` also returned the `logs-scratch` rows.
    await waitFor(() => rows().length > 0 && rows().every((row) => collectionOf(row) === SCRATCH), {
      label: 'the scratch rows'
    });
    expect(rows().some((row) => collectionOf(row) === 'logs-scratch')).toBe(false);

    modal.handleCollectionChange('all');
    modal.handleConnectionChange(target.connectionId);
    await waitFor(() => rows().length === all, { label: 'the only connection' });
    expect(rows().every((row) => row.connectionId === target.connectionId)).toBe(true);

    // Two filters at once is two counted filters, and resetting clears the lot.
    modal.handleStatusChange('success');
    expect(modal.activeFilterCount.peek()).toBe(2);
    modal.resetFilters();
    expect(modal.activeFilterCount.peek()).toBe(0);
    expect(modal.hasActiveFilters.peek()).toBe(false);
    await waitFor(() => rows().length === all, { label: 'the unfiltered list' });
  }, 60_000);

  it('turns a time range into a lower bound, and an impossible one into an empty list', async () => {
    const all = rows().length;

    // Every row was written seconds ago, so the four relative ranges all include them.
    for (const range of ['1h', '24h', '7d', '30d']) {
      modal.handleTimeRangeChange(range);
      await waitFor(() => rows().length === all, { label: `the ${range} range` });
    }
    expect(modal.activeFilterCount.peek()).toBe(1);

    // A range the switch does not know means no lower bound at all — the same as "all time",
    // which is what makes the default arm safe.
    modal.handleTimeRangeChange('nonsense');
    await waitFor(() => rows().length === all, { label: 'an unknown range' });

    modal.handleTimeRangeChange('all');
    await waitFor(() => rows().length === all, { label: 'all time' });
    expect(modal.activeFilterCount.peek()).toBe(0);
  }, 60_000);

  it('waits for the debounce before it searches, and highlights what it searched for', async () => {
    const all = rows().length;
    modal.searchInput.set('gamma');
    // Not yet: the keystroke is not the filter. (The debounce is 300ms.)
    expect(modal.searchHighlight.peek()).toBe('');
    expect(rows().length).toBe(all);

    await waitFor(() => modal.searchHighlight.peek() === 'gamma', { label: 'the debounce' });
    await waitFor(() => rows().length === 1, { label: 'the searched row' });
    expect(rows()[0]?.requestPreview).toContain('gamma');
    expect(modal.activeFilterCount.peek()).toBe(1);

    // The trim is the highlighter's, not the query's: a padded term searches for the same rows.
    modal.searchInput.set('  gamma  ');
    await waitFor(() => rows().length === 1, { label: 'the padded search' });
    expect(modal.searchHighlight.peek()).toBe('gamma');

    modal.searchInput.set('');
    await waitFor(() => rows().length === all, { label: 'the search cleared' });
  }, 60_000);
});

describe('selection, keyboard and the two modes', () => {
  it('does the keyboard arithmetic, and consumes nothing when the list is empty', async () => {
    modal.resetFilters();
    await waitFor(() => rows().length > 2, { label: 'a few rows' });
    const ids = rows().map((row) => row.logId);

    // **Escape leaves the list unselected**, which is what the empty-detail hint advertises. The
    // auto-select latches per list, so a deliberate clear survives, including the list's own 5s
    // poll; an effect that tracked `selectedLogId` would put the FIRST row straight back.
    modal.handleSelectLog(ids[1]!);
    expect(modal.clearSelection()).toBe(true);
    expect(modal.selectedLogId.peek()).toBeNull();
    expect(modal.clearSelection()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(modal.selectedLogId.peek()).toBeNull();

    // …and the list still opens its first row when there is a NEW one to look at: a filter
    // change is a different list, and that is the arm the effect exists for.
    modal.handleOperationTypeChange('query.execute');
    await waitFor(() => modal.selectedLogId.peek() !== null, {
      label: 'the new list auto-selects'
    });
    modal.resetFilters();
    await waitFor(() => rows().length > 2, { label: 'every row back' });
    modal.handleSelectLog(ids[0]!);

    // Down from the first row steps to the second, and up steps back.
    expect(modal.navigateSelection(1)).toBe(true);
    expect(modal.selectedLogId.peek()).toBe(ids[1]);
    expect(modal.navigateSelection(-1)).toBe(true);
    expect(modal.selectedLogId.peek()).toBe(ids[0]);
    // At the top edge the key is still CONSUMED — it just does not move.
    expect(modal.navigateSelection(-1)).toBe(true);
    expect(modal.selectedLogId.peek()).toBe(ids[0]);

    // The bottom edge, walked to from the end of the list.
    modal.handleSelectLog(ids.at(-1)!);
    expect(modal.navigateSelection(1)).toBe(true);
    expect(modal.selectedLogId.peek()).toBe(ids.at(-1));

    // The "nothing selected yet" arms of both directions are reachable only where the
    // auto-select effect is gated OFF — inside multi-select mode, which is also the one place a
    // second Escape can report that it consumed nothing.
    modal.handleToggleMultiSelect();
    expect(modal.clearSelection()).toBe(true);
    expect(modal.selectedLogId.peek()).toBeNull();
    expect(modal.clearSelection()).toBe(false);
    expect(modal.navigateSelection(1)).toBe(true);
    expect(modal.selectedLogId.peek()).toBe(ids[0]);
    modal.clearSelection();
    expect(modal.navigateSelection(-1)).toBe(true);
    expect(modal.selectedLogId.peek()).toBe(ids.at(-1));
    modal.exitMultiSelect();

    // An empty list: a search that matches nothing, which is the only way to get one here.
    modal.searchInput.set('no-such-query-anywhere');
    await waitFor(() => rows().length === 0, { label: 'an empty list' });
    expect(modal.navigateSelection(1)).toBe(false);
    expect(modal.navigateSelection(-1)).toBe(false);
    expect(modal.clearSelection()).toBe(false);

    modal.searchInput.set('');
    await waitFor(() => rows().length > 2, { label: 'the rows back' });
  }, 60_000);

  it('multi-select suspends the detail subscription, and clears itself on exit', async () => {
    const ids = rows().map((row) => row.logId);
    modal.handleSelectLog(ids[0]!);
    await waitFor(() => modal.selectedLogDetail.data.peek()?.activity.logId === ids[0], {
      label: 'the detail record'
    });

    modal.handleToggleMultiSelect();
    expect(modal.multiSelectMode.peek()).toBe(true);
    // The detail query's `enabled` gate is reactive, so selecting rows while multi-select is on
    // fetches nothing at all — that is the whole point of gating it on the mode.
    const before = wireCalls('operationLogs.getActivity');
    modal.handleSelectLog(ids[1]!);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(wireCalls('operationLogs.getActivity')).toBe(before);

    modal.toggleSelect(ids[0]!);
    modal.toggleSelect(ids[1]!);
    expect(modal.selectedIds.peek().size).toBe(2);
    modal.toggleSelect(ids[1]!);
    expect(modal.selectedIds.peek().has(ids[1]!)).toBe(false);

    modal.selectAll();
    expect(modal.selectedIds.peek().size).toBe(rows().length);
    modal.deselectAll();
    expect(modal.selectedIds.peek().size).toBe(0);

    // With the auto-select effect gated off, nothing is selected — and the row projection says
    // so rather than falling back to the first row.
    modal.clearSelection();
    expect(modal.selectedLog.peek()).toBeNull();

    modal.selectAll();
    modal.handleToggleMultiSelect();
    expect(modal.multiSelectMode.peek()).toBe(false);
    expect(modal.selectedIds.peek().size).toBe(0);
  }, 60_000);

  it('diffs two rows, cycles the pair, and is exclusive with multi-select', async () => {
    // Compare mode picks only a query with a stored request. The `create` and `delete`
    // rows have none, and a Document change is not a query.
    const ids = rows()
      .filter((row) => row.category === 'query' && !!row.requestPreview)
      .map((row) => row.logId);
    const noQuery = rows().find((row) => row.category !== 'query')!;

    modal.handleToggleDiffMode();
    expect(modal.diffMode.peek()).toBe(true);
    expect(modal.diffLogIds.peek()).toEqual([null, null]);

    // A log with no query has nothing to compare, so a pick of one changes nothing.
    modal.handleDiffSelect(noQuery.logId);
    expect(modal.diffLogIds.peek()).toEqual([null, null]);

    modal.handleDiffSelect(ids[0]!);
    expect(modal.diffLogIds.peek()).toEqual([ids[0], null]);
    // Re-picking the same row while the second slot is empty restarts the pair rather than
    // diffing a row against itself.
    modal.handleDiffSelect(ids[0]!);
    expect(modal.diffLogIds.peek()).toEqual([ids[0], null]);

    modal.handleDiffSelect(ids[1]!);
    expect(modal.diffLogIds.peek()).toEqual([ids[0], ids[1]]);
    // Both sides are the SAME query definition with their own gates — one cache entry each.
    await waitFor(
      () =>
        modal.diffLogA.data.peek()?.activity.logId === ids[0] &&
        modal.diffLogB.data.peek()?.activity.logId === ids[1],
      { label: 'both diff records' }
    );

    // A third pick with the pair full starts over from that row.
    modal.handleDiffSelect(ids[2]!);
    expect(modal.diffLogIds.peek()).toEqual([ids[2], null]);

    // Turning multi-select on while diffing exits the diff, and the reverse also holds.
    modal.handleToggleMultiSelect();
    expect(modal.diffMode.peek()).toBe(false);
    expect(modal.diffLogIds.peek()).toEqual([null, null]);
    modal.handleToggleDiffMode();
    expect(modal.multiSelectMode.peek()).toBe(false);
    expect(modal.diffMode.peek()).toBe(true);

    modal.handleToggleDiffMode();
    expect(modal.diffMode.peek()).toBe(false);
  }, 60_000);

  it('collapses and expands a code block', () => {
    expect(modal.collapsedBlocks.peek().size).toBe(0);
    modal.toggleCollapsed('response');
    expect(modal.collapsedBlocks.peek().has('response')).toBe(true);
    modal.toggleCollapsed('query');
    expect(modal.collapsedBlocks.peek().size).toBe(2);
    modal.toggleCollapsed('response');
    expect(modal.collapsedBlocks.peek().has('response')).toBe(false);
  });
});

describe('the settings pane', () => {
  it('writes the retention limit and the response-storage config, and says when one fails', async () => {
    expect(modal.showSettings.peek()).toBe(false);
    modal.handleToggleSettings();
    expect(modal.showSettings.peek()).toBe(true);

    // Each write invalidates the query behind the `<Select>`, so the value comes back from the
    // sidecar rather than from local state.
    modal.handleRetentionChange('2000');
    await waitFor(() => modal.retentionLimit.data.peek() === 2000, { label: 'the new retention' });
    expect(await harness.trpc.operationLogs.getRetentionLimit.query()).toBe(2000);

    modal.handleResponseModeChange('none');
    await waitFor(() => modal.responseConfig.data.peek()?.mode === 'none', {
      label: 'the response mode'
    });
    // The size handler re-sends the CURRENT mode, so changing one does not reset the other.
    modal.handleResponseMaxSizeChange('50');
    await waitFor(() => modal.responseConfig.data.peek()?.maxSizeKb === 50, {
      label: 'the response size'
    });
    expect(modal.responseConfig.data.peek()?.mode).toBe('none');
    // …and the mode handler re-sends the current size for the same reason.
    modal.handleResponseModeChange('stripped');
    await waitFor(() => modal.responseConfig.data.peek()?.mode === 'stripped', {
      label: 'the mode back'
    });
    expect(modal.responseConfig.data.peek()?.maxSizeKb).toBe(50);

    // A refused write must not leave the `<Select>` showing a value the sidecar never stored: the
    // control's whole job is to report the current setting. The read still shows the STORED value.
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('operationLogs.setRetentionLimit', new Error('disk full'));
    modal.handleRetentionChange('100');
    await waitFor(() => harness.fakes.toasts.length > 0, { label: 'the failure toast' });
    // The error travels as the toast's `detail`, not inside its message.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to set the log retention limit',
      detail: 'disk full'
    });
    expect(modal.retentionLimit.data.peek()).toBe(2000);
    harness.faults.clear();

    modal.handleToggleSettings();
    expect(modal.showSettings.peek()).toBe(false);
  }, 60_000);
});

describe('the actions', () => {
  it('copies a log’s code, and says so when the clipboard refuses', async () => {
    harness.fakes.clipboard.written.length = 0;
    harness.fakes.toasts.length = 0;

    await modal.handleCopyCode('db.collection("orders").find({})');
    expect(harness.fakes.clipboard.written).toEqual(['db.collection("orders").find({})']);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Copied to clipboard'
    });

    harness.fakes.clipboard.failWith = new Error('no host clipboard');
    await modal.handleCopyCode('anything');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to copy to clipboard'
    });
    harness.fakes.clipboard.failWith = null;
  });

  it('exports the whole filtered result through the sidecar, and cancels', async () => {
    modal.resetFilters();
    await waitFor(() => rows().length > 0, { label: 'rows to export' });
    const target = join(tempDir, 'operation-logs.json');
    harness.fakes.dialog.savedFile.length = 0;
    harness.fakes.dialog.nextSaveFile = target;
    harness.fakes.toasts.length = 0;

    await modal.handleExport('json');

    // The SIDECAR writes the file from the grant (`exportActivities`), read back here.
    expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('json');
    expect(harness.fakes.dialog.savedFile.at(-1)?.defaultName).toMatch(
      /^operation-logs-\d{4}-\d{2}-\d{2}$/
    );
    expect(existsSync(target)).toBe(true);
    const written = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>[];
    // The whole result, flat: every row of the filter, each with its steps.
    expect(written.length).toBeGreaterThanOrEqual(rows().length);
    expect(Array.isArray(written[0]?.['steps'])).toBe(true);
    expect(written.map((row) => row['logId'])).toContain(rows()[0]?.logId);
    expect(written[0]).not.toHaveProperty('request');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `Exported ${written.length.toLocaleString()} ${written.length === 1 ? 'log' : 'logs'}`
    });

    // The tick adds the captured requests.
    const withRequests = join(tempDir, 'operation-logs-requests.json');
    harness.fakes.dialog.nextSaveFile = withRequests;
    modal.toggleIncludeRequests();
    await modal.handleExport('json');
    modal.toggleIncludeRequests();
    const full = JSON.parse(readFileSync(withRequests, 'utf8')) as Record<string, unknown>[];
    expect(full.some((row) => row['request'] !== undefined)).toBe(true);

    // CSV, with the operation and parent IDs that tie an attempt to its run.
    const csv = join(tempDir, 'operation-logs.csv');
    harness.fakes.dialog.nextSaveFile = csv;
    await modal.handleExport('csv');
    const header = readFileSync(csv, 'utf8').split('\r\n')[0];
    expect(header).toContain('operationId');
    expect(header).toContain('parentOperationId');

    // The cancelled dialog writes nothing at all.
    const before = wireCalls('operationLogs.exportActivities');
    harness.fakes.dialog.nextSaveFile = null;
    await modal.handleExport('json');
    expect(wireCalls('operationLogs.exportActivities')).toBe(before);

    // A failing write reports rather than pretending.
    harness.fakes.dialog.nextSaveFile = join(tempDir, 'never-written.json');
    harness.faults.failNext('operationLogs.exportActivities', new Error('read-only volume'));
    await modal.handleExport('json');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not export logs'
    });
    harness.faults.clear();
  }, 60_000);

  it('exports the sidecar’s own log file', async () => {
    const target = join(tempDir, 'server.log');
    harness.fakes.dialog.savedFile.length = 0;
    harness.fakes.dialog.nextSaveFile = target;
    harness.fakes.toasts.length = 0;

    await modal.handleExportServerLogs();

    expect(harness.fakes.dialog.savedFile.at(-1)?.fileType).toBe('log');
    // Two outcomes are both correct and both are the sidecar's answer, so the case follows it:
    // a sidecar that has written its log file exports it, and one whose file does not exist yet
    // says so instead of writing an empty file.
    if (harness.fakes.toasts.at(-1)?.message === 'Server logs exported') {
      expect(existsSync(target)).toBe(true);
      expect(readFileSync(target, 'utf8').length).toBeGreaterThan(0);
    } else {
      expect(harness.fakes.toasts.at(-1)).toMatchObject({
        level: 'info',
        message: 'Server log file is empty'
      });
      expect(existsSync(target)).toBe(false);
    }

    // The empty-file arm needs F: this sidecar has been logging since it booted, so
    // `system.getLogs` will not answer with an empty body on demand — and the branch is what a
    // user with a freshly-created log file gets.
    harness.fakes.dialog.nextSaveFile = join(tempDir, 'empty.log');
    harness.fakes.toasts.length = 0;
    harness.faults.answerNext('system.getLogs', { content: '', path: 'monghoul.log', size: 0 });
    await modal.handleExportServerLogs();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'info',
      message: 'Server log file is empty'
    });
    expect(existsSync(join(tempDir, 'empty.log'))).toBe(false);
    harness.faults.clear();

    // The cancel arm asks the sidecar for nothing — the dialog comes FIRST here, unlike the
    // JSON export's empty check.
    const before = wireCalls('system.getLogs');
    harness.fakes.dialog.nextSaveFile = null;
    await modal.handleExportServerLogs();
    expect(wireCalls('system.getLogs')).toBe(before);

    // F, for the one arm a real sidecar will not produce on demand: a `getLogs` that rejects.
    harness.fakes.dialog.nextSaveFile = join(tempDir, 'never.log');
    harness.faults.failNext('system.getLogs', new Error('log file locked'));
    await modal.handleExportServerLogs();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to export server logs'
    });
    harness.faults.clear();
  }, 60_000);

  it('opens a logged query as a draft and closes itself, and opens no draft for a write', async () => {
    await reopen();
    modal.resetFilters();
    const isQuery = (row: ActivityRow) =>
      row.category === 'query' && !!row.requestPreview && !!row.connectionId;
    await waitFor(() => rows().some(isQuery), { label: 'a query with code' });
    const row = rows().find(isQuery)!;
    const detail = await harness.trpc.operationLogs.getActivity.query({ logId: row.logId });
    const tabsBefore = harness.root.api.tabs.items.peek().length;

    // The guard first: a Document change carries code, but it is a write, so it opens nothing.
    const write = rows().find((entry) => entry.category === 'mutation')!;
    const writeDetail = await harness.trpc.operationLogs.getActivity.query({
      logId: write.logId
    });
    const before = wireCalls('tab.addQuery');
    await modal.handleOpenInTab(writeDetail);
    expect(wireCalls('tab.addQuery')).toBe(before);

    // A query with code but no collection takes the other half of the title ternary: a relative
    // timestamp instead of a collection name.
    const noCollection = rows().find(
      (entry) => entry.category === 'query' && !!entry.requestPreview && !collectionOf(entry)
    );
    if (noCollection) {
      const tabsAtStart = harness.root.api.tabs.items.peek().length;
      const bare = await harness.trpc.operationLogs.getActivity.query({
        logId: noCollection.logId
      });
      await modal.handleOpenInTab({
        ...bare,
        activity: { ...bare.activity, connectionId: target.connectionId }
      });
      await waitFor(() => harness.root.api.tabs.items.peek().length === tabsAtStart + 1, {
        label: 'the untitled-query tab'
      });
      await reopen();
      modal.resetFilters();
      await waitFor(() => rows().length > 0, { label: 'the rows back' });
    }

    const opening = modal.handleOpenInTab(detail);
    // No `await` before the flag here: `handleOpenInTab` sets it synchronously.
    expect(modal.isAddTabPending.peek()).toBe(true);
    await opening;

    await waitFor(() => harness.root.api.tabs.items.peek().length === tabsBefore + 1, {
      label: 'the new tab'
    });
    // The modal closed itself through `deps.modals`, which disposes its controller.
    expect(harness.fakes.modals.closed).toContain('logs');
    await waitFor(() => harness.root.api.modal.api.peek() === null, {
      label: 'the modal disposed'
    });
  }, 90_000);
});

describe('deleting', () => {
  it('deletes one row, and reports a delete that fails', async () => {
    await reopen();
    modal.resetFilters();
    await waitFor(() => rows().length > 1, { label: 'rows' });
    const doomed = rows()[1]!;
    const countBefore = rows().length;

    // Selected AND ticked, so both clean-ups have something to do.
    modal.handleSelectLog(doomed.logId);
    modal.toggleSelect(doomed.logId);
    await modal.handleDeleteLog(doomed.logId);

    // The handler nulls the selection because the row it pointed at is gone. The auto-select
    // effect latches per list, and a delete is not a new list, so the first row does not come
    // back (the same latch that lets Escape deselect).
    expect(modal.selectedLogId.peek()).toBeNull();
    expect(modal.selectedIds.peek().has(doomed.logId)).toBe(false);
    // The invalidation is the controller's own, so the list shrinks without a manual refetch.
    await waitFor(() => rows().length === countBefore - 1, { label: 'the row gone' });
    expect(rows().some((row) => row.logId === doomed.logId)).toBe(false);

    // Deleting a row that is NOT the selected one leaves the selection alone — the other arm of
    // the same guard.
    const keep = rows()[0]!.logId;
    modal.handleSelectLog(keep);
    const other = rows().find((row) => row.logId !== keep)!;
    await modal.handleDeleteLog(other.logId);
    expect(modal.selectedLogId.peek()).toBe(keep);
    await waitFor(() => !rows().some((row) => row.logId === other.logId), {
      label: 'the other row gone'
    });

    harness.fakes.toasts.length = 0;
    harness.faults.failNext('operationLogs.delete', new Error('row is locked'));
    await modal.handleDeleteLog(rows()[0]!.logId);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to delete log',
      detail: 'row is locked'
    });
    harness.faults.clear();
  }, 90_000);

  it('bulk-deletes what is ticked, after asking', async () => {
    modal.resetFilters();
    await waitFor(() => rows().length > 2, { label: 'rows' });
    const ids = rows()
      .slice(0, 2)
      .map((row) => row.logId);
    const countBefore = rows().length;

    // Nothing ticked: no confirm, no write.
    harness.fakes.confirm.asked.length = 0;
    modal.handleToggleMultiSelect();
    await modal.handleBulkDelete();
    expect(harness.fakes.confirm.asked).toEqual([]);

    // A no leaves them alone…
    harness.fakes.confirm.answer = false;
    modal.toggleSelect(ids[0]!);
    modal.toggleSelect(ids[1]!);
    await modal.handleBulkDelete();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Delete Selected',
      message: 'Delete 2 selected logs?'
    });
    expect(rows().length).toBe(countBefore);
    expect(modal.selectedIds.peek().size).toBe(2);

    // …and a yes takes the two rows, the selection and the mode with it.
    harness.fakes.confirm.answer = true;
    const deleting = modal.handleBulkDelete();
    expect(await sawPending(modal.isBulkDeleting)).toBe(true);
    await deleting;
    expect(modal.selectedIds.peek().size).toBe(0);
    expect(modal.multiSelectMode.peek()).toBe(false);
    await waitFor(() => rows().length === countBefore - 2, { label: 'the rows gone' });
    expect(rows().some((row) => ids.includes(row.logId))).toBe(false);

    // The singular message is the other half of the plural above.
    harness.fakes.confirm.asked.length = 0;
    modal.handleToggleMultiSelect();
    modal.toggleSelect(rows()[0]!.logId);
    harness.fakes.confirm.answer = false;
    await modal.handleBulkDelete();
    expect(harness.fakes.confirm.asked.at(-1)?.message).toBe('Delete 1 selected log?');
    harness.fakes.confirm.answer = true;
    modal.exitMultiSelect();
  }, 90_000);

  it('clears every log, and reports a clear that fails', async () => {
    modal.resetFilters();
    await waitFor(() => rows().length > 0, { label: 'rows' });

    // A no is a no: the confirm is the only thing standing between a click and every row.
    harness.fakes.confirm.answer = false;
    harness.fakes.confirm.asked.length = 0;
    await modal.handleClearLogs();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({ title: 'Clear Logs' });
    expect(rows().length).toBeGreaterThan(0);

    // F: the clear itself rejecting is the one arm nothing real produces here.
    harness.fakes.confirm.answer = true;
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('operationLogs.clear', new Error('table is locked'));
    await modal.handleClearLogs();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to clear logs',
      detail: 'table is locked'
    });
    expect(rows().length).toBeGreaterThan(0);
    harness.faults.clear();

    // And for real. The refresh is awaited BEFORE the selection is dropped — the ordering the
    // controller's comment calls load-bearing — so the auto-select effect has an empty list to
    // look at rather than a cache full of deleted rows.
    const clearing = modal.handleClearLogs();
    expect(await sawPending(modal.isClearPending)).toBe(true);
    await clearing;

    expect(rows()).toEqual([]);
    expect(modal.selectedLogId.peek()).toBeNull();
    expect(modal.selectedIds.peek().size).toBe(0);
    await waitFor(() => modal.totalCount.data.peek() === 0, { label: 'the count at zero' });
    expect(await harness.trpc.operationLogs.countActivities.query({ filter: {} })).toBe(0);
    // No rows is no pages — the pager's other arm.
    expect(modal.totalPages.peek()).toBe(0);
  }, 90_000);

  it('pages through more rows than fit, and a filter change goes back to page one', async () => {
    // One page is 50 rows, so this is the only case that needs a big set — and it builds it the
    // same way as every other row here, one real operation at a time.
    for (let i = 0; i < 55; i++) {
      await generated(`${coll(SCRATCH)}.find({ page: ${i} })`);
    }
    // The count is its own query on its own 5s poll, so it is refetched too rather than waited on.
    await modal.logs.refetch();
    await modal.totalCount.refetch();
    await waitFor(() => modal.totalCount.data.peek() === 55, { label: '55 rows' });
    expect(modal.totalPages.peek()).toBe(2);
    expect(rows().length).toBe(50);
    expect(modal.page.peek()).toBe(0);

    // Back at the first page there is nothing to go back to.
    modal.handlePrevPage();
    expect(modal.page.peek()).toBe(0);

    // Keyset pages: page 2 reads with the cursor and the boundary of page 1.
    modal.handleNextPage();
    expect(modal.page.peek()).toBe(1);
    await waitFor(() => rows().length === 5, { label: 'the last page' });
    expect(modal.totalCount.data.peek()).toBe(55);
    // …and nothing past the last one.
    modal.handleNextPage();
    expect(modal.page.peek()).toBe(1);

    // A filter is a new result set, so it takes the pager back with it.
    modal.handleOperationTypeChange('mutation.apply');
    expect(modal.page.peek()).toBe(0);
    // A turn waits for the page on screen, so the wait includes the load.
    await waitFor(() => !modal.logs.isLoading.peek() && rows().length === 50, {
      label: 'the first page again'
    });

    // The debounced search resets the page through its own effect rather than a handler.
    modal.handleNextPage();
    expect(modal.page.peek()).toBe(1);
    modal.searchInput.set('page: 3');
    await waitFor(() => modal.page.peek() === 0, { label: 'the debounced page reset' });
    await waitFor(() => rows().length > 0 && rows().length < 50, { label: 'the searched rows' });

    modal.resetFilters();
  }, 180_000);
});

describe('Report Issue on top', () => {
  it('opens the other modal and lets this one unmount', async () => {
    await reopen();
    harness.fakes.modals.opened.length = 0;
    // `reopen()` closed the old member, so the recorded closes are counted from here.
    const closesBefore = harness.fakes.modals.closed.length;

    modal.handleOpenReportIssue();

    expect(harness.fakes.modals.opened.at(-1)?.id).toBe('report-issue');
    // Logs is NOT closed — it is simply no longer the top of the stack, and the tree owns only
    // the top, so its controller is disposed and the modal comes back in its default state.
    expect(harness.fakes.modals.closed.length).toBe(closesBefore);
    await waitFor(() => harness.root.api.modal.api.peek() !== null, { label: 'the other modal' });
    expect(harness.root.api.modal.members.items.peek().map((m) => m.key)).toEqual(['report-issue']);
  }, 60_000);
});
