import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { PostgresqlProfileInput } from '@shared/providers/postgresql/postgresqlProfile';
import { DEFAULT_CLICKHOUSE_TREE } from '@shared/providers/providerUiState';
import { authAAD } from '@sidecar/connections/profileSecretAAD';
import * as schema from '@sidecar/platform/storage/schema';
import { ClickhouseProfilesRepository } from '@sidecar/providers/clickhouse/clickhouseProfilesRepository';
import { sessionSecret } from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { KEEPS_ITS_TYPE } from '@sidecar/providers/profile/providerProfilesShared';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  POSTGRESQL_PROVIDER
} from '@sidecar/providers/providerRegistry';
import { TelemetryEvents } from '@sidecar/telemetry';
import { providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';

/**
 * ClickHouse profile writes and secret intents: the SQL codec (`sql/profile/sqlProfilesRepository.ts`) for
 * `provider_id = 'clickhouse'`, through the routes. PostgreSQL's suite
 * (`postgresqlProfileWrites.integration.test.ts`) holds the shared rules case by case; this one proves the
 * dispatch and ClickHouse's config.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-profile-writes-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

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
    config: CONFIG,
    secrets: { password: { action: 'set', value: 'ch-secret', persist: true }, sshPassword: KEEP },
    ...over
  };
}

function row(id: string) {
  return app.db.select().from(schema.connections).where(eq(schema.connections.id, id)).get();
}

async function create(over: Partial<ClickhouseProfileInput> = {}): Promise<string> {
  return (await app.caller.providerProfiles.create({ profile: input(over) })).id;
}

function update(id: string, revision: number, over: Partial<ClickhouseProfileInput>) {
  return app.caller.providerProfiles.update({
    connectionId: id,
    expectedConfigRevision: revision,
    profile: input({ secrets: { password: KEEP, sshPassword: KEEP }, ...over })
  });
}

describe('ClickHouse profile writes', () => {
  it('writes the row with its provider and config version, and the password as an envelope', async () => {
    const id = await create();
    const stored = row(id);
    expect(stored?.providerId).toBe('clickhouse');
    expect(stored?.providerConfigVersion).toBe(1);
    expect(stored?.uri).toBeNull();
    expect(JSON.parse(stored?.providerConfig ?? '{}')).toEqual(CONFIG);
    const envelope = (stored?.authConfig as Record<string, unknown> | undefined)?.['password'];
    expect(typeof envelope).toBe('string');
    expect(envelope).not.toContain('ch-secret');
    const secrets = await testSecretsProvider('keychain')();
    expect(secrets.tryDecrypt(envelope as string, authAAD('password', id))).toBe('ch-secret');
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(view).toMatchObject({
      providerId: 'clickhouse',
      config: CONFIG,
      secrets: { password: 'stored', sshPassword: 'none' },
      settings: { storeResultDocs: 'on', writeProtection: false }
    });
    const summary = (await app.caller.providerProfiles.list()).find((s) => s.id === id);
    expect(summary).toMatchObject({ providerId: 'clickhouse', availability: 'available' });
    // A stored password is no typed one.
    expect((await app.runtime.profileService.clickhouseTarget(id)).passwordTyped).toBeUndefined();
  });

  it('a display change keeps the revision; a policy and a client change raise it once', async () => {
    const id = await create();
    expect((await update(id, 1, { name: 'Renamed' })).configRevision).toBe(1);
    expect((await update(id, 1, { name: 'Renamed' })).configRevision).toBe(1);
    const policy = await update(id, 1, {
      name: 'Renamed',
      config: { ...CONFIG, accessMode: 'read-write' }
    });
    expect(policy.configRevision).toBe(2);
    const client = await update(id, 2, {
      name: 'Renamed',
      config: { ...CONFIG, accessMode: 'read-write', tls: { mode: 'verify-ca', caPath: 'ca.crt' } }
    });
    expect(client.configRevision).toBe(3);
    const stale = await rejection<TrpcError>(update(id, 2, { name: 'Again' }));
    expect(stale.code).toBe('CONFLICT');
  });

  it('a kept password stays with the server and goes with a new host', async () => {
    const id = await create();
    await update(id, 1, { config: { ...CONFIG, resultCap: 500 } });
    expect((await app.caller.providerProfiles.get({ connectionId: id })) as object).toMatchObject({
      secrets: { password: 'stored' }
    });
    await update(id, 2, { config: { ...CONFIG, resultCap: 500, host: 'other.example' } });
    expect((await app.caller.providerProfiles.get({ connectionId: id })) as object).toMatchObject({
      secrets: { password: 'none' }
    });
  });

  it('a password with Save password off is held for the run; the session route takes it', async () => {
    const id = await create({
      savePassword: false,
      secrets: { password: { action: 'set', value: 'typed', persist: false }, sshPassword: KEEP }
    });
    expect(
      (row(id)?.authConfig as Record<string, unknown> | undefined)?.['password']
    ).toBeUndefined();
    expect(sessionSecret(id, 1, 'database')).toBe('typed');
    expect((await app.runtime.profileService.clickhouseTarget(id)).password).toBe('typed');
    // The target says the password was typed, so a refusal forgets it.
    expect((await app.runtime.profileService.clickhouseTarget(id)).passwordTyped).toBe(true);
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect(sessionSecret(id, 1, 'database')).toBeUndefined();
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: 1,
      password: 'again'
    });
    expect((await app.runtime.profileService.clickhouseTarget(id)).password).toBe('again');
  });

  it('a saved profile keeps its engine: an input of another engine is refused', async () => {
    const id = await create();
    const postgresql: PostgresqlProfileInput = {
      providerId: 'postgresql',
      name: 'Events',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: { ...CONFIG, port: 5432, tls: { mode: 'verify-full' } },
      secrets: { password: KEEP, sshPassword: KEEP }
    };
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.update({
        connectionId: id,
        expectedConfigRevision: 1,
        profile: postgresql
      })
    );
    expect(refused.message).toBe(KEEPS_ITS_TYPE);
    const pg = (
      await app.caller.providerProfiles.create({ profile: { ...postgresql, name: 'PG' } })
    ).id;
    const back = await rejection<TrpcError>(update(pg, 1, { name: 'PG' }));
    expect(back.message).toBe(KEEPS_ITS_TYPE);
    expect(row(id)?.configRevision).toBe(1);
  });

  it('the strict schema refuses a CA with another mode and a PostgreSQL TLS mode', async () => {
    for (const tls of [
      { mode: 'verify-system', caPath: 'ca.crt' },
      { mode: 'verify-full' },
      { mode: 'verify-ca' }
    ]) {
      const refused = await rejection<TrpcError>(
        app.caller.providerProfiles.create({
          profile: input({ config: { ...CONFIG, tls } as unknown as ClickhouseConfig })
        })
      );
      expect(refused.code).toBe('BAD_REQUEST');
    }
  });

  it('a delete removes the row; a MongoDB route refuses a ClickHouse ID', async () => {
    const id = await create();
    const connected = await rejection<TrpcError & { cause?: unknown }>(
      app.caller.connectionTree.connect({ connectionId: id })
    );
    expect(providerErrorCode(connected.cause)).toBe('PROVIDER_UNAVAILABLE');
    expect(connected.message).toContain('it is a clickhouse connection');
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    expect(row(id)).toBeUndefined();
  });

  it('the create, protection and delete events name the engine as `provider`', async () => {
    const telemetry = spyTelemetry();
    try {
      const id = await create();
      await update(id, 1, { writeProtection: { enabled: true } });
      await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
      const sent = (event: string) =>
        telemetry.tracked.filter(([name]) => name === event).map(([, properties]) => properties);
      expect(sent(TelemetryEvents.CONNECTION_CREATED)).toEqual([
        { provider: 'clickhouse', has_ssh: false, has_ssl: true, is_first_ever: true }
      ]);
      expect(sent(TelemetryEvents.WRITE_PROTECTION_CONFIGURED)).toEqual([
        { provider: 'clickhouse', enabled: true }
      ]);
      expect(sent(TelemetryEvents.CONNECTION_DELETED)).toEqual([{ provider: 'clickhouse' }]);
    } finally {
      telemetry.restore();
    }
  });

  it('a build without ClickHouse decodes no ClickHouse row and writes none', async () => {
    const id = await create();
    const off = new ClickhouseProfilesRepository(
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

  it('the tree options and the palette read are per engine', async () => {
    const id = await create();
    // A ClickHouse connection starts with its system databases hidden.
    expect((await app.caller.uiState.getProviderState({ connectionId: id })).tree).toEqual(
      DEFAULT_CLICKHOUSE_TREE
    );
    const tree = {
      ...DEFAULT_CLICKHOUSE_TREE,
      dbFilterMode: 'allow' as const,
      filteredDatabases: ['events']
    };
    await app.caller.uiState.setProviderTree({ connectionId: id, tree });
    expect((await app.caller.uiState.getProviderState({ connectionId: id })).tree).toEqual(tree);
    // The keys name the engine: no PostgreSQL key is written for a ClickHouse connection.
    const keys = app.sqlite
      .query("SELECT key FROM kv WHERE key LIKE 'providerTree:%'")
      .all() as Array<{ key: string }>;
    expect(keys.map((row) => row.key)).toEqual([`providerTree:clickhouse:${id}`]);
    // The palette read takes ClickHouse; an unlisted profile has no cached row yet.
    expect(
      await app.caller.providerCatalog.listCachedResources({
        providerId: 'clickhouse',
        connectionId: id,
        pageSize: 50
      })
    ).toMatchObject({ providerId: 'clickhouse', items: [], nextCursor: null });
    // A MongoDB ID is refused, with the route's own text.
    const refused = await rejection<TrpcError>(
      app.caller.uiState.setProviderTree({ connectionId: 'no-such', tree })
    );
    expect(refused.message).toBe('No SQL connection has this ID');
  });
});
