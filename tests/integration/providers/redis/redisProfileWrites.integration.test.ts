import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { authAAD } from '@sidecar/connections/profileSecretAAD';
import * as schema from '@sidecar/platform/storage/schema';
import { sessionSecret } from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { KEEPS_ITS_TYPE } from '@sidecar/providers/profile/providerProfilesShared';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  POSTGRESQL_PROVIDER
} from '@sidecar/providers/providerRegistry';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { RedisProfilesRepository } from '@sidecar/providers/redis/redisProfilesRepository';
import { TelemetryEvents } from '@sidecar/telemetry';
import { providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';

/**
 * Redis profile writes and secret intents: the shared SQL codec for `provider_id = 'redis'` with
 * Redis's keys, through the routes and the model that `createProviderProfilesModel` builds.
 * PostgreSQL's suite holds the shared rules case by case; this one proves the dispatch, Redis's
 * config and Redis's change classes.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-profile-writes-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

const CONFIG: RedisConfig = {
  version: 1,
  host: 'cache.example',
  port: 6379,
  database: 0,
  username: 'app',
  tls: { mode: 'verify-system' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  accessMode: 'read-only',
  keySeparator: ':',
  scanCount: 500,
  databaseFilter: 'with-keys'
};
const KEEP = { action: 'keep' } as const;

function input(over: Partial<RedisProfileInput> = {}): RedisProfileInput {
  return {
    providerId: 'redis',
    name: 'Cache',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: CONFIG,
    secrets: { password: { action: 'set', value: 'rd-secret', persist: true }, sshPassword: KEEP },
    ...over
  };
}

function row(id: string) {
  return app.db.select().from(schema.connections).where(eq(schema.connections.id, id)).get();
}

async function create(over: Partial<RedisProfileInput> = {}): Promise<string> {
  return (await app.caller.providerProfiles.create({ profile: input(over) })).id;
}

function update(id: string, revision: number, over: Partial<RedisProfileInput>) {
  return app.caller.providerProfiles.update({
    connectionId: id,
    expectedConfigRevision: revision,
    profile: input({ secrets: { password: KEEP, sshPassword: KEEP }, ...over })
  });
}

describe('Redis profile writes', () => {
  it('writes the row with its provider and config version, and the password only as an envelope', async () => {
    const id = await create();
    const stored = row(id);
    expect(stored?.providerId).toBe('redis');
    expect(stored?.providerConfigVersion).toBe(1);
    expect(stored?.uri).toBeNull();
    expect(JSON.parse(stored?.providerConfig ?? '{}')).toEqual(CONFIG);
    expect(JSON.stringify(stored)).not.toContain('rd-secret');
    const envelope = (stored?.authConfig as Record<string, unknown> | undefined)?.['password'];
    const secrets = await testSecretsProvider('keychain')();
    expect(secrets.tryDecrypt(envelope as string, authAAD('password', id))).toBe('rd-secret');
    // The view and the summary come through the model the app builds (createProviderProfilesModel).
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(view).toMatchObject({
      providerId: 'redis',
      availability: 'available',
      config: CONFIG,
      secrets: { password: 'stored', sshPassword: 'none' },
      settings: { storeResultDocs: 'on', writeProtection: false },
      credentialsRequired: false
    });
    expect(JSON.stringify(view)).not.toContain('rd-secret');
    const summary = (await app.caller.providerProfiles.list()).find((s) => s.id === id);
    expect(summary).toMatchObject({ providerId: 'redis', availability: 'available' });
    expect((await app.runtime.profileService.redisTarget(id)).password).toBe('rd-secret');
    expect(await app.runtime.profileService.redisRevision(id)).toBe(1);
    // The console's run profile: the target with its secret, the name and the settings.
    const runProfile = await app.runtime.profileService.redisRunProfile(id);
    expect(runProfile).toMatchObject({
      id,
      providerId: 'redis',
      name: 'Cache',
      storeResultDocs: 'on',
      writeProtection: false,
      target: { connectionId: id, revision: 1, password: 'rd-secret' }
    });
  });

  it('a run profile whose view moved past the target is stale', async () => {
    const id = await create();
    const service = app.runtime.profileService;
    const view = await service.get(id);
    const moved = spyOn(service, 'get').mockResolvedValue({ ...view, configRevision: 2 } as never);
    try {
      expect(await rejection(service.redisRunProfile(id))).toBeInstanceOf(
        StaleProfileRevisionError
      );
    } finally {
      moved.mockRestore();
    }
  });

  it("a display change keeps the revision; Redis's own settings are a policy change, its endpoint a client change", async () => {
    const id = await create();
    expect((await update(id, 1, { name: 'Renamed' })).configRevision).toBe(1);
    const policy = await update(id, 1, {
      name: 'Renamed',
      config: { ...CONFIG, keySeparator: '/', scanCount: 1000 }
    });
    expect(policy.configRevision).toBe(2);
    const client = await update(id, 2, {
      name: 'Renamed',
      config: { ...CONFIG, keySeparator: '/', scanCount: 1000, port: 6380 }
    });
    expect(client.configRevision).toBe(3);
    const stale = await rejection<TrpcError>(update(id, 2, { name: 'Again' }));
    expect(stale.code).toBe('CONFLICT');
  });

  it('a kept password stays with the server and the user, and goes with a new user', async () => {
    const id = await create();
    await update(id, 1, { config: { ...CONFIG, database: 3 } });
    expect((await app.caller.providerProfiles.get({ connectionId: id })) as object).toMatchObject({
      secrets: { password: 'stored' }
    });
    await update(id, 2, { config: { ...CONFIG, database: 3, username: 'other' } });
    expect((await app.caller.providerProfiles.get({ connectionId: id })) as object).toMatchObject({
      secrets: { password: 'none' }
    });
  });

  it('with Save password off the password is held for the run, and the session route takes it', async () => {
    const id = await create({
      savePassword: false,
      secrets: { password: { action: 'set', value: 'typed', persist: false }, sshPassword: KEEP }
    });
    expect(
      (row(id)?.authConfig as Record<string, unknown> | undefined)?.['password']
    ).toBeUndefined();
    expect(sessionSecret(id, 1, 'database')).toBe('typed');
    expect((await app.runtime.profileService.redisTarget(id)).password).toBe('typed');
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect(sessionSecret(id, 1, 'database')).toBeUndefined();
    expect((await app.caller.providerProfiles.get({ connectionId: id })) as object).toMatchObject({
      credentialsRequired: true
    });
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: 1,
      password: 'again'
    });
    expect((await app.runtime.profileService.redisTarget(id)).password).toBe('again');
  });

  it('a saved profile keeps its engine: an input of another engine is refused both ways', async () => {
    const id = await create();
    const clickhouse: ClickhouseProfileInput = {
      providerId: 'clickhouse',
      name: 'Cache',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: 'cache.example',
        port: 8443,
        database: 'default',
        username: 'app',
        tls: { mode: 'verify-system' },
        connectTimeoutMs: 10_000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: { password: KEEP, sshPassword: KEEP }
    };
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.update({
        connectionId: id,
        expectedConfigRevision: 1,
        profile: clickhouse
      })
    );
    expect(refused.message).toBe(KEEPS_ITS_TYPE);
    const ch = (
      await app.caller.providerProfiles.create({ profile: { ...clickhouse, name: 'CH' } })
    ).id;
    const back = await rejection<TrpcError>(update(ch, 1, { name: 'CH' }));
    expect(back.message).toBe(KEEPS_ITS_TYPE);
    expect(row(id)?.configRevision).toBe(1);
  });

  it('the strict schema refuses a SQL field, a CA with another mode and a host key in the input', async () => {
    for (const config of [
      { ...CONFIG, resultCap: 1000 },
      { ...CONFIG, tls: { mode: 'verify-system', caPath: 'ca.crt' } },
      { ...CONFIG, keySeparator: '::' },
      {
        ...CONFIG,
        ssh: {
          host: 'jump',
          port: 22,
          username: 'u',
          authMethod: 'password',
          hostKey: { keyType: 'ssh-ed25519', sha256: `SHA256:${'A'.repeat(43)}` }
        }
      }
    ]) {
      const refused = await rejection<TrpcError>(
        app.caller.providerProfiles.create({
          profile: input({ config: config as unknown as RedisConfig })
        })
      );
      expect(refused.code).toBe('BAD_REQUEST');
    }
  });

  it('a delete removes the row; a MongoDB route refuses a Redis ID', async () => {
    const id = await create();
    const connected = await rejection<TrpcError & { cause?: unknown }>(
      app.caller.connectionTree.connect({ connectionId: id })
    );
    expect(providerErrorCode(connected.cause)).toBe('PROVIDER_UNAVAILABLE');
    expect(connected.message).toContain('it is a redis connection');
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    expect(row(id)).toBeUndefined();
  });

  it('the create, protection and delete events name the engine and no host', async () => {
    const telemetry = spyTelemetry();
    try {
      const id = await create();
      await update(id, 1, { writeProtection: { enabled: true } });
      await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
      const sent = (event: string) =>
        telemetry.tracked.filter(([name]) => name === event).map(([, properties]) => properties);
      expect(sent(TelemetryEvents.CONNECTION_CREATED)).toEqual([
        { provider: 'redis', has_ssh: false, has_ssl: true, is_first_ever: true }
      ]);
      expect(sent(TelemetryEvents.WRITE_PROTECTION_CONFIGURED)).toEqual([
        { provider: 'redis', enabled: true }
      ]);
      expect(sent(TelemetryEvents.CONNECTION_DELETED)).toEqual([{ provider: 'redis' }]);
    } finally {
      telemetry.restore();
    }
  });

  it('a build without Redis decodes no Redis row and writes none', async () => {
    const id = await create();
    const off = new RedisProfilesRepository(
      app.db,
      testSecretsProvider('keychain'),
      createProviderRegistry([MONGODB_PROVIDER, POSTGRESQL_PROVIDER])
    );
    expect(await off.profileForView(id)).toBeUndefined();
    expect(await off.secretsOf(id)).toBeUndefined();
    expect((await off.summaries()).get(id)?.availability).toBe('unsupported');
    expect(() => off.updateDisplay(id, { name: 'x' })).toThrow();
    expect(off.ownsRow(id)).toBe(false);
  });
});
