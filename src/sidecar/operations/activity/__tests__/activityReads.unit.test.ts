import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ActivityFilter } from '@shared/activity';
import { activityFilterSchema } from '@sidecar/operations/activity/activityFilter';
import { ActivityCursorError } from '@sidecar/operations/activity/activityReads';
import { newLogId } from '@sidecar/operations/activity/logId';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { type ActivityBegin, OperationLogsService } from '@sidecar/operations/operationLogsService';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The activity read API, retention and clear: one filter and one visible scope for every read,
 * keyset pages at a snapshot boundary, and deletes by terminal group.
 */

const { db, sqlite, path } = createTestDatabase('activity-reads');
const repository = new OperationLogsRepository(db);
const model = new OperationLogsModel(repository, new UIStateModel(new UIStateRepository(db)));
const reads = repository.reads;
let clock = new Date('2026-10-17T10:00:00Z');
const owner = new OperationLogsService(repository.activity, repository, () => clock);

const at = (iso: string) => {
  clock = new Date(iso);
};

function begin(operationId: string, over: Partial<ActivityBegin> = {}): string {
  return owner.begin({
    operationId,
    providerId: 'mongodb',
    category: 'query',
    action: 'execute',
    origin: 'user',
    source: 'editor',
    connectionId: 'c1',
    target: {
      kind: 'saved',
      version: 1,
      profileId: 'c1',
      label: 'Local',
      native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
    },
    ...over
  }).logId;
}

async function done(operationId: string, state: 'success' | 'error' = 'success', message?: string) {
  await owner.finish(operationId, {
    state,
    durationMs: 1,
    ...(message ? { error: { code: 'OPERATION_FAILED', message } } : {})
  });
}

/** A row as 1.x wrote it: no activity columns. */
function legacy(
  id: string,
  over: { type?: string; db?: string; coll?: string; origin?: string | null; created?: number } = {}
) {
  sqlite
    .query(
      `INSERT INTO operation_logs (id, operation_type, connection_id, connection_name, db_name,
        collection_name, query_code, duration_ms, status, origin, created_at)
       VALUES (?, ?, 'c1', 'Local', ?, ?, 'db.legacy.find()', 3, 'success', ?, ?)`
    )
    .run(
      id,
      over.type ?? 'export',
      over.db ?? 'archive',
      over.coll ?? 'old',
      over.origin === undefined ? null : over.origin,
      over.created ?? Date.parse('2026-01-01T00:00:00Z') / 1000
    );
}

const ids = (filter: ActivityFilter, window?: number) =>
  reads.list({ filter, window, pageSize: 200 }).rows.map((row) => row.logId);
const opIds = (filter: ActivityFilter, window?: number) =>
  reads.list({ filter, window, pageSize: 200 }).rows.map((row) => row.operationId);

beforeEach(() => {
  sqlite.exec('DELETE FROM operation_logs; DELETE FROM connections; DELETE FROM mcp_activity');
  sqlite.exec(
    "INSERT INTO connections (id, name, uri, created_at, updated_at) VALUES ('c1', 'Local', 'mongodb://h', 1, 1), ('c2', 'Prod', 'mongodb://p', 1, 1)"
  );
  at('2026-10-17T10:00:00Z');
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('the filter', () => {
  it('matches a legacy row through its operation type, its names and a NULL origin', async () => {
    legacy('L1');
    begin('q1');
    await done('q1');
    expect(ids({ categories: ['transfer'] })).toEqual(['L1']);
    expect(ids({ actions: ['export'] })).toEqual(['L1']);
    expect(ids({ categories: ['transfer'], actions: ['import'] })).toEqual([]);
    expect(ids({ providers: ['mongodb'] })).toHaveLength(2);
    expect(ids({ origins: ['user'] })).toHaveLength(2);
    expect(ids({ origins: ['mcp'] })).toEqual([]);
    expect(ids({ target: { database: 'archive', collection: 'old' } })).toEqual(['L1']);
    expect(opIds({ target: { database: 'shop' } })).toEqual(['q1']);
    expect(opIds({ categories: ['query'], actions: ['execute'] })).toEqual(['q1']);
  });

  it('matches each field of a new row', async () => {
    begin('q1');
    await done('q1');
    begin('m1', {
      category: 'administration',
      action: 'drop',
      origin: 'mcp',
      source: 'mcp',
      connectionId: 'c2',
      target: { kind: 'saved', version: 1, profileId: 'c2', label: 'Prod' }
    });
    await done('m1');
    at('2026-10-17T11:00:00Z');
    begin('r1');
    expect(opIds({ states: ['running'] })).toEqual(['r1']);
    expect(opIds({ states: ['success'] }).sort()).toEqual(['m1', 'q1']);
    expect(opIds({ origins: ['mcp'] })).toEqual(['m1']);
    expect(opIds({ connectionId: 'c2' })).toEqual(['m1']);
    expect(opIds({ from: Date.parse('2026-10-17T10:30:00Z') })).toEqual(['r1']);
    expect(opIds({ to: Date.parse('2026-10-17T10:00:00Z') }).sort()).toEqual(['m1', 'q1']);
    expect(opIds({ providers: ['postgresql'] })).toEqual([]);
  });

  it('keeps the connection of a deleted profile through its snapshot', async () => {
    begin('q1', {
      connectionId: 'c2',
      target: { kind: 'saved', version: 1, profileId: 'c2', label: 'Prod' }
    });
    await done('q1');
    sqlite.exec("DELETE FROM connections WHERE id = 'c2'");
    expect(opIds({ connectionId: 'c2' })).toEqual(['q1']);
  });

  it('searches the label, the names, the request and the stored message, with % and _ as text', async () => {
    begin('q1', {
      request: {
        version: 1,
        providerId: 'mongodb',
        kind: 'javascript',
        database: 'shop',
        text: 'db.orders.find({ tag: "100%_off" })'
      }
    });
    await done('q1', 'error', 'E11000 duplicate key');
    begin('q2', { target: { kind: 'saved', version: 1, profileId: 'c1', label: 'Staging' } });
    await done('q2');
    expect(opIds({ text: '100%_off' })).toEqual(['q1']);
    expect(opIds({ text: '%' })).toEqual(['q1']);
    expect(opIds({ text: 'E11000' })).toEqual(['q1']);
    expect(opIds({ text: 'stag' })).toEqual(['q2']);
    // q2 names no collection: its target has no native names.
    expect(opIds({ text: 'orders' })).toEqual(['q1']);
  });

  it('lists roots by default, a child under its parent, and an orphan as a root', async () => {
    begin('p1');
    begin('c1', { parentOperationId: 'p1' });
    begin('o1', { parentOperationId: 'gone' });
    expect(opIds({}).sort()).toEqual(['o1', 'p1']);
    expect(opIds({ mode: 'all' }).sort()).toEqual(['c1', 'o1', 'p1']);
    expect(opIds({ parentOperationId: 'p1' })).toEqual(['c1']);
  });

  it('the schema refuses an unknown field, an unregistered value and an empty list', () => {
    expect(activityFilterSchema.safeParse({ collection: 'x' }).success).toBe(false);
    expect(activityFilterSchema.safeParse({ categories: ['reads'] }).success).toBe(false);
    expect(activityFilterSchema.safeParse({ states: [] }).success).toBe(false);
    expect(activityFilterSchema.safeParse({ text: 'x'.repeat(257) }).success).toBe(false);
    expect(activityFilterSchema.parse(undefined)).toEqual({});
  });
});

describe('the visible scope', () => {
  it('holds the active rows and the newest window of terminal rows, for every read', async () => {
    for (const [n, time] of ['08', '09', '10', '11'].entries()) {
      at(`2026-10-17T${time}:00:00Z`);
      begin(
        `t${n}`,
        n === 0
          ? {
              target: {
                kind: 'saved',
                version: 1,
                profileId: 'c1',
                label: 'Local',
                native: { providerId: 'mongodb', database: 'hidden' }
              }
            }
          : {}
      );
      await done(`t${n}`);
    }
    at('2026-10-17T07:00:00Z');
    const active = begin('a1');
    expect(opIds({}, 2)).toEqual(['t3', 't2', 'a1']);
    expect(reads.count({ filter: {}, window: 2 })).toBe(3);
    // A filtered read sees no hidden older row.
    expect(reads.count({ filter: { target: { database: 'hidden' } }, window: 2 })).toBe(0);
    expect(reads.facets({ filter: {}, window: 2 }).databases).toEqual(['shop']);
    const hidden = reads
      .list({ filter: {}, window: undefined, pageSize: 200 })
      .rows.find((r) => r.operationId === 't0');
    expect(reads.get(hidden!.logId, 2)).toBeUndefined();
    expect(reads.steps('t0', 2)).toBeUndefined();
    expect(reads.get(active, 2)?.activity.state).toBe('running');
    expect(reads.count({ filter: {}, window: undefined })).toBe(5);
  });

  it('the facets answer each field under the filter less its own field', async () => {
    legacy('L1');
    begin('q1', {
      connectionId: 'c2',
      target: {
        kind: 'saved',
        version: 1,
        profileId: 'c2',
        label: 'Prod',
        native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
      }
    });
    await done('q1');
    const facets = reads.facets({
      filter: { connectionId: 'c2', categories: ['query'] },
      window: undefined
    });
    // The category facet drops the category filter and keeps the connection filter, and the
    // connection facet the other way round.
    expect(facets.connections).toEqual([{ id: 'c2', label: 'Prod' }]);
    expect(facets.categories.sort()).toEqual(['query']);
    expect(reads.facets({ filter: { connectionId: 'c2' }, window: undefined }).connections).toEqual(
      [
        { id: 'c1', label: 'Local' },
        { id: 'c2', label: 'Prod' }
      ]
    );
    expect(
      reads.facets({ filter: { target: { database: 'shop' } }, window: undefined }).databases
    ).toEqual(['archive', 'shop']);
    expect(reads.facets({ filter: {}, window: undefined }).categories.sort()).toEqual([
      'query',
      'transfer'
    ]);
    expect(reads.facets({ filter: {}, window: undefined }).providers).toEqual(['mongodb']);
    expect(reads.facets({ filter: {}, window: undefined }).collections.sort()).toEqual([
      'old',
      'orders'
    ]);
  });
});

describe('keyset pages', () => {
  it('pages a same-second burst in the order it began, with no duplicate, at one boundary', async () => {
    for (const n of [1, 2, 3, 4, 5]) begin(`b${n}`);
    const first = reads.list({ filter: {}, window: undefined, pageSize: 2 });
    expect(first.rows.map((r) => r.operationId)).toEqual(['b5', 'b4']);
    // A new row after the first page: the pages and the count of this boundary do not move.
    begin('late');
    const second = reads.list({
      filter: {},
      window: undefined,
      pageSize: 2,
      cursor: first.nextCursor!,
      boundary: first.boundary!
    });
    const third = reads.list({
      filter: {},
      window: undefined,
      pageSize: 2,
      cursor: second.nextCursor!
    });
    expect([...second.rows, ...third.rows].map((r) => r.operationId)).toEqual(['b3', 'b2', 'b1']);
    expect(third.nextCursor).toBeNull();
    expect(reads.count({ filter: {}, window: undefined, boundary: first.boundary! })).toBe(5);
    expect(reads.count({ filter: {}, window: undefined })).toBe(6);
    expect(reads.list({ filter: {}, window: undefined, pageSize: 1 }).rows[0]?.operationId).toBe(
      'late'
    );
  });

  it('refuses a cursor of another filter, window or boundary, and one that does not decode', () => {
    for (const n of [1, 2, 3]) begin(`b${n}`);
    const first = reads.list({ filter: {}, window: 10, pageSize: 1 });
    const cursor = first.nextCursor!;
    const other = reads.list({ filter: { states: ['running'] }, window: 10, pageSize: 1 });
    expect(() =>
      reads.list({ filter: { states: ['running'] }, window: 10, pageSize: 1, cursor })
    ).toThrow(ActivityCursorError);
    expect(() => reads.list({ filter: {}, window: 20, pageSize: 1, cursor })).toThrow(
      ActivityCursorError
    );
    expect(() =>
      reads.list({ filter: {}, window: 10, pageSize: 1, cursor, boundary: other.boundary! })
    ).toThrow(ActivityCursorError);
    expect(() =>
      reads.list({ filter: {}, window: 10, pageSize: 1, cursor: 'not a cursor' })
    ).toThrow(ActivityCursorError);
    // Each first page reads a snapshot of its own.
    expect(other.boundary).not.toBe(first.boundary);
    // The same filter in another order is the same filter.
    expect(() =>
      reads.list({
        filter: { states: ['success', 'running'] },
        window: 10,
        pageSize: 1,
        cursor: reads.list({ filter: { states: ['running', 'success'] }, window: 10, pageSize: 1 })
          .nextCursor!
      })
    ).not.toThrow();
  });

  it('an empty table has no boundary and no page', () => {
    expect(reads.list({ filter: {}, window: undefined, pageSize: 50 })).toEqual({
      rows: [],
      nextCursor: null,
      boundary: null
    });
    expect(reads.count({ filter: {}, window: undefined })).toBe(0);
  });
});

describe('the detail and the steps', () => {
  it("answers the stored request, a legacy row's code, and the parent only when it is visible", async () => {
    const parentLog = begin('p1', {
      request: {
        version: 1,
        providerId: 'mongodb',
        kind: 'javascript',
        database: 'shop',
        text: 'connect("mongodb://admin:hunter2@h/")'
      }
    });
    await done('p1', 'error', "ENOENT: open 'C:\\Users\\me\\exports\\a.json'");
    begin('c1', { parentOperationId: 'p1' });
    begin('o1', { parentOperationId: 'gone' });
    legacy('L1');
    const parent = reads.get(parentLog, undefined)!;
    expect(parent.request?.text).not.toContain('hunter2');
    expect(parent.activity.error?.message).toBe("ENOENT: open 'a.json'");
    const childLog = reads
      .list({ filter: { mode: 'all' }, window: undefined, pageSize: 50 })
      .rows.find((r) => r.operationId === 'c1')!.logId;
    expect(reads.get(childLog, undefined)?.parent).toEqual({ logId: parentLog });
    // The parent is outside a window of one terminal row once a newer row ended.
    begin('n1');
    await done('n1');
    expect(reads.get(childLog, 1)?.parent).toBe('unavailable');
    const orphan = reads
      .list({ filter: {}, window: undefined, pageSize: 50 })
      .rows.find((r) => r.operationId === 'o1')!.logId;
    expect(reads.get(orphan, undefined)?.parent).toBe('unavailable');
    expect(reads.get('L1', undefined)?.request).toEqual({
      version: 1,
      providerId: 'mongodb',
      kind: 'javascript',
      database: 'archive',
      text: 'db.legacy.find()'
    });
    expect(reads.get('nope', undefined)).toBeUndefined();
  });

  it('answers the response only when it is captured, and the steps in order', async () => {
    const log = begin('q1');
    owner.phase('q1', { phase: 'executing', startedAt: 2 });
    owner.phase('q1', { phase: 'tcp', startedAt: 1 });
    await owner.finish('q1', { state: 'success', durationMs: 1, response: [{ a: 1 }] });
    expect(reads.get(log, undefined)?.response).toEqual([{ a: 1 }]);
    expect(reads.steps('q1', undefined)?.map((s) => [s.sequence, s.phase])).toEqual([
      [1, 'executing'],
      [2, 'tcp']
    ]);
    const list = reads.list({ filter: {}, window: undefined, pageSize: 50 });
    // A list carries no response body, only the capture flag.
    expect(list.rows[0]?.capture.response).toBe('stored');
    expect(reads.steps('nope', undefined)).toBeUndefined();
  });
});

describe('groups: retention and clear', () => {
  const opCount = () =>
    (sqlite.query('SELECT count(*) AS n FROM operation_logs').get() as { n: number }).n;

  it('a clear removes the matching terminal groups with their steps, and keeps an active group, receipts and MCP audit', async () => {
    begin('p1');
    begin('c1', { parentOperationId: 'p1' });
    owner.phase('c1', { phase: 'executing', startedAt: 1 });
    await done('c1');
    await done('p1');
    begin('p2');
    begin('c2', { parentOperationId: 'p2' });
    await done('c2');
    begin('x1', { category: 'administration', action: 'drop', source: 'sidebar' });
    await done('x1');
    sqlite.exec(
      "INSERT INTO mcp_activity (id, type, outcome, created_at) VALUES ('m1', 'tool', 'ok', 1)"
    );
    expect(model.describeClearActivities({ categories: ['query'] }, undefined)).toEqual({
      records: 2,
      steps: 1
    });
    expect(model.clearActivities({ categories: ['query'] }, undefined)).toEqual({
      records: 2,
      steps: 1
    });
    expect(opIds({ mode: 'all' }).sort()).toEqual(['c2', 'p2', 'x1']);
    expect(
      (sqlite.query('SELECT count(*) AS n FROM operation_log_steps').get() as { n: number }).n
    ).toBe(0);
    expect((sqlite.query('SELECT count(*) AS n FROM mcp_activity').get() as { n: number }).n).toBe(
      1
    );
  });

  it('a clear does not reach a row outside the window', async () => {
    at('2026-10-17T08:00:00Z');
    begin('old');
    await done('old');
    at('2026-10-17T09:00:00Z');
    begin('new');
    await done('new');
    expect(model.clearActivities({}, 1)).toEqual({ records: 1, steps: 0 });
    expect(opIds({})).toEqual(['old']);
  });

  it('delete removes the row and its descendants only when each has ended', async () => {
    const p = begin('p1');
    const c = begin('c1', { parentOperationId: 'p1' });
    await done('p1');
    await model.delete(p);
    expect(opCount()).toBe(2);
    await done('c1');
    await model.delete(c);
    expect(opIds({ mode: 'all' })).toEqual(['p1']);
    begin('c2', { parentOperationId: 'p1' });
    await done('c2');
    await model.bulkDelete([p]);
    expect(opCount()).toBe(0);
  });

  it('delete, bulk delete and clear keep an active row', async () => {
    const running = begin('running');
    begin('done1');
    await done('done1');
    begin('done2');
    await done('done2');
    await model.delete(running);
    await model.bulkDelete([running, ...ids({ mode: 'all' }).filter((id) => id !== running)]);
    expect(opIds({ mode: 'all' })).toEqual(['running']);
    begin('done3');
    await done('done3');
    await model.clear();
    expect(opIds({ mode: 'all' })).toEqual(['running']);
  });

  // The connection rows go with their run, with their steps, and a run whose attempt still runs
  // stays whole.
  it('retention and clear remove connection rows with their steps, and keep active work', async () => {
    const steps = () =>
      (sqlite.query('SELECT count(*) AS n FROM operation_log_steps').get() as { n: number }).n;
    const attempt = (operationId: string, parent: string | null, action = 'open') =>
      begin(operationId, {
        category: 'connection',
        action: action as never,
        parentOperationId: parent,
        origin: parent ? 'user' : 'system',
        source: parent ? 'editor' : 'background'
      });
    // An old run with a failed open and a reconnect under it, each with its connect step.
    at('2026-10-17T08:00:00Z');
    begin('old-run');
    attempt('old-open', 'old-run');
    owner.phase('old-open', { phase: 'connect', startedAt: 1, finishedAt: 2, outcome: 'error' });
    await done('old-open', 'error', 'refused');
    attempt('old-re', 'old-run', 'reconnect');
    owner.phase('old-re', { phase: 'connect', startedAt: 3, finishedAt: 4, outcome: 'success' });
    await done('old-re');
    await done('old-run');
    // A test row on its own, and a run whose reconnect still runs.
    at('2026-10-17T09:00:00Z');
    attempt('test-1', null, 'test');
    await done('test-1', 'error', 'auth');
    begin('busy-run');
    attempt('busy-re', 'busy-run', 'reconnect');
    owner.phase('busy-re', { phase: 'connect', startedAt: 5 });
    await done('busy-run');
    at('2026-10-17T10:00:00Z');
    begin('new-run');
    await done('new-run');
    expect(steps()).toBe(3);

    // Retention keeps the newest terminal root groups: the old run goes whole, with its two
    // attempts and their steps. The busy run has an active child, so it neither goes nor counts.
    await model.setRetentionLimit(2);
    expect(opIds({ mode: 'all' }).sort()).toEqual(['busy-re', 'busy-run', 'new-run', 'test-1']);
    expect(steps()).toBe(1);

    // A clear of the connection rows removes the ended test and keeps the running reconnect and
    // its step.
    expect(model.clearActivities({ categories: ['connection'], mode: 'all' }, undefined)).toEqual({
      records: 1,
      steps: 0
    });
    expect(opIds({ mode: 'all' }).sort()).toEqual(['busy-re', 'busy-run', 'new-run']);
    expect(steps()).toBe(1);
    await model.setRetentionLimit(500);
  });

  it('the storage size counts the activity columns and the steps', async () => {
    begin('sized');
    await done('sized');
    // The owner already wrote some metadata, so set a JSON string of 100 characters first.
    const setMetadata = (length: number) =>
      sqlite.exec(
        `UPDATE operation_logs SET activity_metadata = '"${'x'.repeat(length - 2)}"' WHERE operation_id = 'sized'`
      );
    setMetadata(100);
    const bare = await repository.getStorageSize();
    setMetadata(1100);
    const withMetadata = await repository.getStorageSize();
    expect(withMetadata).toBe(bare + 1000);
    sqlite.exec(
      `INSERT INTO operation_log_steps (operation_id, sequence, phase, started_at, metadata)
       VALUES ('sized', 1, 'tcp', 1, '"${'y'.repeat(498)}"')`
    );
    expect(await repository.getStorageSize()).toBeGreaterThan(withMetadata + 500);
  });

  it('retention keeps the newest root groups by their end, and an active group neither goes nor counts', async () => {
    await model.setRetentionLimit(2);
    at('2026-10-17T08:00:00Z');
    begin('long');
    at('2026-10-17T08:00:01Z');
    begin('short1');
    await done('short1');
    at('2026-10-17T08:00:02Z');
    begin('short2');
    begin('child', { parentOperationId: 'short2' });
    await done('child');
    await done('short2');
    at('2026-10-17T08:00:03Z');
    begin('running');
    // The long run started first and ends last: it is the newest by its end.
    at('2026-10-17T09:00:00Z');
    await done('long');
    expect(opIds({ mode: 'all' }).sort()).toEqual(['child', 'long', 'running', 'short2']);
    legacy('L1', { created: Date.parse('2026-10-17T12:00:00Z') / 1000 });
    await model.clear();
    expect(opIds({ mode: 'all' })).toEqual(['running']);
    await model.setRetentionLimit(500);
  });
});

describe('window boundaries, groups and facets', () => {
  const allPages = (window: number | undefined, pageSize: number) => {
    const first = reads.list({ filter: {}, window, pageSize });
    return { first, boundary: first.boundary! };
  };

  it('a boundary the server did not give is refused on the list, the count and the facets', async () => {
    for (const time of ['08', '09', '10']) {
      at(`2026-10-17T${time}:00:00Z`);
      begin(`t${time}`);
      await done(`t${time}`);
    }
    const crafted = Buffer.from('{"c":1,"i":"old"}').toString('base64url');
    expect(() => reads.list({ filter: {}, window: 2, pageSize: 5, boundary: crafted })).toThrow(
      ActivityCursorError
    );
    expect(() => reads.count({ filter: {}, window: 2, boundary: crafted })).toThrow(
      ActivityCursorError
    );
    expect(() => reads.facets({ filter: {}, window: 2, boundary: crafted })).toThrow(
      ActivityCursorError
    );
    // A real boundary of another window is refused too.
    const { boundary } = allPages(2, 5);
    expect(() => reads.count({ filter: {}, window: 3, boundary })).toThrow(ActivityCursorError);
    expect(reads.count({ filter: {}, window: 2, boundary })).toBe(2);
  });

  it('an active row below the window that ends between pages keeps its place', async () => {
    at('2026-10-17T07:00:00Z');
    begin('old-active');
    for (const time of ['08', '09']) {
      at(`2026-10-17T${time}:00:00Z`);
      begin(`t${time}`);
      await done(`t${time}`);
    }
    const { first, boundary } = allPages(2, 2);
    expect(first.rows.map((r) => r.operationId)).toEqual(['t09', 't08']);
    expect(reads.count({ filter: {}, window: 2, boundary })).toBe(3);
    await done('old-active');
    const second = reads.list({
      filter: {},
      window: 2,
      pageSize: 2,
      cursor: first.nextCursor!
    });
    expect(second.rows.map((r) => [r.operationId, r.state])).toEqual([['old-active', 'success']]);
    expect(reads.count({ filter: {}, window: 2, boundary })).toBe(3);
    // A new list reads the window now: the ended row is past it.
    expect(opIds({}, 2)).toEqual(['t09', 't08']);
  });

  it('a clear, a delete and a preview keep a group with a row outside the window', async () => {
    at('2026-10-17T09:00:00Z');
    const parent = begin('p1');
    // The clock went back before the child began: the child is older than its parent.
    at('2026-10-17T08:00:00Z');
    begin('c1', { parentOperationId: 'p1' });
    owner.phase('c1', { phase: 'executing', startedAt: 1 });
    await done('c1');
    at('2026-10-17T09:00:00Z');
    await done('p1');
    expect(reads.get(parent, 1)).toBeDefined();
    expect(model.describeClearActivities({}, 1)).toEqual({ records: 0, steps: 0 });
    expect(model.clearActivities({}, 1)).toEqual({ records: 0, steps: 0 });
    await model.delete(parent, 1);
    await model.bulkDelete([parent], 1);
    await model.clear(1);
    expect(opIds({ mode: 'all' }).sort()).toEqual(['c1', 'p1']);
    // With no window both rows are visible, so the group goes whole.
    expect(model.clearActivities({}, undefined)).toEqual({ records: 2, steps: 1 });
  });

  it('a clear in the all mode walks overlapping groups once', async () => {
    let parent: string | undefined;
    for (let n = 0; n < 150; n++) {
      begin(`k${n}`, parent ? { parentOperationId: parent } : {});
      parent = `k${n}`;
    }
    for (let n = 149; n >= 0; n--) await done(`k${n}`);
    const started = performance.now();
    expect(model.describeClearActivities({ mode: 'all' }, undefined)).toEqual({
      records: 150,
      steps: 0
    });
    // One walk is linear in the rows: far below the time of one walk for each start row.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('each facet keeps the other filters, the other target field and the action', async () => {
    const target = (database: string, collection: string) => ({
      target: {
        kind: 'saved' as const,
        version: 1 as const,
        profileId: 'c1',
        label: 'Local',
        native: { providerId: 'mongodb' as const, database, collection }
      }
    });
    begin('q1', target('shop', 'orders'));
    begin('q2', target('archive', 'old'));
    begin('x1', { category: 'transfer', action: 'export', source: 'sidebar' });
    const facets = reads.facets({
      filter: { target: { database: 'shop', collection: 'orders' }, actions: ['execute'] },
      window: undefined
    });
    expect(facets.collections).toEqual(['orders']);
    expect(facets.databases).toEqual(['shop']);
    expect(facets.categories).toEqual(['query']);
    expect(
      reads.facets({ filter: { target: { database: 'shop' } }, window: undefined }).collections
    ).toEqual(['orders']);
  });

  it('one meaning has one digest: the default mode, a parent filter, target key order, a repeat', () => {
    for (const n of [1, 2, 3]) begin(`b${n}`, { parentOperationId: 'p' });
    begin('r1');
    begin('r2');
    const continues = (filter: ActivityFilter, next: ActivityFilter) => {
      const cursor = reads.list({ filter, window: undefined, pageSize: 1 }).nextCursor!;
      return () => reads.list({ filter: next, window: undefined, pageSize: 1, cursor });
    };
    expect(continues({}, { mode: 'roots' })).not.toThrow();
    expect(
      continues({ parentOperationId: 'p', mode: 'roots' }, { parentOperationId: 'p', mode: 'all' })
    ).not.toThrow();
    expect(continues({ states: ['running', 'running'] }, { states: ['running'] })).not.toThrow();
    expect(
      continues(
        { target: { database: 'shop', collection: 'orders' } },
        { target: { collection: 'orders', database: 'shop' } }
      )
    ).not.toThrow();
    expect(continues({ mode: 'all' }, {})).toThrow(ActivityCursorError);
  });

  it('a lower bound inside a second does not reach a row that began earlier in that second', async () => {
    at('2026-10-17T10:00:00.000Z');
    begin('q1');
    const second = Date.parse('2026-10-17T10:00:00Z');
    expect(opIds({ from: second })).toEqual(['q1']);
    expect(opIds({ from: second + 999 })).toEqual([]);
    expect(opIds({ to: second + 999 })).toEqual(['q1']);
  });

  it('a profile facet shows the label of its newest row in the list order', () => {
    const labelled = (operationId: string, label: string) =>
      begin(operationId, {
        target: {
          kind: 'saved',
          version: 1,
          profileId: 'c1',
          label,
          native: { providerId: 'mongodb' }
        }
      });
    labelled('a', 'Old');
    labelled('z', 'New');
    const list = reads.list({ filter: {}, window: undefined, pageSize: 5 });
    expect(list.rows[0]?.targetSnapshot.label).toBe('New');
    expect(reads.facets({ filter: {}, window: undefined }).connections).toEqual([
      { id: 'c1', label: 'New' }
    ]);
  });

  it('the text finds a legacy row by the category and the action it reads with', () => {
    legacy('L1', { type: 'export' });
    legacy('L2', { type: 'delete' });
    expect(ids({ text: 'transfer' })).toEqual(['L1']);
    expect(ids({ text: 'drop' })).toEqual(['L2']);
  });

  it('a row whose stored JSON does not parse fails no read', () => {
    begin('q1');
    sqlite.exec("UPDATE operation_logs SET target_snapshot = '{broken' WHERE operation_id = 'q1'");
    expect(() => reads.facets({ filter: {}, window: undefined })).not.toThrow();
    expect(
      reads.count({ filter: { text: 'zzz', target: { database: 'shop' } }, window: undefined })
    ).toBe(0);
    expect(reads.list({ filter: {}, window: undefined, pageSize: 5 }).rows).toHaveLength(1);
  });

  it('a suppressed capture hides a body the row still holds, and a backslash is text', async () => {
    const log = begin('q1', {
      request: {
        version: 1,
        providerId: 'mongodb',
        kind: 'javascript',
        database: 'shop',
        text: 'db.a.find({p: "x\\\\y"})'
      }
    });
    await owner.finish('q1', { state: 'success', durationMs: 1, response: [{ a: 1 }] });
    expect(reads.get(log, undefined)?.request?.text).toContain('x\\\\y');
    expect(ids({ text: 'x\\\\y' })).toEqual([log]);
    expect(ids({ text: 'x\\y' })).toEqual([]);
    sqlite.exec(
      `UPDATE operation_logs SET activity_metadata = json_set(activity_metadata,
        '$.capture.request', 'suppressed', '$.capture.response', 'suppressed')`
    );
    const detail = reads.get(log, undefined)!;
    expect(detail.request).toBeUndefined();
    expect(detail.response).toBeUndefined();
  });

  it('a PostgreSQL locator matches the database filter', () => {
    begin('pg1', {
      providerId: 'postgresql',
      target: {
        kind: 'saved',
        version: 1,
        profileId: 'c1',
        label: 'Local',
        native: {
          providerId: 'postgresql',
          locator: { version: 1, providerId: 'postgresql', kind: 'database', database: 'app' }
        }
      }
    });
    expect(opIds({ target: { database: 'app' } })).toEqual(['pg1']);
  });

  it('a PostgreSQL request keeps its schema, the search path or none', () => {
    const sql = (id: string, schema: string | null) =>
      begin(id, {
        providerId: 'postgresql',
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema,
          text: 'SELECT 1',
          parameters: []
        }
      });
    expect(reads.get(sql('pg2', 'sales'), undefined)?.request).toEqual({
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'sales',
      text: 'SELECT 1'
    });
    expect(reads.get(sql('pg3', null), undefined)?.request?.schema).toBeNull();
  });
});

describe('the stored-request reads of the activity list', () => {
  const mongoRequest = (text: string) => ({
    version: 1 as const,
    providerId: 'mongodb' as const,
    kind: 'javascript' as const,
    database: 'shop',
    text
  });

  it('a list row carries the start of a stored request, and no preview for a command', async () => {
    const long = `db.orders.find({ note: "${'x'.repeat(600)}" })`;
    const query = begin('q1', { request: mongoRequest(long) });
    begin('x1', {
      category: 'administration',
      action: 'drop',
      source: 'sidebar',
      command: 'db.orders.drop()'
    });
    legacy('L1', { type: 'query' });
    const rows = reads.list({ filter: {}, window: undefined, pageSize: 10 }).rows;
    const byId = new Map(rows.map((row) => [row.logId, row]));
    expect(byId.get(query)?.requestPreview).toBe(long.slice(0, 512));
    expect(rows.find((row) => row.operationId === 'x1')?.requestPreview).toBeUndefined();
    expect(byId.get('L1')?.requestPreview).toBe('db.legacy.find()');
    // A request whose capture is not `stored` has no preview.
    sqlite.exec(
      `UPDATE operation_logs SET activity_metadata = json_set(activity_metadata,
        '$.capture.request', 'suppressed') WHERE operation_id = 'q1'`
    );
    expect(
      reads
        .list({ filter: {}, window: undefined, pageSize: 10 })
        .rows.find((r) => r.logId === query)?.requestPreview
    ).toBeUndefined();
  });

  it('a keep test reads past the rows it refuses, and the cursor goes on from the last row kept', () => {
    for (let n = 0; n < 450; n++) begin(`k${String(n).padStart(3, '0')}`);
    // Keep every 100th row: a page of 3 needs more than one batch of 200 rows.
    const keep = (row: { operationId: string }) => Number(row.operationId.slice(1)) % 100 === 0;
    const first = reads.list({ filter: {}, window: undefined, pageSize: 3, keep });
    expect(first.rows.map((r) => r.operationId)).toEqual(['k400', 'k300', 'k200']);
    const second = reads.list({
      filter: {},
      window: undefined,
      pageSize: 3,
      cursor: first.nextCursor!,
      keep
    });
    expect(second.rows.map((r) => r.operationId)).toEqual(['k100', 'k000']);
    expect(second.nextCursor).toBeNull();
  });

  it('a keep read stops after 2000 rows with a short page and a cursor to go on from', () => {
    for (let n = 0; n < 2300; n++) begin(`s${String(n).padStart(4, '0')}`);
    // Only the oldest row passes: it lies past the scan limit of one call.
    const keep = (row: { operationId: string }) => row.operationId === 's0000';
    const first = reads.list({ filter: {}, window: undefined, pageSize: 10, keep });
    expect(first.rows).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const second = reads.list({
      filter: {},
      window: undefined,
      pageSize: 10,
      cursor: first.nextCursor!,
      keep
    });
    expect(second.rows.map((r) => r.operationId)).toEqual(['s0000']);
    expect(second.nextCursor).toBeNull();
  });

  it('the text finds an administration write by its command', async () => {
    begin('x1', {
      category: 'administration',
      action: 'drop',
      source: 'sidebar',
      command: 'db.getCollection("orders").dropIndex("sku_1")'
    });
    sqlite.exec("UPDATE operation_logs SET query_code = NULL WHERE operation_id = 'x1'");
    expect(opIds({ text: 'sku_1' })).toEqual(['x1']);
  });

  it('a rename keeps its new name, a new row from the owner and a legacy row from 1.x', async () => {
    begin('r1', { category: 'administration', action: 'rename', source: 'sidebar' });
    await owner.finish('r1', {
      state: 'success',
      durationMs: 1,
      renamedTo: { collection: `n${'é'.repeat(200)}` }
    });
    const row = reads.list({ filter: {}, window: undefined, pageSize: 5 }).rows[0]!;
    expect(row.renamedTo?.collection?.startsWith('n')).toBe(true);
    expect(Buffer.byteLength(row.renamedTo?.collection ?? '', 'utf8')).toBeLessThanOrEqual(256);
    expect(row.truncated?.label).toBe(true);
    legacy('L1', { type: 'rename' });
    legacy('L2', { type: 'rename' });
    sqlite.exec(
      `UPDATE operation_logs SET result_metadata = '{"result":{"newCollectionName":"orders2"}}' WHERE id = 'L1';
       UPDATE operation_logs SET result_metadata = '{"newDbName":"shop2","collectionsCopied":3}' WHERE id = 'L2'`
    );
    expect(reads.get('L1', undefined)?.activity.renamedTo).toEqual({ collection: 'orders2' });
    expect(reads.get('L2', undefined)?.activity.renamedTo).toEqual({ database: 'shop2' });
  });

  it('the detail of a legacy row answers its metadata, and a new row none', async () => {
    legacy('L1');
    sqlite.exec(
      `UPDATE operation_logs SET result_metadata = '{"filePath":"a.json","count":3}' WHERE id = 'L1'`
    );
    expect(reads.get('L1', undefined)?.legacyMetadata).toEqual({ filePath: 'a.json', count: 3 });
    const log = begin('q1');
    await done('q1');
    expect(reads.get(log, undefined)?.legacyMetadata).toBeUndefined();
    // A new row that holds a `result_metadata` all the same (another version, a damaged store)
    // does not answer it: only a row written before 2.1 has legacy metadata.
    sqlite.exec(`UPDATE operation_logs SET result_metadata = '{"x":1}' WHERE id = '${log}'`);
    expect(reads.get(log, undefined)?.legacyMetadata).toBeUndefined();
  });

  it('queryRequests answers the stored query texts of one profile and database, in the scope', async () => {
    at('2026-10-17T08:00:00Z');
    begin('old', { request: mongoRequest('db.a.aggregate([{ $lookup: {} }])') });
    await done('old');
    at('2026-10-17T09:00:00Z');
    begin('q1', { request: mongoRequest('db.b.find()') });
    await done('q1');
    begin('x1', {
      category: 'administration',
      action: 'drop',
      source: 'sidebar',
      command: 'db.c.drop()'
    });
    await done('x1');
    begin('other', {
      connectionId: 'c2',
      target: {
        kind: 'saved',
        version: 1,
        profileId: 'c2',
        label: 'Prod',
        native: { providerId: 'mongodb', database: 'shop' }
      },
      request: mongoRequest('db.d.find()')
    });
    await done('other');
    legacy('L1', { type: 'query', db: 'shop', created: Date.parse('2026-10-17T07:00:00Z') / 1000 });
    const read = (window?: number) =>
      reads.queryRequests({ connectionId: 'c1', database: 'shop', limit: 10, window });
    expect(read()).toEqual([
      'db.b.find()',
      'db.a.aggregate([{ $lookup: {} }])',
      'db.legacy.find()'
    ]);
    // A window of three terminal rows holds x1, other and q1: the older queries are past it.
    expect(read(3)).toEqual(['db.b.find()']);
    expect(
      reads.queryRequests({ connectionId: 'c1', database: 'shop', limit: 1, window: undefined })
    ).toEqual(['db.b.find()']);
  });

  it('queryRequests leaves out another database, another kind of work and a request not stored', async () => {
    const read = () =>
      reads.queryRequests({ connectionId: 'c1', database: 'shop', limit: 10, window: undefined });
    begin('kept', { request: mongoRequest('db.kept.find()') });
    await done('kept');
    begin('otherDb', {
      target: {
        kind: 'saved',
        version: 1,
        profileId: 'c1',
        label: 'Local',
        native: { providerId: 'mongodb', database: 'other' }
      },
      request: { ...mongoRequest('db.otherDb.find()'), database: 'other' }
    });
    await done('otherDb');
    begin('suppressed', { request: mongoRequest('db.suppressed.find()') });
    await done('suppressed');
    begin('transfer', {
      category: 'transfer',
      action: 'export',
      source: 'sidebar',
      request: mongoRequest('db.transfer.find()')
    });
    await done('transfer');
    sqlite.exec(
      `UPDATE operation_logs SET activity_metadata = json_set(activity_metadata,
        '$.capture.request', 'suppressed') WHERE operation_id = 'suppressed'`
    );
    expect(read()).toEqual(['db.kept.find()']);
  });
});

describe('newLogId', () => {
  it('sorts in the order the IDs were made, also inside one ms and when the clock goes back', () => {
    const made = [
      newLogId(5_000),
      newLogId(5_000),
      newLogId(5_000),
      newLogId(4_000),
      newLogId(6_000)
    ];
    expect([...made].sort()).toEqual(made);
    expect(made.every((id) => /^[0-9a-z]{22}$/.test(id))).toBe(true);
    expect(new Set(made).size).toBe(made.length);
  });

  it('a full sequence moves the time part forward', () => {
    // Later than any ID this process made, so the sequence starts from 0.
    const now = Date.parse('2100-01-01T00:00:00Z');
    const made = Array.from({ length: 36 ** 3 + 2 }, () => newLogId(now));
    expect(made.at(-1)!.slice(0, 9)).toBe((now + 1).toString(36).padStart(9, '0'));
    expect([...made.slice(-5)].sort()).toEqual(made.slice(-5));
  });
});
