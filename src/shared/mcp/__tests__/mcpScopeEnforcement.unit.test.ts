/**
 * The access scope, driven through a real MCPServer over an in-memory transport, the same path
 * an AI client takes, so the assertions cover the `server.tool` wrapper in `mcpServer.ts` as
 * well as the guard itself.
 *
 * Two connections exist throughout: `allowed` (only its `shop` database is in scope) and
 * `secret` (out of scope entirely).
 */
import { beforeEach, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { MCPScope } from '@shared/mcp/mcpScope';
import { createApprovalBroker } from '@sidecar/mcp/approval/approvalBroker';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import { ActivityCursorError } from '@sidecar/operations/activity/activityReads';

/**
 * `allowed` is write-protected and `secret` is not, which is what lets the listing cases assert
 * both halves of the report: that a protected connection carries one, and that an unprotected one
 * carries no key at all.
 *
 * The protected list deliberately names a database that is OUT of the scope below. That pair is
 * the leak case: `admin` is a name the allowlist exists to hide, and a settings read must not be
 * the way a client learns it exists.
 */
const CONNECTIONS = [
  {
    id: 'allowed',
    name: 'Staging',
    color: '#fff',
    writeProtection: {
      enabled: true,
      protectedDatabases: ['shop', 'admin'],
      protectedCollections: ['audit_log']
    },
    databases: [
      { name: 'shop', collections: [{ name: 'orders' }] },
      { name: 'admin', collections: [{ name: 'users' }] }
    ]
  },
  {
    id: 'secret',
    name: 'Production',
    color: '#000',
    databases: [{ name: 'payroll', collections: [{ name: 'salaries' }] }]
  }
];

/** The sentence every report carries; asserted by shape rather than transcribed in each case. */
const PROTECTION_NOTE = expect.stringContaining('needs the user to approve it in a tab');

const pgPin = (connectionId: string, database: string) => ({
  id: `pp:${connectionId}`,
  connectionId,
  providerId: 'postgresql' as const,
  locator: {
    version: 1 as const,
    providerId: 'postgresql' as const,
    kind: 'table' as const,
    database,
    schema: 'public',
    name: 'orders'
  },
  displayName: 'public.orders',
  pinnedAt: '2026-10-22T00:00:00.000Z',
  state: 'available' as const
});
const PG_PINS = [pgPin('allowed', 'shop'), pgPin('secret', 'payroll')];

const TABS = {
  'tab-allowed': { id: 'tab-allowed', type: 'query', connectionId: 'allowed', dbName: 'shop' },
  'tab-other-db': { id: 'tab-other-db', type: 'query', connectionId: 'allowed', dbName: 'admin' },
  'tab-secret': { id: 'tab-secret', type: 'query', connectionId: 'secret', dbName: 'payroll' },
  'tab-notes': { id: 'tab-notes', type: 'markdown', content: '# notes' },
  // A PostgreSQL draft on a connection out of scope: its database is in its request.
  'tab-pg-secret': {
    id: 'tab-pg-secret',
    type: 'provider-query',
    connectionId: 'secret',
    request: { database: 'payroll', schema: null, text: 'select 1' }
  },
  // A draft a newer version saved, on an allowed connection: it decodes with no database.
  'tab-pg-unreadable': {
    id: 'tab-pg-unreadable',
    type: 'provider-query',
    connectionId: 'allowed',
    unavailable: 'version',
    request: { database: '', schema: null, text: 'select 2' }
  },
  // The same, with a decoded database the scope allows: the guard does not trust a request it
  // cannot read.
  'tab-pg-unreadable-shop': {
    id: 'tab-pg-unreadable-shop',
    type: 'provider-query',
    connectionId: 'allowed',
    unavailable: 'version',
    request: { database: 'shop', schema: null, text: 'select 3' }
  },
  // A Redis tab on an allowed connection: its database index is `0`, which the scoped case
  // does not allow, and its stored result holds a value no assistant may see here.
  'tab-redis-db0': {
    id: 'tab-redis-db0',
    type: 'redis',
    connectionId: 'allowed',
    providerId: 'redis',
    database: '0',
    view: 'console',
    console: { text: 'GET session:1', requestRevision: 1 },
    result: { version: 1, providerId: 'redis', marker: 'REDIS-RESULT-MARKER' }
  },
  // A Redis tab a newer version saved: it decodes with no database.
  'tab-redis-unreadable': {
    id: 'tab-redis-unreadable',
    type: 'redis',
    connectionId: 'allowed',
    providerId: 'redis',
    database: '',
    view: 'console',
    console: { text: 'GET session:2', requestRevision: 0 },
    unavailable: 'version'
  }
};

/**
 * Operations, one per scope outcome. The third names no connection, which
 * `filterScopedRows` keeps: an app-wide task is not a leak.
 */
const OPERATIONS = [
  {
    id: 'op-allowed',
    kind: 'export',
    status: 'running',
    progress: 10,
    title: 'Export shop.orders',
    progressDescription: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    connectionId: 'allowed',
    cancellable: true
  },
  {
    id: 'op-secret',
    kind: 'export',
    status: 'running',
    progress: 20,
    title: 'Export payroll.salaries',
    progressDescription: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    connectionId: 'secret',
    cancellable: true
  },
  {
    id: 'op-global',
    kind: 'sync',
    status: 'running',
    progress: null,
    title: 'Checking for updates',
    progressDescription: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    cancellable: false
  }
];

/**
 * 150 log rows, newest first, where the newest 100 are all out of scope. A source window of 100
 * therefore yields NOTHING, so a scoped page can only be filled by asking for a second one,
 * which is what pins the walk in `mcp/access/scopedPage.ts` rather than a single over-fetch.
 */
/**
 * Activity rows: the first 100 of another profile, the rest allowed. Row 149 is of a deleted
 * allowed profile, and row 150 of a deleted profile out of the scope: only the snapshot names
 * their profile. Row 151 is of the allowed profile but in a database out of the scope.
 */
const LOGS = Array.from({ length: 152 }, (_, i) => {
  const allowed = i >= 100 && i < 150;
  if (i === 151) {
    return {
      logId: 'log-151',
      category: 'query',
      action: 'execute',
      connectionId: 'allowed',
      targetSnapshot: {
        kind: 'saved',
        version: 1,
        profileId: 'allowed',
        label: 'Allowed',
        native: { providerId: 'mongodb', database: 'payroll' }
      },
      state: 'success'
    };
  }
  return {
    logId: `log-${i}`,
    category: 'query',
    action: 'execute',
    connectionId: i >= 149 ? null : allowed ? 'allowed' : 'secret',
    targetSnapshot: {
      kind: 'saved',
      version: 1,
      profileId: allowed ? 'allowed' : 'secret',
      label: allowed ? 'Allowed' : 'Secret',
      native: { providerId: 'mongodb', database: allowed ? 'shop' : 'payroll' }
    },
    state: 'success'
  };
});

/** Same shape for tabs: the newest 100 matches are hidden. */
const SEARCHABLE_TABS = Array.from({ length: 150 }, (_, i) => ({
  id: `found-${i}`,
  type: 'query',
  title: `Tab ${i}`,
  data:
    i < 100
      ? { connectionId: 'secret', dbName: 'payroll' }
      : { connectionId: 'allowed', dbName: 'shop' },
  code: 'db.collection("orders").find({})',
  closedAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z')
}));
/**
 * A tab of a kind this build does not know, as a later build writes it: its target is not at the
 * top-level `connectionId` this build reads.
 */
SEARCHABLE_TABS.push({
  id: 'future-kind',
  type: 'redis-console' as never,
  title: 'Payroll keys',
  data: { version: 1, target: { connectionId: 'secret' }, text: 'KEYS salary:*' } as never,
  code: 'KEYS salary:*',
  closedAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z')
});
/**
 * PostgreSQL drafts: one in scope, one out of scope, and one whose stored request names no
 * database.
 */
SEARCHABLE_TABS.push(
  {
    id: 'pg-draft',
    type: 'provider-query',
    title: 'Shop SQL',
    data: {
      version: 1,
      connectionId: 'allowed',
      request: { database: 'shop', text: 'select * from orders' }
    } as never,
    code: '',
    closedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z')
  },
  {
    id: 'pg-draft-payroll',
    type: 'provider-query',
    title: 'Payroll SQL',
    data: {
      version: 1,
      connectionId: 'secret',
      request: { database: 'payroll', text: 'select * from salaries' }
    } as never,
    code: '',
    closedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z')
  },
  {
    id: 'pg-draft-unreadable',
    type: 'provider-query',
    title: 'Future SQL',
    data: { version: 9, connectionId: 'allowed', future: {} } as never,
    code: '',
    closedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z')
  }
);
/**
 * Redis tabs: one on database `0` of the allowed connection, and one a newer version saved, whose
 * stored database this build does not trust.
 */
SEARCHABLE_TABS.push(
  {
    id: 'redis-db0',
    type: 'redis',
    title: 'Sessions',
    data: {
      version: 1,
      connectionId: 'allowed',
      providerId: 'redis',
      database: '0',
      view: 'console'
    } as never,
    code: '',
    closedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z')
  },
  {
    // A row with an index and no connection: the decoder reads it as unavailable.
    id: 'redis-no-connection',
    type: 'redis',
    title: 'Orphan keys',
    data: {
      version: 1,
      connectionId: '',
      providerId: 'redis',
      database: '0',
      view: 'keys'
    } as never,
    code: '',
    closedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z')
  },
  {
    id: 'redis-unreadable',
    type: 'redis',
    title: 'Future keys',
    data: { version: 9, connectionId: 'allowed', providerId: 'redis', database: '0' } as never,
    code: '',
    closedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z')
  }
);

/** How many source windows each scoped listing asked for. */
let logWindows: Array<{ pageSize: number; keep: boolean }> = [];
let readInputs: Array<{ filter: unknown; cursor: string | undefined }> = [];
let tabWindows: Array<{ limit?: number; offset?: number }> = [];
/** Operation ids `operation_cancel` actually reached. */
let stopped: string[] = [];

const SCOPED: MCPScope = {
  mode: 'selected',
  connections: [{ connectionId: 'allowed', databases: ['shop'] }]
};

/** Whatever `addQueryTab` was handed: the scope tests assert on every field of it. */
let executed: Array<Record<string, unknown>> = [];

/** The broker of the last `connect`, so a case can hold a request in it. */
let broker = createApprovalBroker();

/** A v2 `query_execute` call: the target and the code are in `request`. */
function queryArgs(connectionId: string, database: string, text: string) {
  return {
    operationId: 'GENERATION.q1',
    connectionId,
    request: { version: 1, providerId: 'mongodb', kind: 'javascript', database, text }
  };
}

/**
 * Settled query results by operation ID, with the target each ran on. `op-result-secret` ran on
 * the out-of-scope connection, so knowing its ID must not be enough to read it.
 */
const RESULTS: Record<string, { connectionId: string; database: string }> = {
  'GENERATION.q1': { connectionId: 'allowed', database: 'shop' },
  'op-result-secret': { connectionId: 'secret', database: 'payroll' }
};

function makeDeps(scope: MCPScope): MCPDependencies {
  return {
    mcpSettings: {
      get: () => ({
        enabled: true,
        token: 't',
        reviewModeEnabled: false,
        port: null,
        scope,
        // Read by the tool wrapper on every call. `allow` throughout, because this file is about
        // the SCOPE gate: an approval hold in front of it would make every case here time out.
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
        blockedCategories: [],
        blockedTools: []
      })
    },
    mcpActivityModel: { record: async () => null, resolve: async () => null },
    connectionService: {
      getById: async (id: string) => CONNECTIONS.find((c) => c.id === id),
      // The sync tools answer from the committed listing.
      getDatabases: async (id: string) => CONNECTIONS.find((c) => c.id === id)?.databases ?? [],
      getCollections: async (id: string, db: string) =>
        CONNECTIONS.find((c) => c.id === id)?.databases.find((d) => d.name === db)?.collections ??
        []
    },
    // `profile_list` reads the profile summaries; the tools read the provider.
    profileService: {
      list: async () =>
        CONNECTIONS.map((c) => ({
          id: c.id,
          name: c.name,
          color: c.color,
          providerId: 'mongodb',
          sortOrder: 0,
          configRevision: 1,
          availability: 'available'
        })),
      providerOf: async (id: string) =>
        CONNECTIONS.some((c) => c.id === id) ? 'mongodb' : undefined
    },
    operationResults: {
      // A run's target for any provider; this fake holds settled results only.
      targetOf: () => undefined,
      read: async (operationId: string) => {
        const target = RESULTS[operationId];
        if (!target) return { kind: 'unknown', operationId };
        return {
          kind: 'available',
          operationId,
          providerId: 'mongodb',
          target: { ...target, configRevision: 1 },
          payloadAvailability: 'live',
          result: { value: [] },
          status: 'success'
        };
      },
      envelope: (read: { operationId: string }) => ({
        apiVersion: 2,
        operationId: read.operationId,
        providerId: 'mongodb',
        payloadAvailability: 'live',
        result: { version: 1, providerId: 'mongodb', value: [] },
        projection: { complete: true }
      })
    },
    catalogService: { refreshDatabases: async () => {} },
    workspaceModel: {
      getTab: async (id: string) => (TABS as Record<string, unknown>)[id],
      getQueryTab: async (id: string) => (TABS as Record<string, unknown>)[id],
      latestOperationId: async () => undefined,
      getWorkspace: async () => ({
        version: 1,
        activePanelId: 'p1',
        windows: [
          { id: 'w-main', type: 'main', layout: { type: 'panel', panelId: 'p1' } },
          { id: 'w-detached', type: 'detached', tabId: 'tab-secret' }
        ],
        panels: {
          p1: {
            id: 'p1',
            tabIds: ['tab-allowed', 'tab-secret', 'tab-notes'],
            activeTabId: 'tab-secret'
          }
        },
        tabs: TABS
      }),
      addQueryTab: async (input: Record<string, unknown>) => {
        executed.push(input);
        return { id: 'tab-allowed' };
      },
      searchTabs: async (filters?: { limit?: number; offset?: number }) => {
        tabWindows.push({ limit: filters?.limit, offset: filters?.offset });
        const offset = filters?.offset ?? 0;
        return SEARCHABLE_TABS.slice(offset, offset + (filters?.limit ?? 50));
      }
    },
    approvalBroker: broker,
    queryRunCoordinator: {
      newOperationId: () => 'op-scope',
      checkClientId: () => {},
      registry: { generation: 'GENERATION', lookup: () => ({ kind: 'unknown' }) },
      run: async () => ({
        state: 'completed',
        operationId: 'op',
        status: 'success',
        result: { value: [] },
        published: true
      })
    },
    pinnedCollectionsModel: {
      getAll: async () => [
        { connectionId: 'allowed', dbName: 'shop', collectionName: 'orders' },
        { connectionId: 'allowed', dbName: 'admin', collectionName: 'users' },
        { connectionId: 'secret', dbName: 'payroll', collectionName: 'salaries' }
      ]
    },
    // PostgreSQL pins, in and out of scope.
    postgresqlPins: { list: () => PG_PINS },
    favoriteQueriesModel: { getAll: async () => FAVORITES },
    uiStateModel: { getSidebarVisible: async () => true, setSidebarVisible: async () => {} },
    operationsModel: {
      getAll: () => OPERATIONS,
      requestCancel: (id: string) => {
        stopped.push(id);
        return { stopped: true };
      }
    },
    // The model's read walks past the rows `keep` refuses (ActivityReads); the stub does
    // the same over LOGS, so a case sees what the tool asked for and what the scope kept.
    operationLogsModel: {
      listActivities: (input: {
        filter: unknown;
        pageSize: number;
        cursor?: string;
        keep?: (row: unknown) => boolean;
      }) => {
        logWindows.push({ pageSize: input.pageSize, keep: input.keep !== undefined });
        readInputs.push({ filter: input.filter, cursor: input.cursor });
        if (input.cursor === 'expired') {
          throw new ActivityCursorError(
            'The list snapshot is not known. Read the first page again.'
          );
        }
        const rows = LOGS.filter((row) => !input.keep || input.keep(row)).slice(0, input.pageSize);
        return { rows, nextCursor: null, boundary: 'b' };
      },
      clear: async () => {}
    }
  } as unknown as MCPDependencies;
}

async function connect(scope: MCPScope): Promise<Client> {
  broker = createApprovalBroker();
  const server = createMCPServer(makeDeps(scope));
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  // The scoped listings live outside `essentials`, so load everything first.
  await client.callTool({ name: 'enable_tools', arguments: { categories: ['*'] } });
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: Array<{ text?: string }>;
    isError?: boolean;
  };
  return { text: result.content[0]?.text ?? '', isError: result.isError === true };
}

async function json(client: Client, name: string, args: Record<string, unknown> = {}) {
  const { text, isError } = await call(client, name, args);
  if (isError) throw new Error(`Tool ${name} refused: ${text}`);
  return JSON.parse(text);
}

beforeEach(() => {
  executed = [];
  logWindows = [];
  readInputs = [];
  tabWindows = [];
  stopped = [];
});

describe('MCP access scope — denials', () => {
  let client: Client;

  beforeEach(async () => {
    client = await connect(SCOPED);
  });

  it('refuses a query on a connection outside the scope', async () => {
    const { text, isError } = await call(
      client,
      'query_execute',
      queryArgs('secret', 'payroll', 'db.collection("salaries").find({})')
    );

    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
    // The tool body never ran, so nothing reached the workspace or the driver.
    expect(executed).toEqual([]);
  });

  it('refuses a query on a database outside the scope, naming it', async () => {
    // The database is inside `request`: the wrapper reads it through the argument view.
    const { text, isError } = await call(
      client,
      'query_execute',
      queryArgs('allowed', 'admin', 'db.collection("users").find({})')
    );

    expect(isError).toBe(true);
    // A refusal before the handler is query_execute's `rejected` state.
    const answer = JSON.parse(text);
    expect(answer).toMatchObject({
      apiVersion: 2,
      state: 'rejected',
      operationId: 'GENERATION.q1'
    });
    expect(answer.error.code).toBe('OUT_OF_SCOPE');
    expect(answer.error.message).toContain('database "admin"');
    expect(executed).toEqual([]);
  });

  it('runs a query that is in scope', async () => {
    const { isError } = await call(
      client,
      'query_execute',
      queryArgs('allowed', 'shop', 'db.collection("orders").find({})')
    );

    expect(isError).toBe(false);
    expect(executed).toEqual([
      {
        connectionId: 'allowed',
        dbName: 'shop',
        code: expect.any(String),
        source: 'mcp',
        title: 'MCP Query'
      }
    ]);
  });

  it('refuses a draft whose database is out of scope, as for a query tab', async () => {
    const { text, isError } = await call(client, 'tab_get', { tabId: 'tab-pg-secret' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
  });

  it('refuses a draft this build cannot read, which names no database', async () => {
    const { text, isError } = await call(client, 'tab_get', { tabId: 'tab-pg-unreadable' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
  });

  it('refuses a draft this build cannot read even when its decoded database is in scope', async () => {
    const { text, isError } = await call(client, 'tab_get', { tabId: 'tab-pg-unreadable-shop' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
  });

  it('refuses a Redis tab whose database index is out of scope', async () => {
    const { text, isError } = await call(client, 'tab_get', { tabId: 'tab-redis-db0' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
  });

  it('refuses a tab whose connection is out of scope — a tab id is a data handle', async () => {
    const { text, isError } = await call(client, 'tab_get', { tabId: 'tab-secret' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
  });

  /** A held request names its target: operation_get must not show one out of scope. */
  async function holdRequest(connectionId: string, dbName: string, operationId: string) {
    await broker.request({
      kind: 'tool',
      operationId,
      toolName: 'profile_delete',
      risk: 'destructive',
      sessionId: null,
      summary: 'held',
      argsPreview: {},
      // Its own arguments, or the broker coalesces the second request into the first.
      rawArgs: { connectionId },
      connectionId,
      dbName,
      execute: async () => ({ content: [{ type: 'text', text: 'ran' }] })
    });
  }

  it('lists only the waiting requests in scope, and refuses one out of scope by its ID', async () => {
    await holdRequest('secret', 'payroll', 'GENERATION~held-secret');
    await holdRequest('allowed', 'shop', 'GENERATION~held-allowed');

    const listed = await json(client, 'operation_get');
    expect(listed.pending.map((p: { operationId: string }) => p.operationId)).toEqual([
      'GENERATION~held-allowed'
    ]);
    const { text, isError } = await call(client, 'operation_get', {
      operationId: 'GENERATION~held-secret'
    });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
    expect(
      (await json(client, 'operation_get', { operationId: 'GENERATION~held-allowed' })).state
    ).toBe('awaiting-review');
  });

  it('refuses a result whose run was out of scope — an operation ID is a data handle', async () => {
    const { text, isError } = await call(client, 'result_get', { operationId: 'op-result-secret' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
    // And the same for its state: operation_get reads the same target.
    const state = await call(client, 'operation_get', { operationId: 'op-result-secret' });
    expect(state.isError).toBe(true);
    expect(state.text).toContain('Out of MCP scope');
  });

  it('refuses a tab on an out-of-scope database of an allowed connection', async () => {
    const { isError } = await call(client, 'tab_get', { tabId: 'tab-other-db' });
    expect(isError).toBe(true);
  });

  it('allows a tab that carries no connection', async () => {
    const tab = await json(client, 'tab_get', { tabId: 'tab-notes' });
    expect(tab.id).toBe('tab-notes');
  });

  it('gates both ends of a cross-connection clone', async () => {
    const bothWays = [
      {
        sourceConnectionId: 'secret',
        sourceDbName: 'payroll',
        targetConnectionId: 'allowed',
        targetDbName: 'shop'
      },
      {
        sourceConnectionId: 'allowed',
        sourceDbName: 'shop',
        targetConnectionId: 'secret',
        targetDbName: 'payroll'
      }
    ];

    for (const args of bothWays) {
      const answer = await call(client, 'mongodb_database_copy', args);
      expect(answer.isError).toBe(true);
      // The scope's refusal, not a later failure of the copy.
      expect(answer.text).toContain('Out of MCP scope');
    }
  });

  it('leaves tools that name no target alone', async () => {
    const { isError } = await call(client, 'sidebar_set_visible', { action: 'show' });
    expect(isError).toBe(false);
  });

  it('tells the AI about the restriction in the session instructions', async () => {
    expect(client.getInstructions() ?? '').toContain('## Access Scope');
  });
});

/**
 * Favorites: one in scope, one out, a query favorite whose connection was deleted and two markdown
 * notes, one with no connection.
 */
const FAVORITES = [
  { id: 'fav-shop', type: 'query', connectionId: 'allowed', dbName: 'shop', code: 'q' },
  { id: 'fav-payroll', type: 'query', connectionId: 'secret', dbName: 'payroll', code: 'q' },
  { id: 'fav-orphan', type: 'query', dbName: 'payroll', code: 'q' },
  { id: 'fav-notes', type: 'markdown', code: '# notes' },
  { id: 'fav-secret-notes', type: 'markdown', connectionId: 'secret', code: '# notes' }
];

describe('MCP access scope — what the AI is shown', () => {
  let client: Client;

  beforeEach(async () => {
    client = await connect(SCOPED);
  });

  it('profile_list hides the connection and the databases out of scope', async () => {
    const connections = await json(client, 'profile_list');

    expect(connections).toEqual([
      {
        id: 'allowed',
        name: 'Staging',
        color: '#fff',
        providerId: 'mongodb',
        databases: [{ name: 'shop', collections: ['orders'] }],
        writeProtection: {
          // `admin` is protected and out of scope, so it is not named: the allowlist hides that
          // database, and the write-protection report must not be the read that gives it away.
          databases: ['shop'],
          collections: ['audit_log'],
          note: PROTECTION_NOTE
        }
      }
    ]);
  });

  /**
   * The filter can empty the database list, and an empty list means something different from an
   * empty CONFIG: the stored setting protects everything only when both of its lists are empty.
   * Reporting `everything` here would tell the client that a connection protecting one hidden
   * database protects all of them, a blanket the user never set.
   */
  it('never reports "everything" for a list the scope emptied', async () => {
    const narrow = await connect({
      mode: 'selected',
      connections: [{ connectionId: 'allowed', databases: ['nothing-real'] }]
    });
    const [connection] = await json(narrow, 'profile_list');

    expect(connection.writeProtection.everything).toBeUndefined();
    expect(connection.writeProtection.databases).toBeUndefined();
    expect(connection.writeProtection.collections).toEqual(['audit_log']);
  });

  it('resource_list reports only the databases in scope', async () => {
    const result = await json(client, 'resource_list', { connectionId: 'allowed' });
    expect(result.databases).toEqual(['shop']);
  });

  it('workspace_get drops hidden tabs, the ids pointing at them, and their windows', async () => {
    const workspace = await json(client, 'workspace_get');

    expect(Object.keys(workspace.tabs).sort()).toEqual(['tab-allowed', 'tab-notes']);
    expect(workspace.panels.p1.tabIds).toEqual(['tab-allowed', 'tab-notes']);
    // The active tab was hidden, so the panel reports none rather than a dangling id.
    expect(workspace.panels.p1.activeTabId).toBeUndefined();
    expect(workspace.windows.map((w: { id: string }) => w.id)).toEqual(['w-main']);
  });

  it('pin_list drops rows outside the scope', async () => {
    const pinned = await json(client, 'pin_list');
    expect(pinned).toEqual([
      { connectionId: 'allowed', dbName: 'shop', collectionName: 'orders' },
      {
        connectionId: 'allowed',
        providerId: 'postgresql',
        dbName: 'shop',
        locator: PG_PINS[0]?.locator,
        displayName: 'public.orders',
        state: 'available',
        pinnedAt: '2026-10-22T00:00:00.000Z'
      }
    ]);
  });

  it('a restricted scope does not list a query favorite with no connection; a markdown favorite stays', async () => {
    const favorites = await json(client, 'favorite_list');
    // A markdown note keeps the v1 rule: with no connection it stays, with one out of scope it goes.
    expect(favorites.map((f: { id: string }) => f.id)).toEqual(['fav-shop', 'fav-notes']);
  });
});

describe('MCP access scope — unrestricted, the default', () => {
  let client: Client;

  beforeEach(async () => {
    client = await connect({ mode: 'all', connections: [] });
  });

  it('denies nothing', async () => {
    const { isError } = await call(
      client,
      'query_execute',
      queryArgs('secret', 'payroll', 'db.collection("salaries").find({})')
    );
    expect(isError).toBe(false);
    expect((await call(client, 'tab_get', { tabId: 'tab-secret' })).isError).toBe(false);
    expect((await call(client, 'result_get', { operationId: 'op-result-secret' })).isError).toBe(
      false
    );
  });

  it('hides nothing', async () => {
    const connections = await json(client, 'profile_list');
    expect(connections.map((c: { id: string }) => c.id)).toEqual(['allowed', 'secret']);
    expect(connections[1].databases).toEqual([{ name: 'payroll', collections: ['salaries'] }]);
    // Unfiltered, the report names the database the scoped case above withheld.
    expect(connections[0].writeProtection).toEqual({
      databases: ['shop', 'admin'],
      collections: ['audit_log'],
      note: PROTECTION_NOTE
    });
    // And a connection with no protection carries no key at all: the payload of the most-called
    // tool in the product is unchanged for anyone not using the setting.
    expect('writeProtection' in connections[1]).toBe(false);

    const favorites = await json(client, 'favorite_list');
    expect(favorites.map((f: { id: string }) => f.id)).toEqual(FAVORITES.map((f) => f.id));

    const workspace = await json(client, 'workspace_get');
    // The PostgreSQL drafts too, the two this build cannot read as well, and the two
    // Redis tabs.
    expect(Object.keys(workspace.tabs).length).toBe(9);
    expect(workspace.panels.p1.activeTabId).toBe('tab-secret');
  });

  it('leaves the scope section out of the instructions', async () => {
    expect(client.getInstructions() ?? '').not.toContain('## Access Scope');
  });
});

describe('MCP access scope — operations', () => {
  let client: Client;

  beforeEach(async () => {
    client = await connect(SCOPED);
  });

  it('operation_list hides operations on connections out of scope', async () => {
    const tasks = await json(client, 'operation_list');
    // `op-global` names no connection, so it stays: an app-wide task is not a leak.
    expect(tasks.map((t: { id: string }) => t.id)).toEqual(['op-allowed', 'op-global']);
  });

  it('refuses to cancel an operation on a connection out of scope', async () => {
    const { text, isError } = await call(client, 'operation_cancel', { operationId: 'op-secret' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
    // The important half: the tool body never ran, so nothing was stopped.
    expect(stopped).toEqual([]);
  });

  it('refuses to read the progress of an operation out of scope', async () => {
    const { text, isError } = await call(client, 'operation_list', { operationId: 'op-secret' });
    expect(isError).toBe(true);
    expect(text).toContain('Out of MCP scope');
  });

  it('still cancels and reads an operation that is in scope', async () => {
    expect((await call(client, 'operation_cancel', { operationId: 'op-allowed' })).isError).toBe(
      false
    );
    expect(stopped).toEqual(['op-allowed']);

    const progress = await json(client, 'operation_list', { operationId: 'op-allowed' });
    expect(progress.id).toBe('op-allowed');
  });

  it('leaves an operation that names no connection alone', async () => {
    expect((await call(client, 'operation_cancel', { operationId: 'op-global' })).isError).toBe(
      false
    );
    expect(stopped).toEqual(['op-global']);
  });

  it('answers not_found for an unknown id rather than a denial', async () => {
    const progress = await json(client, 'operation_list', { operationId: 'nope' });
    expect(progress.status).toBe('not_found');
  });
});

describe('MCP access scope — a scoped page is a FULL page', () => {
  it('fills activity_list past the hidden rows: the read keeps only what the scope reaches', async () => {
    const client = await connect(SCOPED);
    const page = await json(client, 'activity_list', { pageSize: 3 });

    // The SQL page (3 newest rows) is filtered to nothing, so the scoped read must go on to a
    // second page rather than tell the AI there are no logs at all.
    expect(page.rows.map((l: { logId: string }) => l.logId)).toEqual([
      'log-100',
      'log-101',
      'log-102'
    ]);
    expect(logWindows).toEqual([{ pageSize: 3, keep: true }]);
  });

  it("keeps a deleted profile's row by its snapshot, and refuses one of a profile out of the scope", async () => {
    const client = await connect(SCOPED);
    const page = await json(client, 'activity_list', { pageSize: 200 });
    expect(page.rows).toHaveLength(50);
    expect(page.rows.at(-1).logId).toBe('log-149');
    expect(page.rows.map((row: { logId: string }) => row.logId)).not.toContain('log-150');
    // The scope reads the database too: the allowed profile's row in another database stays out.
    expect(page.rows.map((row: { logId: string }) => row.logId)).not.toContain('log-151');
  });

  it('activity_list passes the filter and the cursor on, and answers an expired cursor with its text', async () => {
    const client = await connect({ mode: 'all', connections: [] });
    await json(client, 'activity_list', {
      filter: { states: ['error'] },
      pageSize: 5,
      cursor: 'c-2'
    });
    expect(readInputs).toEqual([{ filter: { states: ['error'] }, cursor: 'c-2' }]);
    const expired = await call(client, 'activity_list', { cursor: 'expired' });
    expect(expired.isError).toBe(true);
    expect(expired.text).toBe('The list snapshot is not known. Read the first page again.');
  });

  it('tab_search leaves out a tab of a kind this build does not know under a restricted scope', async () => {
    const scoped = await json(await connect(SCOPED), 'tab_search', { limit: 500 });
    expect(scoped.map((tab: { id: string }) => tab.id)).not.toContain('future-kind');
    const open = await json(await connect({ mode: 'all', connections: [] }), 'tab_search', {
      limit: 500
    });
    expect(open.map((tab: { id: string }) => tab.id)).toContain('future-kind');
  });

  it('tab_search finds a draft by the database in its request, under the scope', async () => {
    const scoped = (await json(await connect(SCOPED), 'tab_search', { limit: 500 })).map(
      (tab: { id: string }) => tab.id
    );
    expect(scoped).toContain('pg-draft');
    expect(scoped).not.toContain('pg-draft-payroll');
    // A stored request this build cannot read names no database: a restricted scope leaves it out.
    expect(scoped).not.toContain('pg-draft-unreadable');
    const open = (
      await json(await connect({ mode: 'all', connections: [] }), 'tab_search', { limit: 500 })
    ).map((tab: { id: string }) => tab.id);
    expect(open).toEqual(
      expect.arrayContaining(['pg-draft', 'pg-draft-payroll', 'pg-draft-unreadable'])
    );
  });

  it('reads a Redis tab by its database index, with no result, and hides one it cannot read', async () => {
    const indexZero: MCPScope = {
      mode: 'selected',
      connections: [{ connectionId: 'allowed', databases: ['0'] }]
    };
    const client = await connect(indexZero);
    const { text, isError } = await call(client, 'tab_get', { tabId: 'tab-redis-db0' });
    expect(isError).toBe(false);
    expect(JSON.parse(text).database).toBe('0');
    // A Redis reply reaches an assistant through the MCP filter only.
    expect(text).not.toContain('REDIS-RESULT-MARKER');
    const unreadable = await call(client, 'tab_get', { tabId: 'tab-redis-unreadable' });
    expect(unreadable.isError).toBe(true);
    expect(unreadable.text).toContain('Out of MCP scope');

    const workspace = await json(client, 'workspace_get');
    expect(Object.keys(workspace.tabs)).toContain('tab-redis-db0');
    expect(Object.keys(workspace.tabs)).not.toContain('tab-redis-unreadable');

    const found = (await json(client, 'tab_search', { limit: 500 })).map(
      (tab: { id: string }) => tab.id
    );
    expect(found).toContain('redis-db0');
    expect(found).not.toContain('redis-unreadable');
    expect(found).not.toContain('redis-no-connection');
    const scoped = (await json(await connect(SCOPED), 'tab_search', { limit: 500 })).map(
      (tab: { id: string }) => tab.id
    );
    expect(scoped).not.toContain('redis-db0');
    const open = (
      await json(await connect({ mode: 'all', connections: [] }), 'tab_search', { limit: 500 })
    ).map((tab: { id: string }) => tab.id);
    expect(open).toEqual(expect.arrayContaining(['redis-db0', 'redis-unreadable']));
  });

  it('fills tab_search past the hidden matches too', async () => {
    const client = await connect(SCOPED);
    const tabs = await json(client, 'tab_search', { limit: 3 });

    expect(tabs.map((t: { id: string }) => t.id)).toEqual(['found-100', 'found-101', 'found-102']);
    expect(tabWindows.length).toBeGreaterThan(1);
  });

  it('reads the source once when the scope is unrestricted', async () => {
    const client = await connect({ mode: 'all', connections: [] });
    const page = await json(client, 'activity_list', { pageSize: 3 });

    // The default path is untouched: one SQL page, served as-is.
    expect(page.rows.map((l: { logId: string }) => l.logId)).toEqual(['log-0', 'log-1', 'log-2']);
    expect(logWindows).toEqual([{ pageSize: 3, keep: false }]);
  });
});
