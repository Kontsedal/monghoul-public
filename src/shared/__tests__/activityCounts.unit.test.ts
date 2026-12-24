import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActivityFilter } from '@shared/activity';
import { csvCell, exportActivities } from '@sidecar/operations/activity/activityExport';
import { LogChanges } from '@sidecar/operations/logChanges';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { type ActivityBegin, OperationLogsService } from '@sidecar/operations/operationLogsService';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The activity count reads: the counts agree with the list and the facets for the same filter; a
 * root shows its children; the change event coalesces and sends an end at once; the export writes
 * the whole result with its steps, and no request unless asked.
 */

const { db, sqlite, path } = createTestDatabase('activity-counts');
const repository = new OperationLogsRepository(db);
const model = new OperationLogsModel(repository, new UIStateModel(new UIStateRepository(db)));
const owner = new OperationLogsService(repository.activity, repository);
afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});
beforeEach(() => {
  sqlite.run('DELETE FROM operation_logs');
});

let operations = 0;
function begin(over: Partial<ActivityBegin> = {}): string {
  const operationId = over.operationId ?? `op-${++operations}`;
  owner.begin({
    operationId,
    providerId: 'postgresql',
    category: 'query',
    action: 'execute',
    origin: 'user',
    source: 'editor',
    connectionId: 'c1',
    target: { kind: 'saved', version: 1, profileId: 'c1', label: 'Shop' },
    ...over
  });
  return operationId;
}
const end = (operationId: string, state: 'success' | 'error' = 'success') =>
  owner.finish(operationId, {
    state,
    durationMs: 2,
    ...(state === 'error' ? { error: { code: 'OPERATION_FAILED', message: 'it failed' } } : {})
  });

async function seed() {
  const query = begin();
  const open = begin({
    category: 'connection',
    action: 'open',
    parentOperationId: query,
    origin: 'user'
  });
  await end(open, 'error');
  await end(query, 'error');
  await end(begin({ origin: 'mcp', source: 'mcp' }));
  await end(begin({ category: 'catalog', action: 'list', source: 'sidebar' }));
  begin({ origin: 'system', source: 'background' });
  return { query, open };
}

const total = (filter: ActivityFilter) =>
  model.listActivities({ filter, window: undefined, pageSize: 200 }).rows.length;

describe('activityCounts', () => {
  it('each count agrees with the list for the same filter', async () => {
    await seed();
    const counts = model.activityCounts({ filter: { mode: 'all' }, window: undefined });
    expect(counts.total).toBe(total({ mode: 'all' }));
    for (const [state, n] of Object.entries(counts.states)) {
      expect(total({ mode: 'all', states: [state as never] })).toBe(n);
    }
    for (const [category, n] of Object.entries(counts.categories)) {
      expect(total({ mode: 'all', categories: [category as never] })).toBe(n);
    }
    expect(counts.origins).toEqual({ user: 3, mcp: 1, system: 1 });
    // A group is counted under the filter less its own field, as the facets are.
    const errors = model.activityCounts({
      filter: { mode: 'all', states: ['error'] },
      window: undefined
    });
    expect(errors.total).toBe(2);
    expect(errors.states).toEqual(counts.states);
    expect(errors.categories).toEqual({ query: 1, connection: 1 });
    const facets = model.activityFacets({ filter: { mode: 'all' }, window: undefined });
    expect(Object.keys(counts.categories).sort()).toEqual([...facets.categories].sort());
  });

  it("a root shows its children's number, failures and runs; a child list shows none", async () => {
    const { query } = await seed();
    const rows = model.listActivities({ filter: {}, window: undefined, pageSize: 200 }).rows;
    const root = rows.find((row) => row.operationId === query);
    expect(root?.children).toEqual({ total: 1, failed: 1, running: 0 });
    expect(rows.filter((row) => row.children).length).toBe(1);
    const children = model.listActivities({
      filter: { parentOperationId: query },
      window: undefined,
      pageSize: 200
    }).rows;
    expect(children.map((row) => [row.category, row.children])).toEqual([
      ['connection', undefined]
    ]);
  });
});

describe('LogChanges', () => {
  it('sends the changes of 250 ms as one event, each ID once, and an end at once', async () => {
    const sent: string[][] = [];
    const changes = new LogChanges((ids) => sent.push(ids), 30);
    changes.changed('a');
    changes.changed('a');
    changes.changed('b');
    expect(sent).toEqual([]);
    await Bun.sleep(60);
    expect(sent).toEqual([['a', 'b']]);
    changes.changed('c');
    changes.changed('d', true);
    expect(sent).toEqual([
      ['a', 'b'],
      ['c', 'd']
    ]);
    await Bun.sleep(60);
    expect(sent).toHaveLength(2);
  });

  it('the owner reports a begin, a step and an end; an emit that throws changes nothing', async () => {
    const seen: [string, boolean][] = [];
    owner.watch({ changed: (id, ended = false) => void seen.push([id, ended]) });
    const id = begin();
    owner.phase(id, { phase: 'queued', startedAt: Date.now(), finishedAt: Date.now() });
    await end(id);
    expect(seen).toEqual([
      [id, false],
      [id, false],
      [id, true]
    ]);
    const broken = new LogChanges(() => {
      throw new Error('no window');
    }, 1);
    expect(() => broken.changed('x', true)).not.toThrow();
    owner.watch({ changed: () => {} });
  });
});

describe('exportActivities', () => {
  const file = (name: string) => join(tmpdir(), `monghoul-log-export-${process.pid}-${name}`);

  it('writes the whole result across pages, with steps, and no request unless asked', async () => {
    for (let n = 0; n < 450; n++)
      await end(
        begin({
          request: {
            version: 1,
            providerId: 'postgresql',
            kind: 'sql',
            database: 'shop',
            schema: null,
            text: `SELECT ${n}`,
            parameters: []
          } as never
        })
      );
    const json = file('all.json');
    const written = await exportActivities(model, {
      filter: {},
      window: undefined,
      format: 'json',
      includeRequests: false,
      path: json
    });
    expect(written).toBe(450);
    const rows = JSON.parse(readFileSync(json, 'utf8')) as Record<string, unknown>[];
    expect(rows).toHaveLength(450);
    expect(new Set(rows.map((row) => row['logId'])).size).toBe(450);
    expect(rows.every((row) => Array.isArray(row['steps']))).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('SELECT 1');
    const withRequests = file('requests.json');
    await exportActivities(model, {
      filter: {},
      window: undefined,
      format: 'json',
      includeRequests: true,
      path: withRequests
    });
    expect(readFileSync(withRequests, 'utf8')).toContain('SELECT 1');
  });

  it('a CSV has one line for each row, with the formula guard and quoting', async () => {
    const id = begin();
    owner.phase(id, { phase: 'queued', startedAt: 1, finishedAt: 2, outcome: 'success' });
    await end(id, 'error');
    const csv = file('one.csv');
    await exportActivities(model, {
      filter: { states: ['error'] },
      window: undefined,
      format: 'csv',
      includeRequests: false,
      path: csv
    });
    const lines = readFileSync(csv, 'utf8').trimEnd().split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]?.startsWith('startedAt,finishedAt')).toBe(true);
    expect(lines[1]).toContain('queued:success');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell(null)).toBe('');
  });

  it('a CSV row names its operation, its parent, its attempt and its reason', async () => {
    const run = begin();
    const reconnect = begin({
      category: 'connection',
      action: 'reconnect',
      parentOperationId: run,
      origin: 'system',
      source: 'background',
      reason: 'connection-lost',
      attempt: 2
    });
    await end(reconnect, 'error');
    await end(run);
    const csv = file('ids.csv');
    await exportActivities(model, {
      filter: { categories: ['connection'], mode: 'all' },
      window: undefined,
      format: 'csv',
      includeRequests: false,
      path: csv
    });
    const [header, line] = readFileSync(csv, 'utf8').trimEnd().split('\r\n');
    const cells = header!.split(',');
    const values = line!.split(',');
    const cell = (name: string) => values[cells.indexOf(name)];
    expect(cell('operationId')).toBe(reconnect);
    expect(cell('parentOperationId')).toBe(run);
    expect(cell('attempt')).toBe('2');
    expect(cell('reason')).toBe('connection-lost');
  });

  it('a password in a captured request stays out of a file without the tick', async () => {
    await end(
      begin({
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: null,
          text: "SELECT 'planted-pw-7731'",
          parameters: []
        } as never
      })
    );
    for (const format of ['json', 'csv'] as const) {
      const out = file(`planted.${format}`);
      await exportActivities(model, {
        filter: {},
        window: undefined,
        format,
        includeRequests: false,
        path: out
      });
      expect(readFileSync(out, 'utf8')).not.toContain('planted-pw-7731');
    }
  });

  it('6,000 rows with steps export in one read of steps a page, not one a row', async () => {
    const insert = sqlite.prepare(
      `INSERT INTO operation_logs (id, status, origin, created_at, provider_id, operation_id,
        activity_version, category, action, source, target_snapshot, started_at, finished_at,
        duration_ms, activity_metadata)
       VALUES (?, 'success', 'user', ?, 'postgresql', ?, 1, 'connection', 'open', 'sidebar', ?, ?, ?,
        3, ?)`
    );
    const step = sqlite.prepare(
      `INSERT INTO operation_log_steps (operation_id, sequence, phase, started_at, finished_at,
        outcome) VALUES (?, ?, ?, ?, ?, 'success')`
    );
    const target = JSON.stringify({ kind: 'saved', version: 1, profileId: null, label: 'Shop' });
    const metadata = JSON.stringify({
      version: 1,
      capture: { request: 'unavailable', response: 'unavailable' }
    });
    sqlite.transaction(() => {
      for (let n = 0; n < 6000; n++) {
        const at = 1_700_000_000 + n;
        insert.run(`big-${n}`, at, `big-op-${n}`, target, at, at, metadata);
        step.run(`big-op-${n}`, 1, 'tunnel', at * 1000, at * 1000 + 2);
        step.run(`big-op-${n}`, 2, 'connect', at * 1000 + 2, at * 1000 + 5);
      }
    })();
    const csv = file('big.csv');
    const started = performance.now();
    const written = await exportActivities(model, {
      filter: { mode: 'all' },
      window: 500,
      format: 'csv',
      includeRequests: false,
      path: csv
    });
    const seconds = (performance.now() - started) / 1000;
    // The window keeps the newest 500 ended rows.
    expect(written).toBe(500);
    const unlimited = await exportActivities(model, {
      filter: { mode: 'all' },
      window: undefined,
      format: 'csv',
      includeRequests: false,
      path: csv
    });
    expect(unlimited).toBe(6000);
    const lines = readFileSync(csv, 'utf8').trimEnd().split('\r\n');
    expect(lines).toHaveLength(6001);
    expect(lines[1]).toContain('tunnel:success connect:success');
    // One steps read per row would take about 41 s for 8,000 rows; one read per page takes well
    // under a second here. The bound leaves room for a slow machine.
    expect(seconds + (performance.now() - started) / 1000).toBeLessThan(10);
  });

  it('a closed request stops the export between two pages', async () => {
    for (let n = 0; n < 250; n++) await end(begin());
    const stop = new AbortController();
    stop.abort(new Error('closed'));
    const error = await exportActivities(model, {
      filter: {},
      window: undefined,
      format: 'json',
      includeRequests: false,
      path: file('stopped.json'),
      signal: stop.signal
    }).then(
      () => null,
      (reason: unknown) => reason
    );
    expect((error as Error | null)?.message).toBe('closed');
  });

  it('an empty result is an empty JSON array', async () => {
    const json = file('empty.json');
    expect(
      await exportActivities(model, {
        filter: {},
        window: undefined,
        format: 'json',
        includeRequests: false,
        path: json
      })
    ).toBe(0);
    expect(JSON.parse(readFileSync(json, 'utf8'))).toEqual([]);
  });
});
