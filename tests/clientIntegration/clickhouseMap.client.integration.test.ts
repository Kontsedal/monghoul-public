/**
 * The Database Map of a ClickHouse database on the real sidecar and the ClickHouse fixture: the
 * database's menu opens the map tab, the map has the tables with no declared line and the Likely
 * line `events.user_id` to `users.id`, and its Scan checks that line with bounded reads and leaves
 * it Likely, since no ClickHouse key is unique.
 *
 * Needs the ClickHouse fixture (`bun run test:clickhouse:up`) and `bun run test:client:integration`
 *. With `MONGHOUL_CH_REQUIRED=1`, as CI sets it, a fixture that is not up
 * fails the file; without it the file skips.
 */

import type { DatabaseMapApi } from '@renderer/features/databaseMap/databaseMap.controller';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await clickhouseFixtureUp();
const READER = CH_FIXTURE_USERS.reader;

let harness: IntegrationHarness;

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await harness.dispose();
  await stopSharedSidecar();
});

function rowNamed(rows: readonly SidebarRow[] | undefined, text: string): SidebarRow | undefined {
  return (rows ?? []).find(
    (row) => (row.label.kind === 'name' || row.label.kind === 'text') && row.label.text === text
  );
}

describe.skipIf(!up)('the ClickHouse Database Map on the real sidecar', () => {
  it("a database's menu opens its map; a Scan checks the Likely line", async () => {
    const { id: connectionId } = await harness.trpc.providerProfiles.create.mutate({
      profile: {
        providerId: 'clickhouse',
        name: `ch-map-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: chFixtureHost(),
          port: CH_SERVERS.ch268.port,
          database: CH_FIXTURE_DATABASE,
          username: READER.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: {
          password: { action: 'set', value: READER.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    const sidebar = harness.root.api.ensureSidebar();
    const rootOf = () =>
      sidebar.treeNodes.peek().find((row) => row.id === `connection:${connectionId}`);
    await waitFor(() => rootOf() !== undefined, { label: 'the ClickHouse root' });
    sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), `connection:${connectionId}`]);
    await waitFor(() => rowNamed(rootOf()?.children, CH_FIXTURE_DATABASE) !== undefined, {
      label: 'the databases',
      timeoutMs: 30_000
    });
    const database = rowNamed(rootOf()?.children, CH_FIXTURE_DATABASE) as SidebarRow;

    // The database's menu has the map, as PostgreSQL's and MongoDB's have it.
    sidebar.onContextMenu(database.id, { x: 0, y: 0 });
    const menuRows = () => sidebar.menuSections.peek().flatMap((section) => [...section.items]);
    // Rename and Drop Database; Create Table opens its dialog. Hide comes before Drop (the tree's
    // Hide and Show Again).
    expect(menuRows().map((row) => row.id)).toEqual([
      'refresh',
      'export-database',
      'database-map',
      'copy-name',
      'create-table',
      'rename',
      'hide',
      'drop'
    ]);
    menuRows()
      .find((row) => row.id === 'database-map')
      ?.onClick?.();
    const tab = async () =>
      Object.values((await harness.trpc.workspace.get.query()).tabs).find(
        (t) => t.type === 'database-map' && t.connectionId === connectionId
      );
    await waitForServer(async () => (await tab()) !== undefined, { label: 'the map tab' });
    const tabId = (await tab())!.id;
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, { label: 'the member' });
    const map = harness.root.api.tabs.get(tabId) as unknown as DatabaseMapApi;
    map.setActive(true);
    await waitFor(() => map.map.peek() !== undefined, { label: 'the map', timeoutMs: 30_000 });
    const read = map.map.peek()!;
    expect(read.providerId).toBe('clickhouse');
    expect(read.collections.map((node) => node.name)).toEqual(
      expect.arrayContaining(['events', 'users', 'big_buyers', 'daily_counts_mv'])
    );
    expect(read.relationships.some((line) => line.origin === 'catalog')).toBe(false);
    const line = () =>
      map.map
        .peek()
        ?.relationships.find(
          (l) => l.source.collection === 'events' && l.source.path === 'user_id'
        );
    expect(line()).toMatchObject({ tier: 'likely', target: { collection: 'users', path: 'id' } });

    // The Scan reads bounded samples and stays Likely: no ClickHouse key is unique.
    await harness.trpc.databaseMap.startScan.mutate({
      connectionId,
      dbName: CH_FIXTURE_DATABASE,
      sampleSize: 100
    });
    await waitForServer(
      async () => {
        const fresh = await harness.trpc.databaseMap.get.query({
          connectionId,
          dbName: CH_FIXTURE_DATABASE
        });
        const checked = fresh.relationships.find(
          (l) => l.source.collection === 'events' && l.source.path === 'user_id'
        );
        return fresh.scan?.status !== 'running' && checked?.evidence?.values !== undefined;
      },
      { label: 'the Scan', timeoutMs: 30_000 }
    );
    const after = await harness.trpc.databaseMap.get.query({
      connectionId,
      dbName: CH_FIXTURE_DATABASE
    });
    expect(
      after.relationships.find(
        (l) => l.source.collection === 'events' && l.source.path === 'user_id'
      )
    ).toMatchObject({ tier: 'likely', evidence: { values: { tested: 30, matched: 30 } } });
  });
});
