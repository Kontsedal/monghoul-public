import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type {
  ClickhouseCatalogItem,
  ClickhouseCatalogPage,
  ClickhouseObjectDescription,
  ClickhousePin
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import {
  type ClickhouseEndpoint,
  readText,
  sendChecked
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_OTHER_DATABASE,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The ClickHouse catalog on the fixture: the listings and their pages, the cache, the details of
 * each kind, the sections a user may not read, the pins after a restart, a drop and a rename, and
 * the Browse statement. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-catalog-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

function config(
  server: ChFixtureServer,
  user: ChFixtureUser,
  database = CH_FIXTURE_DATABASE
): ClickhouseConfig {
  return {
    version: 1,
    host,
    port: CH_SERVERS[server].port,
    database,
    username: CH_FIXTURE_USERS[user].user,
    tls: { mode: 'disable' },
    connectTimeoutMs: 5000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
}

async function profile(server: ChFixtureServer, user: ChFixtureUser = 'reader', database?: string) {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `${server}-${user}-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: config(server, user, database),
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const databaseOf = (database: string) =>
  ({ version: 1, providerId: 'clickhouse', kind: 'database', database }) as const;

async function list(
  connectionId: string,
  options: {
    parent?: string | null;
    refresh?: boolean;
    showSystem?: boolean;
    pageSize?: number;
    nextToken?: string;
    kinds?: ClickhouseObjectKind[];
    caller?: TestApp['caller'];
  } = {}
): Promise<ClickhouseCatalogPage> {
  const page = await (options.caller ?? app.caller).providerCatalog.listChildren({
    connectionId,
    providerId: 'clickhouse',
    parent: options.parent ? databaseOf(options.parent) : null,
    pageSize: options.pageSize ?? 200,
    refresh: options.refresh ?? true,
    showSystem: options.showSystem ?? false,
    ...(options.nextToken ? { nextToken: options.nextToken } : {}),
    ...(options.kinds ? { kinds: options.kinds } : {})
  });
  if (!('providerId' in page) || page.providerId !== 'clickhouse')
    throw new Error('not a ClickHouse page');
  return page;
}

async function all(
  connectionId: string,
  options: Parameters<typeof list>[1] = {}
): Promise<ClickhouseCatalogItem[]> {
  const items: ClickhouseCatalogItem[] = [];
  let nextToken: string | undefined;
  for (;;) {
    const page = await list(connectionId, { ...options, ...(nextToken ? { nextToken } : {}) });
    items.push(...page.items);
    if (!page.nextToken) return items;
    nextToken = page.nextToken;
  }
}

async function describeOf(
  connectionId: string,
  kind: ClickhouseObjectKind,
  name: string
): Promise<ClickhouseObjectDescription> {
  return (await app.caller.providerCatalog.describe({
    connectionId,
    providerId: 'clickhouse',
    locator: { version: 1, providerId: 'clickhouse', kind, database: CH_FIXTURE_DATABASE, name }
  })) as ClickhouseObjectDescription;
}

function adminEndpoint(server: ChFixtureServer): ClickhouseEndpoint {
  return {
    protocol: 'http',
    dialHost: host,
    port: CH_SERVERS[server].port,
    identityHost: host,
    username: CH_FIXTURE_USERS.admin.user,
    password: CH_FIXTURE_USERS.admin.password,
    caPem: null,
    connectTimeoutMs: 5000
  };
}

async function admin(server: ChFixtureServer, query: string): Promise<string> {
  return readText((await sendChecked(adminEndpoint(server), { query })).body);
}

const names = (items: ClickhouseCatalogItem[]) => items.map((item) => item.name);

describe.skipIf(!up)('the ClickHouse catalog', () => {
  it('lists the databases with the system ones hidden, then each group of a database', async () => {
    for (const server of CH_SERVER_NAMES) {
      const id = await profile(server);
      const databases = await all(id);
      expect(names(databases)).toEqual([CH_OTHER_DATABASE, CH_FIXTURE_DATABASE]);
      expect(databases.every((item) => item.kind === 'database' && item.hasChildren)).toBe(true);
      expect(databases[0]?.metadata).toMatchObject({ kind: 'database', system: false });
      const shown = names(await all(id, { showSystem: true }));
      expect(shown).toContain('system');
      expect([...shown].sort()).toEqual(shown.slice().sort());
      const group = async (kinds: ClickhouseObjectKind[]) =>
        all(id, { parent: CH_FIXTURE_DATABASE, kinds });
      expect(names(await group(['view']))).toEqual(['big_buyers']);
      expect(names(await group(['materialized-view']))).toEqual(['daily_counts_mv']);
      expect(names(await group(['dictionary']))).toEqual(['user_names']);
      const tables = await group(['table']);
      expect(names(tables)).toContain('events');
      expect(names(tables)).toContain('odd.name é');
      expect(names(tables)).not.toContain('big_buyers');
      const events = tables.find((item) => item.name === 'events');
      expect(events?.metadata).toMatchObject({
        kind: 'table',
        engine: 'MergeTree',
        totalRows: '100000'
      });
      expect(events?.hasChildren).toBe(false);
    }
  });

  it('orders names by their bytes on the server and in the cache: case, and code points past the BMP', async () => {
    const suffix = Math.random().toString(36).slice(2, 6);
    // `Z` (0x5A) before `a` (0x61); U+1F600 (F0 9F 98 80) after U+E000 (EE 80 80), though UTF-16
    // would put it first.
    const created = [
      `Zeta_${suffix}`,
      `alpha_${suffix}`,
      `\u{e000}_${suffix}`,
      `\u{1f600}_${suffix}`
    ];
    for (const name of created) {
      await admin(
        'ch268',
        `CREATE TABLE ${CH_FIXTURE_DATABASE}.\`${name}\` (id UInt8) ENGINE = Memory`
      );
    }
    try {
      const id = await profile('ch268');
      const ours = (items: ClickhouseCatalogItem[]) =>
        names(items).filter((name) => name.endsWith(suffix));
      const listed = ours(
        await all(id, { parent: CH_FIXTURE_DATABASE, kinds: ['table'], pageSize: 2 })
      );
      const bytesOrder = [...created].sort((a, b) =>
        Buffer.compare(Buffer.from(a), Buffer.from(b))
      );
      expect(listed).toEqual(bytesOrder);
      expect(listed[0]).toBe(`Zeta_${suffix}`);
      expect(listed.at(-1)).toBe(`\u{1f600}_${suffix}`);
      const cached = ours(
        await all(id, {
          parent: CH_FIXTURE_DATABASE,
          kinds: ['table'],
          pageSize: 2,
          refresh: false
        })
      );
      expect(cached).toEqual(bytesOrder);
    } finally {
      for (const name of created) {
        await admin('ch268', `DROP TABLE IF EXISTS ${CH_FIXTURE_DATABASE}.\`${name}\``);
      }
    }
  });

  it('pages in byte order, and the cached read answers the same pages with no request', async () => {
    const id = await profile('ch268');
    const listed = await all(id, { parent: CH_FIXTURE_DATABASE, pageSize: 3 });
    const kinds = listed.map((item) => item.name);
    expect(kinds).toEqual(
      [...kinds].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    );
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(listed.length).toBeGreaterThan(6);
    // The cache: the same rows, page by page, with the cache's own tokens.
    const cached = await all(id, { parent: CH_FIXTURE_DATABASE, pageSize: 3, refresh: false });
    expect(cached.map((item) => item.id)).toEqual(listed.map((item) => item.id));
    const page = await list(id, { parent: CH_FIXTURE_DATABASE, refresh: false });
    expect(page.coverage).toBe('complete');
    // A refresh token does not continue a cached read.
    const first = await list(id, { parent: CH_FIXTURE_DATABASE, pageSize: 2 });
    const mixed = await rejection<TrpcError>(
      list(id, {
        parent: CH_FIXTURE_DATABASE,
        pageSize: 2,
        refresh: false,
        nextToken: first.nextToken ?? ''
      })
    );
    expect(mixed.code).toBe('BAD_REQUEST');
  });

  it('the profile database always shows, a missing database is not found, and the readonly = 1 user lists', async () => {
    const own = await profile('ch263', 'admin', 'system');
    expect(names(await all(own))).toContain('system');
    const id = await profile('ch263');
    const missing = await rejection<TrpcError>(list(id, { parent: 'no_such_database' }));
    expect(missing.code).toBe('NOT_FOUND');
    for (const server of CH_SERVER_NAMES) {
      const ro = await profile(server, 'readonly');
      expect(names(await all(ro, { parent: CH_FIXTURE_DATABASE, kinds: ['view'] }))).toEqual([
        'big_buyers'
      ]);
    }
  });

  it('the details of a table: engine, keys, counts, columns with their default kind, codec, comment and keys', async () => {
    for (const server of CH_SERVER_NAMES) {
      const id = await profile(server, 'admin');
      const events = await describeOf(id, 'table', 'events');
      expect(events).toMatchObject({
        providerId: 'clickhouse',
        kind: 'table',
        engine: 'MergeTree',
        comment: 'Events with a key, a skip index and a projection',
        keys: {
          partition: 'toYYYYMM(event_time)',
          sorting: 'kind, user_id, event_time',
          primary: 'kind, user_id',
          sampling: ''
        },
        totalRows: '100000'
      });
      const column = (name: string) => events.columns.find((c) => c.name === name);
      expect(column('event_time')?.codec).toContain('Delta');
      expect(column('event_time')?.keys).toEqual(['partition', 'sorting']);
      expect(column('kind')).toMatchObject({
        comment: 'The event kind',
        keys: ['sorting', 'primary']
      });
      expect(column('amount')).toMatchObject({ defaultKind: 'DEFAULT', defaultExpression: '0' });
      expect(column('day')?.defaultKind).toBe('MATERIALIZED');
      expect(column('label')?.defaultKind).toBe('ALIAS');
      expect(events.columns.map((c) => c.position)).toEqual(events.columns.map((_c, i) => i + 1));
      expect(events.skipIndexes).toEqual({
        state: 'available',
        rows: [{ name: 'kind_idx', type: 'set(16)', expression: 'kind', granularity: '4' }]
      });
      expect(events.projections.state).toBe('available');
      expect(events.definition.text).toContain('CREATE TABLE monghoul_ch_test.events');
      expect(events.definition.truncated).toBe(false);
      expect(events.dictionary).toBeNull();
      expect(events.browse.sql).toBe('SELECT * FROM `monghoul_ch_test`.`events` LIMIT 100');
    }
  });

  it('a section the user may not read says so; a view, a materialized view and a dictionary', async () => {
    const id = await profile('ch263');
    const events = await describeOf(id, 'table', 'events');
    expect(events.columns.length).toBeGreaterThan(0);
    expect(events.skipIndexes).toEqual({
      state: 'unavailable',
      reason: "The connection's user may not read system.data_skipping_indices."
    });
    expect(events.projections.state).toBe('unavailable');
    const view = await describeOf(id, 'view', 'big_buyers');
    expect(view.engine).toBe('View');
    expect(view.definition.text).toContain('SELECT');
    const mv = await describeOf(id, 'materialized-view', 'daily_counts_mv');
    expect(mv.engine).toBe('MaterializedView');
    // Where the rows flow: the view's source and target, the table's reader.
    expect(mv.flow).toEqual({
      readsFrom: ['monghoul_ch_test.events'],
      writesTo: 'monghoul_ch_test.daily_counts',
      readBy: []
    });
    expect(events.flow).toEqual({
      readsFrom: [],
      writesTo: null,
      readBy: ['monghoul_ch_test.daily_counts_mv']
    });
    expect(view.flow).toBeUndefined();
    const dictionary = await describeOf(id, 'dictionary', 'user_names');
    expect(dictionary.dictionary?.state).toBe('unavailable');
    // The server hides the source's password in the definition.
    expect(dictionary.definition.text).not.toContain(CH_FIXTURE_USERS.admin.password);
    expect(dictionary.definition.text).toContain('[HIDDEN]');
    const adminId = await profile('ch263', 'admin');
    const shown = await describeOf(adminId, 'dictionary', 'user_names');
    expect(shown.dictionary?.state).toBe('available');
    // A locator of another kind is not found.
    const wrong = await rejection<TrpcError>(describeOf(id, 'view', 'events'));
    expect(wrong.code).toBe('NOT_FOUND');
  });

  it('Browse reads the object with its name quoted, a dot, a space and a Unicode letter too', async () => {
    const id = await profile('ch268');
    const odd = await describeOf(id, 'table', 'odd.name é');
    expect(odd.browse.sql).toBe('SELECT * FROM `monghoul_ch_test`.`odd.name é` LIMIT 100');
    const target = await app.runtime.profileService.clickhouseTarget(id);
    const lease = await app.runtime.clickhouseContexts.lease(target);
    try {
      const answer = await sendChecked(lease.endpoint, {
        query: `${odd.browse.sql} FORMAT TSVRaw`,
        settings: lease.settings,
        signal: lease.signal
      });
      expect(await readText(answer.body)).toBe('');
    } finally {
      lease.release();
    }
  });

  it('a pin survives a restart, a dropped table shows as gone, a rename reconciles', async () => {
    const server = 'ch268';
    const table = `pin_probe_${Math.random().toString(36).slice(2, 8)}`;
    await admin(server, `CREATE TABLE ${CH_FIXTURE_DATABASE}.${table} (id UInt8) ENGINE = Memory`);
    try {
      const id = await profile(server);
      await all(id, { parent: CH_FIXTURE_DATABASE, kinds: ['table'] });
      const locator: ClickhouseLocator = {
        version: 1,
        providerId: 'clickhouse',
        kind: 'table',
        database: CH_FIXTURE_DATABASE,
        name: table
      };
      const pinned = await app.caller.providerCatalog.pin({ connectionId: id, locator });
      expect(pinned.created).toBe(true);
      expect(pinned.pinId.startsWith('pp:')).toBe(true);
      expect((await app.caller.providerCatalog.pin({ connectionId: id, locator })).created).toBe(
        false
      );
      const pinOf = async (caller: TestApp['caller']) =>
        ((await caller.providerCatalog.listPins()) as ClickhousePin[]).find(
          (pin) => pin.id === pinned.pinId
        );
      expect(await pinOf(app.caller)).toMatchObject({
        providerId: 'clickhouse',
        displayName: `${CH_FIXTURE_DATABASE}.${table}`,
        state: 'available'
      });
      // A rename: the old pin is gone, the new name lists.
      await admin(
        server,
        `RENAME TABLE ${CH_FIXTURE_DATABASE}.${table} TO ${CH_FIXTURE_DATABASE}.${table}_b`
      );
      const after = names(await all(id, { parent: CH_FIXTURE_DATABASE, kinds: ['table'] }));
      expect(after).toContain(`${table}_b`);
      expect(after).not.toContain(table);
      expect((await pinOf(app.caller))?.state).toBe('unavailable');
      // A drop of the new name: a pin of it shows as gone after the next listing.
      const second = await app.caller.providerCatalog.pin({
        connectionId: id,
        locator: { ...locator, name: `${table}_b` }
      });
      await admin(server, `DROP TABLE ${CH_FIXTURE_DATABASE}.${table}_b`);
      await all(id, { parent: CH_FIXTURE_DATABASE, kinds: ['table'] });
      const gone = ((await app.caller.providerCatalog.listPins()) as ClickhousePin[]).find(
        (pin) => pin.id === second.pinId
      );
      expect(gone?.state).toBe('unavailable');
      // Unpin removes it.
      expect(await app.caller.providerCatalog.unpin({ pinId: second.pinId })).toEqual({
        pinId: second.pinId
      });
      // A restart keeps the first pin and its state from the cache; its cleanup ends the store.
      const restarted = await createTestApp('ch-catalog-restart', { storePath: app.dbPath });
      try {
        expect(await pinOf(restarted.caller)).toMatchObject({
          providerId: 'clickhouse',
          state: 'unavailable'
        });
      } finally {
        await restarted.cleanup();
      }
    } finally {
      await admin(server, `DROP TABLE IF EXISTS ${CH_FIXTURE_DATABASE}.${table}`);
      await admin(server, `DROP TABLE IF EXISTS ${CH_FIXTURE_DATABASE}.${table}_b`);
    }
  });

  it('an edit that changes the client key makes the next page token stale', async () => {
    const id = await profile('ch268');
    const first = await list(id, { parent: CH_FIXTURE_DATABASE, pageSize: 2 });
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: view.configRevision,
      profile: {
        providerId: 'clickhouse',
        name: 'renamed',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: { ...config('ch268', 'reader'), connectTimeoutMs: 6000 },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    const stale = await rejection<TrpcError>(
      list(id, { parent: CH_FIXTURE_DATABASE, pageSize: 2, nextToken: first.nextToken ?? '' })
    );
    expect(stale.code).toBe('BAD_REQUEST');
  });

  it('a typed password the server refuses is forgotten, so the Retry asks again', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `typed-${Math.random().toString(36).slice(2, 6)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: false,
        config: config('ch268', 'reader'),
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: view.configRevision,
      password: 'not the password'
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await rejection<TrpcError>(list(id));
      expect(refused.message).toBe('PASSWORD_REQUIRED');
    }
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: view.configRevision,
      password: CH_FIXTURE_USERS.reader.password
    });
    expect((await list(id)).items.map((item) => item.name)).toContain(CH_FIXTURE_DATABASE);
  });
});

describe.skipIf(!up)("the palette's read of the ClickHouse cache", () => {
  it('reads the listed objects with their coverage, and the system databases only when the tree shows them', async () => {
    const id = await profile('ch268');
    // The sidebar's listings: the databases with the system ones, then two databases' objects.
    await all(id, { showSystem: true });
    await all(id, { parent: CH_FIXTURE_DATABASE });
    await all(id, { parent: 'system', showSystem: true });
    const read = async () => {
      const page = await app.caller.providerCatalog.listCachedResources({
        providerId: 'clickhouse',
        connectionId: id,
        kinds: ['table', 'view', 'materialized-view', 'dictionary'],
        pageSize: 500
      });
      if (!('providerId' in page) || page.providerId !== 'clickhouse') {
        throw new Error('expected ClickHouse resources');
      }
      return page;
    };
    const hidden = await read();
    const names = hidden.items.map((r) => `${r.item.locator.database}.${r.item.name}`);
    expect(names).toContain(`${CH_FIXTURE_DATABASE}.events`);
    // The default tree hides the system databases, so their objects stay out.
    expect(names.some((name) => name.startsWith('system.'))).toBe(false);
    const coverage = new Map(hidden.coverage?.map((c) => [c.parentKey, c.state]));
    expect(coverage.get('root')).toBe('complete');
    expect([...coverage.values()]).toContain('complete');

    // A tree that shows them reads them (`showsClickhouseSystemDatabases`).
    const tree = (await app.caller.uiState.getProviderState({ connectionId: id })).tree;
    await app.caller.uiState.setProviderTree({
      connectionId: id,
      tree: { ...tree, dbFilterMode: 'ignore', filteredDatabases: [] }
    });
    const shown = await read();
    expect(shown.items.some((r) => r.item.locator.database === 'system')).toBe(true);
  });
});
