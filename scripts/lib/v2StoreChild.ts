/**
 * Child process of `scripts/v2-store-fixture.ts`: builds the 2.0 store fixture with the 2.0 code
 * and writes it as SQL text.
 *
 * Usage: `MONGHOUL_DATA_DIR=<empty dir> bun scripts/lib/v2StoreChild.ts <treeDir> <v1.sql> <out.sql> <report.json>`
 *
 * `<treeDir>` holds `git archive <ref> src/main src/shared`, the ref's `package.json` (the 2.0
 * code reads its version there) and a `tsconfig.json` that maps the `@shared` and `@main` aliases
 * to that tree, so every import below resolves to the 2.0 code. Only the npm packages come from
 * this repository's `node_modules`.
 *
 * The store starts as the v1 seeded fixture `<v1.sql>`, written as `monghoul.db`. The 2.0
 * `AppDatabase` opens it: inspection, the copy into `monghoul-v2.db` and the 2.0 stages, as a
 * first 2.0 launch does. The child marks the store served, as the 2.0 `app.ts` does, and then
 * writes, through the 2.0 repositories and models, the data that only 2.0 code writes. One row,
 * the profile of a provider no build registers, is written by SQL: no 2.0 route writes one.
 *
 * The run is repeatable: the same inputs give the same bytes. The clock, `performance.now`,
 * `crypto.randomUUID` and `crypto.getRandomValues` (nanoid's source) are fixed before the 2.0
 * code loads. One value comes from `node:crypto`, which the patch cannot reach: the served
 * marker's ID, which the child sets to fixed text after the writes. No step writes a secret, so
 * no random IV enters the store. A step that fails stops the run: the parent reads `failed` in
 * the report.
 */
import { Database } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dumpSqliteAsSql } from './sqliteSqlDump';

const [treeDir, v1Sql, outSql, outReport] = process.argv.slice(2);
const dataDir = process.env['MONGHOUL_DATA_DIR'];
if (!treeDir || !v1Sql || !outSql || !outReport || !dataDir) {
  console.error(
    'usage: MONGHOUL_DATA_DIR=<dir> v2StoreChild.ts <treeDir> <v1.sql> <out.sql> <report.json>'
  );
  process.exit(2);
}

// A fixed clock and fixed randomness, before any 2.0 module loads.

const RealDate = Date;
/** The time the 2.0 store is built at, 2026-10-15 09:00 UTC. A step moves it on. */
let nowMs = RealDate.UTC(2026, 9, 15, 9, 0, 0);
let perfMs = 1000;

class FixtureDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(nowMs);
    else super(...(args as [string | number]));
  }
  static override now(): number {
    return nowMs;
  }
}
globalThis.Date = FixtureDate as DateConstructor;
performance.now = () => perfMs;

/** Moves the fixed clock to `iso`, and `performance.now` by `elapsedMs`. */
function at(iso: string, elapsedMs = 0): void {
  nowMs = RealDate.parse(iso);
  perfMs += elapsedMs;
}

let seed = 0x20015eed;
/** mulberry32: a small seeded generator, so each nanoid differs and each run repeats. */
function nextRandom(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}
let uuids = 0;
const webCrypto = globalThis.crypto as unknown as {
  getRandomValues: (array: ArrayBufferView) => ArrayBufferView;
  randomUUID: () => string;
};
webCrypto.getRandomValues = (array) => {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  for (let i = 0; i < bytes.length; i++) bytes[i] = nextRandom() & 0xff;
  return array;
};
webCrypto.randomUUID = () => {
  uuids += 1;
  return `20000000-0000-4000-8000-${uuids.toString(16).padStart(12, '0')}`;
};

// The v1 store, as the 2.0 build finds it on its first launch.

const v1 = new Database(join(dataDir, 'monghoul.db'));
v1.exec('PRAGMA foreign_keys = OFF');
v1.exec(`BEGIN;\n${readFileSync(v1Sql, 'utf8')}\nCOMMIT;`);
v1.close();

const report: { written: Record<string, string>; failed: string[] } = { written: {}, failed: [] };

async function step(label: string, run: () => Promise<unknown> | unknown): Promise<void> {
  try {
    await run();
    report.written[label] = 'ok';
  } catch (error) {
    report.failed.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A module of the 2.0 tree, untyped: its exports have no types in this checkout. */
const load = async (path: string): Promise<any> => import(join(treeDir, 'src', 'main', path));

const { AppDatabase } = await load('platform/storage/database.ts');
const { markStoreServed } = await load('platform/storage/storeStartup.ts');
const app = AppDatabase.getInstance();
const db = app.getDb();
const sqlite: Database = app.getSqlite();
markStoreServed(sqlite);

const { UIStateRepository } = await load('workspace/uiStateRepository.ts');
const { UIStateModel } = await load('workspace/uiStateModel.ts');
const { SidebarTreeRepository } = await load('sidebar/sidebarTreeRepository.ts');
const { SidebarTreeModel } = await load('sidebar/sidebarTreeModel.ts');
const { PinnedCollectionsRepository } = await load('sidebar/pinnedCollectionsRepository.ts');
const { PinnedCollectionsModel } = await load('sidebar/pinnedCollectionsModel.ts');
const { ProviderPinsModel } = await load('providers/providerPinsModel.ts');
const { FavoriteQueriesRepository } = await load('sidebar/favoriteQueriesRepository.ts');
const { FavoriteQueriesModel } = await load('sidebar/favoriteQueriesModel.ts');
const { ConnectionsRepository } = await load('connections/connectionsRepository.ts');
const { MongoCatalogRepository } = await load('connections/mongoCatalogRepository.ts');
const { MCPActivityRepository } = await load('mcp/mcpActivityRepository.ts');
const { WorkspaceRepository } = await load('workspace/workspaceRepository.ts');
const { WorkspaceModel } = await load('workspace/workspaceModel.ts');
const { OperationLogsRepository } = await load('operations/operationLogsRepository.ts');
const { OperationLogsModel } = await load('operations/operationLogsModel.ts');
const { logOperation } = await load('operations/operationLogger.ts');
const { createMongoQueryExecutor } = await load('query/execution/mongoQueryExecutor.ts');

const uiState = new UIStateModel(new UIStateRepository(db));
const tree = new SidebarTreeModel(new SidebarTreeRepository(db));
const pins = new ProviderPinsModel(
  new PinnedCollectionsModel(new PinnedCollectionsRepository(db)),
  tree
);
const favorites = new FavoriteQueriesModel(new FavoriteQueriesRepository(db), tree);
// The delete reads no secret: a provider that refuses to give one proves it.
const connections = new ConnectionsRepository(db, async () => {
  throw new Error('the fixture child reads no secret');
});
const catalog = new MongoCatalogRepository(db);
const mcpActivity = new MCPActivityRepository(db);
const workspace = new WorkspaceModel(new WorkspaceRepository(db));
const logs = new OperationLogsModel(new OperationLogsRepository(db), uiState);

const PROFILE = 'fixture-conn-scram';

// The catalog cache: listings, a new database with a view, indexes (stage 5).

await step('catalog listings: databases, collections of two databases, indexes', () => {
  at('2026-10-15T09:00:00Z');
  const listedAt = Date.now();
  if (!catalog.reconcileDatabases(PROFILE, ['analytics', 'shop'], '7.0.12', listedAt)) {
    throw new Error('the profile is gone');
  }
  const shop = sqlite
    .query(
      `SELECT c.name FROM collections c JOIN databases d ON d.id = c.database_id
       WHERE d.connection_id = ? AND d.name = 'shop' ORDER BY c.name`
    )
    .all(PROFILE) as { name: string }[];
  catalog.reconcileCollections(
    PROFILE,
    'shop',
    [...shop.map((row) => ({ name: row.name })), { name: 'customers', type: 'collection' }],
    listedAt
  );
  catalog.reconcileCollections(
    PROFILE,
    'analytics',
    [
      { name: 'events', type: 'collection' },
      { name: 'daily_totals', type: 'view' },
      {
        name: 'checked',
        type: 'collection',
        hasValidator: true,
        validationLevel: 'strict',
        validationAction: 'error'
      }
    ],
    listedAt
  );
  if (
    !catalog.replaceIndexes(
      PROFILE,
      'analytics',
      'events',
      [
        { name: '_id_', key: { _id: 1 } },
        { name: 'ts_-1', key: { ts: -1 }, expireAfterSeconds: 2592000 }
      ],
      listedAt
    )
  ) {
    throw new Error('no events collection to list indexes for');
  }
});

// A pin and its sidebar node through the 2.0 pin owner (stage 6).

await step('pin with its sidebar node', () => {
  at('2026-10-15T09:01:00Z');
  pins.pin(
    PROFILE,
    {
      providerId: 'mongodb',
      version: 1,
      kind: 'collection',
      database: 'analytics',
      collection: 'events'
    },
    () => {}
  );
});

// A favorite whose profile is deleted: it keeps the former name (stage 4).

await step('favorite kept by a profile delete, with the former name', async () => {
  at('2026-10-15T09:02:00Z');
  await favorites.add({
    type: 'query',
    name: 'LDAP users',
    connectionId: 'fixture-conn-ldap',
    dbName: 'directory',
    code: 'db.users.find({ active: true })'
  });
  at('2026-10-15T09:03:00Z');
  await workspace.closeProfileTabs('fixture-conn-ldap');
  await connections.delete('fixture-conn-ldap', 'keep', (tx: unknown, id: string) => {
    tree.removeProfileNodesIn(tx, id);
    uiState.forgetProfileIn(tx, id);
  });
});

// A query tab with a v2 result: operation ID, run target, payload version.

await step('query tab with a stored v2 result', async () => {
  at('2026-10-15T09:04:00Z');
  const tab = await workspace.addQueryTab({
    id: 'fixture-v2-tab-run',
    connectionId: PROFILE,
    dbName: 'shop',
    code: 'db.orders.find({ status: "paid" })',
    title: 'Paid orders (2.0)',
    source: 'mcp',
    mcpResultLimit: 100
  });
  const revision = (
    sqlite.query('SELECT config_revision AS r FROM connections WHERE id = ?').get(PROFILE) as {
      r: number;
    }
  ).r;
  at('2026-10-15T09:04:05Z', 9);
  const written = await workspace.setTabResult(
    tab.id,
    {
      value: [
        { _id: { __type: 'ObjectId', value: '65f000000000000000000001' }, status: 'paid' },
        { _id: { __type: 'ObjectId', value: '65f000000000000000000002' }, status: 'paid' }
      ],
      executedAt: new Date().toISOString(),
      executionTimeMs: 9,
      collectionName: 'orders',
      hasMore: false,
      resultLimit: 100
    },
    {
      operationId: 'fixture-op-tab-run',
      target: { connectionId: PROFILE, database: 'shop', configRevision: revision }
    }
  );
  if (!written) throw new Error('the tab result was not written');
});

// Operation logs as the 2.0 writers wrote them (the legacy shape).
//
// Each row goes through the 2.0 code that stored it, with the writer's own field set. The query
// rows come from the 2.0 query executor's `logEntry`, which reads the response through
// `prepareQueryResponse` under the fixture's own settings (`stripped`), and the 2.0 coordinator
// hands its answer to `OperationLogsModel.create`. The transfer rows are the `create` calls of the
// 2.0 transfer writers, with the full local paths they stored. A writer's worker or MongoDB run is
// not needed for its row: the row is what its `log` hook stores.

let mcpLogId = '';
await step('operation logs of 2.0 writers', async () => {
  const executor = createMongoQueryExecutor({
    connectionPool: {
      getOrCreate: () => {
        throw new Error('the fixture child runs no query');
      }
    },
    operationLogsModel: logs
  });
  const storeResultDocs =
    (
      sqlite.query('SELECT store_result_docs AS s FROM connections WHERE id = ?').get(PROFILE) as {
        s: string | null;
      }
    ).s ?? undefined;
  /** One query run as the 2.0 coordinator logs it (`providers/queryRunCoordinator.ts:492-494`). */
  async function queryRun(
    time: string,
    text: string,
    logOrigin: 'user' | 'mcp',
    value: unknown,
    durationMs: number
  ): Promise<{ id: string }> {
    at(time);
    const entry = await executor.logEntry(
      {
        profile: { id: PROFILE, storeResultDocs },
        request: { version: 1, providerId: 'mongodb', kind: 'javascript', database: 'shop', text },
        policy: { sandboxOrigin: logOrigin, logOrigin, bypassWriteProtection: false }
      },
      { status: 'success', result: { value, collectionName: 'orders' } },
      { durationMs, superseded: false }
    );
    return logs.create(entry);
  }
  const transferWhere = {
    connectionId: PROFILE,
    dbName: 'shop'
  };

  // The query executor (`query/execution/mongoQueryExecutor.ts:258-290`, `logEntry`).
  await queryRun(
    '2026-10-15T09:05:00Z',
    'db.orders.find({ status: "paid" })',
    'user',
    [
      { _id: { __type: 'ObjectId', value: '65f000000000000000000001' }, status: 'paid' },
      { _id: { __type: 'ObjectId', value: '65f000000000000000000002' }, status: 'paid' }
    ],
    9
  );
  // The index create (`connections/adminWrite.ts:62`, `logOperation`).
  at('2026-10-15T09:06:00Z');
  await logOperation(
    logs,
    {
      operationType: 'create',
      connectionId: PROFILE,
      dbName: 'analytics',
      collectionName: 'events',
      queryCode: 'db.getCollection("events").createIndex({"ts":-1})'
    },
    14,
    { success: true, metadata: { result: { name: 'ts_-1' } } }
  );
  // The collection export, completed (`dataTransfer/exports.ts:146-155`): the full file path.
  at('2026-10-15T09:07:00Z');
  await logs.create({
    operationType: 'export',
    ...transferWhere,
    collectionName: 'orders',
    durationMs: 30,
    status: 'success',
    resultMetadata: {
      documentCount: 2,
      filePath: '/home/fixture/exports/orders.json',
      format: 'json'
    }
  });
  // The collection export, failed (`dataTransfer/exports.ts:179-183`): the error message as the
  // worker raised it, with the full path of the file it could not open.
  at('2026-10-15T09:07:30Z');
  await logs.create({
    operationType: 'export',
    ...transferWhere,
    collectionName: 'orders',
    durationMs: 3,
    status: 'error',
    error: "EACCES: permission denied, open '/home/fixture/exports/locked/orders.csv'"
  });
  // The query executor again, for an assistant's run (`logOrigin: 'mcp'`, `mcp/tools/queryTools.ts:89`).
  const mcpLog = await queryRun(
    '2026-10-15T09:08:00Z',
    'db.orders.countDocuments({})',
    'mcp',
    2,
    4
  );
  mcpLogId = mcpLog.id;
  // The database import, cancelled (`dataTransfer/imports.ts:424-430`): no error, the folder.
  at('2026-10-15T09:09:00Z');
  await logs.create({
    operationType: 'import',
    ...transferWhere,
    durationMs: 7,
    status: 'cancelled',
    resultMetadata: { dirPath: '/home/fixture/dumps/shop', format: 'json' }
  });
});

// MCP audit with the v2 identity columns (stage 8).

await step('MCP activity with the operation and the digests', async () => {
  at('2026-10-15T09:08:00Z');
  const row = await mcpActivity.create({
    type: 'tool_call',
    toolName: 'query_execute',
    sessionId: 'fixture-mcp-session',
    clientName: 'Fixture Client',
    clientVersion: '1.0.0',
    riskClass: 'read',
    connectionId: PROFILE,
    dbName: 'shop',
    argsSummary: { database: 'shop', language: 'javascript' },
    outcome: 'pending',
    operationId: 'fixture-op-mcp',
    submittedDigest: 'sha256:fixture-submitted',
    tabId: 'fixture-v2-tab-run'
  });
  at('2026-10-15T09:08:02Z');
  await mcpActivity.update(row.id, {
    outcome: 'success',
    approvalDecision: 'approved',
    approvalDecidedAt: Date.now(),
    approvalLatencyMs: 2000,
    durationMs: 4,
    executedDigest: 'sha256:fixture-executed',
    modifiedByUser: true,
    operationLogId: mcpLogId
  });
});

// A profile of a provider no build registers.

await step('profile of an unknown provider, by SQL', () => {
  at('2026-10-15T09:10:00Z');
  sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, name, uri, created_at, updated_at)
       VALUES ('fixture-conn-future', 'test-kv', 3, 'Fixture future provider',
               'test-kv://fixture.invalid:7000', ?, ?)`
    )
    .run(Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));
});

// Fixed text for what the patch cannot reach, then the dump.

sqlite
  .query("UPDATE kv SET value = ? WHERE key = 'startup.served'")
  .run(JSON.stringify({ count: 1, id: '20000000-0000-4000-8000-5e5e5e5e5e5e' }));
sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');

const counts: Record<string, number> = {};
for (const table of [
  'connections',
  'databases',
  'collections',
  'indexes',
  'mongodb_catalog_listings',
  'pinned_collections',
  'sidebar_tree_nodes',
  'favorite_queries',
  'tabs',
  'tab_results',
  'operation_logs',
  'mcp_activity',
  'migration_ledger'
]) {
  counts[table] = (sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}
writeFileSync(outSql, dumpSqliteAsSql(sqlite));
writeFileSync(outReport, `${JSON.stringify({ ...report, counts }, null, 2)}\n`);
app.close();
