import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A PostgreSQL profile that saves no password, listed after the sidebar's prompt:
 * `providerProfiles.setSessionPassword` holds the password for the revision the prompt showed, and
 * the listing then reads the server.
 */

const up = await postgresFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-session-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; cause?: { code?: string } };

async function profileWithNoPassword() {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.reader.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: 'no password',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: false,
      config,
      secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
    }
  });
  return id;
}

const listRoot = (connectionId: string) =>
  app.caller.providerCatalog.listChildren({
    connectionId,
    providerId: 'postgresql',
    parent: null,
    pageSize: 50,
    refresh: true,
    showSystem: false
  });

describe.skipIf(!up)('providerProfiles.setSessionPassword', () => {
  it('a profile with no password asks; the held password lists; another revision is refused', async () => {
    const id = await profileWithNoPassword();
    // A cached read needs no password: it reads the local cache only.
    const cached = await app.caller.providerCatalog.listChildren({
      connectionId: id,
      providerId: 'postgresql',
      parent: null,
      pageSize: 50,
      refresh: false,
      showSystem: false
    });
    expect(cached).toMatchObject({ items: [], coverage: 'never' });
    const needed = await rejection<TrpcError & { message: string }>(listRoot(id));
    expect(needed.code).toBe('UNAUTHORIZED');
    expect(needed.message).toBe('PASSWORD_REQUIRED');
    const [summary] = (await app.caller.providerProfiles.list()).filter((row) => row.id === id);
    const stale = await rejection<TrpcError>(
      app.caller.providerProfiles.setSessionPassword({
        connectionId: id,
        configRevision: (summary?.configRevision ?? 1) + 1,
        password: FIXTURE_ROLES.reader.password
      })
    );
    expect(stale.code).toBe('CONFLICT');
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: summary?.configRevision ?? 1,
      password: FIXTURE_ROLES.reader.password
    });
    const page = (await listRoot(id)) as { items: { name: string }[] };
    expect(page.items.map((item) => item.name)).toContain(FIXTURE_DATABASE);
  });

  it('a typed password the server refuses is forgotten, so the next listing asks again', async () => {
    const id = await profileWithNoPassword();
    const [summary] = (await app.caller.providerProfiles.list()).filter((row) => row.id === id);
    const revision = summary?.configRevision ?? 1;
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: revision,
      password: 'not the password'
    });
    // The refusal asks for the password, and the Retry asks too: nothing is held any more.
    // The first answer carries the server's refusal for the prompt; the Retry
    // finds no password and asks as a first prompt does.
    const refused = await rejection<TrpcError & { message: string }>(listRoot(id));
    expect(refused.message).toBe('PASSWORD_REQUIRED');
    expect((refused.cause as { refused?: string } | undefined)?.refused).toMatch(
      /password authentication failed/
    );
    const retry = await rejection<TrpcError & { message: string }>(listRoot(id));
    expect(retry.message).toBe('PASSWORD_REQUIRED');
    expect((retry.cause as { refused?: string } | undefined)?.refused).toBeUndefined();
    await app.caller.providerProfiles.setSessionPassword({
      connectionId: id,
      configRevision: revision,
      password: FIXTURE_ROLES.reader.password
    });
    const page = (await listRoot(id)) as { items: { name: string }[] };
    expect(page.items.map((item) => item.name)).toContain(FIXTURE_DATABASE);
  });

  it('a MongoDB or missing profile is refused', async () => {
    const mongo = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    const wrong = await rejection<TrpcError>(
      app.caller.providerProfiles.setSessionPassword({
        connectionId: mongo,
        configRevision: 1,
        password: 'x'
      })
    );
    expect(wrong.code).toBe('BAD_REQUEST');
    const missing = await rejection<TrpcError>(
      app.caller.providerProfiles.setSessionPassword({
        connectionId: 'no-such-profile',
        configRevision: 1,
        password: 'x'
      })
    );
    expect(missing.code).toBe('NOT_FOUND');
  });
});
