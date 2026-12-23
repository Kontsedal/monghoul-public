import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseCatalogRequest } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { SSHTunnel } from '@sidecar/platform/sshTunnelService';
import { CatalogTokens } from '@sidecar/providers/catalog/catalogTokens';
import { ClickhouseCatalog } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalog';
import { ClickhouseCatalogCache } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogCache';
import { clickhouseLocatorKey } from '@sidecar/providers/clickhouse/catalog/clickhouseLocator';
import {
  ClickhouseContexts,
  type ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { CatalogParentError, CatalogTokenError } from '@sidecar/providers/providerUnavailable';
import type { CatalogScope } from '@sidecar/providers/sql/catalog/sqlCatalogCache';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { startFakeClickhouse } from '@tests/helpers/servers/clickhouseFakeServer';

/**
 * The paging rules of the ClickHouse catalog on a fake server and a real cache: tokens, cached
 * pages, a refresh that reads on after hidden names, the cache writes, the broadcast and the system
 * flag.
 */

const fake = startFakeClickhouse();
let made: ReturnType<typeof createTestDatabase>;
let counter = 0;

beforeAll(() => {
  made = createTestDatabase('ch-catalog-paging');
});
afterAll(() => {
  fake.stop();
  made.sqlite.close();
  cleanupTestDatabase(made.path);
});
beforeEach(() => fake.reset());

const enc = new TextEncoder();
const names = (...list: string[]) => list.map((name) => enc.encode(name));
const DATABASE: ClickhouseLocator = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'database',
  database: 'shop'
};

interface Setup {
  id: string;
  catalog: ClickhouseCatalog;
  cache: ClickhouseCatalogCache;
  tokens: CatalogTokens;
  events: Array<{ type: string; payload: unknown }>;
  request(over?: Partial<ClickhouseCatalogRequest>): ClickhouseCatalogRequest;
  tokenScope(over?: Record<string, unknown>): {
    connectionId: string;
    revision: number;
    parentKey: string;
    kinds: string[];
    showSystem: boolean;
  };
  cacheScope(over?: Partial<CatalogScope>): CatalogScope;
}

function setup(
  over: {
    now?: () => number;
    targetOf?: () => Promise<ClickhouseTarget>;
    revisionOf?: () => Promise<number>;
  } = {}
): Setup {
  const id = `ch-page-${++counter}`;
  made.sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('${id}', 'clickhouse', 2, 1, '{}', '${id}', NULL, 0, 0)`
    )
    .run();
  const target: ClickhouseTarget = {
    connectionId: id,
    revision: 2,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: fake.port,
      database: 'a_db',
      username: 'u',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    password: 'pw',
    sshPassword: undefined
  };
  const cache = new ClickhouseCatalogCache(made.db);
  const tokens = new CatalogTokens();
  const events: Array<{ type: string; payload: unknown }> = [];
  const catalog = new ClickhouseCatalog({
    contexts: new ClickhouseContexts({} as SSHTunnel),
    targetOf: over.targetOf ?? (async () => target),
    revisionOf: over.revisionOf ?? (async () => 2),
    tokens,
    cache,
    operationsModel: new OperationsModel(),
    broadcast: (event) => events.push(event),
    ...(over.now ? { now: over.now } : {})
  });
  return {
    id,
    catalog,
    cache,
    tokens,
    events,
    request: (extra = {}) => ({
      connectionId: id,
      providerId: 'clickhouse',
      parent: null,
      pageSize: 50,
      refresh: true,
      showSystem: false,
      ...extra
    }),
    tokenScope: (extra = {}) => ({
      connectionId: id,
      revision: 2,
      parentKey: 'root',
      kinds: [],
      showSystem: false,
      ...extra
    }),
    cacheScope: (extra = {}) => ({
      connectionId: id,
      parentKey: 'root',
      kinds: ['database'],
      showSystem: false,
      ...extra
    })
  };
}

describe('the tokens of a listing', () => {
  it('refuses a refresh token whose listing is not one of a refresh', async () => {
    const s = setup();
    const token = s.tokens.sign(s.tokenScope(), 'garbage', {
      name: 'a',
      kind: 'database',
      oid: '0'
    });
    const error = await rejection<CatalogTokenError>(
      s.catalog.listChildren(s.request({ nextToken: token }))
    );
    expect(error).toBeInstanceOf(CatalogTokenError);
    expect(error.reason).toBe('listing');
    expect(fake.log).toHaveLength(0);
  });

  it('a refresh signs its tokens with the revision of the saved target', async () => {
    fake.databases = names('a_db', 'b_db', 'c_db');
    const s = setup({ revisionOf: async () => 9 });
    const page = await s.catalog.listChildren(s.request({ pageSize: 1 }));
    expect(page.nextToken).not.toBeNull();
    expect(() => s.tokens.open(page.nextToken ?? '', s.tokenScope())).not.toThrow();
  });

  it('a cached read needs no target and uses the revision it is given', async () => {
    const s = setup({
      targetOf: async () => {
        throw new Error('a cached read must not read the target');
      }
    });
    const page = await s.catalog.listChildren(s.request({ refresh: false }));
    expect(page.items).toEqual([]);
    expect(page.coverage).toBe('never');
    expect(fake.log).toHaveLength(0);
  });

  it('refuses a token made with the system databases hidden when they are shown', async () => {
    const s = setup();
    const token = s.tokens.sign(s.tokenScope({ showSystem: false }), 'cache', {
      name: 'a_db',
      kind: 'database',
      oid: '0'
    });
    const error = await rejection(
      s.catalog.listChildren(s.request({ refresh: false, showSystem: true, nextToken: token }))
    );
    expect(error).toBeInstanceOf(CatalogTokenError);
  });
});

describe('a cached read', () => {
  it('pages the cache: a page past its size has a token and the next page has the rest', async () => {
    fake.databases = names('a_db', 'b_db', 'c_db');
    const s = setup();
    await s.catalog.listChildren(s.request());
    const first = await s.catalog.listChildren(s.request({ refresh: false, pageSize: 2 }));
    expect(first.items.map((item) => item.name)).toEqual(['a_db', 'b_db']);
    expect(first.complete).toBe(false);
    expect(first.nextToken).not.toBeNull();
    const second = await s.catalog.listChildren(
      s.request({ refresh: false, pageSize: 2, nextToken: first.nextToken ?? '' })
    );
    expect(second.items.map((item) => item.name)).toEqual(['c_db']);
    expect(second.complete).toBe(true);
    expect(second.nextToken).toBeNull();
  });

  it('reports the time of the injected clock', async () => {
    const s = setup({ now: () => 777 });
    const cached = await s.catalog.listChildren(s.request({ refresh: false }));
    expect(cached.observedAt).toBe(777);
    fake.databases = names('a_db');
    const refreshed = await s.catalog.listChildren(s.request());
    expect(refreshed.observedAt).toBe(777);
  });
});

describe('a refresh', () => {
  it('refuses a token of a listing that a newer refresh replaced, before it reads the server', async () => {
    fake.databases = names('a_db', 'b_db', 'c_db');
    const s = setup();
    const first = await s.catalog.listChildren(s.request({ pageSize: 1 }));
    expect(first.nextToken).not.toBeNull();
    await s.catalog.listChildren(s.request({ pageSize: 1 }));
    const reads = fake.log.length;
    const error = await rejection<CatalogTokenError>(
      s.catalog.listChildren(s.request({ pageSize: 1, nextToken: first.nextToken ?? '' }))
    );
    expect(error).toBeInstanceOf(CatalogTokenError);
    expect(error.reason).toBe('superseded');
    expect(fake.log).toHaveLength(reads);
  });

  it('writes only the rows of the page, and the listing stays partial', async () => {
    fake.databases = names('a_db', 'b_db', 'c_db');
    const s = setup();
    const page = await s.catalog.listChildren(s.request({ pageSize: 1 }));
    expect(page.items.map((item) => item.name)).toEqual(['a_db']);
    expect(page.complete).toBe(false);
    expect(s.cache.readPage(s.cacheScope(), 2, null, 10)).toHaveLength(1);
    expect(s.cache.stateOf(s.cacheScope(), 2).coverage).toBe('partial');
  });

  it('broadcasts the change of the cache with the profile, the listing and the parent', async () => {
    fake.databases = names('a_db');
    const s = setup();
    await s.catalog.listChildren(s.request());
    expect(s.events).toEqual([
      {
        type: 'providerCatalog:invalidate',
        payload: { connectionId: s.id, listing: 'clickhouse', parentKey: 'root' }
      }
    ]);
  });

  it('a last page that changes no row sends the coverage event instead', async () => {
    fake.databases = names('a_db');
    const s = setup();
    await s.catalog.listChildren(s.request());
    s.events.length = 0;
    // The same list again: no row changes, and the scope's coverage is set again.
    await s.catalog.listChildren(s.request());
    expect(s.events).toEqual([
      { type: 'providerCatalog:coverage', payload: { connectionId: s.id } }
    ]);
    // An empty list writes no row at all, and the palette still hears of it.
    fake.databases = [];
    const empty = setup();
    await empty.catalog.listChildren(empty.request());
    expect(empty.events.map((event) => event.type)).toContain('providerCatalog:coverage');
  });

  it('flags a system database, but never the profile database', async () => {
    fake.databases = names('INFORMATION_SCHEMA', 'a_db', 'system', 'zzz');
    const s = setup();
    const page = await s.catalog.listChildren(s.request({ showSystem: true }));
    const flags = Object.fromEntries(
      page.items.map((item) => [
        item.name,
        item.metadata.kind === 'database' ? item.metadata.system : null
      ])
    );
    expect(flags).toEqual({ INFORMATION_SCHEMA: true, a_db: false, system: true, zzz: false });
  });

  it('reads on after hidden names, from the kind of the last row it got', async () => {
    fake.objects = [
      { name: Uint8Array.of(0x62, 0xff), kind: 'table' },
      { name: enc.encode('t'), kind: 'table' },
      { name: enc.encode('t'), kind: 'view' }
    ];
    const s = setup();
    const page = await s.catalog.listChildren(
      s.request({ parent: DATABASE, pageSize: 1, kinds: ['table', 'view'] })
    );
    const reads = fake.log.filter((entry) => entry.query.includes('ORDER BY name, kind LIMIT'));
    expect(reads).toHaveLength(2);
    expect(reads[1]?.url.searchParams.get('param_afterHex')).toBe('74');
    expect(reads[1]?.url.searchParams.get('param_afterKind')).toBe('table');
    expect(reads[1]?.url.searchParams.get('param_limit')).toBe('1');
    expect(page.items.map((item) => [item.name, item.kind])).toEqual([['t', 'table']]);
    expect(page.complete).toBe(false);
    const key = clickhouseLocatorKey(DATABASE);
    expect(page.items[0]?.parentKey).toBe(key);
    const next = await s.catalog.listChildren(
      s.request({
        parent: DATABASE,
        pageSize: 1,
        kinds: ['table', 'view'],
        nextToken: page.nextToken ?? ''
      })
    );
    expect(next.items.map((item) => [item.name, item.kind])).toEqual([['t', 'view']]);
    expect(next.complete).toBe(true);
  });

  it('says a database is missing or refused from the code of the server', async () => {
    const s = setup();
    const request = s.request({ parent: DATABASE });
    fake.rules = [{ match: 'SELECT count() FROM system.databases', error: 81 }];
    const missing = await rejection<CatalogParentError>(s.catalog.listChildren(request));
    expect(missing).toBeInstanceOf(CatalogParentError);
    expect(missing.code).toBe(new CatalogParentError('missing', 'database').code);
    fake.rules = [{ match: 'SELECT count() FROM system.databases', error: 497 }];
    const denied = await rejection<CatalogParentError>(s.catalog.listChildren(request));
    expect(denied).toBeInstanceOf(CatalogParentError);
    expect(denied.code).toBe(new CatalogParentError('denied', 'database').code);
  });
});
