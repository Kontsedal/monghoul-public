import { describe, expect, it } from 'bun:test';
import type {
  DatabaseMapCollection,
  DatabaseMapRelationship,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import { isSoleLikely } from '@shared/databaseMap/databaseMapScoring';
import { DatabaseMapModel } from '@sidecar/databaseMap/databaseMapModel';
import type { ScanRow } from '@sidecar/databaseMap/databaseMapRepository';
import { createSqlMapProvider, type SqlMapEngine } from '@sidecar/databaseMap/sql/sqlMapProvider';
import { OperationsModel } from '@sidecar/operations/operationsModel';

/**
 * A Likely reference that is the only candidate for its field links in a result before a person
 * confirms it. `isSoleLikely` is the rule, `getHints` and the SQL provider's `hints` mark it as
 * `sole`, and ClickHouse marks none.
 */

const EVIDENCE: RelationshipEvidence = {
  rivals: [],
  rivalsChecked: 2,
  nameMatch: 'exact',
  sourceTypes: { ObjectId: 10 },
  queryUses: 0,
  querySources: [],
  dbRef: false,
  presence: { documents: 10, sampled: 10 }
};

function line(
  id: string,
  from: string,
  to: string,
  more: Partial<DatabaseMapRelationship> = {}
): DatabaseMapRelationship {
  const [sc = '', sp = ''] = from.split('.');
  const [tc = '', tp = ''] = to.split('.');
  return {
    id,
    source: { collection: sc, path: sp },
    target: { collection: tc, path: tp },
    tier: 'likely',
    score: 60,
    evidence: EVIDENCE,
    verdict: null,
    origin: 'scan',
    updatedAt: '2026-12-07T10:00:00.000Z',
    ...more
  };
}

describe('the sole Likely rule', () => {
  const likely = line('a', 'orders.customerId', 'customers._id');

  it('a Likely line with no rival and no second candidate is sole', () => {
    expect(isSoleLikely(likely, [likely, line('b', 'orders.productId', 'products._id')])).toBe(
      true
    );
  });

  it('a rival in its evidence makes it not sole', () => {
    const rival = { ...likely, evidence: { ...EVIDENCE, rivals: ['clients'] } };
    expect(isSoleLikely(rival, [rival])).toBe(false);
  });

  it('a second candidate from the same field, in any tier, Possible included, makes it not sole', () => {
    for (const tier of ['possible', 'likely', 'verified'] as const) {
      const other = line('b', 'orders.customerId', 'clients._id', { tier });
      expect(isSoleLikely(likely, [likely, other])).toBe(false);
    }
  });

  it('a dismissed second candidate does not count', () => {
    const other = line('b', 'orders.customerId', 'clients._id', {
      tier: 'possible',
      verdict: 'dismissed'
    });
    expect(isSoleLikely(likely, [likely, other])).toBe(true);
  });

  it('the same field name in another collection is not a second candidate', () => {
    expect(isSoleLikely(likely, [likely, line('b', 'invoices.customerId', 'clients._id')])).toBe(
      true
    );
  });

  it("an assistant's line still needs a person's Confirm", () => {
    const mcp = { ...likely, origin: 'mcp' as const };
    expect(isSoleLikely(mcp, [mcp])).toBe(false);
  });

  it('a line with a verdict, of another tier, or with no evidence is not sole', () => {
    for (const other of [
      { ...likely, verdict: 'confirmed' as const },
      { ...likely, verdict: 'dismissed' as const },
      { ...likely, tier: 'verified' as const },
      { ...likely, tier: 'possible' as const },
      { ...likely, evidence: null }
    ]) {
      expect(isSoleLikely(other, [other])).toBe(false);
    }
  });

  it('a SQL line compares the columns of its source: a key of two columns is another field', () => {
    const one = {
      ...line('a', 'x.y', 'z.w'),
      source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id'] }
    };
    const two = {
      ...line('b', 'x.y', 'z.w'),
      source: {
        collection: 'sales.orders',
        path: 'customer_id',
        columns: ['customer_id', 'region']
      }
    };
    expect(isSoleLikely(one, [one, two])).toBe(true);
    const same = { ...two, source: { ...one.source } };
    expect(isSoleLikely(one, [one, same])).toBe(false);
  });
});

describe('getHints marks a sole Likely hint', () => {
  function model(relationships: DatabaseMapRelationship[], collections: string[]) {
    return new DatabaseMapModel({
      repository: {
        listRelationships: async () => relationships,
        latestScan: async () => null
      } as never,
      operationsModel: {} as never,
      catalogModel: {
        getDbSchemas: async () => collections.map((collectionName) => ({ collectionName }))
      } as never,
      refreshCollections: async () => {},
      favoriteQueriesModel: {} as never,
      operationLogsModel: {} as never
    });
  }
  const NAMES = ['orders', 'customers', 'clients', 'products', 'coupons'];

  it('sets `sole` on a sole Likely hint, keeps `shown`, and sets nothing on the others', async () => {
    const hints = await model(
      [
        line('sole', 'orders.customerId', 'customers._id'),
        line('two-a', 'orders.couponId', 'coupons._id'),
        line('two-b', 'orders.couponId', 'clients._id', { tier: 'possible' }),
        line('verified', 'orders.productId', 'products._id', { tier: 'verified' }),
        line('mcp', 'customers.referredBy', 'customers._id', { origin: 'mcp' })
      ],
      NAMES
    ).getHints('c1', 'shop');
    const byId = new Map(hints.relationships.map((h) => [h.id, h]));
    expect(byId.get('sole')).toMatchObject({ shown: 'likely', sole: true });
    expect(byId.get('two-a')?.shown).toBe('likely');
    expect(byId.get('two-a')?.sole).toBeUndefined();
    // The Possible line is no hint, but it is still the second candidate.
    expect(byId.has('two-b')).toBe(false);
    expect(byId.get('verified')?.sole).toBeUndefined();
    expect(byId.get('mcp')).toMatchObject({ shown: 'likely' });
    expect(byId.get('mcp')?.sole).toBeUndefined();
  });

  it('a line to a collection the tree no longer lists is no second candidate', async () => {
    const hints = await model(
      [
        line('sole', 'orders.customerId', 'customers._id'),
        line('gone', 'orders.customerId', 'customers_old._id')
      ],
      NAMES
    ).getHints('c1', 'shop');
    expect(hints.relationships).toEqual([expect.objectContaining({ id: 'sole', sole: true })]);
  });
});

describe("the SQL provider's sole hints", () => {
  const node = (name: string, fields: string[]): DatabaseMapCollection => ({
    name,
    group: 'app',
    relation: { schema: 'app', name: name.split('.')[1] ?? name },
    kind: 'table',
    status: 'done',
    fields: fields.map((path) => ({ path, depth: 0, type: 'integer', optional: false }))
  });
  const COLLECTIONS = [
    node('app.posts', ['id', 'author_id', 'editor_id']),
    node('app.users', ['id']),
    node('app.people', ['id'])
  ];

  function provider(uniqueKeys: boolean, stored: DatabaseMapRelationship[]) {
    const rows: ScanRow[] = [];
    const engine: SqlMapEngine = {
      providerId: uniqueKeys ? 'postgresql' : 'clickhouse',
      displayName: 'Test',
      readMap: async () => ({
        parts: { collections: COLLECTIONS, relationships: [], findings: [], gaps: [] },
        primaryKeys: { 'app.users': 'id', 'app.people': 'id' },
        likely: stored
      }),
      comparesNatively: () => true,
      unknownOf: () => 'error',
      uniqueKeys
    };
    return createSqlMapProvider(engine, {
      readRow: async () => ({ columns: [], row: null }),
      checkLine: async () => {
        throw new Error('No check in these cases');
      },
      repository: {
        latestScan: async () => rows.at(-1) ?? null,
        insertScan: async (row) => {
          rows.push(row as ScanRow);
        },
        updateScan: async () => {},
        deleteScans: async () => 0,
        listRelationships: async () => stored,
        getRelationship: async () => null,
        upsertMeasured: async () => {},
        addRelationship: async () => '',
        deleteRelationship: async () => {}
      },
      hiddenFindingIds: () => new Set(),
      operations: new OperationsModel(),
      broadcast: () => {},
      now: () => Date.parse('2026-12-07T10:00:00.000Z')
    });
  }
  // A SQL node key holds a dot, so each end is set here rather than split from one string.
  const sqlLine = (id: string, column: string, table: string, more = {}) => ({
    ...line(id, 'x.y', 'z.w', more),
    source: { collection: 'app.posts', path: column },
    target: { collection: table, path: 'id' }
  });
  const STORED = [
    sqlLine('author', 'author_id', 'app.users'),
    sqlLine('editor-a', 'editor_id', 'app.users'),
    sqlLine('editor-b', 'editor_id', 'app.people', { tier: 'possible' })
  ];

  it('PostgreSQL and SQLite mark a sole Likely line, and not one with a second candidate', async () => {
    const hints = await provider(true, STORED).hints?.({ connectionId: 'pg', dbName: 'shop' });
    const byId = new Map(hints?.relationships.map((h) => [h.id, h]));
    expect(byId.get('author')).toMatchObject({ shown: 'likely', sole: true });
    expect(byId.get('editor-a')?.shown).toBe('likely');
    expect(byId.get('editor-a')?.sole).toBeUndefined();
  });

  it('ClickHouse marks none: only a person makes a ClickHouse link', async () => {
    const hints = await provider(false, STORED).hints?.({ connectionId: 'ch', dbName: 'shop' });
    expect(hints?.relationships.find((h) => h.id === 'author')).toMatchObject({ shown: 'likely' });
    expect(hints?.relationships.some((h) => h.sole)).toBe(false);
  });

  it('follows a sole Likely line to the row its key names', async () => {
    const read = await provider(true, STORED).follow(
      {
        connectionId: 'pg',
        dbName: 'shop',
        collection: 'app.users',
        path: 'id',
        columns: ['id'],
        value: ['7']
      },
      new AbortController().signal
    );
    expect(read.document).toBeNull();
  });
});
