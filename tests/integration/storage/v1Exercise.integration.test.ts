/**
 * The v1-to-v2 exercise, for MongoDB.
 *
 * Each seeded 1.x store runs through the whole upgrade, as the app's start does it, and the app
 * then reads every saved kind through its v2 consumer: the profiles, the tabs of the main window
 * and of a detached one, the favorites, the pins, the history and the preferences. Each read is
 * compared with the rows the 1.x release wrote. No MongoDB client connects while the app starts and
 * reads: a restore does no database work.
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_KINDS, toActivity } from '@sidecar/operations/activity/activityDecoder';
import { readLedger } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import * as schema from '@sidecar/platform/storage/schema';
import {
  markStoreServed,
  prepareStore,
  V1_STORE_FILE,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { activityRows } from '@tests/helpers/app/activityRows';
import { deleteConnection } from '@tests/helpers/app/profileRoutes';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const FIXTURES = join(REPO_ROOT, 'tests', 'fixtures', 'v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: 'format' | 'seeded' }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);

const dirs: string[] = [];
let app: TestApp | null = null;
afterEach(async () => {
  await app?.cleanup();
  app = null;
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: Windows may hold a file a finalizer has not released.
    }
  }
});

/** A data folder holding the fixture as `monghoul.db`, as a 1.x install leaves it. */
function v1DataDir(fixture: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'v1-exercise-'));
  dirs.push(dir);
  const sqlite = new Database(join(dir, V1_STORE_FILE));
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.close();
  return dir;
}

/** The start's store steps, in the order of the `AppDatabase` constructor. */
function upgrade(dir: string): string {
  const plan = prepareStore(dir, { stages: STAGES, appVersion: '2.0.0-test' });
  const sqlite = new Database(plan.dbPath);
  try {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
    upgradeStore(sqlite, { stages: STAGES, appVersion: '2.0.0-test', dataDir: dir, plan });
    markStoreServed(sqlite);
  } finally {
    sqlite.close();
  }
  return join(dir, V2_STORE_FILE);
}

interface V1Tab {
  id: string;
  type: string;
  title: string;
  closed: boolean;
  favoriteId: string | null;
  /** The query tab's references and code. */
  query?: { connectionId: string; dbName: string; code: string };
  /** The stored result's documents, when the tab has one. */
  resultValue?: unknown;
}

interface V1Rows {
  connections: string[];
  tabs: V1Tab[];
  detachedTabIds: string[];
  /** Every column a favorite saves, as the v2 read model names it. */
  favorites: Record<string, unknown>[];
  /** `connectionId/database/collection`. */
  pins: string[];
  snippets: string[];
  /** The sidebar tree's nodes, as `section:id`. */
  treeNodes: string[];
  logs: string[];
  sidebarWidth: number;
  /** Stage 10's ledger detail, from the 1.x rows. */
  pageSizes: { tabs: number; droppedValues: number };
}

/**
 * A JSON text column as its value; NULL as `null`. 1.x wrote the favorite view columns as JSON of
 * a JSON string, so a string that parses again is parsed again.
 */
const jsonOf = (text: unknown): unknown => {
  let value: unknown = text ?? null;
  while (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      break;
    }
  }
  return value;
};

/** What the 1.x release wrote, read from the fixture before the upgrade. */
function v1Rows(fixture: string): V1Rows {
  const sqlite = new Database(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
    const all = <T>(sql: string) => sqlite.query(sql).all() as T[];
    return {
      connections: all<{ id: string }>('SELECT id FROM connections ORDER BY id').map((r) => r.id),
      tabs: all<{
        id: string;
        type: string;
        title: string;
        closed_at: number | null;
        favorite_id: string | null;
        data: string;
        result: string | null;
      }>(
        `SELECT t.id, t.type, t.title, t.closed_at, t.favorite_id, t.data, r.result
         FROM tabs t LEFT JOIN tab_results r ON r.tab_id = t.id ORDER BY t.id`
      ).map((r) => {
        const data = r.data
          ? (JSON.parse(r.data) as { connectionId?: string; dbName?: string; code?: string })
          : {};
        return {
          id: r.id,
          type: r.type,
          title: r.title,
          closed: r.closed_at !== null,
          favoriteId: r.favorite_id,
          ...(r.type === 'query'
            ? {
                query: {
                  connectionId: data.connectionId ?? '',
                  dbName: data.dbName ?? '',
                  code: data.code ?? ''
                }
              }
            : {}),
          ...(r.result ? { resultValue: (JSON.parse(r.result) as { value?: unknown }).value } : {})
        };
      }),
      detachedTabIds: all<{ tab_id: string }>('SELECT tab_id FROM detached_windows').map(
        (r) => r.tab_id
      ),
      favorites: all<Record<string, unknown>>('SELECT * FROM favorite_queries ORDER BY id').map(
        (r) => ({
          id: r['id'],
          name: r['name'],
          type: r['type'],
          connectionId: r['connection_id'] ?? null,
          dbName: r['db_name'] ?? null,
          code: r['code'],
          description: r['description'] ?? null,
          viewType: r['view_type'] ?? null,
          pinnedColumns: jsonOf(r['pinned_columns']),
          readPreference: r['read_preference'] ?? null,
          chartConfig: jsonOf(r['chart_config']),
          tableConfig: jsonOf(r['table_config']),
          // 1.4.19 has no tree_config column.
          treeConfig: jsonOf(r['tree_config']),
          pageSize: r['page_size'] ?? null
        })
      ),
      pins: all<{ connection_id: string; db_name: string; collection_name: string }>(
        'SELECT connection_id, db_name, collection_name FROM pinned_collections'
      )
        .map((r) => `${r.connection_id}/${r.db_name}/${r.collection_name}`)
        .sort(),
      snippets: all<{ name: string }>('SELECT name FROM snippets ORDER BY name').map((r) => r.name),
      treeNodes: all<{ section: string; id: string }>('SELECT section, id FROM sidebar_tree_nodes')
        .map((r) => `${r.section}:${r.id}`)
        .sort(),
      logs: all<{ id: string }>('SELECT id FROM operation_logs ORDER BY id').map((r) => r.id),
      sidebarWidth: (sqlite.query('SELECT sidebar_width AS w FROM ui_state').get() as { w: number })
        .w,
      pageSizes: sqlite
        .query('SELECT count(*) AS tabs, count(page_size) AS droppedValues FROM tabs')
        .get() as { tabs: number; droppedValues: number }
    };
  } finally {
    sqlite.close();
  }
}

describe('the v1-to-v2 exercise', () => {
  it('names the seeded stores it runs', () => {
    expect(SEEDED.length).toBeGreaterThanOrEqual(4);
  });

  for (const fixture of SEEDED) {
    it(`reads every saved kind of ${fixture} through its v2 consumer, with no database work`, async () => {
      const v1 = v1Rows(fixture);
      const storePath = upgrade(v1DataDir(fixture));
      const connect = spyOn(MongoClient.prototype, 'connect');
      try {
        app = await createTestApp('v1-exercise', { storePath });
        const caller = app.caller;

        // Profiles: every 1.x connection is a v2 profile with the same ID.
        const profiles = await caller.providerProfiles.list();
        expect(profiles.map((p) => p.id).sort()).toEqual(v1.connections);

        // Tabs: each open one reads with its kind, title and code; a closed one is restorable.
        const closedIds = (await caller.tab.listClosedTabs()).map((t) => t.id);
        for (const tab of v1.tabs) {
          if (tab.closed) {
            expect(closedIds).toContain(tab.id);
            continue;
          }
          const read = await caller.tab.get({ id: tab.id });
          expect(read, tab.id).toMatchObject({ id: tab.id, type: tab.type, title: tab.title });
          if (read?.type === 'query' || read?.type === 'markdown') {
            expect(read.favoriteId ?? null, tab.id).toBe(tab.favoriteId);
          }
          if (read?.type === 'query') {
            expect(read, tab.id).toMatchObject(tab.query ?? {});
            expect(read.payloadUnavailable).toBeUndefined();
            if (tab.resultValue !== undefined) {
              expect(read.result?.value, tab.id).toEqual(tab.resultValue as never);
            }
          }
        }

        // The detached window keeps its tab.
        const shell = await caller.workspace.getShell();
        const detached = shell.windows.flatMap((w) => (w.type === 'detached' ? [w.tabId] : []));
        expect(detached.sort()).toEqual([...v1.detachedTabIds].sort());

        // Favorites with their view settings.
        const favorites = await caller.favoriteQueries.getAll();
        expect(
          favorites
            .map((f) => ({
              id: f.id,
              name: f.name,
              type: f.type,
              connectionId: f.connectionId ?? null,
              dbName: f.dbName ?? null,
              code: f.code,
              description: f.description ?? null,
              viewType: f.viewType ?? null,
              pinnedColumns: f.pinnedColumns ?? null,
              readPreference: f.readPreference ?? null,
              chartConfig: f.chartConfig ?? null,
              tableConfig: f.tableConfig ?? null,
              treeConfig: f.treeConfig ?? null,
              pageSize: f.pageSize ?? null
            }))
            .sort((a, b) => a.id.localeCompare(b.id))
        ).toEqual(v1.favorites as never);

        // Pins with their references, snippets, and the sidebar tree's folders and items.
        const pins = await caller.providerCatalog.listPins();
        expect(
          pins
            .map((p) =>
              'collection' in p.locator
                ? `${p.connectionId}/${p.locator.database}/${p.locator.collection}`
                : ''
            )
            .sort()
        ).toEqual(v1.pins);
        expect((await caller.snippets.getAll()).map((s) => s.name).sort()).toEqual(v1.snippets);
        const nodes: string[] = [];
        for (const section of ['favorites', 'pinned', 'connections'] as const) {
          for (const node of await caller.sidebarTree.getBySection({ section })) {
            nodes.push(`${section}:${node.id}`);
          }
        }
        // Every 1.x node is there; the projection may add a placeholder for an item with none.
        for (const node of v1.treeNodes) expect(nodes).toContain(node);
        const logs = await activityRows(caller.operationLogs);
        expect(logs.map((l) => l.logId).sort()).toEqual(v1.logs);
        // Each 1.x history row reads as a legacy activity, as the activity routes read it.
        const stored = app.db.select().from(schema.operationLogs).all();
        expect(stored.map((r) => r.id).sort()).toEqual(v1.logs);
        for (const row of stored) {
          const activity = toActivity(row);
          const kind = LEGACY_KINDS[row.operationType as keyof typeof LEGACY_KINDS];
          expect(kind, row.id).toBeDefined();
          expect(activity, row.id).toMatchObject({
            logId: row.id,
            operationId: row.id,
            providerId: 'mongodb',
            category: kind[0],
            action: kind[1],
            origin: row.origin ?? 'user',
            source: row.origin === 'mcp' ? 'mcp' : 'legacy',
            connectionId: row.connectionId,
            state: row.status,
            finishedAt: row.createdAt.toISOString(),
            durationMs: row.durationMs
          });
          expect(activity.detailUnavailable, row.id).toBeUndefined();
          expect(activity.targetSnapshot, row.id).toMatchObject({
            kind: 'saved',
            profileId: row.connectionId
          });
          if (row.error !== null) expect(activity.error?.message, row.id).toBe(row.error);
        }
        expect((await caller.uiState.get()).sidebarWidth).toBe(v1.sidebarWidth);

        // Stage 10 dropped the vestigial column.
        const columns = (
          app.sqlite.query('PRAGMA table_info(tabs)').all() as { name: string }[]
        ).map((c) => c.name);
        expect(columns).not.toContain('page_size');
        const stage10 = readLedger(app.sqlite)?.find(
          (row) => row.stageId === 'm07-tabs-drop-page-size'
        );
        expect(JSON.parse(stage10?.details ?? '{}')).toEqual(v1.pageSizes);

        expect(connect).not.toHaveBeenCalled();
      } finally {
        connect.mockRestore();
      }
    });
  }

  /**
   * Deleting a profile on an upgraded store keeps its query source: the saved query stays with the
   * deleted connection's name, the open query tab keeps its code, and the history keeps the run.
   */
  it('deletes an upgraded profile and keeps its saved query, its tab code and its history', async () => {
    const fixture = 'seeded/v1.14.1-legacy.sql';
    const v1 = v1Rows(fixture);
    app = await createTestApp('v1-exercise-delete', { storePath: upgrade(v1DataDir(fixture)) });
    const caller = app.caller;
    const profile = (await caller.providerProfiles.list()).find(
      (p) => p.id === 'fixture-conn-scram'
    );
    expect(profile).toBeDefined();

    await deleteConnection(caller, { id: 'fixture-conn-scram' });

    const favorite = (await caller.favoriteQueries.getAll()).find(
      (f) => f.id === 'fixture-fav-orders'
    );
    expect(favorite).toMatchObject({
      code: v1.favorites.find((f) => f['id'] === 'fixture-fav-orders')?.['code']
    });
    expect(favorite?.connectionId).toBeUndefined();
    expect(favorite?.formerConnectionName).toBe(profile?.name);
    const tab = await caller.tab.get({ id: 'fixture-tab-paid' });
    const v1Code = v1.tabs.find((t) => t.id === 'fixture-tab-paid')?.query?.code;
    expect(v1Code).toBeString();
    expect(tab?.type === 'query' ? tab.code : undefined).toBe(v1Code);
    expect((await activityRows(caller.operationLogs)).map((l) => l.logId).sort()).toEqual(v1.logs);
  });
});
