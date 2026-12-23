import { afterAll, describe, expect, it } from 'bun:test';
import type { PostgresqlCatalogRequest } from '@shared/providers/postgresql/postgresqlCatalog';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { CatalogTokens } from '@sidecar/providers/catalog/catalogTokens';
import { PostgresqlCatalog } from '@sidecar/providers/postgresql/catalog/postgresqlCatalog';
import {
  compareRows,
  DATABASES_SQL,
  RELATIONS_SQL,
  ROUTINES_SQL,
  SCHEMA_ACCESS_SQL,
  SEQUENCES_SQL,
  TYPES_SQL
} from '@sidecar/providers/postgresql/catalog/postgresqlCatalogSql';
import type { PostgresqlTarget } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { PostgresqlCatalogCache } from '@sidecar/providers/postgresql/contract/postgresqlCatalogCache';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/** A test store with the profile `pg-1` at revision 2, made once for the file. */
let made: ReturnType<typeof createTestDatabase> | undefined;
function store() {
  if (made) return made;
  made = createTestDatabase('pg-catalog-unit');
  made.sqlite
    .query(
      "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('pg-1', 'postgresql', 2, 1, '{}', 'PG', NULL, 0, 0)"
    )
    .run();
  return made;
}
afterAll(() => {
  if (!made) return;
  made.sqlite.close();
  cleanupTestDatabase(made.path);
});

/**
 * The PostgreSQL catalog's page logic with a fake client: the merge of the catalog families, the
 * boundary every source reads after, a failed source, and a refused database listing. The SQL
 * itself runs on the fixture (`catalogListings.integration.test.ts`).
 */

const TARGET = {
  connectionId: 'pg-1',
  revision: 2,
  config: { database: 'shop' },
  password: 'pw',
  sshPassword: null
} as unknown as PostgresqlTarget;

type Row = { oid: string; name: string; kind: string; [key: string]: unknown };

/** A client that answers each family's statement with its rows after the bound boundary. */
function fakeCatalog(
  rowsBySql: Map<string, Row[]>,
  options: {
    fail?: string;
    deny?: boolean;
    schema?: 'usable' | 'denied' | 'missing';
    /** Runs after the read, before the listing writes. */
    afterRead?: () => void;
  } = {}
) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const databases: string[] = [];
  const client = {
    query: async ({ text, values }: { text: string; values: unknown[] }) => {
      calls.push({ sql: text, values });
      if (options.deny) throw Object.assign(new Error('permission denied'), { code: '42501' });
      if (text === options.fail) throw new Error('source failed');
      if (text === SCHEMA_ACCESS_SQL) {
        return {
          rows:
            options.schema === 'missing' ? [] : [{ usable: String(options.schema !== 'denied') }]
        };
      }
      const rows = rowsBySql.get(text) ?? [];
      const limit = values.at(-1) as number;
      const [name, kind, oid] = values.slice(-4, -1) as [
        string | null,
        string | null,
        string | null
      ];
      const after = rows
        .filter(
          (row) =>
            name === null || compareRows(row, { name, kind: kind ?? '', oid: oid ?? '0' }) > 0
        )
        .sort(compareRows);
      return { rows: after.slice(0, limit) };
    }
  };
  const cache = new PostgresqlCatalogCache(store().db);
  const catalog = new PostgresqlCatalog({
    contexts: {
      withMetadataClient: async (_target, database, _signal, read) => {
        databases.push(database);
        const result = await read(client as never);
        options.afterRead?.();
        return result;
      }
    },
    targetOf: async () => TARGET,
    revisionOf: async () => TARGET.revision,
    tokens: new CatalogTokens({ key: Buffer.alloc(32, 1) }),
    cache,
    operationsModel: new OperationsModel(),
    broadcast: () => {},
    now: () => 5
  });
  return { catalog, calls, databases, cache };
}

const SCHEMA = {
  version: 1,
  providerId: 'postgresql',
  kind: 'schema',
  database: 'sales_db',
  schema: 'app'
} as const;

const request = (over: Partial<PostgresqlCatalogRequest> = {}): PostgresqlCatalogRequest => ({
  connectionId: 'pg-1',
  providerId: 'postgresql',
  parent: SCHEMA,
  pageSize: 3,
  refresh: true,
  showSystem: false,
  ...over
});

const ROWS = new Map<string, Row[]>([
  [
    RELATIONS_SQL,
    [
      {
        oid: '10',
        name: 'b',
        kind: 'table',
        native: 'r',
        estimatedRows: '4',
        canSelectTable: 'true'
      },
      {
        oid: '11',
        name: 'd',
        kind: 'view',
        native: 'v',
        estimatedRows: null,
        canSelectTable: 'true'
      }
    ]
  ],
  [SEQUENCES_SQL, [{ oid: '12', name: 'b', kind: 'sequence' }]],
  [
    ROUTINES_SQL,
    [
      {
        oid: '30',
        name: 'a',
        kind: 'function',
        signature: 'integer',
        inputTypes: '[["pg_catalog","int4"]]'
      },
      { oid: '20', name: 'a', kind: 'function', signature: '', inputTypes: '[]' }
    ]
  ],
  [TYPES_SQL, [{ oid: '13', name: 'c', kind: 'type', native: 'e' }]]
]);

describe('PostgresqlCatalog.listChildren', () => {
  it('merges the families by name, kind and OID, and pages with the boundary of the last item', async () => {
    const { catalog, databases } = fakeCatalog(ROWS);
    const first = await catalog.listChildren(request());
    expect(first.items.map((item) => `${item.kind}:${item.name}:${item.locator.kind}`)).toEqual([
      'function:a:function',
      'function:a:function',
      'sequence:b:sequence'
    ]);
    // The OID breaks the tie of the two overloads: 20 before 30.
    expect(first.items[0]?.locator).toMatchObject({ inputTypes: [] });
    expect(first.complete).toBe(false);
    expect(databases).toEqual(['sales_db']);
    const second = await catalog.listChildren(request({ nextToken: first.nextToken ?? '' }));
    expect(second.items.map((item) => `${item.kind}:${item.name}`)).toEqual([
      'table:b',
      'type:c',
      'view:d'
    ]);
    expect(second.complete).toBe(true);
    expect(second.nextToken).toBeNull();
  });

  it('every source reads after the same boundary, with one row over the page', async () => {
    const { catalog, calls } = fakeCatalog(ROWS);
    const first = await catalog.listChildren(request());
    calls.length = 0;
    await catalog.listChildren(request({ nextToken: first.nextToken ?? '' }));
    // The schema check, then the four families.
    expect(calls[0]?.sql).toBe(SCHEMA_ACCESS_SQL);
    const sources = calls.slice(1);
    expect(sources).toHaveLength(4);
    for (const call of sources) {
      expect(call.values.slice(-4)).toEqual(['b', 'sequence', '12', 4]);
    }
  });

  it('reads only the families of the requested kinds', async () => {
    const { catalog, calls } = fakeCatalog(ROWS);
    const page = await catalog.listChildren(request({ kinds: ['view'], pageSize: 10 }));
    expect(calls.map((call) => call.sql)).toEqual([SCHEMA_ACCESS_SQL, RELATIONS_SQL]);
    expect(calls[1]?.values[1]).toEqual(['v']);
    // The fake returns the table row too; the SQL's relkind filter is what drops it on a server.
    expect(page.items.map((item) => item.name)).toContain('d');
  });

  it('a failed source fails the page: no partial mixed page', async () => {
    const { catalog } = fakeCatalog(ROWS, { fail: TYPES_SQL });
    expect((await rejection(catalog.listChildren(request()))).message).toBe('source failed');
  });

  it('a refused database listing keeps the profile database and says why', async () => {
    const { catalog, databases } = fakeCatalog(ROWS, { deny: true });
    const page = await catalog.listChildren(request({ parent: null }));
    expect(databases).toEqual(['shop']);
    expect(page.items.map((item) => item.name)).toEqual(['shop']);
    expect(page.items[0]?.locator).toEqual({
      version: 1,
      providerId: 'postgresql',
      kind: 'database',
      database: 'shop'
    });
    expect(page.listingError).toContain('refused');
    expect(page.complete).toBe(true);
  });

  it('a root error that is not a refusal fails the page, with no fallback', async () => {
    const { catalog } = fakeCatalog(ROWS, { fail: DATABASES_SQL });
    const error = await rejection(catalog.listChildren(request({ parent: null })));
    expect(error.message).toBe('source failed');
  });

  it('a refused schema list is a typed refusal, not an empty schema', async () => {
    const { catalog } = fakeCatalog(ROWS, { deny: true });
    const error = await rejection<{ code?: string }>(
      catalog.listChildren(request({ parent: { ...SCHEMA, kind: 'database' } as never }))
    );
    expect(error.code).toBe('CATALOG_ACCESS_DENIED');
  });

  it('a schema with no USAGE, or none, is refused before any object statement', async () => {
    for (const [schema, code] of [
      ['denied', 'CATALOG_ACCESS_DENIED'],
      ['missing', 'CATALOG_NOT_FOUND']
    ] as const) {
      const { catalog, calls } = fakeCatalog(ROWS, { schema });
      const error = await rejection<{ code?: string }>(catalog.listChildren(request()));
      expect(error.code).toBe(code);
      expect(calls.map((call) => call.sql)).toEqual([SCHEMA_ACCESS_SQL]);
    }
  });
});

describe('compareRows', () => {
  it('orders by UTF-8 bytes, then the kind, then the OID as a number', () => {
    const rows = [
      { name: 'é', kind: 'table', oid: '1' },
      { name: 'z', kind: 'table', oid: '1' },
      { name: 'Z', kind: 'table', oid: '1' },
      { name: 'a', kind: 'view', oid: '1' },
      { name: 'a', kind: 'table', oid: '100' },
      { name: 'a', kind: 'table', oid: '20' }
    ];
    expect(rows.sort(compareRows).map((row) => `${row.name}:${row.kind}:${row.oid}`)).toEqual([
      'Z:table:1',
      'a:table:20',
      'a:table:100',
      'a:view:1',
      'z:table:1',
      'é:table:1'
    ]);
  });
});

describe('a stopped read, the next page and a refused database list', () => {
  it('a stop that lands after the server read writes nothing and leaves the list stale', async () => {
    const stop = new AbortController();
    const { catalog } = fakeCatalog(ROWS, { afterRead: () => stop.abort(new Error('stopped')) });
    const parent = { ...SCHEMA, schema: 'm1' };
    await rejection(catalog.listChildren(request({ parent, pageSize: 50 }), stop.signal));
    const cached = await catalog.listChildren(request({ parent, refresh: false, pageSize: 50 }));
    expect(cached).toMatchObject({ items: [], coverage: 'stale' });
  });

  it('the next page of a superseded listing makes no server read', async () => {
    const { catalog, calls } = fakeCatalog(ROWS);
    const parent = { ...SCHEMA, schema: 'n8' };
    const older = await catalog.listChildren(request({ parent, pageSize: 2 }));
    await catalog.listChildren(request({ parent, pageSize: 2 }));
    const before = calls.length;
    const error = await rejection<{ code?: string }>(
      catalog.listChildren(request({ parent, pageSize: 2, nextToken: older.nextToken ?? '' }))
    );
    expect(error.code).toBe('CATALOG_TOKEN_INVALID');
    expect(calls.length).toBe(before);
  });

  it('a refused database list leaves the root list stale in the cache', async () => {
    const { catalog } = fakeCatalog(ROWS, { deny: true });
    await catalog.listChildren(request({ parent: null }));
    const cached = await catalog.listChildren(request({ parent: null, refresh: false }));
    expect(cached.coverage).toBe('stale');
  });
});
