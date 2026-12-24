/**
 * A ClickHouse connection from the connection modal to the sidebar, through the real sidecar and
 * the ClickHouse fixture. Add switches the Database type to ClickHouse, the form tests and saves
 * against ClickHouse 26.8, and the profile's root opens its databases, and a database its objects
 * in one flat list with a kind icon, as PostgreSQL's schema. A pin shows in the Pinned section,
 * each kind's details window reads its description, and Browse opens one draft.
 *
 * Needs the ClickHouse fixture (`bun run test:clickhouse:up`) and `bun run test:client:integration`
 *. With `MONGHOUL_CH_REQUIRED=1`, as CI sets it, a fixture that is not up
 * fails the file; without it the file skips.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { clickhouseFormController } from '@renderer/features/modals/system/connectionModal/clickhouse/clickhouseForm.controller';
import type { connectionModalShellController } from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import type { SidebarRow } from '@renderer/features/sidebar/rows/sidebar.rows';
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
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type ShellApi = CtrlApi<typeof connectionModalShellController>;
type FormApi = CtrlApi<typeof clickhouseFormController>;
type Sidebar = ReturnType<IntegrationHarness['root']['api']['ensureSidebar']>;

const up = await clickhouseFixtureUp();
const READER = CH_FIXTURE_USERS.reader;

let harness: IntegrationHarness;

beforeAll(async () => {
  if (!up) return;
  await installModalCatalog();
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
}, 180_000);

afterAll(async () => {
  if (!up) return;
  harness.fakes.deps.modals?.closeAll();
  await harness.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
});

/** A row by its label under `rows`. */
function rowNamed(rows: readonly SidebarRow[] | undefined, text: string): SidebarRow | undefined {
  return (rows ?? []).find(
    (row) => (row.label.kind === 'name' || row.label.kind === 'text') && row.label.text === text
  );
}

const labels = (rows: readonly SidebarRow[] | undefined) =>
  (rows ?? []).flatMap((row) =>
    row.label.kind === 'name' || row.label.kind === 'text' ? [row.label.text] : []
  );

function open(sidebar: Sidebar, rowId: string): void {
  sidebar.onExpandedItemsChange([...sidebar.expandedItems.peek(), rowId]);
}

async function closed(): Promise<void> {
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });
}

describe.skipIf(!up)('a ClickHouse connection on the real sidecar', () => {
  it('Add tests and saves a ClickHouse profile; the tree lists every kind; a pin shows', async () => {
    const shell = await openModal<ShellApi, 'add-connection'>(harness, 'add-connection', {
      mode: 'add'
    });
    await waitFor(() => shell.choices.peek().some((choice) => choice.id === 'clickhouse'), {
      label: 'the engines this build registers'
    });
    await shell.changeDatabaseType('clickhouse');
    await waitFor(() => shell.clickhouseForm.peek() !== null, { label: 'the ClickHouse form' });
    const form = shell.clickhouseForm.peek() as FormApi;
    // A loopback host keeps TLS off and the port 8123 until the user types one.
    expect(form.draft.peek()).toMatchObject({ tlsMode: 'disable', port: '8123' });
    const name = `ch-${Math.random().toString(36).slice(2, 8)}`;
    form.update({
      name,
      host: chFixtureHost(),
      port: String(CH_SERVERS.ch268.port),
      database: CH_FIXTURE_DATABASE,
      username: READER.user,
      password: READER.password
    });
    await form.testConnection();
    const state = form.testState.peek();
    expect(state.status).toBe('succeeded');
    if (state.status !== 'succeeded') throw new Error('the test failed');
    expect(state.serverVersion).toBe(CH_SERVERS.ch268.version);
    await form.submit();
    await closed();
    const profile = (await harness.trpc.providerProfiles.list.query()).find((r) => r.name === name);
    expect(profile?.providerId).toBe('clickhouse');
    const connectionId = profile?.id as string;

    const sidebar = harness.root.api.ensureSidebar();
    const rootOf = () =>
      sidebar.treeNodes.peek().find((row) => row.id === `connection:${connectionId}`);
    await waitFor(() => rootOf() !== undefined, { label: 'the ClickHouse root' });
    expect(rootOf()?.label).toMatchObject({ text: name, quiet: 'ClickHouse' });
    open(sidebar, `connection:${connectionId}`);
    await waitFor(() => rowNamed(rootOf()?.children, CH_FIXTURE_DATABASE) !== undefined, {
      label: 'the databases',
      timeoutMs: 30_000
    });
    // The system databases are hidden by the connection's default filter.
    expect(labels(rootOf()?.children)).not.toContain('system');
    const databaseRow = () => rowNamed(rootOf()?.children, CH_FIXTURE_DATABASE);
    sidebar.onItemClick((databaseRow() as SidebarRow).id);
    const objects = () => labels(databaseRow()?.children);
    // Each kind lists on its own: wait for all four, not only the last (CI run 40058310957).
    await waitFor(
      () =>
        objects().includes('odd.name é') &&
        objects().includes('big_buyers') &&
        objects().includes('daily_counts_mv') &&
        objects().includes('user_names'),
      { label: 'the objects of each kind', timeoutMs: 30_000 }
    );
    expect(objects()).toEqual(
      expect.arrayContaining(['events', 'users', 'odd.name é', 'big_buyers', 'daily_counts_mv'])
    );
    // One kind after another, each with its kind's icon.
    const kindOf = (name: string) => {
      const icon = rowNamed(databaseRow()?.children, name)?.icon;
      return icon?.kind === 'catalog' ? icon.catalog : undefined;
    };
    expect([kindOf('events'), kindOf('big_buyers'), kindOf('daily_counts_mv')]).toEqual([
      'table',
      'view',
      'materialized-view'
    ]);
    expect(kindOf('user_names')).toBe('dictionary');
    expect(objects().indexOf('big_buyers')).toBeGreaterThan(objects().indexOf('users'));
    const events = rowNamed(databaseRow()?.children, 'events') as SidebarRow;
    expect(events.title).toContain('MergeTree');
    // Every catalog read of this profile was a ClickHouse request.
    const reads = harness.faults.observed.filter(
      (call) =>
        call.path.startsWith('providerCatalog.') &&
        (call.input as { connectionId?: string } | undefined)?.connectionId === connectionId
    );
    expect(reads.length).toBeGreaterThan(0);
    expect(
      reads.every((call) => (call.input as { providerId?: string }).providerId === 'clickhouse')
    ).toBe(true);

    // A pin: the object's menu pins it, as a user does.
    sidebar.onContextMenu(events.id, { x: 0, y: 0 });
    const menuRows = () => sidebar.menuSections.peek().flatMap((section) => [...section.items]);
    expect(menuRows().map((row) => row.id)).toEqual([
      'browse',
      'details',
      'import-table',
      'generate-data',
      'export-table',
      'analyze-schema',
      'copy-name',
      'copy-ddl',
      // The table dialogs' rows (2.1.0): Copy as, Maintenance, and New after Rename.
      'copy-as',
      'pin',
      'refresh',
      'maintenance',
      // Rename, Hide (the tree's Hide and Show Again), Clear All Rows and Drop.
      'rename',
      'new',
      'hide',
      'clear-rows',
      'drop'
    ]);
    menuRows()
      .find((row) => row.id === 'pin')
      ?.onClick?.();
    await waitFor(
      () =>
        sidebar.resourcePins
          .peek()
          .some((pin) => pin.providerId === 'clickhouse' && pin.displayName.includes('events')),
      { label: 'the pin in the Pinned section', timeoutMs: 15_000 }
    );
    sidebar.onContextMenu(events.id, { x: 0, y: 0 });
    expect(menuRows().map((row) => row.id)).toContain('unpin');
    // Unpin removes it from the Pinned section.
    menuRows()
      .find((row) => row.id === 'unpin')
      ?.onClick?.();
    await waitFor(
      () => !sidebar.resourcePins.peek().some((pin) => pin.providerId === 'clickhouse'),
      { label: 'the pin removed', timeoutMs: 15_000 }
    );

    const modal = harness.root.api.modal.api;
    const clickRow = (rowId: string) =>
      menuRows()
        .find((row) => row.id === rowId)
        ?.onClick?.();
    const KINDS = [
      ['events', 'table'],
      ['big_buyers', 'view'],
      ['daily_counts_mv', 'materialized-view'],
      ['user_names', 'dictionary']
    ] as const;
    for (const [objectName, kind] of KINDS) {
      const row = rowNamed(databaseRow()?.children, objectName) as SidebarRow;
      sidebar.onContextMenu(row.id, { x: 0, y: 0 });
      clickRow('details');
      await waitFor(() => modal.peek() !== null, { label: `the details of ${objectName}` });
      const details = modal.peek() as unknown as {
        description: { peek(): { kind: string; engine: string; columns: unknown[] } | undefined };
        problem: { peek(): unknown };
        name: { peek(): string };
        close(): void;
      };
      await waitFor(
        () => details.description.peek() !== undefined || details.problem.peek() !== null,
        { label: `the description of ${objectName}`, timeoutMs: 30_000 }
      );
      expect(details.problem.peek()).toBeNull();
      expect(details.description.peek()?.kind).toBe(kind);
      expect(details.name.peek()).toBe(`\`${CH_FIXTURE_DATABASE}\`.\`${objectName}\``);
      details.close();
      await closed();
    }

    const browseTabs = async () =>
      Object.values((await harness.trpc.workspace.get.query()).tabs).filter(
        (tab) =>
          tab.type === 'provider-query' &&
          tab.connectionId === connectionId &&
          tab.originResource?.providerId === 'clickhouse' &&
          tab.originResource.name === 'events'
      );
    sidebar.onContextMenu(events.id, { x: 0, y: 0 });
    clickRow('browse');
    // The draft opens through a server round trip; poll the workspace until it is there.
    let drafts: Awaited<ReturnType<typeof browseTabs>> = [];
    for (let tries = 0; tries < 120 && drafts.length === 0; tries++) {
      drafts = await browseTabs();
      if (drafts.length === 0) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const draft = drafts[0];
    if (draft?.type !== 'provider-query') throw new Error('no Browse draft');
    expect(draft.providerId).toBe('clickhouse');
    expect(draft.request).toMatchObject({
      providerId: 'clickhouse',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      // Browse's SELECT opens formatted.
      text: `SELECT\n  *\nFROM\n  \`${CH_FIXTURE_DATABASE}\`.\`events\`\nLIMIT\n  100`
    });
    // A second Browse opens another draft, as a MongoDB collection opens another tab.
    sidebar.onItemDoubleClick(events.id);
    await waitFor(() => false, { timeoutMs: 500, label: 'a pause' }).catch(() => {});
    expect(await browseTabs()).toHaveLength(2);
    // Its Run reads the object's rows.
    const answer = await harness.trpc.providerTabs.execute.mutate({
      tabId: draft.id,
      expectedRequestRevision: draft.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: 'ch-run-1'
    });
    expect(answer.status).toBe('success');
  }, 180_000);
});
