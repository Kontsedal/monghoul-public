import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:net';
import type {
  PostgresqlCatalogPage,
  PostgresqlCatalogRequest
} from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlSchemaObjectKind } from '@shared/providers/postgresql/postgresqlLocator';
import { subscribe } from '@sidecar/platform/eventBus';
import { locatorKey } from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The PostgreSQL catalog cache through the routes, on the fixture: a refresh writes each page, a
 * cached read never reaches the server, a stopped refresh writes nothing, a profile edit hides the
 * old revision's rows, and the palette reads the cache locally.
 */

const up = await postgresFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-cache-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: { code?: string } };
type Parent = PostgresqlCatalogRequest['parent'];

function config(over: Partial<PostgresqlConfig> = {}): PostgresqlConfig {
  return {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.reader.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: 30_000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only',
    ...over
  };
}

async function profile(over: Partial<PostgresqlConfig> = {}) {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `cache-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: config(over),
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.reader.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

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
    refresh: boolean;
    pageSize?: number;
    nextToken?: string;
    kinds?: PostgresqlSchemaObjectKind[];
  }
): Promise<PostgresqlCatalogPage> {
  return app.caller.providerCatalog
    .listChildren({
      connectionId,
      providerId: 'postgresql',
      parent,
      pageSize: options.pageSize ?? 200,
      refresh: options.refresh,
      showSystem: false,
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

/** Every page of one listing, through its tokens. */
async function listAll(connectionId: string, parent: Parent, options: Parameters<typeof list>[2]) {
  const pages: PostgresqlCatalogPage[] = [];
  let nextToken: string | undefined;
  do {
    const page = await list(connectionId, parent, {
      ...options,
      ...(nextToken ? { nextToken } : {})
    });
    pages.push(page);
    nextToken = page.nextToken ?? undefined;
  } while (nextToken);
  return { pages, names: pages.flatMap((p) => p.items.map((i) => `${i.kind}:${i.name}`)) };
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

describe.skipIf(!up)('a refresh and the cached read', () => {
  it('a cached read before any listing is empty and never listed', async () => {
    const id = await profile();
    const page = await list(id, schema('catalog'), { refresh: false });
    expect(page).toMatchObject({ items: [], coverage: 'never', listedAt: null, complete: true });
  });

  it('a refresh writes each page; the cached read answers the same items and no server call', async () => {
    const id = await profile();
    const listed = await listAll(id, schema('bulk'), { refresh: true, pageSize: 100 });
    expect(listed.pages.map((p) => p.coverage)).toEqual(['partial', 'partial', 'complete']);
    expect(listed.names).toHaveLength(211);
    const cached = await listAll(id, schema('bulk'), { refresh: false, pageSize: 100 });
    expect(cached.names).toEqual(listed.names);
    expect(cached.pages.at(-1)).toMatchObject({ coverage: 'complete' });
    expect(cached.pages[0]?.listedAt).toBeGreaterThan(0);
  });

  it('a group read finds the rows a mixed listing wrote, with its own coverage never listed', async () => {
    const id = await profile();
    await listAll(id, schema('catalog'), { refresh: true });
    const views = await list(id, schema('catalog'), { refresh: false, kinds: ['view'] });
    expect(views.items.map((i) => i.name)).toEqual(['plain_view']);
    expect(views.coverage).toBe('never');
  });

  it('a token continues only a listing of its own mode', async () => {
    const id = await profile();
    const first = await list(id, schema('bulk'), { refresh: true, pageSize: 50 });
    const cachedFirst = await list(id, schema('bulk'), { refresh: false, pageSize: 10 });
    const asCache = await rejection<TrpcError>(
      list(id, schema('bulk'), { refresh: false, pageSize: 50, nextToken: first.nextToken ?? '' })
    );
    expect(asCache.cause?.code).toBe('CATALOG_TOKEN_INVALID');
    const asServer = await rejection<TrpcError>(
      list(id, schema('bulk'), {
        refresh: true,
        pageSize: 10,
        nextToken: cachedFirst.nextToken ?? ''
      })
    );
    expect(asServer.cause?.code).toBe('CATALOG_TOKEN_INVALID');
  });

  it('a newer listing of the same list supersedes the older one: its next page is refused', async () => {
    const id = await profile();
    const older = await list(id, schema('bulk'), { refresh: true, pageSize: 50 });
    await list(id, schema('bulk'), { refresh: true, pageSize: 50 });
    const error = await rejection<TrpcError>(
      list(id, schema('bulk'), { refresh: true, pageSize: 50, nextToken: older.nextToken ?? '' })
    );
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.cause?.code).toBe('CATALOG_TOKEN_INVALID');
    expect(error.message).toContain('newer listing');
  });
});

describe.skipIf(!up)('revisions and stops', () => {
  it('after an edit that raises the revision the cache shows nothing of the old one', async () => {
    const id = await profile();
    await listAll(id, schema('catalog'), { refresh: true });
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    if (view.availability !== 'available' || view.providerId !== 'postgresql')
      throw new Error('no profile');
    await app.caller.providerProfiles.update({
      connectionId: id,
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
    const after = await list(id, schema('catalog'), { refresh: false });
    expect(after).toMatchObject({ items: [], coverage: 'never' });
    const relisted = await listAll(id, schema('catalog'), { refresh: true });
    expect(relisted.pages.at(-1)?.coverage).toBe('complete');
  });

  it('a refresh that a disconnect stops writes nothing and leaves the list stale', async () => {
    const silent = createServer(() => {});
    const port = await listen(silent);
    try {
      const id = await profile({ port });
      const pending = rejection<TrpcError>(list(id, schema('catalog'), { refresh: true }));
      await Bun.sleep(300);
      await app.caller.providerProfiles.disconnect({ connectionId: id });
      const error = await pending;
      expect(error.cause?.code).toBe('OPERATION_CANCELLED');
      const cached = await list(id, schema('catalog'), { refresh: false });
      expect(cached).toMatchObject({ items: [], coverage: 'stale' });
      expect(app.sqlite.query('SELECT count(*) AS n FROM provider_resources').get()).toEqual({
        n: 0
      });
    } finally {
      silent.close();
    }
  });

  it('a failed refresh writes nothing and marks the list stale', async () => {
    const id = await profile();
    // The reader has no CONNECT on the second database: the listing fails at connect.
    const denied = { ...schema('public'), database: 'monghoul_provider_other' };
    const error = await rejection<TrpcError>(list(id, denied, { refresh: true }));
    expect(error.code).toBe('FORBIDDEN');
    expect(error.cause?.code).toBe('CATALOG_ACCESS_DENIED');
    const cached = await list(id, denied, { refresh: false });
    expect(cached).toMatchObject({ items: [], coverage: 'stale' });
  });
});

describe.skipIf(!up)('the event and the palette read', () => {
  it('a refresh that changes the cache sends one event for the parent; an unchanged one sends none', async () => {
    const id = await profile();
    const events: unknown[] = [];
    const off = subscribe((event) => {
      if (event.type === 'providerCatalog:invalidate') events.push(event.payload);
    });
    try {
      await listAll(id, schema('MiXeD'), { refresh: true });
      expect(events).toEqual([
        { connectionId: id, listing: 'postgresql', parentKey: locatorKey(schema('MiXeD')) }
      ]);
      await listAll(id, schema('MiXeD'), { refresh: true });
      expect(events).toHaveLength(1);
    } finally {
      off();
    }
  });

  it('the palette reads routines, sequences and types with their coverage', async () => {
    const id = await profile();
    await listAll(id, null, { refresh: true });
    await listAll(
      id,
      { version: 1, providerId: 'postgresql', kind: 'database', database: FIXTURE_DATABASE },
      { refresh: true }
    );
    await listAll(id, schema('catalog'), { refresh: true });
    await listAll(id, schema('sales'), { refresh: true });
    await listAll(id, schema('MiXeD'), { refresh: true });
    const read = async () => {
      const page = await app.caller.providerCatalog.listCachedResources({
        providerId: 'postgresql',
        connectionId: id,
        kinds: ['table', 'function', 'sequence', 'type'],
        pageSize: 500
      });
      if (!('providerId' in page) || page.providerId !== 'postgresql') {
        throw new Error('expected PostgreSQL resources');
      }
      return page;
    };
    const page = await read();
    const areas = page.items.filter((r) => r.item.name === 'area');
    // Four overloads, four identities: the input types tell them apart.
    expect(areas).toHaveLength(4);
    expect(new Set(areas.map((r) => JSON.stringify(r.item.locator))).size).toBe(4);
    expect(page.items.some((r) => r.item.kind === 'sequence' && r.item.name === 'counter')).toBe(
      true
    );
    expect(page.items.some((r) => r.item.kind === 'type' && r.item.name === 'mood')).toBe(true);
    // Equal names in two schemas are two rows.
    const orders = page.items.filter((r) => r.item.name === 'orders');
    expect(orders.map((r) => (r.item.locator as { schema: string }).schema).sort()).toEqual([
      'MiXeD',
      'sales'
    ]);
    const coverage = new Map(page.coverage?.map((c) => [c.parentKey, c.state]));
    expect(coverage.get('root')).toBe('complete');
    expect(coverage.get(locatorKey(schema('catalog')))).toBe('complete');
    // The reader sees `public` and `bulk`, and nothing listed their objects.
    expect(coverage.get(locatorKey(schema('bulk')))).toBe('never');
    // The coverage is read from the store: a second read answers the same.
    expect((await read()).coverage).toEqual(page.coverage);
  });

  it("the palette's reads and View details change no sequence and refresh no materialized view", async () => {
    const id = await profile();
    await listAll(id, schema('catalog'), { refresh: true });
    // An admin client observes what the reads must not change: the sequence's position, and the
    // materialized view's file, which a REFRESH MATERIALIZED VIEW replaces.
    const observer = new pg.Client(fixtureConfig('pg18', 'admin'));
    await observer.connect();
    try {
      const state = async () => {
        const sequence = await observer.query('SELECT last_value, is_called FROM catalog.counter');
        const view = await observer.query(
          "SELECT pg_relation_filenode('catalog.plain_mat'::regclass) AS filenode"
        );
        return { sequence: sequence.rows[0], filenode: view.rows[0]?.filenode };
      };
      const before = await state();
      expect(before.filenode).not.toBeNull();

      // The palette's index: every page of the cache, read locally.
      let cursor: string | undefined;
      const names: string[] = [];
      do {
        const page = await app.caller.providerCatalog.listCachedResources({
          providerId: 'postgresql',
          connectionId: id,
          kinds: ['materialized-view', 'sequence', 'function', 'type'],
          pageSize: 3,
          ...(cursor ? { cursor } : {})
        });
        if (!('providerId' in page)) throw new Error('expected PostgreSQL resources');
        names.push(...page.items.map((r) => `${r.item.kind}:${r.item.name}`));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(names).toEqual(
        expect.arrayContaining(['sequence:counter', 'materialized-view:plain_mat'])
      );

      // View details, as the palette's Enter opens it: the Details window's logged describe.
      const at = (kind: 'sequence' | 'materialized-view', name: string) =>
        ({
          version: 1,
          providerId: 'postgresql',
          kind,
          database: FIXTURE_DATABASE,
          schema: 'catalog',
          name
        }) as const;
      for (const locator of [at('sequence', 'counter'), at('materialized-view', 'plain_mat')]) {
        await app.caller.providerCatalog.describe({
          connectionId: id,
          providerId: 'postgresql',
          locator,
          log: true
        });
      }
      await app.caller.providerCatalog.describe({
        connectionId: id,
        providerId: 'postgresql',
        locator: {
          version: 1,
          providerId: 'postgresql',
          kind: 'function',
          database: FIXTURE_DATABASE,
          schema: 'catalog',
          name: 'area',
          inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
        },
        log: true
      });

      // No nextval, and no refresh.
      expect(await state()).toEqual(before);
    } finally {
      await observer.end();
    }
  });

  it('the palette reads PostgreSQL rows only when it names the provider, and never the server', async () => {
    const id = await profile();
    await listAll(id, schema('MiXeD'), { refresh: true });
    const pg = await app.caller.providerCatalog.listCachedResources({
      providerId: 'postgresql',
      pageSize: 2
    });
    if (!('providerId' in pg)) throw new Error('expected PostgreSQL resources');
    expect(pg.items.map((r) => r.item.name)).toEqual(['Orders', 'orders']);
    // The cursor is opaque: the next page takes it back as it came.
    expect(pg.nextCursor).toEqual(expect.any(String));
    const next = await app.caller.providerCatalog.listCachedResources({
      providerId: 'postgresql',
      pageSize: 2,
      cursor: pg.nextCursor as string
    });
    expect(next.items.length).toBeGreaterThan(0);
    // One profile's rows only, when the read names it.
    const other = await profile();
    await listAll(other, schema('sales'), { refresh: true });
    const one = await app.caller.providerCatalog.listCachedResources({
      providerId: 'postgresql',
      connectionId: other,
      pageSize: 50
    });
    if (!('providerId' in one)) throw new Error('expected PostgreSQL resources');
    expect(one.items.map((r) => [r.connectionId, r.item.name])).toEqual([[other, 'orders']]);
    const mongo = await app.caller.providerCatalog.listCachedResources({ pageSize: 50 });
    expect(mongo.items.some((r) => r.connectionId === id)).toBe(false);
    const wrong = await rejection<TrpcError>(
      app.caller.providerCatalog.listCachedResources({ connectionId: id, pageSize: 5 })
    );
    expect(wrong.cause?.code).toBe('PROVIDER_UNAVAILABLE');
    // A MongoDB profile with the PostgreSQL filter is refused.
    const mongo2 = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    const crossed = await rejection<TrpcError>(
      app.caller.providerCatalog.listCachedResources({
        providerId: 'postgresql',
        connectionId: mongo2,
        pageSize: 5
      })
    );
    expect(crossed.code).toBe('BAD_REQUEST');
  });
});
