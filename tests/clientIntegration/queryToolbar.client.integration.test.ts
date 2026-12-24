/**
 * The query toolbar, the row above the editor.
 *
 * Almost everything here is a **user action with a server consequence**, so the file is **S**
 * first: the two target dropdowns write the tab row, the favourites buttons write real favourite
 * rows, and Explain runs a real `.explain()` through `tab.executePreview`. **C** for the
 * capabilities the toolbar reaches for (`confirm` for the write-protection gate, `editorBuffer`
 * for the code that gate reads, `clipboard` for the date helper's copy), **P** for the debloater:
 * the five toolbar items are feature ids, and hiding one drops the date helper's whole controller.
 *
 * **F is used three times, each for a branch with no real condition:** a stop that fails, an
 * explain call that REJECTS (as opposed to answering `success: false`, which an invalid query
 * really does), and the replica-set status: `mongodb-plain` is a standalone, so
 * `replSetGetStatus` errors and the sidecar answers `null` by design.
 *
 * Four mechanics worth knowing before adding cases here:
 *
 *  1. **The two dropdown writes are fire-and-forget and optimistic in time.** `updateTarget` /
 *     `setReadPreference` patch `tabGetQuery` in `onMutate` and never roll back, so the patch is
 *     observable synchronously, and the SERVER's copy needs its own wait (neither procedure
 *     broadcasts).
 *  2. **The write-protection gate reads the editor BUFFER, not the record** (`getCode(tabId) ??
 *     t.code`), while the execution runs the code the sidecar has. They agree here only because
 *     `typeQueryCode` writes both.
 *  3. **`executingOperationId` is a fast path, not the truth.** `onExecute` sets it as soon as any
 *     in-flight target write has settled (one microtask, no server round trip) and the mutation's
 *     `.finally` clears it; `tab.result.executing` (a server push) is the authoritative half and
 *     they are OR-ed, so a case about the fast path has to assert before a push can land. It is
 *     not *synchronous*: `settleTargetWrites` awaits a dropdown write the execution would
 *     otherwise overtake.
 *  4. **There is no blank query tab in this app** (`useTabPanelController.tsx` sends the user to
 *     the palette instead), and deleting a connection deletes the tabs that point at it
 *     (`connectionTree.ts`), so `databaseOptions`' "no such connection" guard has no honest
 *     arrangement from here. It is defensive code for the frame before `connectionTree.get`
 *     resolves.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  type ToolbarTier,
  widthNeeded
} from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.widths';
import type { QueryTab } from '@shared/types';
import {
  arrangeConnection,
  type ConnectedCollection,
  executeQueryTab,
  openCollectionTab,
  queryTabMember,
  typeQueryCode
} from '@tests/clientIntegration/arrange';
import { refreshDatabases } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import {
  addConnection as addProfile,
  editConnection as editProfile,
  profileRecords
} from '@tests/clientIntegration/profileRoutes';
import {
  installPublishedServices,
  type PublishedServices
} from '@tests/helpers/client/publishedServices';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const COLLECTION = 'orders';
const SCRATCH = 'scratch';
const coll = (name: string) => `db.collection('${name}')`;
const FIND_ALL = `${coll(COLLECTION)}.find({}).sort({ _id: -1 }).limit(100)`;

const SEED = [
  { _id: 'o1', region: 'eu', amount: 10 },
  { _id: 'o2', region: 'us', amount: 20 },
  { _id: 'o3', region: 'eu', amount: 30 }
];

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;
let published: PublishedServices;
let disposeModalService: (() => void) | null = null;

function tab() {
  return queryTabMember(harness, tabId);
}
function toolbar() {
  return tab().queryToolbar;
}
function record(): QueryTab | null {
  return tab().queryTab.peek();
}

/**
 * One pixel under the width the toolbar row needs at `tier`.
 *
 * The break points are added up from the parts in the row (`queryToolbar.widths.ts`), so the
 * cases take them from `widthNeeded` and leave the numbers to its unit test. The parts are the
 * ones the controller's own `toolbarParts` reads.
 */
function justUnder(tier: ToolbarTier): number {
  const bar = toolbar();
  const parts = {
    ...bar.toolbarVisible.peek(),
    replicaSelector: bar.hasReplicaSet.peek() && bar.replicaOptions.peek().length > 0,
    savedFavorite: !!bar.favoriteId.peek()
  };
  return widthNeeded(parts, tier) - 1;
}

/** How many times the link has seen `path` — the "did this reach the wire" assertion. */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

/**
 * `waitFor`'s asynchronous twin, for the assertions that are about what the SIDECAR stored
 * rather than what the tree shows — neither dropdown write broadcasts, so the cached record
 * catches up only when something refetches it.
 */

/** The tab row as the sidecar holds it, narrowed to the query kind this file only opens. */
async function queryRow(id: string = tabId) {
  const row = await harness.trpc.tab.get.query({ id });
  return row?.type === 'query' ? row : undefined;
}

/** Patch the connection row, then make the tree see it (`editConnection` broadcasts nothing). */
async function editConnection(
  patch: Record<string, unknown>,
  connectionId = target.connectionId
): Promise<void> {
  const all = (await profileRecords(harness.trpc)) as unknown as Record<string, any>[];
  const row = all.find((c) => c['id'] === connectionId)!;
  await editProfile(harness.trpc, {
    id: connectionId,
    name: row['name'],
    uri: row['uri'],
    ...patch
  } as never);
  await harness.root.api.refetchConnections();
}

/** A second connection row the tree can see. `sync` gives it the fixture's databases. */
async function addConnection(name: string, sync: boolean): Promise<string> {
  const created = await addProfile(harness.trpc, {
    name,
    uri: MONGO_URI
  });
  if (sync) {
    await harness.trpc.connectionTree.connect.mutate({ connectionId: created.id });
    await refreshDatabases(harness.trpc, created.id);
  }
  await harness.root.api.refetchConnections();
  return created.id;
}

/**
 * Type code, and make the RECORD catch up with it.
 *
 * `tab.setCode` broadcasts nothing (`arrange.ts` trap 1), so every branch that reads the
 * record's `code` — `hasCode`, `isExplainDisabled`, the explain guard, the favourite save —
 * keeps seeing the previous query until something refetches the body. In the app that
 * something is the next server push; here it is the app's own query handle, the same move
 * `arrange.ts` makes with `refetchConnections()`.
 */
async function setCode(code: string): Promise<void> {
  await typeQueryCode(harness, tabId, code);
  await tabGetQuery.invalidate(tabId);
  await waitFor(() => record()?.code === code, { label: 'the record’s code' });
}

/** Point the tab back at the fixture's connection + database, whatever a case left behind. */
async function restoreTarget(): Promise<void> {
  const bar = toolbar();
  if (bar.connectionId.peek() !== target.connectionId) bar.onConnectionChange(target.connectionId);
  if (bar.dbName.peek() !== target.dbName) bar.onDatabaseChange(target.dbName);
  await waitForServer(
    async () => {
      const row = await queryRow();
      return row?.connectionId === target.connectionId && row?.dbName === target.dbName;
    },
    { label: 'the target restored' }
  );
}

/** Drop every favourite row, so a case that counts them starts from a known number. */
async function clearFavorites(): Promise<void> {
  const all = await harness.trpc.favoriteQueries.getAll.query();
  for (const favorite of all) {
    await harness.trpc.favoriteQueries.remove.mutate({ id: favorite.id });
  }
}

beforeAll(async () => {
  fixture = await seedDatabase('querytoolbar', { [COLLECTION]: SEED, [SCRATCH]: [] });
  published = installPublishedServices();
  harness = await createIntegrationHarness();
  // The favourites writes are shared MODULE functions with no `ctx`, so a modal they open goes
  // through the module-level `modalService` rather than `deps.modals`. Unregistered, it would
  // drop with a warning.
  disposeModalService = harness.fakes.installModalService();
  target = await arrangeConnection(harness, {
    label: 'query-toolbar',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  tabId = await openCollectionTab(harness, target);
  // The toolbar's own subscription (`connectionTree.get`) has to have answered before any
  // derivation over it means anything.
  await waitFor(() => toolbar().connectionOptions.peek().length > 0, {
    label: 'the connection list'
  });
}, 120_000);

/**
 * One tab, one connection, twenty-two cases: a case that fails half way through would
 * otherwise hand the next one a tab pointed somewhere else, and the cascade hides which
 * assertion was the real one. Restoring here (rather than in each case's tail) is what keeps
 * a red run readable.
 */
beforeEach(async () => {
  harness.faults.clear();
  harness.fakes.confirm.answer = true;
  await restoreTarget();
});

afterAll(async () => {
  published?.dispose();
  disposeModalService?.();
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

describe('the target selectors', () => {
  it('offers the connections, and the databases the connection’s filter allows', async () => {
    const bar = toolbar();
    expect(bar.connectionOptions.peek()).toEqual([
      expect.objectContaining({ value: target.connectionId, label: 'query-toolbar' })
    ]);
    // The options read the connection's cached databases list, which the
    // toolbar loads after it mounts: waited, not read, on a slower runner.
    await waitFor(() => bar.databaseOptions.peek().some((o) => o.value === fixture.dbName), {
      label: 'the cached databases list'
    });

    // `allow` mode: the list is the filter. Same procedure the connection modal's
    // write-protection / filter section uses, and it broadcasts nothing — hence the refetch
    // inside the helper.
    await editConnection({ dbFilterMode: 'allow', filteredDatabases: [fixture.dbName] });
    await waitFor(() => bar.databaseOptions.peek().length === 1, { label: 'the allow filter' });
    expect(bar.databaseOptions.peek()).toEqual([{ value: fixture.dbName, label: fixture.dbName }]);

    // `ignore` mode, the default, is the complement: a hidden database leaves the dropdown. The
    // tab's own database is the exception. It stays in the list while the tab uses it, so the
    // selector keeps its name and the tab keeps working (the tree's Hide and Show Again).
    await editConnection({ dbFilterMode: 'ignore', filteredDatabases: [] });
    await waitFor(() => bar.databaseOptions.peek().length > 1, { label: 'the whole list' });
    const other = bar.databaseOptions.peek().find((o) => o.value !== fixture.dbName)?.value;
    if (!other) throw new Error('the server lists no second database');
    await editConnection({
      dbFilterMode: 'ignore',
      filteredDatabases: [other, fixture.dbName]
    });
    await waitFor(() => !bar.databaseOptions.peek().some((o) => o.value === other), {
      label: 'the ignore filter'
    });
    expect(bar.dbName.peek()).toBe(fixture.dbName);
    expect(bar.databaseOptions.peek().map((o) => o.value)).toContain(fixture.dbName);

    await editConnection({ dbFilterMode: 'ignore', filteredDatabases: [] });
    await waitFor(() => bar.databaseOptions.peek().some((o) => o.value === fixture.dbName), {
      label: 'the filter cleared'
    });
  }, 60_000);

  it('keeps the database across a connection change only when the new one has it', async () => {
    const bar = toolbar();
    const synced = await addConnection('query-toolbar-synced', true);
    const unsynced = await addConnection('query-toolbar-unsynced', false);
    await waitFor(() => bar.connectionOptions.peek().length === 3, {
      label: 'three connections in the dropdown'
    });
    // The toolbar decides from each connection's cached databases list, which it loads for a new
    // profile after it appears; the synced one's must be in before the change.
    await waitFor(
      () =>
        (bindFor(harness.trpc, catalogListQuery).peek(synced, null)?.items ?? []).some(
          (item) => item.name === fixture.dbName
        ),
      { label: "the synced connection's cached list" }
    );

    // The guard: a connection id the list does not hold is not a target, so nothing is written
    // at all (not even an optimistic patch).
    const before = wireCalls('tab.updateTarget');
    bar.onConnectionChange('no-such-connection');
    expect(wireCalls('tab.updateTarget')).toBe(before);
    expect(bar.connectionId.peek()).toBe(target.connectionId);

    // A connection whose databases were synced has the same database name, so the target
    // moves and the database survives — and the patch is observable BEFORE the wire answers,
    // because that is what keeps the dropdown from lagging behind the click.
    bar.onConnectionChange(synced);
    expect(bar.connectionId.peek()).toBe(synced);
    expect(bar.dbName.peek()).toBe(fixture.dbName);
    expect(bar.isTargetChangePending.peek()).toBe(true);
    await waitForServer(async () => (await queryRow())?.connectionId === synced, {
      label: 'tab.updateTarget (synced)'
    });
    await waitFor(() => bar.isTargetChangePending.peek() === false, {
      label: 'the write to settle'
    });

    // A connection nobody synced has no databases at all, so the database is CLEARED — which
    // is what disables Run until the user picks one.
    bar.onConnectionChange(unsynced);
    expect(bar.dbName.peek()).toBe('');
    expect(bar.databaseOptions.peek()).toEqual([]);
    expect(bar.isExecuteDisabled.peek()).toBe(true);
    await waitForServer(async () => (await queryRow())?.dbName === '', {
      label: 'tab.updateTarget (cleared)'
    });

    await restoreTarget();
    expect(bar.isExecuteDisabled.peek()).toBe(false);
    // The two extra rows are the tab's business only through their ids; deleting them would
    // delete this tab (`connectionTree.ts:154`), so they stay.
  }, 90_000);

  it('has no read preference to offer against a standalone, and writes the one it does', async () => {
    const bar = toolbar();
    // S: `mongodb-plain` is a standalone, so the sidecar's `replSetGetStatus` throws and it
    // answers `null` — no selector, no options.
    await waitFor(() => bar.hasReplicaSet.peek() === false, { label: 'the replica status' });
    expect(bar.replicaOptions.peek()).toEqual([]);

    // The write itself does not depend on the selector being offered: the dropdown's value is
    // the user's intent, patched optimistically and never rolled back.
    bar.onReadPreferenceChange('secondaryPreferred');
    expect(bar.readPreference.peek()).toBe('secondaryPreferred');
    expect(bar.isReadPreferencePending.peek()).toBe(true);
    await waitForServer(async () => (await queryRow())?.readPreference === 'secondaryPreferred', {
      label: 'tab.setReadPreference'
    });

    // The blank option is "no preference", and CLEARING has to reach the row. The model sends
    // `null`, which the repository reads as "remove the key". An `undefined` would be
    // indistinguishable from "the caller did not mention this field", so nothing would be written:
    // the dropdown would clear (its patch has no rollback, by design) while the row kept
    // `secondaryPreferred` and every following execution still asked a secondary.
    bar.onReadPreferenceChange('');
    expect(bar.readPreference.peek()).toBe('');
    await waitForServer(async () => (await queryRow())?.readPreference == null, {
      label: 'the preference cleared'
    });

    // Setting it back to a real value still works, which is what leaves the row in a known state
    // — and proves the clear did not break the ordinary write.
    bar.onReadPreferenceChange('primary');
    await waitForServer(async () => (await queryRow())?.readPreference === 'primary', {
      label: 'tab.setReadPreference (primary)'
    });
  }, 60_000);

  it('offers the five read preferences when the connection IS a replica set', async () => {
    const bar = toolbar();
    // F, `answerAlways` — and the reason: a replica set is a different SERVER, not a different
    // request. `docker/docker-compose.test.yml` has a three-node `mongodb-replica`, but the suite's
    // documented prerequisite is `mongodb-plain` alone, and nothing else in this feature
    // reads the status: `hasReplicaSet` gates the selector's existence and `replicaOptions` is
    // a constant list. So the substitution buys the whole branch and costs one query's
    // contract.
    harness.faults.answerAlways('connectionTree.getReplicaSetStatus', {
      setName: 'rs0',
      members: [
        { name: 'localhost:27017', health: 1, state: 1, stateStr: 'PRIMARY', self: true },
        { name: 'localhost:27018', health: 1, state: 2, stateStr: 'SECONDARY', self: false }
      ]
    });
    // The subscription is keyed by connection id, so it takes a connection this root has never
    // asked about: a cached `null` from an earlier case would not fetch again.
    const fresh = await addConnection('query-toolbar-replica', true);
    await waitFor(() => bar.connectionOptions.peek().some((o) => o.value === fresh), {
      label: 'the replica-set connection in the dropdown'
    });
    bar.onConnectionChange(fresh);

    await waitFor(() => bar.hasReplicaSet.peek() === true, { label: 'the replica set' });
    expect(bar.replicaOptions.peek().map((o) => o.value)).toEqual([
      'primary',
      'primaryPreferred',
      'secondary',
      'secondaryPreferred',
      'nearest'
    ]);

    harness.faults.clear();
    await restoreTarget();
  }, 60_000);
});

describe('executing, and stopping', () => {
  it('asks before a destructive query on a write-protected connection, and honours both answers', async () => {
    const bar = toolbar();
    await editConnection({ writeProtection: { enabled: true } });
    await waitFor(
      () =>
        harness.root.api
          .ensureSidebar()
          .connections.peek()
          ?.find((c) => c.id === target.connectionId)?.writeProtection?.enabled === true,
      { label: 'the write-protected connection' }
    );

    // The code the gate reads is the editor BUFFER (`getCode(tabId) ?? t.code`); typing writes
    // both, which is the only reason the confirm and the execution agree about what will run.
    await typeQueryCode(harness, tabId, `${coll(SCRATCH)}.insertOne({ _id: 'wp-1' })`);
    harness.fakes.confirm.asked.length = 0;
    harness.fakes.confirm.answer = false;
    const beforeNo = wireCalls('tab.execute');

    await bar.onExecute();

    expect(harness.fakes.confirm.asked).toHaveLength(1);
    expect(harness.fakes.confirm.asked[0]).toMatchObject({
      title: 'Write-Protected Connection',
      confirmLabel: 'Execute Anyway',
      variant: 'danger'
    });
    // The confirm names the operations it found and the scope they would hit. They go in
    // `protection`, not in the sentence, because `ConfirmProvider` draws them as a labelled strip.
    expect(harness.fakes.confirm.asked[0]?.protection).toEqual({
      connectionName: 'query-toolbar',
      dbName: fixture.dbName,
      collectionName: SCRATCH,
      operations: ['insertOne']
    });
    // A no stops before the wire, and leaves the fast path alone.
    expect(wireCalls('tab.execute')).toBe(beforeNo);
    expect(bar.isExecuting.peek()).toBe(false);

    // A yes executes WITH the bypass flag, which is what makes the sidecar accept a write to a
    // protected scope — the document really lands.
    harness.fakes.confirm.answer = true;
    await executeQueryTab(harness, tabId, {
      until: () => {
        const value = record()?.result?.value as { insertedId?: unknown } | undefined;
        return value?.insertedId === 'wp-1';
      },
      label: 'the bypassed insert'
    });
    expect(harness.fakes.confirm.asked).toHaveLength(2);

    await editConnection({ writeProtection: { enabled: false } });
    await setCode(FIND_ALL);
  }, 90_000);

  it('stops only what it started, and reports a stop that fails', async () => {
    const bar = toolbar();
    // Nothing running: the button's handler is a no-op rather than a stop for `null`.
    const beforeIdle = wireCalls('tab.stopOperation');
    bar.onStop();
    expect(wireCalls('tab.stopOperation')).toBe(beforeIdle);

    // The fast path: the window's Run action records the run as it sends it,
    // so the Stop button is there before the server has said anything at all. The case reads
    // that local half, `running`: `tab.result.executing` is the other half of the OR, and the
    // server's push would hide the difference.
    const runs = harness.root.api.runs();
    // Held on the link, so the run cannot end before the case looks at it.
    const first = harness.faults.holdNext('tab.execute');
    const executing = bar.onExecute();
    await waitFor(() => runs.running.peek().has(tabId), { label: 'the run on its way' });
    expect(bar.isExecuting.peek()).toBe(true);
    bar.onStop();
    // Out of `running` at once, by the handler, not by the server.
    expect(runs.running.peek().has(tabId)).toBe(false);
    expect(wireCalls('tab.stopOperation')).toBe(beforeIdle + 1);
    first.release();
    await first.settled;
    await executing;

    // F: `stopOperation` answers `{ stopped: false }` for an operation it does not know, so a
    // REJECTION — the only thing that toasts — has no real trigger.
    harness.fakes.toasts.length = 0;
    harness.faults.failNext('tab.stopOperation', new Error('the socket went away'));
    const held = harness.faults.holdNext('tab.execute');
    const second = bar.onExecute();
    await waitFor(() => runs.running.peek().has(tabId), { label: 'the second run on its way' });
    bar.onStop();
    await waitFor(
      () =>
        harness.fakes.toasts.some(
          (t) => t.message === 'Failed to stop operation' && t.detail === 'the socket went away'
        ),
      { label: 'the stop failure toast' }
    );
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
    held.release();
    await held.settled;
    await second;
    harness.faults.clear();
  }, 90_000);

  it('follows the execution bus for its own tab, and ignores every other tab’s', async () => {
    const bar = toolbar();
    const events = harness.root.api.events;
    await waitFor(() => bar.isExecuting.peek() === false, { label: 'an idle toolbar' });

    // Another tab's execution is not this toolbar's business — the id guard is the whole
    // reason the state can be per-tab while the bus is global.
    events.queryExecuteStart.emit({ tabId: 'some-other-tab', operationId: 'op-x' });
    expect(bar.isExecuting.peek()).toBe(false);

    events.queryExecuteStart.emit({ tabId, operationId: 'op-1' });
    expect(bar.isExecuting.peek()).toBe(true);
    events.queryExecuteComplete.emit({ tabId: 'some-other-tab' });
    expect(bar.isExecuting.peek()).toBe(true);
    events.queryExecuteComplete.emit({ tabId });
    expect(bar.isExecuting.peek()).toBe(false);

    // A start with no operation id at all (a hotkey run, or a run this window did not begin)
    // still has to show the Stop button, so the fast path falls back to a sentinel.
    events.queryExecuteStart.emit({ tabId });
    expect(bar.isExecuting.peek()).toBe(true);
    events.queryExecuteComplete.emit({ tabId });
    expect(bar.isExecuting.peek()).toBe(false);
  });
});

describe('explain', () => {
  it('needs code and a target before it calls anything', async () => {
    const bar = toolbar();
    await setCode('   ');
    await waitFor(() => bar.hasCode.peek() === false, { label: 'the empty-code state' });
    expect(bar.isExplainDisabled.peek()).toBe(true);

    const before = wireCalls('tab.executePreview');
    await bar.onExplain();
    expect(wireCalls('tab.executePreview')).toBe(before);
    expect(bar.isExplaining.peek()).toBe(false);

    await setCode(FIND_ALL);
    await waitFor(() => bar.hasCode.peek() === true, { label: 'the code back' });
  }, 60_000);

  it('writes a real plan into the tab’s result, and an error result over it', async () => {
    const bar = toolbar();
    expect(bar.isExplainDisabled.peek()).toBe(false);

    const beforeExplain = record()?.result?.value;
    const explaining = bar.onExplain();
    expect(bar.isExplaining.peek()).toBe(true);
    await explaining;
    expect(bar.isExplaining.peek()).toBe(false);

    // The plan is the server's answer, written straight into the record the result viewer
    // reads — which is how the explain view gets its payload.
    await waitFor(() => record()?.result?.value !== beforeExplain, { label: 'the plan' });
    const plan = record()?.result?.value as Record<string, unknown> | undefined;
    expect(plan).toBeDefined();
    expect(Object.keys(plan ?? {})).toContain('queryPlanner');
    expect(record()?.result?.error).toBeUndefined();
    expect(record()?.result?.executing).toBe(false);
    // Measured on the client, around the call — so it is a number, not the server's.
    expect(typeof record()?.result?.executionTimeMs).toBe('number');

    // E: an unparseable query does not reject, it answers `success: false` with a message —
    // and the failure write clears the value it replaces.
    await setCode(`${coll(COLLECTION)}.findWithMagic()`);
    await bar.onExplain();
    expect(record()?.result?.error).toBeTruthy();
    expect(record()?.result?.value).toBeUndefined();

    await setCode(FIND_ALL);
  }, 60_000);

  it('toasts when the explain call itself rejects', async () => {
    const bar = toolbar();
    harness.fakes.toasts.length = 0;
    // F: a rejection is a different event from `success: false` (the case above), and only the
    // rejection reaches the catch that toasts. Nothing a real query can do produces it.
    harness.faults.failNext('tab.executePreview', new Error('the sidecar hung up'));

    await bar.onExplain();

    // The short label is the message, and the error text goes under it as `detail`.
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Explain failed',
      detail: 'the sidecar hung up'
    });
    // The flag is cleared in a `finally`, so a failed explain does not leave the button spinning.
    expect(bar.isExplaining.peek()).toBe(false);
    harness.faults.clear();
  }, 60_000);
});

describe('favourites', () => {
  it('refuses an empty query, saves a real one, and ignores a double click', async () => {
    const bar = toolbar();
    await clearFavorites();
    harness.fakes.toasts.length = 0;

    await setCode('   ');
    await waitFor(() => bar.hasCode.peek() === false, { label: 'the empty-code state' });
    const beforeEmpty = wireCalls('favoriteQueries.addFromTab');
    await bar.onSaveFavorite();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Cannot save empty query as favorite'
    });
    expect(wireCalls('favoriteQueries.addFromTab')).toBe(beforeEmpty);

    await setCode(FIND_ALL);
    await waitFor(() => record()?.code === FIND_ALL, { label: 'the code on the record' });
    harness.fakes.toasts.length = 0;

    // Two clicks in one turn: the second sees the in-flight flag and returns, so the user gets
    // one favourite rather than two.
    const first = bar.onSaveFavorite();
    expect(bar.isSavingFavorite.peek()).toBe(true);
    const second = bar.onSaveFavorite();
    await Promise.all([first, second]);

    expect(wireCalls('favoriteQueries.addFromTab')).toBe(beforeEmpty + 1);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Saved to favorites'
    });
    expect(bar.isSavingFavorite.peek()).toBe(false);
    // The tab is LINKED to the favourite now — the body field the toolbar's own buttons read.
    await waitFor(() => !!bar.favoriteId.peek(), { label: 'the tab linked to its favourite' });
    const saved = await harness.trpc.favoriteQueries.getAll.query();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ code: FIND_ALL, id: bar.favoriteId.peek() });
  }, 90_000);

  it('syncs the favourite it is linked to, and removes it', async () => {
    const bar = toolbar();
    const favoriteId = bar.favoriteId.peek();
    expect(favoriteId).toBeTruthy();
    harness.fakes.toasts.length = 0;

    // The sync reads the TAB ROW, not the buffer, so the code has to be persisted first —
    // which is what `typeQueryCode` awaits.
    const updated = `${coll(COLLECTION)}.find({ region: 'eu' })`;
    await setCode(updated);
    const syncing = bar.onUpdateFavorite();
    expect(bar.isSyncingFavorite.peek()).toBe(true);
    await syncing;

    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Favorite updated'
    });
    const afterSync = await harness.trpc.favoriteQueries.getAll.query();
    expect(afterSync[0]?.code).toBe(updated);
    expect(bar.isSyncingFavorite.peek()).toBe(false);

    // Removing unlinks every tab that pointed at it: the write invalidates all tab bodies, and
    // this one comes back with a cleared `favoriteId`.
    const removing = bar.onRemoveFavorite();
    expect(bar.isRemovingFavorite.peek()).toBe(true);
    await removing;
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Favorite removed'
    });
    expect(await harness.trpc.favoriteQueries.getAll.query()).toEqual([]);
    await waitFor(() => bar.favoriteId.peek() == null, { label: 'the tab unlinked' });
    expect(bar.isRemovingFavorite.peek()).toBe(false);

    // With nothing linked, both buttons' handlers are no-ops rather than writes for
    // `undefined`.
    const beforeIdle =
      wireCalls('favoriteQueries.syncFromTab') + wireCalls('favoriteQueries.remove');
    harness.fakes.toasts.length = 0;
    await bar.onUpdateFavorite();
    await bar.onRemoveFavorite();
    expect(wireCalls('favoriteQueries.syncFromTab') + wireCalls('favoriteQueries.remove')).toBe(
      beforeIdle
    );
    expect(harness.fakes.toasts).toEqual([]);

    await setCode(FIND_ALL);
  }, 90_000);

  it('lets the hotkey save the first time and sync every time after', async () => {
    const bar = toolbar();
    const events = harness.root.api.events;
    // The previous case removed through the controller, which is what unlinked the tab — a
    // wire-level removal would leave this record still pointing at a favourite that is gone.
    expect(bar.favoriteId.peek()).toBeFalsy();
    await waitFor(() => record()?.code === FIND_ALL, { label: 'the code on the record' });

    // Another tab's hotkey is not this toolbar's — the same id guard as the execution bus.
    const beforeForeign = wireCalls('favoriteQueries.addFromTab');
    events.saveFavoriteHotkey.emit({ tabId: 'some-other-tab' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(wireCalls('favoriteQueries.addFromTab')).toBe(beforeForeign);

    // Unlinked: the hotkey saves.
    events.saveFavoriteHotkey.emit({ tabId });
    await waitFor(() => !!bar.favoriteId.peek(), { label: 'the hotkey save' });

    // Linked: the same hotkey syncs instead, which is the branch the `favoriteId` peek picks.
    const beforeSync = wireCalls('favoriteQueries.syncFromTab');
    events.saveFavoriteHotkey.emit({ tabId });
    await waitFor(() => wireCalls('favoriteQueries.syncFromTab') === beforeSync + 1, {
      label: 'the hotkey sync'
    });

    // Unlink through the controller, so the next describe starts with no linked favourite.
    await bar.onRemoveFavorite();
    await clearFavorites();
    await waitFor(() => bar.favoriteId.peek() == null, { label: 'the tab unlinked' });
  }, 90_000);
});

describe('the toolbar’s own chrome', () => {
  it('sheds the date helper, the dividers and then the selectors as the row narrows', async () => {
    const bar = toolbar();
    // Width 0 is "not measured yet", so neither gate fires before the view reports.
    expect(bar.hideDateHelper.peek()).toBe(false);
    expect(bar.hideSelectors.peek()).toBe(false);
    await waitFor(() => bar.dateHelper.peek() !== null, { label: 'the date-helper member' });

    // A standalone server with no linked favourite: no read-preference dropdown, one bookmark.
    expect(bar.hasReplicaSet.peek()).toBe(false);
    expect(bar.favoriteId.peek()).toBeUndefined();

    // Too narrow for the row with dropdown icons, so the labels, the icons and the date helper go.
    bar.setToolbarWidth(justUnder('noDropdownIcons'));
    expect(bar.hideLabels.peek()).toBe(true);
    expect(bar.hideDateHelper.peek()).toBe(true);
    expect(bar.hideSelectors.peek()).toBe(false);
    expect(bar.showExecuteDivider.peek()).toBe(true);
    // The member's lifetime IS the view's `&&` — narrowing the toolbar disposes the whole
    // date-helper controller rather than hiding a rendered one.
    await waitFor(() => bar.dateHelper.peek() === null, { label: 'the date helper disposed' });

    // The dividers go next, and both of them go together.
    bar.setToolbarWidth(justUnder('noDateHelper'));
    expect(bar.showExecuteDivider.peek()).toBe(false);
    expect(bar.showBuilderFavoritesDivider.peek()).toBe(false);
    expect(bar.hideSelectors.peek()).toBe(false);

    // The selectors are the data, so they go last.
    bar.setToolbarWidth(justUnder('noDividers'));
    expect(bar.hideSelectors.peek()).toBe(true);

    bar.setToolbarWidth(0);
    expect(bar.hideLabels.peek()).toBe(false);
    await waitFor(() => bar.dateHelper.peek() !== null, { label: 'the date helper rebuilt' });
  }, 60_000);

  it('follows the debloater, down to the last divider', async () => {
    const bar = toolbar();
    expect(bar.toolbarVisible.peek()).toEqual({
      explain: true,
      selectors: true,
      dateHelper: true,
      builder: true,
      favorites: true
    });
    expect(bar.showBuilderFavoritesDivider.peek()).toBe(true);

    // P: the debloater's map is a published signal, and `isVisible` is read INSIDE the
    // computed — so hiding an item after construction moves the toolbar.
    published.features.hide('editor.favorites');
    expect(bar.toolbarVisible.peek().favorites).toBe(false);
    // The divider between the builder and favourites needs both.
    expect(bar.showBuilderFavoritesDivider.peek()).toBe(false);

    published.features.set({
      'editor.explain': false,
      'editor.selectors': false,
      'editor.dateHelper': false,
      'editor.aggregationBuilder': false,
      'editor.favorites': false
    });
    // Nothing on the right-hand side is left, so the divider goes too.
    expect(bar.showExecuteDivider.peek()).toBe(false);
    // And the date helper's controller dies with its feature, the same way it dies with width.
    await waitFor(() => bar.dateHelper.peek() === null, {
      label: 'the date helper hidden by the debloater'
    });

    published.features.set({});
    await waitFor(() => bar.dateHelper.peek() !== null, { label: 'the date helper back' });
    expect(bar.showExecuteDivider.peek()).toBe(true);
  }, 60_000);

  it('toggles the editor mode, and tells the tab about it', async () => {
    const member = tab();
    const bar = toolbar();
    expect(bar.editorMode.peek()).toBe('code');

    bar.onToggleEditorMode();

    expect(bar.editorMode.peek()).toBe('builder');
    // C — the editor buffer is where the mode survives a reload.
    expect(harness.fakes.editorBuffer.mode.get(tabId)).toBe('builder');
    // The emit is the hand-off: the tab's own listener is what actually swaps the editor for
    // the aggregation builder.
    await waitFor(() => member.aggregationBuilder.peek() !== null, { label: 'the builder' });
    expect(member.editorMode.peek()).toBe('builder');

    bar.onToggleEditorMode();
    expect(bar.editorMode.peek()).toBe('code');
    await waitFor(() => member.aggregationBuilder.peek() === null, { label: 'the builder gone' });

    // The listener's other half: another tab's mode switch leaves this toolbar alone.
    harness.root.api.events.editorModeSwitch.emit({ tabId: 'some-other-tab', mode: 'builder' });
    expect(bar.editorMode.peek()).toBe('code');
  }, 60_000);
});

describe('the date helper', () => {
  function helper() {
    const api = toolbar().dateHelper.peek();
    if (!api) throw new Error('the date-helper member is not attached');
    return api;
  }

  it('builds the code for a range, a half range, a single date and none at all', async () => {
    const date = new Date(2026, 2, 14);
    const to = new Date(2026, 2, 20);
    const helperApi = helper();

    // Range is the default mode, and the wider popover.
    expect(helperApi.mode.peek()).toBe('range');
    expect(helperApi.popoverWidth.peek()).toBe(640);
    helperApi.selectRangeFrom(date);
    helperApi.selectRangeTo(to);
    helperApi.setStartHours(9);
    helperApi.setStartMinutes(30);
    helperApi.setStartSeconds(0);
    helperApi.setEndHours(17);
    helperApi.setEndMinutes(45);
    helperApi.setEndSeconds(15);
    expect(helperApi.outputCode.peek()).toBe(
      "{\n  $gte: new Date('2026-03-14T09:30:00.000Z'),\n  $lte: new Date('2026-03-20T17:45:15.000Z')\n}"
    );

    // A range with only a start is a single expression, not a `$gte`/`$lte` pair.
    helperApi.selectRangeTo(undefined);
    expect(helperApi.outputCode.peek()).toBe("new Date('2026-03-14T09:30:00.000Z')");
    // …and with no start at all it is a prompt.
    helperApi.selectRangeFrom(undefined);
    expect(helperApi.outputCode.peek()).toBe('// Select a date range');

    // Single mode: the narrower popover, and the same wrap over one date.
    helperApi.setMode('single');
    expect(helperApi.popoverWidth.peek()).toBe(380);
    helperApi.selectSingleDate(date);
    helperApi.setSingleHours(12);
    helperApi.setSingleMinutes(0);
    helperApi.setSingleSeconds(0);
    expect(helperApi.outputCode.peek()).toBe("new Date('2026-03-14T12:00:00.000Z')");
    // Picking a date also moves the calendar to its month.
    expect(helperApi.displayMonth.peek()?.getMonth()).toBe(2);
    helperApi.selectSingleDate(undefined);
    expect(helperApi.outputCode.peek()).toBe('// Select a date');

    // The other output format is the mongosh helper.
    helperApi.selectSingleDate(date);
    helperApi.setFormat('isoDate');
    expect(helperApi.outputCode.peek()).toBe("ISODate('2026-03-14T12:00:00.000Z')");
    helperApi.setFormat('newDate');
  });

  it('reads the wall clock in the timezone the user picked', async () => {
    const helperApi = helper();
    helperApi.setMode('single');
    helperApi.selectSingleDate(new Date(2026, 5, 10));
    helperApi.setSingleHours(12);
    helperApi.setSingleMinutes(0);
    helperApi.setSingleSeconds(0);
    expect(helperApi.outputCode.peek()).toBe("new Date('2026-06-10T12:00:00.000Z')");

    // Noon in UTC+2 is 10:00 UTC — the whole point of the helper.
    helperApi.setTimezone('Etc/GMT-2');
    expect(helperApi.outputCode.peek()).toBe("new Date('2026-06-10T10:00:00.000Z')");

    // `local` resolves through `Intl`, so the assertion has to compute the same offset rather
    // than hard-code one: the suite runs in whatever zone the machine is in.
    helperApi.setTimezone('local');
    const localIso = helperApi.outputCode.peek();
    expect(localIso).toMatch(/^new Date\('2026-06-10T\d{2}:00:00\.000Z'\)$/);
    const localOffsetMinutes = -new Date(2026, 5, 10, 12, 0, 0).getTimezoneOffset();
    const localHour = (24 + 12 - localOffsetMinutes / 60) % 24;
    expect(localIso).toContain(`T${String(localHour).padStart(2, '0')}:00:00.000Z`);

    // …and the presets are read in the same zone, through the other `local` resolution:
    // `nowInTimezone` is what dates every preset, so a user on 'local' gets their own today.
    const localToday = helperApi.singlePresets.peek().find((p) => p.label === 'Today');
    expect(localToday?.getDate().getDate()).toBe(new Date().getDate());
    expect(helperApi.rangePresets.peek().length).toBeGreaterThan(0);

    // The option list is built once and cached for the module's life, so a
    // second read is the same array.
    const options = helperApi.timezoneOptions.peek();
    expect(options.find((o) => o.value === 'UTC')).toBeDefined();
    expect(helperApi.timezoneOptions.peek()).toBe(options);

    // A SECOND date-helper controller is where the module-level cache pays: narrowing the
    // toolbar disposes this member, widening builds a new one, and its list comes back from the
    // cache rather than from 80-odd `Intl.DateTimeFormat` constructions.
    const bar = toolbar();
    bar.setToolbarWidth(justUnder('noDropdownIcons'));
    await waitFor(() => bar.dateHelper.peek() === null, { label: 'the date helper disposed' });
    bar.setToolbarWidth(0);
    await waitFor(() => bar.dateHelper.peek() !== null, { label: 'a second date helper' });
    expect(helper().timezoneOptions.peek()).toBe(options);
  });

  it('applies the presets, and the time shortcuts', () => {
    const helperApi = helper();

    // Single presets are computed off the timezone's "now", so the assertion is about the
    // preset's own shape rather than a fixed date.
    helperApi.setMode('single');
    const startOfYear = helperApi.singlePresets.peek().find((p) => p.label === 'Start of year');
    expect(startOfYear).toBeDefined();
    helperApi.applySinglePreset(startOfYear!);
    expect(helperApi.activePreset.peek()).toBe('Start of year');
    expect(helperApi.singleDate.peek()?.getMonth()).toBe(0);
    expect(helperApi.singleDate.peek()?.getDate()).toBe(1);
    expect(helperApi.singleHours.peek()).toBe(0);
    expect(helperApi.displayMonth.peek()?.getMonth()).toBe(0);

    // Picking a date by hand clears the preset highlight.
    helperApi.selectSingleDate(new Date(2026, 2, 14));
    expect(helperApi.activePreset.peek()).toBeNull();

    // The shortcuts write the three time signals and nothing else.
    helperApi.setSingleTimeNow();
    const now = new Date();
    expect(helperApi.singleHours.peek()).toBe(now.getHours());
    helperApi.setSingleTimeMidnight();
    expect([
      helperApi.singleHours.peek(),
      helperApi.singleMinutes.peek(),
      helperApi.singleSeconds.peek()
    ]).toEqual([0, 0, 0]);

    // A range preset carries the end of the range's day into the end-time signals, and moves
    // BOTH calendars.
    helperApi.setMode('range');
    const lastMonth = helperApi.rangePresets.peek().find((p) => p.label === 'Last month');
    expect(lastMonth).toBeDefined();
    helperApi.applyRangePreset(lastMonth!);
    expect(helperApi.activePreset.peek()).toBe('Last month');
    expect(helperApi.range.peek()?.from?.getDate()).toBe(1);
    expect([
      helperApi.endHours.peek(),
      helperApi.endMinutes.peek(),
      helperApi.endSeconds.peek()
    ]).toEqual([23, 59, 59]);
    expect(helperApi.displayMonthTo.peek()).toBeInstanceOf(Date);

    helperApi.setRangeEndNow();
    expect(helperApi.endHours.peek()).toBe(new Date().getHours());
    helperApi.setRangeAllDay();
    expect([helperApi.startHours.peek(), helperApi.endHours.peek()]).toEqual([0, 23]);

    // The month-change handlers move their calendar; the year-jump half of each reads a module
    // signal only `ThemedYearsDropdown` writes, so it is the bridge test's branch (trap 10).
    helperApi.singleMonthChange(new Date(2025, 7, 1));
    expect(helperApi.displayMonth.peek()?.getFullYear()).toBe(2025);
    expect(helperApi.activePreset.peek()).toBe('Last month');
    helperApi.rangeFromMonthChange(new Date(2025, 6, 1));
    expect(helperApi.displayMonth.peek()?.getMonth()).toBe(6);
    helperApi.rangeToMonthChange(new Date(2025, 8, 1));
    expect(helperApi.displayMonthTo.peek()?.getMonth()).toBe(8);
  });

  it('copies the code, re-arms the tick on a second copy, and reports a clipboard failure', async () => {
    const helperApi = helper();
    helperApi.setMode('single');
    helperApi.selectSingleDate(new Date(2026, 2, 14));
    helperApi.setSingleHours(8);
    helperApi.setSingleMinutes(0);
    helperApi.setSingleSeconds(0);
    harness.fakes.clipboard.written.length = 0;
    harness.fakes.toasts.length = 0;

    helperApi.copy();
    await waitFor(() => helperApi.copied.peek() === true, { label: 'the copied tick' });
    expect(harness.fakes.clipboard.written).toEqual(["new Date('2026-03-14T08:00:00.000Z')"]);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Date code copied'
    });

    // A second copy inside the 1.5s window clears the first timer before arming its own, so
    // the tick lasts from the SECOND copy — the leak fix this controller ported deliberately.
    helperApi.setSingleHours(9);
    helperApi.copy();
    await waitFor(() => harness.fakes.clipboard.written.length === 2, { label: 'the second copy' });
    expect(harness.fakes.clipboard.written[1]).toBe("new Date('2026-03-14T09:00:00.000Z')");
    expect(helperApi.copied.peek()).toBe(true);
    // …and it does reset on its own.
    await waitFor(() => helperApi.copied.peek() === false, {
      label: 'the tick reset',
      timeoutMs: 4000
    });

    // C — a clipboard that refuses (no host permission) toasts instead of ticking.
    harness.fakes.clipboard.failWith = new Error('no clipboard here');
    harness.fakes.toasts.length = 0;
    helperApi.copy();
    await waitFor(() => harness.fakes.toasts.length > 0, { label: 'the copy failure toast' });
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to copy'
    });
    expect(helperApi.copied.peek()).toBe(false);
    harness.fakes.clipboard.failWith = null;

    // The other half of the same fix: a copy leaves a 1.5s timer armed, and narrowing the
    // toolbar disposes the whole controller under it. A bare `setTimeout` would fire
    // into a dead member (trap 14 — a post-dispose `signal.set` LANDS); the `onDispose` clears
    // it. Observable only as an absent stray timer, so the case's job is to take that path at
    // all: dispose WITH one pending, and let the window pass without an unhandled write.
    const bar = toolbar();
    helperApi.copy();
    await waitFor(() => helperApi.copied.peek() === true, { label: 'a pending tick' });
    bar.setToolbarWidth(justUnder('noDropdownIcons'));
    await waitFor(() => bar.dateHelper.peek() === null, { label: 'the date helper disposed' });
    await new Promise((resolve) => setTimeout(resolve, 1700));
    bar.setToolbarWidth(0);
    await waitFor(() => bar.dateHelper.peek() !== null, { label: 'the date helper back' });
    // A fresh member starts un-ticked, which is what proves the dead one wrote nothing here.
    expect(helper().copied.peek()).toBe(false);
  }, 60_000);

  it('opens and closes the popover', () => {
    const helperApi = helper();
    expect(helperApi.open.peek()).toBe(false);
    helperApi.toggle();
    expect(helperApi.open.peek()).toBe(true);
    helperApi.toggle();
    expect(helperApi.open.peek()).toBe(false);
    helperApi.toggle();
    helperApi.close();
    expect(helperApi.open.peek()).toBe(false);
  });
});
