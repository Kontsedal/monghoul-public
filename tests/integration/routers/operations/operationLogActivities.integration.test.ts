import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { OperationActivity } from '@shared/activity';
import type { ActivityBegin } from '@sidecar/operations/operationLogsService';
import * as schema from '@sidecar/platform/storage/schema';
import { logThroughOwner } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';
import { nanoid } from 'nanoid';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_activity_routes_test';

/** The filter as the activity routes take it. */
type Filter = NonNullable<
  Parameters<TestApp['caller']['operationLogs']['countActivities']>[0]['filter']
>;

/** Legacy rows newer than the old ones. */
const RECENT_ROWS = 250;

/** A fixed past second. The seeded rows sort by offsets from it. */
const BASE_S = Math.floor(Date.parse('2026-08-01T00:00:00Z') / 1000);

/**
 * The canonical activity routes of the operation logs, through `app.caller.operationLogs.*`. The
 * rows come from the log owner, from direct inserts for legacy rows (`activity_version` NULL), and
 * from real writers against the MongoDB fixture.
 */

/** The tRPC code a rejected call answers. */
async function codeOf(call: Promise<unknown>): Promise<string | undefined> {
  return (await rejection<{ code?: string }>(call)).code;
}

interface OwnerRow {
  logId: string;
  operationId: string;
}

interface BeginFields {
  parentOperationId?: string;
  category?: ActivityBegin['category'];
  action?: string;
  origin?: ActivityBegin['origin'];
  source?: ActivityBegin['source'];
  connectionId?: string;
  label?: string;
  database?: string;
  collection?: string;
  request?: ActivityBegin['request'];
}

/** Begins one row through the log owner. The row stays `running` until `end`. */
function begin(app: TestApp, fields: BeginFields = {}): OwnerRow {
  const operationId = nanoid();
  const connectionId = fields.connectionId ?? null;
  const { logId } = app.operationLogsModel.owner.begin({
    operationId,
    ...(fields.parentOperationId ? { parentOperationId: fields.parentOperationId } : {}),
    providerId: 'mongodb',
    category: fields.category ?? 'query',
    action: fields.action ?? 'execute',
    origin: fields.origin ?? 'user',
    source: fields.source ?? 'editor',
    connectionId,
    target:
      connectionId === null
        ? { kind: 'app', version: 1 }
        : {
            kind: 'saved',
            version: 1,
            profileId: connectionId,
            label: fields.label ?? connectionId,
            native: {
              providerId: 'mongodb',
              ...(fields.database ? { database: fields.database } : {}),
              ...(fields.collection ? { collection: fields.collection } : {})
            }
          },
    ...(fields.request ? { request: fields.request } : {}),
    state: 'running'
  });
  return { logId, operationId };
}

/** Ends a row through the log owner. The owner runs retention here. */
async function end(
  app: TestApp,
  row: OwnerRow,
  state: 'success' | 'error' = 'success',
  error?: { code: string; message: string }
): Promise<void> {
  const ended = await app.operationLogsModel.owner.finish(row.operationId, {
    state,
    durationMs: 10,
    ...(error ? { error } : {})
  });
  expect(ended).toBe(true);
}

/** Records one finished `executing` step for a row. */
function step(app: TestApp, row: OwnerRow): void {
  const at = Date.now();
  expect(
    app.operationLogsModel.owner.phase(row.operationId, {
      phase: 'executing',
      startedAt: at,
      finishedAt: at,
      outcome: 'success'
    })
  ).toBe('recorded');
}

/** Moves a row's `created_at` to a whole second. */
function setCreated(app: TestApp, row: OwnerRow, seconds: number): void {
  app.sqlite.query('UPDATE operation_logs SET created_at = ? WHERE id = ?').run(seconds, row.logId);
}

interface LegacyRow {
  id: string;
  createdS: number;
  connectionId?: string;
  connectionName?: string;
  dbName?: string;
  collectionName?: string;
}

/** Inserts terminal legacy rows (v1 shape: no activity columns, no origin) in one statement. */
function seedLegacy(app: TestApp, rows: LegacyRow[]): void {
  app.db
    .insert(schema.operationLogs)
    .values(
      rows.map((row) => ({
        id: row.id,
        operationType: 'query' as const,
        durationMs: 1,
        status: 'success' as const,
        connectionId: row.connectionId ?? null,
        connectionName: row.connectionName ?? null,
        dbName: row.dbName ?? null,
        collectionName: row.collectionName ?? null,
        queryCode: 'db.items.find()',
        createdAt: new Date(row.createdS * 1000)
      }))
    )
    .run();
}

/** Reads every page of the list at one boundary and answers the rows in order. */
async function allPages(
  app: TestApp,
  filter: Filter = {},
  pageSize = 200
): Promise<OperationActivity[]> {
  const first = await app.caller.operationLogs.listActivities({ filter, pageSize });
  const rows = [...first.rows];
  let cursor = first.nextCursor;
  let pages = 1;
  while (cursor !== null) {
    const next = await app.caller.operationLogs.listActivities({
      filter,
      pageSize,
      cursor,
      ...(first.boundary === null ? {} : { boundary: first.boundary })
    });
    rows.push(...next.rows);
    cursor = next.nextCursor;
    pages += 1;
    if (pages > 100) throw new Error('The list did not end');
  }
  return rows;
}

const idsOf = (rows: OperationActivity[]) => rows.map((row) => row.logId);

/** Polls `read` until it answers a value, or fails after `timeoutMs`. */
async function eventually<T>(read: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`No value in ${timeoutMs}ms`);
}

describe('operation log activity routes', () => {
  // Every route reads old and recent rows

  describe('every route reads the old rows', () => {
    let app: TestApp;
    let liveConn: string;
    let oldConn: string;
    let hiddenOwner: OwnerRow;
    let active: OwnerRow;
    const hiddenLegacy: string[] = [];
    const visibleLegacy: string[] = [];
    /** Old legacy rows: ten, in the old collection only. */
    const OLD_ROWS = 10;
    const RETIRED = { connection: 'old-conn', database: 'old_db', collection: 'retired_coll' };

    beforeEach(async () => {
      app = await createTestApp('activity-routes-old-rows');
      liveConn = seedConnection(app, { name: 'live-conn', uri: URI });
      oldConn = seedConnection(app, { name: RETIRED.connection, uri: URI });

      // The oldest terminal row: an owner row with one step.
      hiddenOwner = begin(app, {
        connectionId: oldConn,
        label: RETIRED.connection,
        database: RETIRED.database,
        collection: RETIRED.collection
      });
      step(app, hiddenOwner);
      setCreated(app, hiddenOwner, BASE_S - 100);
      await end(app, hiddenOwner);

      // The active row is older than every terminal row. It stays visible all the same.
      active = begin(app, {
        connectionId: liveConn,
        label: 'live-conn',
        database: 'live_db',
        collection: 'active_coll'
      });
      setCreated(app, active, BASE_S - 200);

      hiddenLegacy.length = 0;
      visibleLegacy.length = 0;
      const rows: LegacyRow[] = [];
      for (let i = 0; i < RECENT_ROWS + OLD_ROWS; i += 1) {
        const old = i < OLD_ROWS;
        const id = `legacy-${String(i).padStart(4, '0')}`;
        (old ? hiddenLegacy : visibleLegacy).push(id);
        rows.push({
          id,
          createdS: BASE_S + i,
          connectionId: old ? oldConn : liveConn,
          connectionName: old ? RETIRED.connection : 'live-conn',
          dbName: old ? RETIRED.database : 'live_db',
          collectionName: old ? RETIRED.collection : 'live_coll'
        });
      }
      seedLegacy(app, rows);
    });

    afterEach(() => app.cleanup());

    it('every route reads the old rows', async () => {
      const total = RECENT_ROWS + OLD_ROWS + 2;
      const ids = idsOf(await allPages(app));
      expect(ids).toHaveLength(total);
      expect(ids).toContain(hiddenOwner.logId);
      for (const id of hiddenLegacy) expect(ids).toContain(id);
      expect(await app.caller.operationLogs.countActivities({ filter: {} })).toBe(total);

      const retired = { target: { collection: RETIRED.collection } };
      expect(await app.caller.operationLogs.countActivities({ filter: retired })).toBe(
        OLD_ROWS + 1
      );
      expect(
        (await app.caller.operationLogs.listActivities({ filter: { connectionId: oldConn } })).rows
      ).toHaveLength(OLD_ROWS + 1);

      const facets = await app.caller.operationLogs.activityFacets({ filter: {} });
      expect(facets.collections).toContain(RETIRED.collection);
      expect(facets.databases).toContain(RETIRED.database);
      expect(facets.connections.map((c) => c.id)).toContain(oldConn);

      expect(await app.caller.operationLogs.describeClearActivities({ filter: retired })).toEqual({
        records: OLD_ROWS + 1,
        steps: 1
      });
      const detail = await app.caller.operationLogs.getActivity({ logId: hiddenOwner.logId });
      expect(detail.activity.targetSnapshot).toMatchObject({ profileId: oldConn });
      const steps = await app.caller.operationLogs.listActivitySteps({
        operationId: hiddenOwner.operationId
      });
      expect(steps.map((s) => s.phase)).toEqual(['executing']);
    });
  });

  // The filter fields over legacy and owner rows

  describe('the filter fields', () => {
    let app: TestApp;
    let conn: string;
    let userRow: OwnerRow;
    let mcpRow: OwnerRow;
    const LEGACY_ID = 'legacy-no-origin';

    beforeEach(async () => {
      app = await createTestApp('activity-routes-filters');
      conn = seedConnection(app, { name: 'filter-conn', uri: URI });
      // A v1 row has no origin: it is the user's.
      seedLegacy(app, [
        {
          id: LEGACY_ID,
          createdS: BASE_S,
          connectionId: conn,
          connectionName: 'filter-conn',
          dbName: 'legacy_db',
          collectionName: 'legacy_coll'
        }
      ]);
      userRow = begin(app, {
        category: 'administration',
        action: 'create',
        source: 'sidebar',
        connectionId: conn,
        database: 'admin_db',
        collection: 'made_coll'
      });
      setCreated(app, userRow, BASE_S + 10);
      await end(app, userRow);
      mcpRow = begin(app, {
        origin: 'mcp',
        source: 'mcp',
        connectionId: conn,
        database: 'mcp_db',
        collection: 'mcp_coll'
      });
      setCreated(app, mcpRow, BASE_S + 20);
      await end(app, mcpRow, 'error', { code: 'E_TEST', message: 'needle in the error' });
    });

    afterEach(() => app.cleanup());

    /** The log IDs the list answers for a filter, sorted; the count must agree. */
    async function matched(filter: Filter): Promise<string[]> {
      const ids = idsOf(await allPages(app, filter)).sort();
      expect(await app.caller.operationLogs.countActivities({ filter })).toBe(ids.length);
      return ids;
    }

    it('the user origin matches a legacy row with no origin', async () => {
      expect(await matched({ origins: ['user'] })).toEqual([LEGACY_ID, userRow.logId].sort());
      expect(await matched({ origins: ['mcp'] })).toEqual([mcpRow.logId]);
      expect(await matched({ origins: ['system'] })).toEqual([]);
    });

    it('a legacy row matches a category, an action and a provider through its legacy columns', async () => {
      expect(await matched({ categories: ['query'] })).toEqual([LEGACY_ID, mcpRow.logId].sort());
      expect(await matched({ categories: ['administration'], actions: ['create'] })).toEqual([
        userRow.logId
      ]);
      expect(await matched({ providers: ['mongodb'] })).toHaveLength(3);
      expect(await matched({ providers: ['postgresql'] })).toEqual([]);
    });

    it('the target, state, date and text filters match on the list and the count', async () => {
      expect(await matched({ target: { database: 'legacy_db' } })).toEqual([LEGACY_ID]);
      expect(await matched({ target: { collection: 'made_coll' } })).toEqual([userRow.logId]);
      expect(await matched({ states: ['error'] })).toEqual([mcpRow.logId]);
      expect(await matched({ from: (BASE_S + 5) * 1000, to: (BASE_S + 15) * 1000 })).toEqual([
        userRow.logId
      ]);
      expect(await matched({ text: 'needle' })).toEqual([mcpRow.logId]);
      expect(await matched({ connectionId: conn })).toHaveLength(3);
    });

    it('each facet ignores its own field and keeps the others', async () => {
      const facets = await app.caller.operationLogs.activityFacets({
        filter: { origins: ['mcp'], target: { collection: 'made_coll' } }
      });
      // The collection facet leaves out the target filter, so it offers the mcp row's collection.
      expect(facets.collections).toEqual(['mcp_coll']);
      // The category facet keeps the target filter, which no mcp row matches.
      expect(facets.categories).toEqual([]);
    });

    it('the filter schema refuses an unknown field and an unknown category', async () => {
      expect(
        await codeOf(
          app.caller.operationLogs.countActivities({ filter: { collection: 'x' } as never })
        )
      ).toBe('BAD_REQUEST');
      expect(
        await codeOf(
          app.caller.operationLogs.countActivities({ filter: { categories: ['nope'] } as never })
        )
      ).toBe('BAD_REQUEST');
    });
  });

  // Rows from real writers

  describe('rows from real writers', () => {
    let app: TestApp;
    let client: MongoClient;
    let connectionId: string;

    beforeAll(async () => {
      client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      await client
        .db(DB)
        .dropDatabase()
        .catch(() => {});
      await client
        .db(DB)
        .collection('items')
        .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }] as never[]);
      app = await createTestApp('activity-routes-writers');
      connectionId = seedConnection(app, { name: 'writer-conn', uri: URI });
    });

    afterAll(async () => {
      await app?.cleanup();
      await client
        .db(DB)
        .dropDatabase()
        .catch(() => {});
      await client.close();
    });

    /** The one terminal row the filter finds, once its writer has ended it. */
    async function terminalRow(filter: Filter): Promise<OperationActivity> {
      return eventually(async () => {
        const { rows } = await app.caller.operationLogs.listActivities({ filter });
        const row = rows[0];
        return rows.length === 1 && row && row.state !== 'running' ? row : undefined;
      });
    }

    it('a query run through the tab route reads by category, action, connection and target', async () => {
      const code = "db.collection('items').find({ n: { $gt: 1 } }) /* activity-route-marker */";
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: DB,
        code,
        title: 'activity routes',
        panelId: app.defaultPanelId
      });
      await app.caller.tab.execute({ id: tab.id, operationId: `op-${nanoid()}` });

      const row = await terminalRow({
        categories: ['query'],
        actions: ['execute'],
        connectionId,
        target: { database: DB, collection: 'items' }
      });
      expect(row).toMatchObject({
        providerId: 'mongodb',
        category: 'query',
        action: 'execute',
        origin: 'user',
        source: 'editor',
        connectionId,
        state: 'success'
      });

      const detail = await app.caller.operationLogs.getActivity({ logId: row.logId });
      expect(detail.activity.capture.request).toBe('stored');
      expect(detail.request).toMatchObject({ providerId: 'mongodb', database: DB });
      expect(detail.request?.text).toContain('activity-route-marker');
      // The response is in the detail exactly when the capture flag says it is stored.
      expect(detail.response !== undefined).toBe(detail.activity.capture.response === 'stored');
      expect(detail.parent).toBeUndefined();
      expect(
        await app.caller.operationLogs.countActivities({
          filter: { text: 'activity-route-marker' }
        })
      ).toBe(1);
    });

    it('a create and a drop through the sidebar routes read by category, action, connection and target', async () => {
      await app.caller.connectionTree.createDatabase({
        connectionId,
        dbName: DB,
        collectionName: 'seed'
      });
      await app.caller.connectionTree.createCollection({
        connectionId,
        dbName: DB,
        collectionName: 'made_here'
      });
      await app.caller.connectionTree.deleteCollection({
        connectionId,
        dbName: DB,
        collectionName: 'made_here'
      });

      const target = { database: DB, collection: 'made_here' };
      const created = await terminalRow({
        categories: ['administration'],
        actions: ['create'],
        connectionId,
        target
      });
      const dropped = await terminalRow({
        categories: ['administration'],
        actions: ['drop'],
        connectionId,
        target
      });
      expect(created.logId).not.toBe(dropped.logId);
      for (const row of [created, dropped]) {
        expect(row).toMatchObject({
          providerId: 'mongodb',
          category: 'administration',
          origin: 'user',
          source: 'sidebar',
          connectionId,
          state: 'success'
        });
        const detail = await app.caller.operationLogs.getActivity({ logId: row.logId });
        expect(detail.activity.targetSnapshot).toMatchObject({
          kind: 'saved',
          profileId: connectionId,
          label: 'writer-conn',
          native: { providerId: 'mongodb', ...target }
        });
        expect(detail.request).toBeUndefined();
      }

      const facets = await app.caller.operationLogs.activityFacets({
        filter: { categories: ['administration'] }
      });
      expect(facets.collections).toContain('made_here');
      expect(facets.connections).toContainEqual({ id: connectionId, label: 'writer-conn' });
    });
  });

  // Keyset pages and the boundary

  describe('keyset pages and the boundary', () => {
    let app: TestApp;
    /** All the rows share this second. */
    const SECOND = BASE_S + 5000;
    let expected: string[];

    beforeEach(async () => {
      app = await createTestApp('activity-routes-pages');
      const ids: string[] = [];
      for (let i = 0; i < 7; i += 1) {
        const row = begin(app);
        await end(app, row);
        setCreated(app, row, SECOND);
        ids.push(row.logId);
      }
      // Two legacy rows in the same second. Each ID sorts just after one owner ID, so the legacy
      // rows sit between the new ones. The newest row is a new one: a legacy row is never newer.
      const legacy = [`${ids[1]}-legacy`, `${ids[4]}-legacy`];
      seedLegacy(
        app,
        legacy.map((id) => ({ id, createdS: SECOND }))
      );
      ids.push(...legacy);
      // The list order: `created_at`, then the log ID, both descending.
      expected = [...ids].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    });

    afterEach(() => app.cleanup());

    /** A new row in the same second, made after the first page. */
    async function lateRow(): Promise<OwnerRow> {
      const row = begin(app);
      await end(app, row);
      setCreated(app, row, SECOND);
      return row;
    }

    it('pages of size 2 over rows in one second have no duplicate and no gap', async () => {
      expect(idsOf(await allPages(app, {}, 2))).toEqual(expected);
    });

    it('the new IDs of one second read in the order they began', async () => {
      const page = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 200 });
      const owned = idsOf(page.rows).filter((id) => !id.endsWith('-legacy'));
      expect(owned).toHaveLength(7);
      expect(owned).toEqual([...owned].sort().reverse());
    });

    it('a row added after the first page is not in later pages and not in the count at that boundary', async () => {
      const first = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 2 });
      const boundary = first.boundary as string;
      expect(boundary).toBeString();
      const late = await lateRow();
      // An active row is in the scope at any boundary. The boundary itself leaves it out.
      const lateActive = begin(app);
      setCreated(app, lateActive, SECOND);

      const rows = [...first.rows];
      let cursor = first.nextCursor;
      while (cursor !== null) {
        const next = await app.caller.operationLogs.listActivities({
          filter: {},
          pageSize: 2,
          cursor,
          boundary
        });
        rows.push(...next.rows);
        cursor = next.nextCursor;
      }
      expect(idsOf(rows)).toEqual(expected);
      expect(idsOf(rows)).not.toContain(late.logId);
      expect(idsOf(rows)).not.toContain(lateActive.logId);
      expect(await app.caller.operationLogs.countActivities({ filter: {}, boundary })).toBe(
        expected.length
      );
      // The first page read again at that boundary is the same page.
      const again = await app.caller.operationLogs.listActivities({
        filter: {},
        pageSize: 2,
        boundary
      });
      expect(idsOf(again.rows)).toEqual(idsOf(first.rows));

      // A new first page and a count with no boundary read now.
      const fresh = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 2 });
      expect(idsOf(fresh.rows)).toEqual([lateActive.logId, late.logId]);
      expect(fresh.boundary).not.toBe(boundary);
      expect(await app.caller.operationLogs.countActivities({ filter: {} })).toBe(
        expected.length + 2
      );
    });

    it('a cursor sent with another filter answers BAD_REQUEST', async () => {
      const first = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 2 });
      expect(first.nextCursor).not.toBeNull();
      expect(
        await codeOf(
          app.caller.operationLogs.listActivities({
            filter: { states: ['success'] },
            pageSize: 2,
            cursor: first.nextCursor as string,
            boundary: first.boundary as string
          })
        )
      ).toBe('BAD_REQUEST');
    });

    it('a cursor sent with the boundary of another list answers BAD_REQUEST', async () => {
      const first = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 2 });
      await lateRow();
      const other = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 2 });
      expect(other.boundary).not.toBe(first.boundary);

      expect(
        await codeOf(
          app.caller.operationLogs.listActivities({
            filter: {},
            pageSize: 2,
            cursor: first.nextCursor as string,
            boundary: other.boundary as string
          })
        )
      ).toBe('BAD_REQUEST');
    });

    it('a cursor or a boundary that does not decode answers BAD_REQUEST', async () => {
      expect(
        await codeOf(
          app.caller.operationLogs.listActivities({ filter: {}, cursor: 'not-a-cursor' })
        )
      ).toBe('BAD_REQUEST');
      expect(
        await codeOf(
          app.caller.operationLogs.countActivities({ filter: {}, boundary: 'not-a-boundary' })
        )
      ).toBe('BAD_REQUEST');
    });

    it('a well-formed boundary the server did not give answers BAD_REQUEST on each route', async () => {
      // A row key in the token's own encoding, so the refusal is the snapshot lookup and not
      // the decode: a client cannot name a scope of its own choice.
      const crafted = Buffer.from(JSON.stringify({ c: BASE_S - 50, i: 'z' })).toString('base64url');
      const routes = app.caller.operationLogs;
      expect(await codeOf(routes.listActivities({ filter: {}, boundary: crafted }))).toBe(
        'BAD_REQUEST'
      );
      expect(await codeOf(routes.countActivities({ filter: {}, boundary: crafted }))).toBe(
        'BAD_REQUEST'
      );
      expect(await codeOf(routes.activityFacets({ filter: {}, boundary: crafted }))).toBe(
        'BAD_REQUEST'
      );
      expect(await codeOf(routes.activityCounts({ filter: {}, boundary: crafted }))).toBe(
        'BAD_REQUEST'
      );
    });

    it('a pageSize of 0 or 201 is refused', async () => {
      for (const pageSize of [0, 201]) {
        expect(
          await codeOf(app.caller.operationLogs.listActivities({ filter: {}, pageSize }))
        ).toBe('BAD_REQUEST');
      }
      const most = await app.caller.operationLogs.listActivities({ filter: {}, pageSize: 200 });
      expect(most.rows).toHaveLength(expected.length);
    });
  });

  // Clear and retention by terminal groups

  describe('clear and retention by terminal groups', () => {
    let app: TestApp;
    let conn: string;

    beforeEach(async () => {
      app = await createTestApp('activity-routes-groups');
      conn = seedConnection(app, { name: 'group-conn', uri: URI });
    });

    afterEach(() => app.cleanup());

    const where = (collection: string): BeginFields => ({
      connectionId: conn,
      database: 'group_db',
      collection
    });

    /** The number of rows in a table that match a column. */
    function rowsIn(table: string, column: string, value: string): number {
      return (
        app.sqlite.query(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).get(value) as {
          n: number;
        }
      ).n;
    }

    it('a filtered clear removes the matching terminal groups whole and keeps the rest', async () => {
      // A terminal group: a parent with two steps and a child with one step.
      const parent = begin(app, {
        ...where('clear_me'),
        category: 'transfer',
        action: 'copy',
        source: 'sidebar'
      });
      step(app, parent);
      step(app, parent);
      const child = begin(app, {
        ...where('child_coll'),
        parentOperationId: parent.operationId,
        source: 'background'
      });
      step(app, child);
      await end(app, child);
      await end(app, parent);

      // An active group that the filter matches: its root runs, its child has ended.
      const activeRoot = begin(app, {
        ...where('clear_me'),
        category: 'transfer',
        action: 'copy',
        source: 'sidebar'
      });
      const activeChild = begin(app, {
        ...where('child_coll'),
        parentOperationId: activeRoot.operationId,
        source: 'background'
      });
      await end(app, activeChild);

      // A row the filter does not match.
      const other = begin(app, where('keep_me'));
      step(app, other);
      await end(app, other);

      // An MCP activity row that names the parent's log row.
      app.sqlite
        .query(
          `INSERT INTO mcp_activity (id, type, outcome, operation_log_id, created_at)
           VALUES (?, 'tool_call', 'success', ?, ?)`
        )
        .run('mcp-row', parent.logId, Date.now());

      const filter: Filter = { target: { collection: 'clear_me' } };
      const described = await app.caller.operationLogs.describeClearActivities({ filter });
      expect(described).toEqual({ records: 2, steps: 3 });
      expect(await app.caller.operationLogs.clearActivities({ filter })).toEqual(described);

      for (const gone of [parent, child]) {
        expect(await codeOf(app.caller.operationLogs.getActivity({ logId: gone.logId }))).toBe(
          'NOT_FOUND'
        );
        expect(rowsIn('operation_logs', 'id', gone.logId)).toBe(0);
        expect(rowsIn('operation_log_steps', 'operation_id', gone.operationId)).toBe(0);
      }
      for (const kept of [activeRoot, activeChild, other]) {
        expect(
          (await app.caller.operationLogs.getActivity({ logId: kept.logId })).activity.logId
        ).toBe(kept.logId);
      }
      expect(
        await app.caller.operationLogs.listActivitySteps({ operationId: other.operationId })
      ).toHaveLength(1);
      expect(rowsIn('mcp_activity', 'operation_log_id', parent.logId)).toBe(1);

      // Nothing the filter matches has ended now, so a second clear removes nothing.
      expect(await app.caller.operationLogs.describeClearActivities({ filter })).toEqual({
        records: 0,
        steps: 0
      });
      expect(
        idsOf(await allPages(app, { mode: 'all' }))
          .slice()
          .sort()
      ).toEqual([activeRoot.logId, activeChild.logId, other.logId].sort());
    });

    it('the child list reads the children of one operation', async () => {
      const parent = begin(app, where('p'));
      const first = begin(app, { ...where('c1'), parentOperationId: parent.operationId });
      const second = begin(app, { ...where('c2'), parentOperationId: parent.operationId });
      await end(app, first);
      await end(app, second);
      await end(app, parent);

      expect(idsOf(await allPages(app))).toEqual([parent.logId]);
      expect(
        idsOf(await allPages(app, { parentOperationId: parent.operationId }))
          .slice()
          .sort()
      ).toEqual([first.logId, second.logId].sort());
      const detail = await app.caller.operationLogs.getActivity({ logId: first.logId });
      expect(detail.parent).toEqual({ logId: parent.logId });
    });

    it('retention through the log owner keeps an active group and the newest terminal groups', async () => {
      const activeRoot = begin(app, where('active'));
      setCreated(app, activeRoot, BASE_S);
      const activeChild = begin(app, {
        ...where('active_child'),
        parentOperationId: activeRoot.operationId
      });
      await end(app, activeChild);
      await app.caller.operationLogs.setRetentionLimit(2);

      const ended: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const row = await logThroughOwner(app.operationLogsModel.owner, app.sqlite, {
          connectionId: conn,
          createdAt: new Date((BASE_S + 10 + i) * 1000)
        });
        ended.push(row.id);
      }

      const roots = idsOf(await allPages(app));
      expect(roots).toContain(activeRoot.logId);
      expect(roots).toHaveLength(3);
      expect(roots).toContain(ended[3] as string);
      expect(roots).toContain(ended[2] as string);
      expect(
        (await app.caller.operationLogs.getActivity({ logId: activeChild.logId })).parent
      ).toEqual({ logId: activeRoot.logId });
    });
  });

  // No secret and no folder in a read record

  describe('no secret and no folder in a read record', () => {
    let app: TestApp;

    beforeEach(async () => {
      app = await createTestApp('activity-routes-redaction');
    });

    afterEach(() => app.cleanup());

    it('getActivity shows neither the URI password nor the local folders', async () => {
      const conn = seedConnection(app, { name: 'secret-conn', uri: URI });
      const row = begin(app, {
        connectionId: conn,
        database: 'secret_db',
        request: {
          version: 1,
          providerId: 'mongodb',
          kind: 'javascript',
          database: 'secret_db',
          text: "connect('mongodb://alice:Hunter2Password@db.example.com:27017/admin')"
        }
      });
      await end(app, row, 'error', {
        code: 'E_OPEN',
        message:
          "ENOENT: open 'C:\\Users\\alice\\SecretFolder\\orders.json' and /home/alice/PrivateDir/dump.json via mongodb://bob:S3cretWord@db.example.com"
      });

      const detail = await app.caller.operationLogs.getActivity({ logId: row.logId });
      const text = JSON.stringify(detail);
      for (const secret of [
        'Hunter2Password',
        'S3cretWord',
        'SecretFolder',
        'PrivateDir',
        'Users\\\\alice',
        '/home/alice'
      ]) {
        expect(text).not.toContain(secret);
      }
      expect(detail.request?.text).toContain('db.example.com');
      expect(detail.activity.error?.message).toContain('orders.json');
      expect(detail.activity.error?.message).toContain('dump.json');

      // The text filter does not find a secret that the row does not keep.
      expect(
        await app.caller.operationLogs.countActivities({ filter: { text: 'Hunter2Password' } })
      ).toBe(0);
      expect(
        await app.caller.operationLogs.countActivities({ filter: { text: 'SecretFolder' } })
      ).toBe(0);
    });
  });
});
