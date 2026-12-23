import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { arrangeConnection } from '@tests/clientIntegration/arrange';
import { refreshCollections, refreshDatabases } from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The navigation host over a real sidecar. A database row stays open under a collapsed connection,
 * and the connection's member is suspended, so a catalog push re-reads the open connection's lists
 * and not that row's; expanding the connection again reads it; a profile delete stops only its own
 * reads.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025).
 */

let harness: IntegrationHarness;
let fixture: SeededCollection;

beforeAll(async () => {
  fixture = await seedDatabase('navigation_host', { orders: [{ _id: 'o1' }] });
  harness = await createIntegrationHarness();
}, 90_000);

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await fixture?.drop();
});

const unique = (name: string) => `${name}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * The collections listings of the fixture's database the renderer read for `connectionId` since
 * the log was cleared. The test's own refreshes carry `refresh: true`; the renderer's reads do not.
 */
const collectionReads = (connectionId: string) =>
  harness.faults.observed.filter((op) => {
    if (op.path !== 'providerCatalog.listChildren') return false;
    const input = op.input as {
      connectionId?: string;
      parent?: { database?: string } | null;
      refresh?: boolean;
    };
    return (
      input?.connectionId === connectionId &&
      input.parent?.database === fixture.dbName &&
      input.refresh !== true
    );
  }).length;

describe('the navigation host', () => {
  it('a database row under a collapsed connection reads nothing on a push; expanding the connection reads it; a delete stops only its reads', async () => {
    const open = await arrangeConnection(harness, {
      label: unique('nav-open'),
      dbName: fixture.dbName,
      collectionName: 'orders'
    });
    const closed = await addConnection(harness.trpc, {
      name: unique('nav-closed'),
      uri: MONGO_URI
    });
    await harness.root.api.refetchConnections();
    await harness.trpc.connectionTree.connect.mutate({ connectionId: closed.id });
    await refreshDatabases(harness.trpc, closed.id);
    const sidebar = harness.root.api.ensureSidebar();
    const closedRow = encodeTreeId('connection', closed.id);

    // Both connections and their database rows open, so both members read the collections.
    sidebar.onExpandedItemsChange([
      ...new Set([
        ...sidebar.expandedItems.peek(),
        encodeTreeId('connection', open.connectionId),
        encodeTreeId('db', open.connectionId, fixture.dbName),
        closedRow,
        encodeTreeId('db', closed.id, fixture.dbName)
      ])
    ]);
    await waitFor(() => collectionReads(open.connectionId) > 0 && collectionReads(closed.id) > 0, {
      label: 'both collections listings read'
    });
    // The connection row collapses; its database row stays open in the expansion.
    sidebar.onExpandedItemsChange(sidebar.expandedItems.peek().filter((id) => id !== closedRow));
    // A read started before the collapse, by a push of the setup's refreshes, is sent on the batch
    // link's next tick and logged then. Let those settle before the log starts (CI run
    // 38618110141 logged one after the clear).
    await new Promise((resolve) => setTimeout(resolve, 300));
    harness.faults.observed.length = 0;

    // A refresh of each lists it on the server and pushes `providerCatalog:invalidate`.
    await refreshCollections(harness.trpc, open.connectionId, fixture.dbName);
    await refreshCollections(harness.trpc, closed.id, fixture.dbName);
    await waitFor(() => collectionReads(open.connectionId) > 0, { label: 'the open one re-read' });
    // The collapsed connection's member is suspended: its open database row is not re-read.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(collectionReads(closed.id)).toBe(0);

    // Expanding the connection resumes the member, which reads the stale listing.
    sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), closedRow]);
    await waitFor(() => collectionReads(closed.id) > 0, { label: 'the resumed one read' });

    // The delete of one profile: the other still reads on the next push.
    await harness.trpc.providerProfiles.delete.mutate({
      connectionId: closed.id,
      favorites: 'keep'
    });
    await waitFor(() => !sidebar.expandedItems.peek().includes(closedRow), {
      label: 'the deleted rows left the expansion'
    });
    // The member goes when the profile summaries arrive, a tick after the expansion: a push in
    // between makes it read once, and the batch link logs that read later. Let it settle before
    // the log starts, as above (CI run 38681401291 logged one after the clear).
    await new Promise((resolve) => setTimeout(resolve, 300));
    harness.faults.observed.length = 0;
    await refreshCollections(harness.trpc, open.connectionId, fixture.dbName);
    await waitFor(() => collectionReads(open.connectionId) > 0, { label: 'the open one re-read' });
    expect(collectionReads(closed.id)).toBe(0);
  });
});

describe('one read of the profile list per profile change', () => {
  it('a new profile is read once, and the sidebar’s summaries show it with no read of their own', async () => {
    harness.root.api.ensureSidebar();
    await harness.root.api.refetchConnections();
    const listReads = () =>
      harness.faults.observed.filter((op) => op.path === 'providerProfiles.list').length;
    harness.faults.observed.length = 0;

    const added = await addConnection(harness.trpc, { name: unique('one-read'), uri: MONGO_URI });
    await waitFor(
      () => (harness.root.api.connections.peek() ?? []).some((row) => row.id === added.id),
      { label: 'the new profile reached the records' }
    );
    const summaries = await bindFor(harness.trpc, providerProfilesListQuery).prefetch();

    expect(summaries.some((row) => row.id === added.id)).toBe(true);
    expect(listReads()).toBe(1);
  });
});
