import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type {
  PostgresqlCatalogItem,
  PostgresqlCatalogPage,
  PostgresqlCatalogRequest
} from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlSchemaObjectKind } from '@shared/providers/postgresql/postgresqlLocator';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureRole,
  type FixtureServer,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The PostgreSQL catalog's listings on the fixture. Each listing goes through
 * `providerCatalog.listChildren` on a saved profile, on PostgreSQL 15, 18 and through the pooler.
 */

const up = await postgresFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-catalog-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: { code?: string } };
type Parent = PostgresqlCatalogRequest['parent'];

async function profile(
  server: FixtureServer = 'pg18',
  role: FixtureRole = 'reader',
  database: string = FIXTURE_DATABASE
) {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database,
    username: FIXTURE_ROLES[role].user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `${server}-${role}-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES[role].password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const database = (name = FIXTURE_DATABASE) =>
  ({ version: 1, providerId: 'postgresql', kind: 'database', database: name }) as const;
const schema = (name: string) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind: 'schema',
    database: FIXTURE_DATABASE,
    schema: name
  }) as const;

function list(
  connectionId: string,
  parent: Parent,
  options: {
    pageSize?: number;
    nextToken?: string;
    showSystem?: boolean;
    kinds?: PostgresqlSchemaObjectKind[];
    /** `false` reads the cache only; the listings here read the server by default. */
    refresh?: boolean;
  } = {}
): Promise<PostgresqlCatalogPage> {
  return app.caller.providerCatalog
    .listChildren({
      connectionId,
      providerId: 'postgresql',
      parent,
      pageSize: options.pageSize ?? 200,
      refresh: options.refresh ?? true,
      showSystem: options.showSystem ?? false,
      ...(options.nextToken ? { nextToken: options.nextToken } : {}),
      ...(options.kinds ? { kinds: options.kinds } : {})
    })
    .then((page) => {
      // A PostgreSQL request answers PostgreSQL's page: the route's output is every engine's.
      if (!('providerId' in page) || page.providerId !== 'postgresql') {
        throw new Error('a PostgreSQL listing answered a MongoDB page');
      }
      return page;
    });
}

/** Every page of a listing, through its tokens. */
async function listAll(
  connectionId: string,
  parent: Parent,
  options: Parameters<typeof list>[2] = {}
): Promise<{ items: PostgresqlCatalogItem[]; pages: number }> {
  const items: PostgresqlCatalogItem[] = [];
  let nextToken: string | undefined;
  let pages = 0;
  do {
    const page = await list(connectionId, parent, {
      ...options,
      ...(nextToken ? { nextToken } : {})
    });
    items.push(...page.items);
    pages++;
    expect(page.complete).toBe(page.nextToken === null);
    nextToken = page.nextToken ?? undefined;
  } while (nextToken);
  return { items, pages };
}

const names = (items: PostgresqlCatalogItem[]) => items.map((item) => `${item.kind}:${item.name}`);

/** What the reader lists in the schema `catalog`, in the listing's order. */
const CATALOG_SCHEMA = [
  'type:Quoted Type',
  'function:area',
  'function:area',
  'function:area',
  'function:area',
  'table:columns_only',
  'sequence:counter',
  'type:mood',
  'function:no_args',
  'type:pair',
  'table:parted',
  'table:plain',
  'materialized-view:plain_mat',
  'view:plain_view',
  'type:positive',
  'foreign-table:remote_orders',
  'procedure:touch',
  'procedure:touch_out'
];

describe.skipIf(!up)('the database and schema listings', () => {
  it('the root lists the databases the role may connect to', async () => {
    const reader = await profile();
    const root = await list(reader, null);
    // `postgres` keeps PUBLIC's CONNECT; the second database does not.
    expect(root.items.map((item) => item.name)).toEqual([
      'monghoul_koi8_test',
      FIXTURE_DATABASE,
      'postgres'
    ]);
    expect(root.items.find((item) => item.name === FIXTURE_DATABASE)).toMatchObject({
      kind: 'database',
      parentKey: 'root',
      hasChildren: true,
      locator: database()
    });
    expect(root.complete).toBe(true);
    const admin = await profile('pg18', 'admin');
    const all = (await list(admin, null)).items.map((item) => item.name);
    expect(all).toEqual([
      'monghoul_koi8_test',
      'monghoul_provider_other',
      FIXTURE_DATABASE,
      'postgres'
    ]);
  });

  it('a database lists the schemas with USAGE; the system ones only with showSystem', async () => {
    const reader = await profile();
    const schemas = (await list(reader, database())).items.map((item) => item.name);
    // C order: upper case before lower case.
    expect(schemas).toEqual([
      'MiXeD',
      'a.b',
      'bulk',
      'catalog',
      'describe',
      'overload',
      'pgdata',
      'public',
      'sales'
    ]);
    const withSystem = await list(reader, database(), { showSystem: true });
    const system = withSystem.items.filter(
      (item) => item.metadata.kind === 'schema' && item.metadata.system
    );
    expect(system.map((item) => item.name)).toEqual(
      expect.arrayContaining(['information_schema', 'pg_catalog'])
    );
    expect(withSystem.items.find((item) => item.name === 'pgdata')?.metadata).toEqual({
      kind: 'schema',
      system: false
    });
  });

  it('a role with no USAGE does not see a schema; USAGE with no SELECT lists an empty schema', async () => {
    const reader = await profile();
    expect((await list(reader, database())).items.some((item) => item.name === 'hidden')).toBe(
      false
    );
    const partial = await profile('pg18', 'partial');
    const schemas = (await list(partial, database())).items.map((item) => item.name);
    expect(schemas).toContain('catalog');
    const objects = await list(partial, schema('catalog'), { kinds: ['table', 'view'] });
    expect(objects.items).toEqual([]);
    expect(objects.complete).toBe(true);
  });
});

describe.skipIf(!up)('a schema listing', () => {
  it('lists every kind in one order on 15, 18 and the pooler', async () => {
    for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
      const reader = await profile(server);
      const page = await list(reader, schema('catalog'));
      expect(names(page.items)).toEqual(CATALOG_SCHEMA);
      expect(page.complete).toBe(true);
    }
  });

  it('overloads keep distinct locators by their input types; no OUT parameter is one', async () => {
    const reader = await profile();
    const items = (await list(reader, schema('catalog'), { kinds: ['function', 'procedure'] }))
      .items;
    const area = items.filter((item) => item.name === 'area');
    expect(new Set(area.map((item) => item.id)).size).toBe(4);
    const inputs = area.map((item) =>
      item.locator.kind === 'function'
        ? item.locator.inputTypes.map((t) => `${t.schema}.${t.name}`)
        : null
    );
    expect(inputs).toEqual(
      expect.arrayContaining([
        ['pg_catalog.int4'],
        ['pg_catalog.int4', 'pg_catalog.int4'],
        ['catalog.Quoted Type'],
        ['pg_catalog._int4', 'catalog.pair']
      ])
    );
    // A procedure's OUT parameter is not part of its input types.
    const touchOut = items.find((item) => item.name === 'touch_out');
    expect(touchOut?.locator).toMatchObject({
      kind: 'procedure',
      inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
    });
    const noArgs = items.find((item) => item.name === 'no_args');
    expect(noArgs?.locator).toMatchObject({ kind: 'function', inputTypes: [] });
    expect(noArgs?.metadata).toEqual({ kind: 'function', signature: '' });
    // Aggregates and functions the role cannot execute are not listed.
    expect(items.some((item) => item.name === 'total_sum' || item.name === 'denied')).toBe(false);
  });

  it('marks a partitioned table, a column-only grant and the estimates', async () => {
    const reader = await profile();
    const items = (await list(reader, schema('catalog'), { kinds: ['table'] })).items;
    const byName = new Map(items.map((item) => [item.name, item.metadata]));
    // Only a database and a schema have children.
    expect(items.every((item) => item.hasChildren === false)).toBe(true);
    expect(byName.get('parted')).toMatchObject({ partitioned: true, estimatedRows: null });
    expect(byName.get('columns_only')).toMatchObject({ canSelectTable: false });
    expect(byName.get('plain')).toMatchObject({ canSelectTable: true, partitioned: false });
    // A partition the role cannot read is not listed.
    expect(byName.has('parted_2026')).toBe(false);
  });

  it('equal names in two schemas have different locators and IDs', async () => {
    const reader = await profile();
    const pub = (await list(reader, schema('public'), { kinds: ['table'] })).items.find(
      (item) => item.name === 'orders'
    );
    const sales = (await list(reader, schema('sales'), { kinds: ['table'] })).items.find(
      (item) => item.name === 'orders'
    );
    expect(pub && sales).toBeTruthy();
    expect(pub?.id).not.toBe(sales?.id);
    expect(pub?.parentKey).not.toBe(sales?.parentKey);
  });

  it('dots, quotes, spaces, case and Unicode stay as stored', async () => {
    const reader = await profile();
    expect((await list(reader, schema('a.b'))).items.map((item) => item.name)).toEqual([
      'has space "and quote"'
    ]);
    const mixed = await list(reader, schema('MiXeD'));
    // C order on UTF-8 bytes: "O" < "o" < "Ü".
    expect(mixed.items.map((item) => item.name)).toEqual(['Orders', 'orders', 'Ünïcode ✓']);
    expect(mixed.items[2]?.locator).toEqual({
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: FIXTURE_DATABASE,
      schema: 'MiXeD',
      name: 'Ünïcode ✓'
    });
  });
});

describe.skipIf(!up)('pages and tokens', () => {
  it('a kind group reads only its kind, after hundreds of others', async () => {
    const reader = await profile();
    const views = await list(reader, schema('bulk'), { kinds: ['view'] });
    expect(names(views.items)).toEqual(['view:u_view']);
    expect(views.complete).toBe(true);
  });

  it('a mixed listing pages with no repeat and no gap', async () => {
    const reader = await profile();
    const first = await list(reader, schema('bulk'));
    expect(first.items).toHaveLength(200);
    expect(first.items.every((item) => item.kind === 'table')).toBe(true);
    expect(first.complete).toBe(false);
    const all = await listAll(reader, schema('bulk'));
    expect(all.pages).toBe(2);
    expect(all.items).toHaveLength(211);
    expect(all.items.at(-1)?.name).toBe('u_view');
    const small = await listAll(reader, schema('catalog'), { pageSize: 3 });
    expect(names(small.items)).toEqual(CATALOG_SCHEMA);
    expect(new Set(small.items.map((item) => item.id)).size).toBe(CATALOG_SCHEMA.length);
  });

  it('a token continues only its own listing', async () => {
    const reader = await profile();
    const first = await list(reader, schema('bulk'), { kinds: ['table'], pageSize: 5 });
    const token = first.nextToken;
    if (!token) throw new Error('expected a next page');
    const refused = async (
      options: Parameters<typeof list>[2],
      parent: Parent = schema('bulk')
    ) => {
      const error = await rejection<TrpcError>(
        list(reader, parent, { ...options, nextToken: token })
      );
      expect(error.code).toBe('BAD_REQUEST');
      expect(error.cause?.code).toBe('CATALOG_TOKEN_INVALID');
    };
    await refused({ kinds: ['view'] });
    await refused({ kinds: ['table'], showSystem: true });
    await refused({ kinds: ['table'] }, schema('catalog'));
    const [body, mac] = token.split('.') as [string, string];
    const other = await profile();
    const error = await rejection<TrpcError>(
      list(other, schema('bulk'), { kinds: ['table'], nextToken: token })
    );
    expect(error.cause?.code).toBe('CATALOG_TOKEN_INVALID');
    const tampered = await rejection<TrpcError>(
      list(reader, schema('bulk'), { kinds: ['table'], nextToken: `${body}x.${mac}` })
    );
    expect(tampered.cause?.code).toBe('CATALOG_TOKEN_INVALID');
    // The token still works for its own listing.
    const second = await list(reader, schema('bulk'), {
      kinds: ['table'],
      pageSize: 5,
      nextToken: token
    });
    expect(second.items[0]?.name).toBe('t_005');
  });

  it('a profile edit that raises the revision ends the listing', async () => {
    const reader = await profile();
    const first = await list(reader, schema('bulk'), { kinds: ['table'], pageSize: 5 });
    const view = await app.caller.providerProfiles.get({ connectionId: reader });
    if (view.availability !== 'available' || view.providerId !== 'postgresql')
      throw new Error('no profile');
    await app.caller.providerProfiles.update({
      connectionId: reader,
      expectedConfigRevision: view.configRevision,
      profile: {
        providerId: 'postgresql',
        name: view.name,
        color: view.color,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: { ...view.config, resultCap: 500 },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    const error = await rejection<TrpcError>(
      list(reader, schema('bulk'), {
        kinds: ['table'],
        pageSize: 5,
        nextToken: first.nextToken ?? ''
      })
    );
    expect(error.cause?.code).toBe('CATALOG_TOKEN_INVALID');
    expect(error.message).toContain('changed');
  });
});

describe.skipIf(!up)('the route', () => {
  it('a PostgreSQL request on a MongoDB profile is refused, and a MongoDB request on a PostgreSQL one', async () => {
    const mongo = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    const wrong = await rejection<TrpcError>(list(mongo, null));
    expect(wrong.code).toBe('BAD_REQUEST');
    const reader = await profile();
    const other = await rejection<TrpcError>(
      app.caller.providerCatalog.listChildren({
        connectionId: reader,
        parent: null,
        refresh: false,
        pageSize: 10
      })
    );
    expect(other.cause?.code).toBe('PROVIDER_UNAVAILABLE');
  });

  it('an unknown profile is NOT_FOUND', async () => {
    const error = await rejection<TrpcError>(list('no-such-profile', null));
    expect(error.code).toBe('NOT_FOUND');
  });
});

describe.skipIf(!up)('the order on a database of another encoding', () => {
  it('orders by the UTF-8 bytes of the name, not the database bytes', async () => {
    const admin = await profile('pg18', 'admin');
    const koi8 = {
      version: 1,
      providerId: 'postgresql',
      kind: 'database',
      database: 'monghoul_koi8_test'
    } as const;
    // KOI8-R bytes put `ю` (0xC0) before `а` (0xC1); UTF-8 bytes put `а` first.
    const schemas = (await list(admin, koi8)).items.map((item) => item.name);
    expect(schemas).toEqual(['public', 'а', 'ю']);
    const paged = await listAll(admin, koi8, { pageSize: 1 });
    expect(paged.items.map((item) => item.name)).toEqual(['public', 'а', 'ю']);
  });
});

describe.skipIf(!up)('listing edge cases', () => {
  it('no function on the role search_path runs in a listing or a test', async () => {
    const trapped = await profile('pg18', 'trapped');
    // The schema statement calls `left`, the object statements `convert_to`.
    const schemas = (await list(trapped, database())).items.map((item) => item.name);
    expect(schemas).toContain('catalog');
    const objects = await list(trapped, schema('catalog'), { kinds: ['function'] });
    expect(objects.items.some((item) => item.name === 'area')).toBe(true);
    // The test route's identity query names `current_database`.
    const view = await app.caller.providerProfiles.get({ connectionId: trapped });
    if (view.availability !== 'available' || view.providerId !== 'postgresql') {
      throw new Error('no profile');
    }
    const answer = await app.caller.providerProfiles.test({
      operationId: crypto.randomUUID(),
      profile: {
        providerId: 'postgresql',
        name: view.name,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: view.config,
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      },
      saved: { connectionId: trapped }
    });
    expect(answer?.database).toBe(FIXTURE_DATABASE);
  });

  it('a function orders before procedures of its name with lower OIDs, at every page size', async () => {
    const reader = await profile();
    for (const pageSize of [1, 2, 3, 200]) {
      const all = await listAll(reader, schema('overload'), { pageSize });
      expect(names(all.items)).toEqual(['function:q', 'procedure:q', 'procedure:q']);
    }
  });

  it('a schema with no USAGE, or none, is refused, not empty', async () => {
    const reader = await profile();
    const denied = await rejection<TrpcError>(list(reader, schema('hidden')));
    expect(denied.code).toBe('FORBIDDEN');
    expect(denied.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    const missing = await rejection<TrpcError>(list(reader, schema('no_such_schema')));
    expect(missing.code).toBe('NOT_FOUND');
    expect(missing.cause?.code).toBe('CATALOG_NOT_FOUND');
  });

  it('a refused connect to the profile database is a refusal, not the refused-listing page', async () => {
    const outside = await profile('pg18', 'reader', 'monghoul_provider_other');
    const error = await rejection<TrpcError>(list(outside, null));
    expect(error.code).toBe('FORBIDDEN');
    expect(error.cause?.code).toBe('CATALOG_ACCESS_DENIED');
  });
});
