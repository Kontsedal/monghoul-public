import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { DEFAULT_SCAN_OPTIONS } from '@shared/databaseMap/databaseMap';
import { DatabaseMapRepository } from '@sidecar/databaseMap/databaseMapRepository';
import { likelyId } from '@sidecar/databaseMap/sql/postgresqlLikely';
import type {
  CatalogIndex,
  CatalogRelation,
  MapCatalog
} from '@sidecar/databaseMap/sql/postgresqlMap';
import { createPostgresqlMapProvider } from '@sidecar/databaseMap/sql/postgresqlMapProvider';
import {
  type LineCheck,
  type LineCheckCounts,
  RowReadDeniedError
} from '@sidecar/databaseMap/sql/postgresqlMapRow';
import { checkLimits, measuredLine } from '@sidecar/databaseMap/sql/postgresqlScan';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { connections } from '@sidecar/platform/storage/schema';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * A PostgreSQL map's Likely lines, Scan and Add Relationship over the real relationships table: the
 * inferred lines a catalog read stores, the verdicts they keep, a Scan as one operation with Stop,
 * a line added by hand, and no value read before a Scan.
 */

const col = (name: string, type = 'integer') => ({ name, type, notNull: false });
const table = (name: string, columns: CatalogRelation['columns']): CatalogRelation => ({
  schema: 'sales',
  name,
  kind: 'table',
  estimate: 40,
  partitions: 0,
  columns
});
const pk = (t: string): CatalogIndex => ({
  schema: 'sales',
  table: t,
  name: `${t}_pkey`,
  primary: true,
  unique: true,
  partial: false,
  columns: ['id']
});

const CATALOG: MapCatalog = {
  relations: [
    table('customers', [col('id'), col('name', 'text')]),
    table('regions', [col('id')]),
    table('orders', [col('id'), col('customer_id'), col('region_id'), col('note', 'text')])
  ],
  foreignKeys: [],
  indexes: [pk('customers'), pk('regions'), pk('orders')],
  capped: []
};

const CUSTOMER = likelyId('sales.orders', 'customer_id', 'sales.customers', 'id');
const REGION = likelyId('sales.orders', 'region_id', 'sales.regions', 'id');

/**
 * A store and an operations model, with no app around them: a unit file that builds the whole app
 * loads every query module into the unit suite's coverage floors.
 */
let app: {
  db: ReturnType<typeof createTestDatabase>['db'];
  operationsModel: OperationsModel;
  cleanup: () => void;
};
const connectionId = 'pg';
beforeEach(() => {
  const store = createTestDatabase('pg-likely');
  const now = new Date();
  store.db
    .insert(connections)
    .values({
      id: connectionId,
      name: 'pg',
      uri: 'mongodb://unused',
      createdAt: now,
      updatedAt: now
    })
    .run();
  app = {
    db: store.db,
    operationsModel: new OperationsModel(),
    cleanup: () => {
      store.sqlite.close();
      cleanupTestDatabase(store.path);
    }
  };
});
afterEach(() => app.cleanup());

type Check = (check: LineCheck, signal?: AbortSignal) => Promise<LineCheckCounts>;

function setup(
  options: { catalog?: () => MapCatalog; check?: Check; clock?: { now: number } } = {}
) {
  const repository = new DatabaseMapRepository(app.db);
  const checks: { check: LineCheck; limits: { rows: number; values: number } }[] = [];
  const pushes: string[] = [];
  let reads = 0;
  let rowReadCount = 0;
  let catalog = options.catalog ?? (() => CATALOG);
  const provider = createPostgresqlMapProvider({
    readCatalog: async () => {
      reads++;
      return catalog();
    },
    readRow: async () => {
      rowReadCount++;
      throw new Error('No row read in these cases');
    },
    checkLine: async (_id, _db, check, limits, signal) => {
      checks.push({ check, limits });
      return (
        options.check ?? (async () => ({ sampled: 200, present: 180, tested: 20, matched: 20 }))
      )(check, signal);
    },
    repository,
    hiddenFindingIds: () => new Set(),
    operations: app.operationsModel,
    broadcast: (id, db) => pushes.push(`${id}/${db}`),
    now: () => options.clock?.now ?? Date.parse('2026-10-22T18:00:00.000Z')
  });
  return {
    provider,
    repository,
    checks,
    pushes,
    reads: () => reads,
    rowReads: () => rowReadCount,
    setCatalog: (next: () => MapCatalog) => {
      catalog = next;
    }
  };
}

const target = () => ({ connectionId, dbName: 'shop' });
const lineOf = (lines: DatabaseMapRelationship[], id: string) =>
  lines.find(
    (line) =>
      likelyId(
        line.source.collection,
        line.source.path,
        line.target.collection,
        line.target.path
      ) === id
  );
const settled = async () => {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('the Likely lines of a PostgreSQL map', () => {
  it('a catalog read stores the inferred lines, with no value read', async () => {
    const { provider, repository, checks } = setup();
    const map = await provider.map(target());
    const customer = lineOf(map.relationships, CUSTOMER);
    expect(customer).toMatchObject({
      tier: 'likely',
      origin: 'scan',
      verdict: null,
      source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id'] },
      target: { collection: 'sales.customers', path: 'id', columns: ['id'] },
      evidence: { valuesUnknown: 'not-checked', nameMatch: 'exact' }
    });
    expect(map.scan?.found).toEqual({ verified: 0, likely: 2 });
    expect(await repository.listRelationships(connectionId, 'shop')).toHaveLength(2);
    // The hints link no Likely line, but they name it for Confirm.
    const hints = await provider.hints?.(target());
    expect(hints?.relationships.map((hint) => hint.shown)).toEqual(['likely', 'likely']);
    expect(checks).toEqual([]);
  });

  it('a read keeps a stored line and its verdict; a line the catalog drops goes unless judged', async () => {
    const { provider, repository, setCatalog } = setup();
    await provider.map(target());
    const stored = await repository.listRelationships(connectionId, 'shop');
    const customer = stored.find((line) => line.source.path === 'customer_id')!;
    const region = stored.find((line) => line.source.path === 'region_id')!;
    await repository.setVerdict(customer.id, 'dismissed', 'user', Date.now());
    // The catalog declares the region key now, and drops `customer_id`.
    setCatalog(() => ({
      ...CATALOG,
      relations: CATALOG.relations.map((r) =>
        r.name === 'orders'
          ? { ...r, columns: r.columns.filter((c) => c.name !== 'customer_id') }
          : r
      ),
      foreignKeys: [
        {
          name: 'orders_region_fk',
          schema: 'sales',
          table: 'orders',
          targetSchema: 'sales',
          targetTable: 'regions',
          columns: [{ name: 'region_id', type: 'integer' }],
          targetColumns: [{ name: 'id', type: 'integer' }]
        }
      ]
    }));
    const map = await provider.map(target());
    const left = await repository.listRelationships(connectionId, 'shop');
    expect(left.map((line) => [line.id, line.verdict])).toEqual([[customer.id, 'dismissed']]);
    expect(left.some((line) => line.id === region.id)).toBe(false);
    // The declared line shows; the dismissed one's column is gone, so it is no line.
    expect(map.relationships.map((line) => line.origin)).toEqual(['catalog']);
  });

  it('a confirmed line links in a result; a dismissed one does not', async () => {
    const { provider, repository } = setup();
    await provider.map(target());
    const stored = await repository.listRelationships(connectionId, 'shop');
    await repository.setVerdict(stored[0]!.id, 'confirmed', 'user', Date.now());
    await repository.setVerdict(stored[1]!.id, 'dismissed', 'user', Date.now());
    const hints = await provider.hints?.(target());
    expect(hints?.relationships.map((hint) => [hint.id, hint.shown])).toEqual([
      [stored[0]!.id, 'confirmed']
    ]);
  });
});

describe('the Scan of Likely lines', () => {
  it('checks each line in one bounded statement and moves it by the values', async () => {
    const { provider, checks, pushes } = setup({
      check: async (check) =>
        check.column === 'customer_id'
          ? { sampled: 200, present: 190, tested: 20, matched: 20 }
          : { sampled: 200, present: 200, tested: 20, matched: 1 }
    });
    await provider.map(target());
    const started = await provider.startScan(target(), {
      options: { ...DEFAULT_SCAN_OPTIONS, sampleSize: 50 },
      tabId: 'map-tab'
    });
    expect(started.alreadyRunning).toBe(false);
    await settled();
    expect(checks.map((c) => [c.check.column, c.check.target.name, c.check.sameFamily])).toEqual([
      ['customer_id', 'customers', true],
      ['region_id', 'regions', true]
    ]);
    expect(checks[0]?.limits).toEqual({ values: 50, rows: 500 });
    const map = await provider.map(target());
    expect(lineOf(map.relationships, CUSTOMER)).toMatchObject({
      tier: 'verified',
      evidence: {
        values: { tested: 20, matched: 20, valueType: 'integer' },
        presence: { documents: 190, sampled: 200 }
      }
    });
    // 1 of 20 refutes the line: it stays as Possible, so the next read does not raise it.
    expect(lineOf(map.relationships, REGION)?.tier).toBe('possible');
    const again = await provider.map(target());
    expect(lineOf(again.relationships, REGION)?.tier).toBe('possible');
    expect(app.operationsModel.getAll()).toContainEqual(
      expect.objectContaining({ kind: 'databaseMap', status: 'completed', tabId: 'map-tab' })
    );
    expect(pushes.length).toBeGreaterThan(0);
    // A verified line links in a result.
    const hints = await provider.hints?.(target());
    expect(
      hints?.relationships.find((hint) => hint.target.collection === 'sales.customers')?.shown
    ).toBe('verified');
  });

  it('Stop and the close of its tab end a Scan; the map reads no catalog while it runs', async () => {
    let release: () => void = () => {};
    const { provider, checks, reads } = setup({
      check: (_check, signal) =>
        new Promise((resolve, reject) => {
          release = () => resolve({ sampled: 1, present: 1, tested: 1, matched: 1 });
          signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    });
    await provider.map(target());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS, tabId: 'map-tab' });
    await settled();
    expect(provider.isScanning?.(target())).toBe(true);
    const before = reads();
    const during = await provider.map(target());
    expect(reads()).toBe(before);
    expect(during.scan).toMatchObject({
      status: 'running',
      progress: { collectionsDone: 0, collectionsTotal: 2, current: { path: 'customer_id' } }
    });
    expect(await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS })).toMatchObject({
      alreadyRunning: true
    });
    expect(provider.stopScan?.(target())).toBe(true);
    await settled();
    expect(provider.isScanning?.(target())).toBe(false);
    expect(checks).toHaveLength(1);
    // The line the Stop cut short keeps what it had: no failed check is stored for it.
    const stopped = await provider.map(target());
    expect(lineOf(stopped.relationships, CUSTOMER)?.evidence?.valuesUnknown).toBe('not-checked');
    // The map says so after the run, with nothing left to resume.
    expect(stopped.scan).toMatchObject({ status: 'stopped', remaining: 0 });
    expect(app.operationsModel.getAll()).toContainEqual(
      expect.objectContaining({ kind: 'databaseMap', status: 'cancelled' })
    );
    // The close of the scan's tab stops the next one the same way.
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS, tabId: 'map-tab' });
    await settled();
    expect(app.operationsModel.stopByTabId('map-tab')).toBeGreaterThan(0);
    await settled();
    expect(provider.isScanning?.(target())).toBe(false);
    release();
  });

  it("the map reports the last Scan's options, so a new map tab opens with them", async () => {
    const { provider } = setup({
      check: async () => ({ sampled: 1, present: 1, tested: 1, matched: 1 })
    });
    expect((await provider.map(target())).scan?.options).toEqual(DEFAULT_SCAN_OPTIONS);
    const options = { sampleSize: 500, deadlineSeconds: 0, verify: true };
    await provider.startScan(target(), { options });
    await settled();
    expect(provider.isScanning?.(target())).toBe(false);
    expect((await provider.map(target())).scan?.options).toEqual(options);
    // A one-line retry with a smaller sample is not the database's setting.
    await provider.startScan(target(), {
      options: { ...options, sampleSize: 20 },
      only: ['sales.orders']
    });
    await settled();
    expect((await provider.map(target())).scan?.options).toEqual(options);
    // A restart: a new provider over the same store opens with them too.
    const restarted = setup({
      check: async () => ({ sampled: 1, present: 1, tested: 1, matched: 1 })
    });
    expect((await restarted.provider.map(target())).scan?.options).toEqual(options);
  });

  it('a line the login may not read keeps its tier and says why; a gap names it', async () => {
    const { provider } = setup({
      check: async (check) => {
        if (check.column === 'customer_id') throw new RowReadDeniedError();
        return { sampled: 1, present: 1, tested: 1, matched: 1 };
      }
    });
    await provider.map(target());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    const map = await provider.map(target());
    expect(lineOf(map.relationships, CUSTOMER)).toMatchObject({
      tier: 'likely',
      evidence: { valuesUnknown: 'unauthorized' }
    });
  });

  it('only the named tables, and never a dismissed or a judged-out line', async () => {
    const { provider, repository, checks } = setup();
    await provider.map(target());
    const stored = await repository.listRelationships(connectionId, 'shop');
    await repository.setVerdict(stored[1]!.id, 'dismissed', 'user', Date.now());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS, only: ['sales.regions'] });
    await settled();
    expect(checks).toEqual([]);
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    expect(checks.map((c) => c.check.column)).toEqual(['customer_id']);
  });
});

describe('a line added by hand', () => {
  it('is checked once, stored as a line of the user with Confirm, and pushed', async () => {
    const { provider, checks, pushes } = setup();
    await provider.map(target());
    const added = await provider.addLine({
      target: target(),
      source: { collection: 'sales.orders', path: 'note' },
      end: { collection: 'sales.customers', path: 'name' },
      origin: 'user'
    });
    expect(added).toMatchObject({
      origin: 'user',
      verdict: 'confirmed',
      source: { collection: 'sales.orders', path: 'note', columns: ['note'] },
      target: { collection: 'sales.customers', path: 'name', columns: ['name'] },
      evidence: { values: { tested: 20, matched: 20 }, nameMatch: 'none' }
    });
    expect(checks.at(-1)?.limits).toEqual(checkLimits(DEFAULT_SCAN_OPTIONS.sampleSize));
    expect(pushes.length).toBeGreaterThan(0);
    const map = await provider.map(target());
    expect(map.relationships.some((line) => line.id === added?.id)).toBe(true);
  });

  it('a Likely line added by hand keeps its row and gets Confirm; a column not in the map is refused', async () => {
    const { provider, repository } = setup();
    await provider.map(target());
    const before = await repository.listRelationships(connectionId, 'shop');
    const added = await provider.addLine({
      target: target(),
      source: { collection: 'sales.orders', path: 'customer_id' },
      end: { collection: 'sales.customers', path: 'id' },
      origin: 'user'
    });
    expect(added?.id).toBe(before.find((line) => line.source.path === 'customer_id')?.id);
    expect(added).toMatchObject({ origin: 'scan', verdict: 'confirmed', tier: 'verified' });
    const error = await rejection<{ code: string }>(
      provider.addLine({
        target: target(),
        source: { collection: 'sales.orders', path: 'nope' },
        end: { collection: 'sales.customers', path: 'id' },
        origin: 'user'
      })
    );
    expect(error.code).toBe('BAD_REQUEST');
  });
});

describe('the evidence of one check', () => {
  const item = {
    line: {
      id: 'x',
      source: { collection: 'sales.orders', path: 'customer_id' },
      target: { collection: 'sales.customers', path: 'code' },
      tier: 'likely' as const,
      score: 35,
      evidence: null,
      verdict: null,
      origin: 'scan' as const,
      updatedAt: 'x'
    },
    check: {
      source: { schema: 'sales', name: 'orders' },
      column: 'customer_id',
      target: { schema: 'sales', name: 'customers' },
      targetColumn: 'code',
      sameFamily: false
    },
    sourceType: 'text',
    primary: false
  };

  it('values alone never verify; values the target does not hold refute the line', () => {
    const measured = measuredLine(
      item,
      { counts: { sampled: 40, present: 40, tested: 20, matched: 20 } },
      '2026-10-22T18:00:00.000Z'
    );
    expect(measured.tier).toBe('likely');
    expect(measured.evidence?.values?.checkedAt).toBe('2026-10-22T18:00:00.000Z');
    expect(
      measuredLine(
        { ...item, primary: true },
        { counts: { sampled: 40, present: 40, tested: 20, matched: 0 } },
        'x'
      ).tier
    ).toBe('possible');
  });
});

describe('the Scan of Likely lines: a check that cannot run, foreign keys, the time limit and the row cap', () => {
  const ORDERS_FK = {
    name: 'orders_region_fk',
    schema: 'sales',
    table: 'orders',
    targetSchema: 'sales',
    targetTable: 'regions',
    columns: [{ name: 'region_id', type: 'integer' }],
    targetColumns: [{ name: 'id', type: 'integer' }]
  };

  it('a check that cannot run keeps a refuted line Possible, with its values', async () => {
    let refute = true;
    const { provider } = setup({
      check: async () => {
        if (refute) return { sampled: 40, present: 40, tested: 20, matched: 0 };
        throw Object.assign(new Error('canceling statement due to statement timeout'), {
          code: '57014'
        });
      }
    });
    await provider.map(target());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    refute = false;
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    const map = await provider.map(target());
    expect(lineOf(map.relationships, CUSTOMER)).toMatchObject({
      tier: 'possible',
      evidence: { values: { tested: 20, matched: 0 } }
    });
    // The second run's gap names the time limit.
    expect(map.scan?.gaps.some((gap) => gap.kind === 'timeout')).toBe(true);
  });

  it('a column with no value to check stays Likely, with what the check read', async () => {
    const { provider } = setup({
      check: async () => ({ sampled: 30, present: 0, tested: 0, matched: 0 })
    });
    await provider.map(target());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    const map = await provider.map(target());
    expect(lineOf(map.relationships, CUSTOMER)).toMatchObject({
      tier: 'likely',
      evidence: { valuesUnknown: 'not-checked', presence: { documents: 0, sampled: 30 } }
    });
    expect(lineOf(map.relationships, CUSTOMER)?.evidence?.values).toBeUndefined();
  });

  it('a lookup by a key that only a dismissed or Possible line ends at reads nothing', async () => {
    const { provider, repository, rowReads } = setup({
      check: async (check) =>
        check.column === 'region_id'
          ? { sampled: 20, present: 20, tested: 20, matched: 0 }
          : { sampled: 20, present: 20, tested: 20, matched: 20 }
    });
    await provider.map(target());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    const signal = new AbortController().signal;
    const regions = { ...target(), collection: 'sales.regions', path: 'id', value: '1' };
    expect((await rejection<{ code: string }>(provider.follow(regions, signal))).code).toBe(
      'BAD_REQUEST'
    );
    const customer = (await repository.listRelationships(connectionId, 'shop')).find(
      (line) => line.source.path === 'customer_id'
    )!;
    await repository.setVerdict(customer.id, 'dismissed', 'user', Date.now());
    const customers = { ...regions, collection: 'sales.customers' };
    expect((await rejection<{ code: string }>(provider.follow(customers, signal))).code).toBe(
      'BAD_REQUEST'
    );
    expect(rowReads()).toBe(0);
  });

  it('a column a foreign key holds shows only the key, and takes no line by hand', async () => {
    const { provider, repository, setCatalog } = setup();
    await provider.map(target());
    const region = (await repository.listRelationships(connectionId, 'shop')).find(
      (line) => line.source.path === 'region_id'
    )!;
    // Confirmed, so the next read keeps the row.
    await repository.setVerdict(region.id, 'confirmed', 'user', Date.now());
    setCatalog(() => ({ ...CATALOG, foreignKeys: [ORDERS_FK] }));
    const map = await provider.map(target());
    expect(
      map.relationships.filter((line) => line.source.path === 'region_id').map((l) => l.origin)
    ).toEqual(['catalog']);
    const error = await rejection<{ code: string; message: string }>(
      provider.addLine({
        target: target(),
        source: { collection: 'sales.orders', path: 'region_id' },
        end: { collection: 'sales.customers', path: 'id' },
        origin: 'user'
      })
    );
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'A foreign key holds sales.orders.region_id already: it ends at sales.regions.'
    });
  });

  it('the time limit ends a Scan, and its gap stays on the map after the run', async () => {
    const clock = { now: Date.parse('2026-10-22T18:00:00.000Z') };
    const { provider, checks } = setup({
      clock,
      check: async () => {
        clock.now += 20_000;
        return { sampled: 20, present: 20, tested: 20, matched: 20 };
      }
    });
    await provider.map(target());
    await provider.startScan(target(), {
      options: { ...DEFAULT_SCAN_OPTIONS, deadlineSeconds: 10 }
    });
    await settled();
    expect(checks).toHaveLength(1);
    const map = await provider.map(target());
    expect(map.scan?.gaps).toContainEqual({
      kind: 'deadline',
      message: 'The time limit ended the scan.'
    });
  });

  it('a Scan pushes at its start and its end, and the throttle holds the rest', async () => {
    const { provider, pushes } = setup();
    await provider.map(target());
    pushes.length = 0;
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    expect(pushes).toHaveLength(2);
  });

  it('a stopped Add Relationship stores nothing', async () => {
    const { provider, repository } = setup({
      check: async () => {
        throw new Error('aborted');
      }
    });
    await provider.map(target());
    const before = await repository.listRelationships(connectionId, 'shop');
    const stop = new AbortController();
    stop.abort();
    await rejection(
      provider.addLine({
        target: target(),
        source: { collection: 'sales.orders', path: 'note' },
        end: { collection: 'sales.customers', path: 'name' },
        origin: 'user',
        signal: stop.signal
      })
    );
    expect(await repository.listRelationships(connectionId, 'shop')).toEqual(before);
  });

  it('a check reads at most 100 000 rows', () => {
    expect(checkLimits(50_000)).toEqual({ values: 50_000, rows: 100_000 });
    expect(checkLimits(100)).toEqual({ values: 100, rows: 1000 });
  });
});

describe('a Scan when a later check finds no rows or cannot run', () => {
  it('a refuted line that a later check finds empty stays Possible, with its values', async () => {
    let empty = false;
    const { provider } = setup({
      check: async () =>
        empty
          ? { sampled: 30, present: 0, tested: 0, matched: 0 }
          : { sampled: 40, present: 40, tested: 20, matched: 0 }
    });
    await provider.map(target());
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    empty = true;
    await provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    await settled();
    const map = await provider.map(target());
    expect(lineOf(map.relationships, CUSTOMER)).toMatchObject({
      tier: 'possible',
      evidence: { values: { tested: 20, matched: 0 }, presence: { documents: 0, sampled: 30 } }
    });
  });

  it('a new line whose check cannot run is scored from its name, not stored Possible', async () => {
    const { provider } = setup({
      check: async () => {
        throw Object.assign(new Error('canceling statement due to statement timeout'), {
          code: '57014'
        });
      }
    });
    await provider.map(target());
    const added = await provider.addLine({
      target: target(),
      source: { collection: 'sales.orders', path: 'note' },
      end: { collection: 'sales.customers', path: 'id' },
      origin: 'mcp'
    });
    expect(added?.evidence?.valuesUnknown).toBe('timeout');
    expect(added?.score).toBeGreaterThan(0);
  });
});

describe('Delete Map and the writes of the provider', () => {
  it('a Scan counts as running from its line read on, so a Delete Map in between waits', async () => {
    const { provider } = setup();
    await provider.map(target());
    const started = provider.startScan(target(), { options: DEFAULT_SCAN_OPTIONS });
    // The line read is in flight, and the Scan has no operation yet.
    expect(provider.isScanning?.(target())).toBe(true);
    await started;
    await settled();
    expect(provider.isScanning?.(target())).toBe(false);
  });

  it('an Add Relationship counts from its start until its line is stored', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { provider, repository } = setup({
      check: async () => {
        await gate;
        return { sampled: 200, present: 180, tested: 20, matched: 20 };
      }
    });
    await provider.map(target());
    expect(provider.isAdding?.(target())).toBe(false);
    const added = provider.addLine({
      target: target(),
      source: { collection: 'sales.orders', path: 'note' },
      end: { collection: 'sales.customers', path: 'name' },
      origin: 'user'
    });
    await settled();
    expect(provider.isAdding?.(target())).toBe(true);
    expect(provider.isAdding?.({ connectionId, dbName: 'other' })).toBe(false);
    release();
    const line = await added;
    expect(provider.isAdding?.(target())).toBe(false);
    const stored = await repository.listRelationships(connectionId, 'shop');
    expect(stored.some((row) => row.id === line?.id)).toBe(true);
  });

  it('a line keeps its rivals of the name in the relationships table', async () => {
    const other = (schema: string): CatalogRelation => ({
      ...table('customers', [col('id')]),
      schema
    });
    const { provider } = setup({
      catalog: () => ({
        relations: [
          other('crm'),
          other('billing'),
          table('orders', [col('id'), col('customer_id')])
        ],
        foreignKeys: [],
        indexes: [
          { ...pk('customers'), schema: 'crm' },
          { ...pk('customers'), schema: 'billing' },
          pk('orders')
        ],
        capped: []
      })
    });
    const map = await provider.map(target());
    const crm = map.relationships.find((line) => line.target.collection === 'crm.customers');
    expect(crm?.evidence).toMatchObject({ rivals: ['billing.customers'], rivalsByName: true });
  });
});
