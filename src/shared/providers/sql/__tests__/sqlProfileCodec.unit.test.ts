import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { OfferedHostKey } from '@shared/connectionTypes';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { SqlProfileConfig } from '@shared/providers/sql/sqlProfile';
import type { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { HostKeyServerChangedError } from '@sidecar/connections/profileHostKey';
import { ClickhouseProfilesRepository } from '@sidecar/providers/clickhouse/clickhouseProfilesRepository';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import { ProviderProfilesRepository } from '@sidecar/providers/profile/providerProfilesRepository';
import {
  REDIS_PROFILE_KEYS,
  RedisProfilesRepository
} from '@sidecar/providers/redis/redisProfilesRepository';
import {
  changesOf,
  type SqlRowColumns,
  sameSshIdentity
} from '@sidecar/providers/sql/profile/sqlProfileWrites';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';

/**
 * The SQL profile codec: the SSH password rules, the kinds of change, the host key and the engine
 * dispatch of the profile repository. Redis shares the codec with its own keys.
 */

let made: ReturnType<typeof createTestDatabase>;
const secrets = testSecretsProvider('keychain');
let codec: ClickhouseProfilesRepository;

beforeAll(() => {
  made = createTestDatabase('sql-profile-codec');
  codec = new ClickhouseProfilesRepository(made.db, secrets);
});
afterAll(() => {
  made.sqlite.close();
  cleanupTestDatabase(made.path);
});

const SSH: {
  host: string;
  port: number;
  username: string;
  authMethod: 'password' | 'privateKey';
} = { host: 'jump.example', port: 22, username: 'jumper', authMethod: 'password' };
const CONFIG: ClickhouseConfig = {
  version: 1,
  host: 'ch.example',
  port: 8443,
  database: 'analytics',
  username: 'reader',
  tls: { mode: 'verify-system' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-only'
};
const KEEP = { action: 'keep' } as const;

function input(over: Partial<ClickhouseProfileInput> = {}): ClickhouseProfileInput {
  return {
    providerId: 'clickhouse',
    name: 'Events',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: { ...CONFIG, ssh: SSH },
    secrets: {
      password: { action: 'set', value: 'db-secret', persist: true },
      sshPassword: { action: 'set', value: 'ssh-secret', persist: true }
    },
    ...over
  };
}

function columns(over: Partial<SqlRowColumns> = {}): SqlRowColumns {
  return {
    name: 'Events',
    color: null,
    config: CONFIG as SqlProfileConfig,
    authConfig: { savePassword: true, password: 'envelope' },
    sshConfig: null,
    storeResultDocs: null,
    writeProtection: null,
    ...over
  };
}

describe('sameSshIdentity', () => {
  const config = (ssh: Partial<typeof SSH> | null): SqlProfileConfig =>
    ({ ...CONFIG, ...(ssh ? { ssh: { ...SSH, ...ssh } } : {}) }) as SqlProfileConfig;

  it('is true for the same SSH host, port, user and method, and for no SSH on both sides', () => {
    expect(sameSshIdentity(config({}), config({}))).toBe(true);
    expect(sameSshIdentity(config(null), config(null))).toBe(true);
  });

  it('is false when one part differs, or when only one side has SSH', () => {
    expect(sameSshIdentity(config({}), config({ host: 'other' }))).toBe(false);
    expect(sameSshIdentity(config({}), config({ port: 2222 }))).toBe(false);
    expect(sameSshIdentity(config({}), config({ username: 'someone' }))).toBe(false);
    expect(sameSshIdentity(config({}), config({ authMethod: 'privateKey' }))).toBe(false);
    expect(sameSshIdentity(config({}), config(null))).toBe(false);
    expect(sameSshIdentity(config(null), config({}))).toBe(false);
  });
});

describe('changesOf', () => {
  it('is empty for an identical save', () => {
    expect(changesOf(columns(), columns()).size).toBe(0);
  });

  it('run on open off is a policy change; absent and true are the same', () => {
    const on = columns({ config: { ...CONFIG, autoRunOnOpen: true } as SqlProfileConfig });
    const off = columns({ config: { ...CONFIG, autoRunOnOpen: false } as SqlProfileConfig });
    expect([...changesOf(columns(), off)]).toEqual(['policy']);
    expect([...changesOf(off, columns())]).toEqual(['policy']);
    expect(changesOf(columns(), on).size).toBe(0);
  });

  it('Stage edits off is a view change, which keeps the revision; absent and true are the same', () => {
    const on = columns({ config: { ...CONFIG, stageEdits: true } as SqlProfileConfig });
    const off = columns({ config: { ...CONFIG, stageEdits: false } as SqlProfileConfig });
    // A view change is a change, so a save of only the setting writes the row.
    expect([...changesOf(columns(), off)]).toEqual(['view']);
    expect([...changesOf(off, columns())]).toEqual(['view']);
    expect(changesOf(columns(), on).size).toBe(0);
  });

  it('a stored enumValuesInStrings is no change at all', () => {
    const off = columns({ config: { ...CONFIG, enumValuesInStrings: false } as SqlProfileConfig });
    expect(changesOf(columns(), off).size).toBe(0);
    expect(changesOf(off, columns()).size).toBe(0);
  });

  it('a change of Save password only is a client change', () => {
    const next = columns({ authConfig: { savePassword: false, password: 'envelope' } });
    expect([...changesOf(columns(), next)]).toEqual(['client']);
  });

  it('a change of the name is a display change only', () => {
    expect([...changesOf(columns(), columns({ name: 'Other' }))]).toEqual(['display']);
  });
});

const REDIS: RedisConfig = {
  version: 1,
  host: 'cache.example',
  port: 6379,
  database: 0,
  username: '',
  tls: { mode: 'disable' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  accessMode: 'read-write',
  keySeparator: ':',
  scanCount: 500,
  databaseFilter: 'with-keys'
};

function redisColumns(config: Partial<RedisConfig> = {}): SqlRowColumns<RedisConfig> {
  return {
    name: 'Cache',
    color: null,
    config: { ...REDIS, ...config },
    authConfig: { savePassword: true, password: 'envelope' },
    sshConfig: null,
    storeResultDocs: null,
    writeProtection: null
  };
}

describe('changesOf with the Redis keys', () => {
  const changes = (config: Partial<RedisConfig>) => [
    ...changesOf(redisColumns(), redisColumns(config), false, REDIS_PROFILE_KEYS)
  ];

  it('is empty for an identical save', () => {
    expect(changes({})).toEqual([]);
  });

  it('a change of a setting the run or the key browser reads is a policy change only', () => {
    for (const config of [
      { keySeparator: '/' },
      { scanCount: 1000 },
      { databaseFilter: 'all' },
      { database: 3 },
      { queryTimeoutMs: 60_000 },
      { accessMode: 'read-only' }
    ] as Partial<RedisConfig>[]) {
      expect({ config, changes: changes(config) }).toEqual({ config, changes: ['policy'] });
    }
  });

  it('a change of what a connection is opened with is a client change only', () => {
    for (const config of [
      { host: 'other.example' },
      { port: 6380 },
      { username: 'monghoul_reader' },
      { tls: { mode: 'verify-ca', caPath: 'C:/ca.pem' } },
      { tls: { mode: 'verify-system', skipHostCheck: true } },
      { ssh: { host: 'jump.example', port: 22, username: 'jumper', authMethod: 'password' } },
      { connectTimeoutMs: 20_000 }
    ] as Partial<RedisConfig>[]) {
      expect({ config, changes: changes(config) }).toEqual({ config, changes: ['client'] });
    }
  });

  it('skipHostCheck false and absent are no change', () => {
    const tls = { mode: 'verify-system' } as RedisConfig['tls'];
    const before = redisColumns({ tls });
    const after = redisColumns({ tls: { ...tls, skipHostCheck: false } });
    expect([...changesOf(before, after, false, REDIS_PROFILE_KEYS)]).toEqual([]);
    const on = redisColumns({ tls: { ...tls, skipHostCheck: true } });
    expect([...changesOf(before, on, false, REDIS_PROFILE_KEYS)]).toEqual(['client']);
  });

  it('with the SQL keys, a changed separator would read as no change', () => {
    const sqlKeys = changesOf(
      redisColumns() as unknown as SqlRowColumns,
      redisColumns({ keySeparator: '/' }) as unknown as SqlRowColumns
    );
    expect(sqlKeys.size).toBe(0);
  });
});

let counter = 0;
/** Adds a profile with a name no other profile has. */
async function addNamed(over: Partial<ClickhouseProfileInput> = {}) {
  const name = over.name ?? `Events ${++counter}`;
  const { id } = await codec.add(input({ ...over, name }));
  return { id, name };
}

describe('the profile codec', () => {
  it('opens the SSH password only for the password method', async () => {
    const { id } = await addNamed();
    const opened = await codec.secretsOf(id);
    expect(opened).toMatchObject({ password: 'db-secret', sshPassword: 'ssh-secret' });
    // The stored password stays, and the profile now names the key method.
    made.sqlite.query('UPDATE connections SET provider_config = ? WHERE id = ?').run(
      JSON.stringify({
        ...CONFIG,
        ssh: { ...SSH, authMethod: 'privateKey', privateKeyPath: '/keys/id' }
      }),
      id
    );
    const viaKey = await codec.secretsOf(id);
    expect(viaKey?.config.ssh?.authMethod).toBe('privateKey');
    expect(viaKey?.sshPassword).toBeUndefined();
    expect(viaKey?.password).toBe('db-secret');
  });

  it('refuses to trust a host key for a profile with no SSH', async () => {
    const { id } = await addNamed({ config: CONFIG });
    const offered: OfferedHostKey = {
      host: 'jump.example',
      port: 22,
      keyType: 'ssh-ed25519',
      sha256: 'abc'
    };
    expect(() => codec.setHostKey(id, offered)).toThrow(HostKeyServerChangedError);
    expect(codec.setHostKey(id, null)).toBe(false);
  });

  it('a kept SSH password goes when the SSH user changes', async () => {
    const { id, name } = await addNamed();
    await codec.update(
      id,
      input({
        name,
        config: { ...CONFIG, ssh: { ...SSH, username: 'someone' } },
        secrets: { password: KEEP, sshPassword: KEEP }
      }),
      { expectedRevision: 1 }
    );
    const opened = await codec.secretsOf(id);
    expect(opened?.sshPassword).toBeUndefined();
    expect(opened?.password).toBe('db-secret');
  });

  it('a kept SSH password stays while the SSH server and user stay', async () => {
    const { id, name } = await addNamed();
    await codec.update(id, input({ name, secrets: { password: KEEP, sshPassword: KEEP } }), {
      expectedRevision: 1
    });
    expect((await codec.secretsOf(id))?.sshPassword).toBe('ssh-secret');
  });

  it('a change of Save password only raises the revision', async () => {
    const { id, name } = await addNamed();
    const write = await codec.update(
      id,
      input({ name, savePassword: false, secrets: { password: KEEP, sshPassword: KEEP } }),
      { expectedRevision: 1 }
    );
    expect(write.changes.has('client')).toBe(true);
    expect(write.revision).toBe(2);
  });

  it('a save of Stage edits only writes the setting and keeps the revision', async () => {
    const postgresql = new PostgresqlProfilesRepository(made.db, secrets);
    const config: PostgresqlConfig = {
      version: 1,
      host: 'pg.example',
      port: 5432,
      database: 'shop',
      username: 'app',
      tls: { mode: 'verify-full' },
      connectTimeoutMs: 10_000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    };
    const profile = (over: Partial<PostgresqlProfileInput>): PostgresqlProfileInput => ({
      providerId: 'postgresql',
      name: 'Shop stage edits',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: 'db-secret', persist: true },
        sshPassword: { action: 'clear' }
      },
      ...over
    });
    const { id } = await postgresql.add(profile({}));
    const write = await postgresql.update(
      id,
      profile({
        config: { ...config, stageEdits: false },
        secrets: { password: KEEP, sshPassword: KEEP }
      }),
      { expectedRevision: 1 }
    );
    expect([...write.changes]).toEqual(['view']);
    expect(write.bumped).toBe(false);
    expect(write.revision).toBe(1);
    expect((await postgresql.profileForView(id))?.config.stageEdits).toBe(false);
  });

  it('a display change with a color only keeps the name', async () => {
    const { id } = await addNamed({ name: 'Keep me' });
    expect(codec.updateDisplay(id, { color: '#ff0000' })).toBe(true);
    const view = await codec.profileForView(id);
    expect(view?.identity).toMatchObject({ name: 'Keep me', color: '#ff0000' });
  });
});

describe('the Redis profile codec', () => {
  let redis: RedisProfilesRepository;
  beforeAll(() => {
    redis = new RedisProfilesRepository(made.db, secrets);
  });

  function redisInput(over: Partial<RedisProfileInput> = {}): RedisProfileInput {
    return {
      providerId: 'redis',
      name: 'Cache',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: REDIS,
      secrets: {
        password: { action: 'set', value: 'redis-secret', persist: true },
        sshPassword: { action: 'clear' }
      },
      ...over
    };
  }

  it('stores the config with no secret and reads it back through its strict schema', async () => {
    const { id } = await redis.add(redisInput({ name: 'Cache read' }));
    const stored = made.sqlite
      .query<{ provider_id: string; provider_config: string }, [string]>(
        'SELECT provider_id, provider_config FROM connections WHERE id = ?'
      )
      .get(id);
    expect(stored?.provider_id).toBe('redis');
    expect(JSON.parse(stored?.provider_config ?? '')).toEqual(REDIS);
    expect(stored?.provider_config).not.toContain('redis-secret');
    expect((await redis.profileForView(id))?.config).toEqual(REDIS);
    expect((await redis.secretsOf(id))?.password).toBe('redis-secret');
  });

  it('a changed separator raises the revision as a policy change and keeps the password', async () => {
    const { id } = await redis.add(redisInput({ name: 'Cache policy' }));
    const write = await redis.update(
      id,
      redisInput({
        name: 'Cache policy',
        config: { ...REDIS, keySeparator: '/' },
        secrets: { password: KEEP, sshPassword: KEEP }
      }),
      { expectedRevision: 1 }
    );
    expect([...write.changes]).toEqual(['policy']);
    expect(write.revision).toBe(2);
    expect((await redis.secretsOf(id))?.password).toBe('redis-secret');
  });

  it('a save of Stage edits only writes the setting and keeps the revision', async () => {
    const { id } = await redis.add(redisInput({ name: 'Cache view' }));
    const write = await redis.update(
      id,
      redisInput({
        name: 'Cache view',
        config: { ...REDIS, stageEdits: false },
        secrets: { password: KEEP, sshPassword: KEEP }
      }),
      { expectedRevision: 1 }
    );
    expect([...write.changes]).toEqual(['view']);
    expect(write.revision).toBe(1);
    expect((await redis.profileForView(id))?.config).toEqual({ ...REDIS, stageEdits: false });
    expect((await redis.secretsOf(id))?.password).toBe('redis-secret');
  });

  it('a changed user is a client change and drops the kept password', async () => {
    const { id } = await redis.add(redisInput({ name: 'Cache client' }));
    const write = await redis.update(
      id,
      redisInput({
        name: 'Cache client',
        config: { ...REDIS, username: 'monghoul_reader' },
        secrets: { password: KEEP, sshPassword: KEEP }
      }),
      { expectedRevision: 1 }
    );
    expect(write.changes.has('client')).toBe(true);
    expect((await redis.secretsOf(id))?.password).toBeUndefined();
  });

  it('reads a stored config the schema refuses as unsupported', async () => {
    const { id } = await redis.add(redisInput({ name: 'Cache broken' }));
    made.sqlite
      .query('UPDATE connections SET provider_config = ? WHERE id = ?')
      .run(JSON.stringify({ ...REDIS, scanCount: 1 }), id);
    expect(await redis.profileForView(id)).toBeUndefined();
  });
});

describe('the engine dispatch of the profile repository', () => {
  const rows = {} as ConnectionsRepository;
  const postgresOnly = () =>
    new ProviderProfilesRepository(rows, new PostgresqlProfilesRepository(made.db, secrets));

  it('answers no secrets for an engine with no codec', async () => {
    expect(await postgresOnly().sqlSecretsOf('clickhouse', 'any-id')).toBeUndefined();
  });

  it('refuses to add a profile of an engine with no codec', async () => {
    const error = await rejection<Error>((async () => postgresOnly().addSql(input(), {}))());
    expect(error.message).toBe('No profile codec for clickhouse.');
  });

  it('reads a Redis row through the Redis codec, and through the rows without one', async () => {
    const redis = new RedisProfilesRepository(made.db, secrets);
    const { id } = await redis.add({
      providerId: 'redis',
      name: 'Cache dispatch',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: false,
      config: REDIS,
      secrets: { password: { action: 'clear' }, sshPassword: { action: 'clear' } }
    });
    const redisRows = {
      providerOf: async () => 'redis',
      profileForView: async () => ({ availability: 'unsupported' })
    } as unknown as ConnectionsRepository;
    const withRedis = new ProviderProfilesRepository(
      redisRows,
      new PostgresqlProfilesRepository(made.db, secrets),
      redis
    );
    expect(await withRedis.profileForView(id)).toMatchObject({
      availability: 'available',
      providerId: 'redis',
      config: REDIS
    });
    const without = new ProviderProfilesRepository(
      redisRows,
      new PostgresqlProfilesRepository(made.db, secrets)
    );
    expect(await without.profileForView(id)).toEqual({ availability: 'unsupported' } as never);
  });
});
