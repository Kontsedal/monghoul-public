import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The Redis databases through the real route on the fixture: every server and every fixture user.
 * The seed holds keys in databases 0, 1 (200,000 strings) and 15. Only the admin and `default` may
 * run CONFIG; the reader may run INFO; the writer, the read-only user and the scoped user count by
 * DBSIZE. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-catalog-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string };

function profile(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  over: Partial<RedisConfig> = {},
  password: string = RD_FIXTURE_USERS[user].password
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Fixture ${server} ${user} ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys',
      ...over
    },
    secrets: {
      password: { action: 'set', value: password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

async function list(input: RedisProfileInput, refresh = true) {
  const { id } = await app.caller.providerProfiles.create({ profile: input });
  const page = await app.caller.providerCatalog.redisListDatabases({ connectionId: id, refresh });
  return { id, page };
}

/** What each user may read: CONFIG for the count, INFO or DBSIZE for the key counts. */
const EXPECTED: Record<RdFixtureUser, { assumed: boolean; counts: 'info' | 'dbsize' }> = {
  admin: { assumed: false, counts: 'info' },
  default: { assumed: false, counts: 'info' },
  reader: { assumed: true, counts: 'info' },
  writer: { assumed: true, counts: 'dbsize' },
  readonly: { assumed: true, counts: 'dbsize' },
  scoped: { assumed: true, counts: 'dbsize' }
};
const USERS = Object.keys(EXPECTED) as RdFixtureUser[];

describe.skipIf(!up)('the Redis databases on the fixture', () => {
  for (const server of RD_SERVER_NAMES) {
    it.each(USERS)(`${server}: %s lists databases 0, 1 and 15 with their counts`, async (user) => {
      const { page } = await list(profile(server, user));
      expect(page.factsKnown).toBe(true);
      expect(page.items.map((item) => item.name)).toEqual(['0', '1', '15']);
      expect(page.databases).toBe(16);
      expect(page.databasesAssumed).toBe(EXPECTED[user].assumed);
      expect(page.counts).toBe(EXPECTED[user].counts);
      expect(page.items[1]?.metadata.keys).toBe(200_000);
      expect(page.items[2]?.metadata.keys).toBe(1);
      expect(page.items.every((item) => item.metadata.source === EXPECTED[user].counts)).toBe(true);
    });
  }

  it("shows the profile's own empty database, and every database with the filter all", async () => {
    const own = await list(profile('redis74', 'admin', { database: 5 }));
    expect(own.page.items.map((item) => item.name)).toEqual(['0', '1', '5', '15']);
    expect(own.page.items[2]?.metadata.keys).toBe(0);
    const all = await list(profile('valkey8', 'writer', { databaseFilter: 'all' }));
    expect(all.page.items.length).toBe(16);
  });

  it('a listing opens the generation, so the root shows connected', async () => {
    const { id } = await list(profile('redis8'));
    const statuses = await app.caller.connectionTree.getConnectionStatuses();
    expect(statuses[id]).toBe('online');
  });

  it('a wrong stored password throws the reason with no password; the cache keeps the own database', async () => {
    const input = profile('redis74', 'reader', {}, 'not-the-fixture-password');
    const { id } = await app.caller.providerProfiles.create({ profile: input });
    const error = await rejection(
      app.caller.providerCatalog.redisListDatabases({ connectionId: id, refresh: true })
    );
    expect(error.message).toContain('WRONGPASS');
    expect(error.message).not.toContain('not-the-fixture-password');
    // A stored password is no typed one: no prompt would replace it.
    expect(error.message).not.toContain('does not store its password');
    // The cached read reads nothing and keeps the own database, so the tree has a row to retry
    // from (rd7 S1).
    const page = await app.caller.providerCatalog.redisListDatabases({
      connectionId: id,
      refresh: false
    });
    expect(page.factsKnown).toBe(false);
    expect(page.items.map((item) => [item.name, item.metadata.source])).toEqual([['0', 'none']]);
  });

  it('a cached read opens no connection', async () => {
    const input = profile('valkey8');
    const { id } = await app.caller.providerProfiles.create({ profile: input });
    await app.caller.providerCatalog.redisListDatabases({ connectionId: id, refresh: false });
    const statuses = await app.caller.connectionTree.getConnectionStatuses();
    expect(statuses[id]).not.toBe('online');
  });

  it('refuses a profile of another engine', async () => {
    const pg: PostgresqlProfileInput = {
      providerId: 'postgresql',
      name: 'Not Redis',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: false,
      config: {
        version: 1,
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        username: 'u',
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: { password: { action: 'clear' }, sshPassword: { action: 'keep' } }
    };
    const { id } = await app.caller.providerProfiles.create({ profile: pg });
    const refused = await rejection<TrpcError>(
      app.caller.providerCatalog.redisListDatabases({ connectionId: id, refresh: false })
    );
    expect(refused).toMatchObject({ code: 'BAD_REQUEST' });
    expect(refused.message).toContain('is not a Redis connection');
  });
});

/** Scan more until the cursor is 0: the unique keys, as the client keeps them. */
async function scanAll(id: string, database: number, pattern = '') {
  const keys = new Set<string>();
  let cursor = '0';
  let actions = 0;
  do {
    const page = await app.caller.providerCatalog.redisScan({
      connectionId: id,
      database,
      scanId: crypto.randomUUID(),
      pattern,
      cursor
    });
    for (const key of page.keys) keys.add(key);
    cursor = page.cursor;
    actions++;
  } while (cursor !== '0' && actions < 1000);
  return { keys, actions };
}

const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');

describe.skipIf(!up)('the Redis key scan on the fixture', () => {
  it('scans database 0 to the end, with binary keys as their exact bytes', async () => {
    const { id, page } = await list(profile('redis74'));
    const { keys } = await scanAll(id, 0);
    expect(keys.size).toBe(page.items[0]?.metadata.keys ?? -1);
    // `bin:\x00\xff` and `bad:\xc3\x28` from the seed, byte for byte.
    expect(keys.has(b64([0x62, 0x69, 0x6e, 0x3a, 0x00, 0xff]))).toBe(true);
    expect(keys.has(b64([0x62, 0x61, 0x64, 0x3a, 0xc3, 0x28]))).toBe(true);
    expect(keys.has(Buffer.from('emoji:\u{1F600}').toString('base64'))).toBe(true);
  });

  it('a rare TYPE over 200,000 strings ends at its call bound with no keys and a live cursor', async () => {
    const { id } = await list(profile('valkey8'));
    const page = await app.caller.providerCatalog.redisScan({
      connectionId: id,
      database: 1,
      scanId: crypto.randomUUID(),
      pattern: '',
      type: 'hash',
      cursor: '0'
    });
    expect(page.keys).toEqual([]);
    expect(page.ended).toBe('calls');
    expect(page.calls).toBe(200);
    expect(page.cursor).not.toBe('0');
  });

  it('Scan more covers the 200,000 keys of database 1, each once', async () => {
    const { id } = await list(profile('redis8'));
    const { keys, actions } = await scanAll(id, 1);
    expect(keys.size).toBe(200_000);
    expect(actions).toBeGreaterThan(100);
  });

  it('MATCH narrows the scan, and the scoped user lists keys it may not read', async () => {
    const admin = await list(profile('redis74'));
    const { keys } = await scanAll(admin.id, 0, 'str:*');
    expect([...keys].map((key) => Buffer.from(key, 'base64').toString()).sort()).toEqual([
      'str:big',
      'str:counter',
      'str:plain'
    ]);
    const scoped = await list(profile('redis74', 'scoped'));
    expect((await scanAll(scoped.id, 0)).keys.size).toBe(admin.page.items[0]?.metadata.keys ?? -1);
  });

  it('Stop ends a running action between two calls, and a second Stop finds none', async () => {
    const { id } = await list(profile('redis74'));
    const scanId = crypto.randomUUID();
    const running = app.caller.providerCatalog.redisScan({
      connectionId: id,
      database: 1,
      scanId,
      pattern: 'none:*',
      cursor: '0'
    });
    // Stop as soon as the action is registered: a fixed wait let a fast runner finish the whole
    // action first (CI run 41417715093).
    let settled = false;
    void running.finally(() => {
      settled = true;
    });
    let stopped = false;
    while (!stopped && !settled) {
      stopped = (await app.caller.providerCatalog.redisScanStop({ scanId })).stopped;
      if (!stopped) await Bun.sleep(1);
    }
    expect(stopped).toBe(true);
    const page = await running;
    expect(page.ended).toBe('stopped');
    expect(page.calls).toBeLessThan(200);
    expect(await app.caller.providerCatalog.redisScanStop({ scanId })).toEqual({ stopped: false });
  });

  it('refuses a cursor that is not a number, and a pattern over 4 KiB', async () => {
    const { id } = await list(profile('redis74'));
    const base = { connectionId: id, database: 0, scanId: crypto.randomUUID() };
    expect(
      (
        await rejection<TrpcError>(
          app.caller.providerCatalog.redisScan({ ...base, pattern: '', cursor: '-1' })
        )
      ).code
    ).toBe('BAD_REQUEST');
    expect(
      (
        await rejection<TrpcError>(
          app.caller.providerCatalog.redisScan({ ...base, pattern: 'x'.repeat(4097), cursor: '0' })
        )
      ).code
    ).toBe('BAD_REQUEST');
  });
});

/** The seed's key of each type in database 0, and what its facts are. */
const SEED_TYPES: [string, string, string][] = [
  ['str:plain', 'string', 'STRLEN'],
  ['hash:user', 'hash', 'HLEN'],
  ['list:small', 'list', 'LLEN'],
  ['set:tags', 'set', 'SCARD'],
  ['zset:scores', 'zset', 'ZCARD'],
  ['stream:events', 'stream', 'XLEN']
];
const text64 = (text: string) => Buffer.from(text).toString('base64');

describe.skipIf(!up)('the Redis key facts on the fixture', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: the seed's types, a TTL, and a key that is not there`, async () => {
      const { id } = await list(profile(server, 'reader'));
      const { facts } = await app.caller.providerCatalog.redisKeyFacts({
        connectionId: id,
        database: 0,
        keys: [
          ...SEED_TYPES.map(([key]) => text64(key)),
          text64('ttl:session'),
          text64('no:such:key')
        ],
        sizes: false
      });
      expect(
        facts.slice(0, SEED_TYPES.length).map((fact) => [fact.state, fact.type, fact.pttl])
      ).toEqual(SEED_TYPES.map(([, type]) => ['ok', type, '-1']));
      expect(Number(facts[SEED_TYPES.length]?.pttl)).toBeGreaterThan(0);
      expect(facts.at(-1)).toEqual({ key: text64('no:such:key'), state: 'gone' });
    });
  }

  it("the inspector's sizes: the size command of each type and the memory", async () => {
    const { id } = await list(profile('redis8'));
    for (const [key, , command] of SEED_TYPES) {
      const { facts } = await app.caller.providerCatalog.redisKeyFacts({
        connectionId: id,
        database: 0,
        keys: [text64(key)],
        sizes: true
      });
      expect(facts[0]?.size?.command).toBe(command);
      expect(Number(facts[0]?.size?.count)).toBeGreaterThan(0);
      expect(Number(facts[0]?.memory)).toBeGreaterThan(0);
    }
  });

  it('the scoped user: denied outside app:*, ok for app:allowed', async () => {
    const { id } = await list(profile('valkey8', 'scoped'));
    const { facts } = await app.caller.providerCatalog.redisKeyFacts({
      connectionId: id,
      database: 0,
      keys: [text64('str:plain'), text64('app:allowed')],
      sizes: false
    });
    expect(facts.map((fact) => fact.state)).toEqual(['denied', 'ok']);
  });

  it('refuses sizes for more than one key, and more than 200 keys', async () => {
    const { id } = await list(profile('redis74'));
    const two = await rejection<TrpcError>(
      app.caller.providerCatalog.redisKeyFacts({
        connectionId: id,
        database: 0,
        keys: [text64('a'), text64('b')],
        sizes: true
      })
    );
    expect(two.code).toBe('BAD_REQUEST');
    const many = await rejection<TrpcError>(
      app.caller.providerCatalog.redisKeyFacts({
        connectionId: id,
        database: 0,
        keys: Array.from({ length: 201 }, (_, i) => text64(`k${i}`)),
        sizes: false
      })
    );
    expect(many.code).toBe('BAD_REQUEST');
  });
});

describe.skipIf(!up)('the Redis server information on the fixture', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: the reader gets the eight sections, the writer none`, async () => {
      const reader = await list(profile(server, 'reader'));
      const info = await app.caller.providerCatalog.redisServerInfo({ connectionId: reader.id });
      expect(info.denied).toEqual([]);
      expect(info.sections.map((section) => section.name)).toEqual([
        'server',
        'clients',
        'memory',
        'persistence',
        'stats',
        'replication',
        'keyspace',
        'modules'
      ]);
      const serverRows = new Map(info.sections[0]?.rows);
      expect(serverRows.has('redis_version')).toBe(true);
      // Valkey 8 names the mode server_mode.
      expect(serverRows.get('redis_mode') ?? serverRows.get('server_mode')).toBe('standalone');
      const writer = await list(profile(server, 'writer'));
      const refused = await app.caller.providerCatalog.redisServerInfo({ connectionId: writer.id });
      expect(refused.sections).toEqual([]);
      expect(refused.denied.length).toBe(8);
    });
  }

  it("Valkey's server section names Valkey", async () => {
    const { id } = await list(profile('valkey8', 'admin'));
    const info = await app.caller.providerCatalog.redisServerInfo({ connectionId: id });
    const rows = new Map(info.sections.find((section) => section.name === 'server')?.rows);
    expect(rows.get('server_name') ?? '').toBe('valkey');
  });
});
