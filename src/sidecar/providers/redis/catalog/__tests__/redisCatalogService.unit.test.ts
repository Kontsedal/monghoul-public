import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { RedisCatalogCache } from '@sidecar/providers/redis/catalog/redisCatalogCache';
import { RedisCatalog } from '@sidecar/providers/redis/catalog/redisCatalogService';
import type { RedisTarget } from '@sidecar/providers/redis/client/redisEndpoint';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * The Redis catalog service on a real catalog cache: the listing writes the databases with keys
 * and the own one, a complete listing answers from the cache, the filter shows the empty databases
 * or not, a failed read keeps the cache, a changed listing sends one event, and the list stops at
 * 1,024 rows. A fake read answers the server.
 */

let made: ReturnType<typeof createTestDatabase>;
let cache: RedisCatalogCache;
beforeAll(() => {
  made = createTestDatabase('redis-catalog-unit');
  cache = new RedisCatalogCache(made.db);
});
afterAll(() => {
  made.sqlite.close();
  cleanupTestDatabase(made.path);
});

let counter = 0;
let events: AtomicEvent[] = [];
/** What the fake server answers: the CONFIG count and the INFO text, or a failure. */
let server: { databases: string | null; info: string; fail?: Error };
let reads = 0;

beforeEach(() => {
  events = [];
  reads = 0;
  forgotten = [];
  typed = false;
  server = {
    databases: '16',
    info: '# Keyspace\r\ndb0:keys=24,expires=1\r\ndb1:keys=200000,expires=0\r\n'
  };
});

const bytes = (text: string) => new TextEncoder().encode(text);
/** The message of a promise that must reject. */
const failure = async (promise: Promise<unknown>) => (await rejection(promise)).message;

/** A profile row in the store, so the cache's revision check holds, and its target. */
function profile(config: Partial<RedisConfig> = {}): RedisTarget {
  const id = `rd-${++counter}`;
  made.sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('${id}', 'redis', 1, 1, '{}', '${id}', NULL, 0, 0)`
    )
    .run();
  return {
    connectionId: id,
    revision: 1,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: 6379,
      database: 0,
      username: '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys',
      ...config
    },
    password: undefined,
    sshPassword: undefined
  };
}

/** The cached read's profile, with no secret: the target's revision and config. */
const profileOf = (target: RedisTarget) => async () => ({
  revision: target.revision,
  config: target.config
});

/** The typed passwords the catalog forgot, by profile. */
let forgotten: string[] = [];
let typed = false;

function catalog(target: RedisTarget): RedisCatalog {
  return new RedisCatalog({
    connections: {
      read: async (): Promise<RedisReply[]> => {
        reads++;
        if (server.fail) throw server.fail;
        return [
          server.databases === null
            ? { kind: 'error', bytes: bytes('NOPERM no config') }
            : {
                kind: 'array',
                items: [
                  { kind: 'bulk', bytes: bytes('databases') },
                  { kind: 'bulk', bytes: bytes(server.databases) }
                ]
              },
          { kind: 'bulk', bytes: bytes(server.info) }
        ];
      }
    },
    targetOf: async () => target,
    profileOf: profileOf(target),
    forgetPassword: (connectionId) => {
      forgotten.push(connectionId);
      return typed;
    },
    cache,
    broadcast: (event) => events.push(event)
  });
}

const request = (target: RedisTarget, refresh = true) => ({
  connectionId: target.connectionId,
  providerId: 'redis' as const,
  refresh
});
const indexes = (page: { items: { name: string }[] }) => page.items.map((item) => item.name);

describe('the Redis databases listing', () => {
  it('lists the databases with keys, then answers from the cache until a refresh', async () => {
    const target = profile();
    const service = catalog(target);
    const page = await service.listDatabases(request(target));
    expect(indexes(page)).toEqual(['0', '1']);
    expect(page).toMatchObject({
      providerId: 'redis',
      databases: 16,
      databasesAssumed: false,
      own: 0,
      counts: 'info',
      cut: false,
      complete: true,
      coverage: 'complete'
    });
    expect(page.items[1]?.metadata).toEqual({ keys: 200000, expires: 0, source: 'info' });
    expect(page.items[0]?.id).toMatch(/^pr:/);
    expect(reads).toBe(1);
    const cached = await service.listDatabases(request(target, false));
    expect(reads).toBe(1);
    expect(cached).toMatchObject({ factsKnown: true, databasesAssumed: false });
    expect(indexes(cached)).toEqual(['0', '1']);
    await service.listDatabases(request(target, true));
    expect(reads).toBe(2);
  });

  it('a cached read never reads the server, needs no password, and says when its facts are unknown', async () => {
    const target = profile();
    await catalog(target).listDatabases(request(target));
    reads = 0;
    // A new run of the sidecar: no facts in memory, and the profile saves no password.
    const restarted = new RedisCatalog({
      connections: {
        read: async () => {
          reads++;
          return [];
        }
      },
      targetOf: async () => {
        throw new PasswordRequiredError(target.connectionId);
      },
      profileOf: profileOf(target),
      forgetPassword: () => false,
      cache,
      broadcast: () => undefined
    });
    const page = await restarted.listDatabases(request(target, false));
    expect(reads).toBe(0);
    expect(page).toMatchObject({ factsKnown: false, coverage: 'complete' });
    // The cached rows keep the counts the last listing read.
    expect(page.items[1]?.metadata).toEqual({ keys: 200000, expires: 0, source: 'info' });
    // A first cached read of a profile nothing listed says so, and reads nothing.
    const fresh = profile();
    expect(await catalog(fresh).listDatabases(request(fresh, false))).toMatchObject({
      coverage: 'never',
      factsKnown: false
    });
    expect(reads).toBe(0);
  });

  it("shows the profile's own database with no keys, and every database with the filter all", async () => {
    const own = profile({ database: 5 });
    expect(indexes(await catalog(own).listDatabases(request(own)))).toEqual(['0', '1', '5']);
    const all = profile({ databaseFilter: 'all' });
    const page = await catalog(all).listDatabases(request(all));
    expect(indexes(page)).toEqual(Array.from({ length: 16 }, (_, i) => String(i)));
    expect(page.items[7]?.metadata).toEqual({ keys: 0, expires: 0, source: 'info' });
  });

  it('a user with no CONFIG gets the notice', async () => {
    server.databases = null;
    const target = profile();
    expect(await catalog(target).listDatabases(request(target))).toMatchObject({
      databases: 16,
      databasesAssumed: true
    });
  });

  it('sends one listing event when rows changed, and none when nothing did', async () => {
    const target = profile();
    const service = catalog(target);
    await service.listDatabases(request(target));
    expect(events).toEqual([
      {
        type: 'providerCatalog:invalidate',
        payload: { connectionId: target.connectionId, listing: 'redis', parentKey: 'root' }
      }
    ]);
    await service.listDatabases(request(target, true));
    expect(events.length).toBe(1);
    server.info = '# Keyspace\r\ndb0:keys=25,expires=1\r\ndb1:keys=200000,expires=0\r\n';
    await service.listDatabases(request(target, true));
    expect(events.length).toBe(2);
  });

  it('a failed read throws, and the cache keeps its rows as stale', async () => {
    const target = profile();
    const service = catalog(target);
    await service.listDatabases(request(target));
    server.fail = new Error('The Redis connection closed.');
    expect(await failure(service.listDatabases(request(target, true)))).toBe(
      'The Redis connection closed.'
    );
    const page = await service.listDatabases(request(target, false));
    expect(indexes(page)).toEqual(['0', '1']);
    expect(page.coverage).toBe('stale');
  });

  it('a refused typed password is forgotten and asks again; a stored one does not', async () => {
    const target = profile();
    server.fail = new RedisServerError('WRONGPASS', 'WRONGPASS invalid username-password pair');
    typed = true;
    const asked = await rejection(catalog(target).listDatabases(request(target)));
    expect(asked).toBeInstanceOf(PasswordRequiredError);
    expect(forgotten).toEqual([target.connectionId]);
    typed = false;
    expect(await failure(catalog(target).listDatabases(request(target)))).toContain('WRONGPASS');
    // Another refusal forgets nothing.
    server.fail = new RedisServerError('NOPERM', 'NOPERM this user has no permissions');
    forgotten = [];
    await failure(catalog(target).listDatabases(request(target)));
    expect(forgotten).toEqual([]);
  });

  it('a scan, a key read and the server info forget a refused typed password too', async () => {
    const target = profile();
    const service = catalog(target);
    server.fail = new RedisServerError('WRONGPASS', 'WRONGPASS invalid username-password pair');
    typed = true;
    const reads = [
      service.scan({
        connectionId: target.connectionId,
        database: 0,
        scanId: 's1',
        pattern: '*',
        cursor: '0'
      } as never),
      service.keyFacts({
        connectionId: target.connectionId,
        database: 0,
        keys: ['YQ=='],
        sizes: false
      } as never),
      service.serverInfo(target.connectionId)
    ];
    for (const read of reads) expect(await rejection(read)).toBeInstanceOf(PasswordRequiredError);
    expect(forgotten).toEqual([target.connectionId, target.connectionId, target.connectionId]);
    // A stored password is not forgotten: the server's words stay.
    typed = false;
    expect(await failure(service.serverInfo(target.connectionId))).toContain('WRONGPASS');
  });

  it("a lost connection says it in Test's words, and keeps its class", async () => {
    const target = profile();
    server.fail = new RedisConnectionError('connect', 'connect ECONNREFUSED 127.0.0.1:6379');
    const error = await rejection(catalog(target).listDatabases(request(target)));
    expect(error).toBeInstanceOf(RedisConnectionError);
    expect((error as Error).message).toContain('Cannot reach the Redis server at 127.0.0.1:6379');
    const scan = await rejection(catalog(target).serverInfo(target.connectionId));
    expect((scan as Error).message).toContain('Cannot reach the Redis server at 127.0.0.1:6379');
  });

  it('after a restart, the filter all still lists the empty databases', async () => {
    const all = profile({ databaseFilter: 'all' });
    await catalog(all).listDatabases(request(all));
    // A new catalog has no facts of this run, as after a restart; it reads the cache only.
    reads = 0;
    const page = await catalog(all).listDatabases(request(all, false));
    expect(reads).toBe(0);
    expect(page.factsKnown).toBe(false);
    expect(indexes(page)).toEqual(Array.from({ length: 16 }, (_, i) => String(i)));
    expect(page.items[7]?.metadata).toEqual({ keys: 0, expires: 0, source: 'info' });
    // The filter with-keys of the same cache keeps the databases with keys.
    const withKeys = { ...all, config: { ...all.config, databaseFilter: 'with-keys' as const } };
    expect(indexes(await catalog(withKeys).listDatabases(request(withKeys, false)))).toEqual([
      '0',
      '1'
    ]);
  });

  it('stops at 1,024 rows and says so', async () => {
    server.databases = '5000';
    const target = profile({ databaseFilter: 'all' });
    const page = await catalog(target).listDatabases(request(target));
    expect(page.items.length).toBe(1024);
    expect(page.cut).toBe(true);
    expect(page.databases).toBe(5000);
    expect(page.items.at(-1)?.name).toBe('1023');
  });

  it('two listings at once both answer, and the newer one writes the rows', async () => {
    const target = profile();
    const service = catalog(target);
    const [first, second] = await Promise.all([
      service.listDatabases(request(target, true)),
      service.listDatabases(request(target, true))
    ]);
    // The superseded one answers the cache as it stands; neither throws.
    expect(first.providerId).toBe('redis');
    expect(indexes(second)).toEqual(['0', '1']);
  });

  it('over 1,024 databases with keys, the list is cut and keeps the own one', async () => {
    server.databases = '2000';
    server.info = `# Keyspace\r\n${Array.from({ length: 1100 }, (_, i) => `db${i}:keys=1,expires=0`).join('\r\n')}\r\n`;
    const target = profile({ database: 1500 });
    const page = await catalog(target).listDatabases(request(target));
    expect(page.items.length).toBe(1024);
    expect(page.cut).toBe(true);
    expect(page.items.at(-1)?.name).toBe('1500');
    expect(page.items.at(-2)?.name).toBe('1022');
  });

  it('a first listing that fails still shows the own database, and no invented ones', async () => {
    server.fail = new Error('NOPERM this user has no permissions');
    const keys = profile({ database: 4 });
    expect(await failure(catalog(keys).listDatabases(request(keys)))).toContain('NOPERM');
    const page = await catalog(keys).listDatabases(request(keys, false));
    expect(page.factsKnown).toBe(false);
    expect(indexes(page)).toEqual(['4']);
    expect(page.items[0]?.metadata.source).toBe('none');
    const all = profile({ database: 4, databaseFilter: 'all' });
    expect(indexes(await catalog(all).listDatabases(request(all, false)))).toEqual(['4']);
  });

  it('a Stop while the scan reads its profile ends it before its first call', async () => {
    const target = profile();
    let scans = 0;
    const service = new RedisCatalog({
      connections: {
        read: async () => {
          scans++;
          return [];
        }
      },
      targetOf: async () => {
        await Bun.sleep(30);
        return target;
      },
      profileOf: profileOf(target),
      forgetPassword: () => false,
      cache,
      broadcast: () => undefined
    });
    const scanId = crypto.randomUUID();
    const running = service.scan({
      connectionId: target.connectionId,
      database: 0,
      scanId,
      pattern: '',
      cursor: '0'
    });
    await Bun.sleep(5);
    expect(service.stopScan(scanId)).toBe(true);
    expect(await running).toMatchObject({ ended: 'stopped', calls: 0, cursor: '0' });
    expect(scans).toBe(0);
  });

  it('a new revision reads the server again: the facts of the old one are not used', async () => {
    const target = profile();
    const service = catalog(target);
    await service.listDatabases(request(target));
    made.sqlite
      .query(`UPDATE connections SET config_revision = 2 WHERE id = '${target.connectionId}'`)
      .run();
    const next = { ...target, revision: 2 };
    const again = new RedisCatalog({
      connections: {
        read: async () => {
          reads++;
          return [
            { kind: 'error', bytes: bytes('NOPERM') },
            { kind: 'bulk', bytes: bytes('# Keyspace\r\ndb2:keys=3,expires=0\r\n') }
          ];
        }
      },
      targetOf: async () => next,
      profileOf: profileOf(next),
      forgetPassword: () => false,
      cache,
      broadcast: () => undefined
    });
    const page = await again.listDatabases(request(next));
    expect(indexes(page)).toEqual(['0', '2']);
  });
});
