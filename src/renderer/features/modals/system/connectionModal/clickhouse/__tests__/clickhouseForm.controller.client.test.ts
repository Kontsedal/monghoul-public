import { createTestController } from '@kontsedal/olas-core/testing';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import * as sidebarTree from '@renderer/data/queries/sidebarTree';
import { clickhouseFormController } from '@renderer/features/modals/system/connectionModal/clickhouse/clickhouseForm.controller';
import type { SqlFormProps } from '@renderer/features/modals/system/connectionModal/sql/sqlForm.types';
import type { ClickhouseProfileView } from '@shared/providers/clickhouse/clickhouseProfile';
import { DEFAULT_CLICKHOUSE_TREE } from '@shared/providers/providerUiState';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

/**
 * The ClickHouse form's controller: the SQL form's controller with ClickHouse's engine. A Test
 * and a Save send a ClickHouse profile, the port follows TLS until typed, Paste URL fills the
 * fields and keeps no password in its summary, and the tree options start with the system
 * databases hidden.
 */

const MODAL_ID = 'modal-ch';

let invalidate: MockInstance;
let refresh: MockInstance;
beforeEach(() => {
  invalidate = vi.spyOn(profilesQuery, 'invalidate').mockImplementation(async () => {});
  refresh = vi.spyOn(sidebarTree, 'refreshSidebarSection').mockImplementation(async () => {});
});
afterEach(() => {
  invalidate.mockRestore();
  refresh.mockRestore();
});

const VIEW: ClickhouseProfileView = {
  id: 'ch-1',
  providerId: 'clickhouse',
  availability: 'available',
  configRevision: 2,
  name: 'Events',
  color: null,
  config: {
    version: 1,
    host: 'ch.example',
    port: 8443,
    database: 'events',
    username: 'reader',
    tls: { mode: 'verify-system' },
    connectTimeoutMs: 10_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  settings: { storeResultDocs: 'on', writeProtection: false },
  secrets: { password: 'stored', sshPassword: 'none' },
  passwordSaved: true,
  hasPassword: true,
  credentialsRequired: false
};

function mount(props: Partial<SqlFormProps> = {}) {
  const test = vi.fn(async () => ({
    providerId: 'clickhouse',
    serverVersion: '26.8.34.13',
    connectionTimeMs: 4,
    database: 'events',
    username: 'reader',
    timezone: 'UTC'
  }));
  const create = vi.fn(async () => ({ id: 'ch-new' }));
  const update = vi.fn(async () => ({ id: 'ch-1' }));
  const setProviderTree = vi.fn(async () => undefined);
  /** The cached root listing the tree select reads: two databases. */
  const listChildren = vi.fn(async (request: { parent: unknown }) => ({
    items: request.parent === null ? [{ name: 'events' }, { name: 'system' }] : [],
    nextToken: null,
    coverage: 'complete',
    listedAt: 1
  }));
  const deps = {
    trpc: {
      providerProfiles: {
        list: {
          query: async () => [{ id: 'ch-1', providerId: 'clickhouse', configRevision: 3 }]
        },
        test: { mutate: test },
        create: { mutate: create },
        update: { mutate: update },
        updateDisplay: { mutate: vi.fn(async () => undefined) },
        get: { query: vi.fn(async () => VIEW) },
        forgetHostKey: { mutate: vi.fn(async () => undefined) }
      },
      operations: { cancelTask: { mutate: vi.fn(async () => ({ stopped: true })) } },
      uiState: {
        getProviderState: {
          query: vi.fn(async () => ({ tree: DEFAULT_CLICKHOUSE_TREE, navigation: null }))
        },
        setProviderTree: { mutate: setProviderTree }
      },
      providerCatalog: { listChildren: { query: listChildren } }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: { openFile: vi.fn(async () => '/picked/ca.crt') },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(clickhouseFormController, {
    deps: deps as never,
    props: { mode: 'add', modalId: MODAL_ID, ...props }
  });
  providerProfilesListQuery.setData(
    () => [{ id: 'ch-1', providerId: 'clickhouse', configRevision: 3 }] as never
  );
  return { c, deps, test, create, update, setProviderTree, listChildren };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the ClickHouse form', () => {
  it("is ClickHouse's: its engine, its defaults, and the port that follows TLS", () => {
    const { c } = mount();
    expect(c.api.providerId).toBe('clickhouse');
    expect(c.api.engine.displayName).toBe('ClickHouse');
    expect(c.api.draft.peek()).toMatchObject({
      port: '8123',
      database: 'default',
      username: 'default'
    });
    c.api.update({ host: 'ch.example' });
    expect(c.api.draft.peek()).toMatchObject({ tlsMode: 'verify-system', port: '8443' });
    c.api.update({ port: '9440' });
    c.api.update({ tlsMode: 'disable' });
    expect(c.api.draft.peek().port).toBe('9440');
  });

  it('Test sends a ClickHouse profile and names the server version', async () => {
    const { c, test } = mount();
    c.api.update({ host: 'ch.example', password: 'pw' });
    await c.api.testConnection();
    expect(test).toHaveBeenCalledTimes(1);
    const [vars] = test.mock.calls[0] as unknown as [{ profile: Record<string, unknown> }];
    expect(vars.profile).toMatchObject({
      providerId: 'clickhouse',
      config: { host: 'ch.example', port: 8443, tls: { mode: 'verify-system' } },
      secrets: { password: { action: 'set', value: 'pw', persist: true } }
    });
    expect(c.api.testState.peek()).toMatchObject({
      status: 'succeeded',
      serverVersion: '26.8.34.13'
    });
  });

  it('Paste URL fills the fields; its summary holds no password', () => {
    const { c } = mount();
    c.api.openPasteUrl();
    c.api.setPasteUrl('https://ann:secret@ch.example:9443/events');
    c.api.applyPasteUrl();
    expect(c.api.draft.peek()).toMatchObject({
      host: 'ch.example',
      port: '9443',
      database: 'events',
      username: 'ann',
      password: 'secret',
      tlsMode: 'verify-system'
    });
    expect(c.api.appliedUrl.peek()).toEqual({
      summary: 'https://ann@ch.example:9443/events',
      notes: []
    });
    c.api.openPasteUrl();
    c.api.setPasteUrl('mysql://ch.example');
    c.api.applyPasteUrl();
    expect(c.api.pasteUrl.peek().error).toContain('clickhouse://');
  });

  it('Save creates a ClickHouse profile and writes its tree options, the system databases hidden', async () => {
    const { c, create, setProviderTree } = mount();
    expect(c.api.tree.peek().filteredDatabases).toEqual([
      'system',
      'INFORMATION_SCHEMA',
      'information_schema'
    ]);
    c.api.update({ host: 'ch.example', name: 'Events' });
    await c.api.submit();
    expect(create).toHaveBeenCalledTimes(1);
    const [vars] = create.mock.calls[0] as unknown as [{ profile: Record<string, unknown> }];
    expect(vars.profile).toMatchObject({ providerId: 'clickhouse', name: 'Events' });
    expect(setProviderTree).toHaveBeenCalledWith({
      connectionId: 'ch-new',
      // The form's rules replace the stored ones: none here.
      tree: { ...DEFAULT_CLICKHOUSE_TREE, childFilters: [] }
    });
  });

  it('an edited profile reads its tree options and its cached databases for the tree select', async () => {
    const { c, listChildren } = mount({ mode: 'edit', profile: VIEW });
    await flush();
    expect(c.api.draft.peek()).toMatchObject({
      host: 'ch.example',
      port: '8443',
      tlsMode: 'verify-system'
    });
    expect(listChildren).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'ch-1', parent: null, refresh: false }),
      expect.anything()
    );
    // `system` is in the filter already, so only `events` is offered.
    expect(c.api.treeFilter.rootSuggestions.peek().map((option) => option.value)).toEqual([
      'events'
    ]);
  });
});
