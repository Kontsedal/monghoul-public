import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { OfferedHostKey, SSHConfig } from '@shared/connectionTypes';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { HostKeyUntrustedError } from '@sidecar/platform/sshHostKey';
import * as schema from '@sidecar/platform/storage/schema';
import { providerErrorCode } from '@sidecar/trpc';
import { refreshDatabases } from '@tests/helpers/app/catalogRefresh';
import { addConnection, editConnection, testConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { type SshTestServer, startSshTestServer } from '@tests/helpers/servers/sshTestServer';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';

/**
 * The SSH host key a profile stores, and how the routes write and use it. Only a trust writes a
 * key; a save keeps it while the SSH server stays; the trust and the forget keep the revision and
 * the SSH password's envelope; every procedure that opens a client answers a refusal with its code.
 */

let app: TestApp;
let server: SshTestServer;

beforeAll(async () => {
  server = await startSshTestServer();
});
afterAll(() => server.close());
beforeEach(async () => {
  app = await createTestApp(`host-keys-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: unknown };

const ssh = (overrides: Partial<SSHConfig> = {}): SSHConfig => ({
  enabled: true,
  host: '127.0.0.1',
  port: server.port,
  username: 'u',
  authMethod: 'password',
  password: 'pw',
  ...overrides
});
const trusted = (overrides: Partial<OfferedHostKey> = {}): OfferedHostKey => ({
  host: '127.0.0.1',
  port: server.port,
  ...server.hostKey,
  ...overrides
});
const OTHER = `SHA256:${'C'.repeat(43)}`;

async function stored(id: string) {
  return (await app.profiles()).find((row) => row.id === id)?.sshConfig;
}
async function revision(id: string) {
  return (await app.caller.providerProfiles.list()).find((row) => row.id === id)?.configRevision;
}
function rawSsh(id: string) {
  return app.db
    .select({ sshConfig: schema.connections.sshConfig })
    .from(schema.connections)
    .where(eq(schema.connections.id, id))
    .get()?.sshConfig as Record<string, unknown> | null;
}

describe('a save stores only a key the user trusted', () => {
  it('create stores a trusted key for its own SSH server, and none for another server', async () => {
    const mine = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Mine', uri: 'mongodb://db:1', sshConfig: ssh() }),
      trustedHostKey: trusted()
    });
    const other = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Other', uri: 'mongodb://db:1', sshConfig: ssh() }),
      trustedHostKey: trusted({ port: server.port + 1 })
    });
    const plain = await addConnection(app, {
      name: 'Plain',
      uri: 'mongodb://db:1',
      sshConfig: ssh()
    });

    expect((await stored(mine.id))?.hostKey).toEqual(server.hostKey);
    expect((await stored(other.id))?.hostKey).toBeUndefined();
    expect(plain.sshConfig?.hostKey).toBeUndefined();
  });

  it('the strict input has no host key, and the codec drops one a caller puts in the data', async () => {
    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.create({
        profile: {
          ...toMongoProfileInput({ name: 'Sly', uri: 'mongodb://db:1', sshConfig: ssh() }),
          native: {
            ...toMongoProfileInput({ name: 'Sly', uri: 'mongodb://db:1', sshConfig: ssh() }).native,
            ssh: {
              enabled: true,
              host: '127.0.0.1',
              port: server.port,
              username: 'u',
              authMethod: 'password',
              privateKeyPath: null,
              hostKey: server.hostKey
            } as never
          }
        }
      })
    );
    expect(error.code).toBe('BAD_REQUEST');

    // An internal caller (an MCP tool or a deep link) that passes a key in the data.
    const { profile } = await app.runtime.profileService.create({
      name: 'Internal',
      uri: 'mongodb://db:1',
      sshConfig: ssh({ hostKey: server.hostKey })
    });
    expect((await stored(profile.id))?.hostKey).toBeUndefined();
    await app.runtime.profileService.edit({
      ...(await app.profiles()).find((row) => row.id === profile.id)!,
      sshConfig: ssh({ hostKey: server.hostKey })
    });
    expect((await stored(profile.id))?.hostKey).toBeUndefined();
  });

  it('an edit keeps the key while the SSH server stays, and drops it when the host or port changes', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Kept', uri: 'mongodb://db:1', sshConfig: ssh() }),
      trustedHostKey: trusted()
    });

    await editConnection(app.caller, {
      id,
      name: 'Kept renamed',
      uri: 'mongodb://db:1',
      sshConfig: ssh({ username: 'other' })
    });
    expect((await stored(id))?.hostKey).toEqual(server.hostKey);

    await editConnection(app.caller, {
      id,
      name: 'Kept renamed',
      uri: 'mongodb://db:1',
      sshConfig: ssh({ port: server.port + 1 })
    });
    expect((await stored(id))?.hostKey).toBeUndefined();

    // A key the user trusted for the new server in the editor session is stored by the save.
    const current = await revision(id);
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: current ?? 1,
      profile: toMongoProfileInput({
        name: 'Kept renamed',
        uri: 'mongodb://db:1',
        sshConfig: ssh({ host: 'localhost' })
      }),
      trustedHostKey: trusted({ host: 'localhost' })
    });
    expect((await stored(id))?.hostKey).toEqual(server.hostKey);

    await editConnection(app.caller, {
      id,
      name: 'Kept renamed',
      uri: 'mongodb://db:1',
      sshConfig: ssh({ host: 'bastion' })
    });
    expect((await stored(id))?.hostKey).toBeUndefined();
  });

  it('an identical save over a trusted key writes nothing', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Same', uri: 'mongodb://db:1', sshConfig: ssh() }),
      trustedHostKey: trusted()
    });
    const before = rawSsh(id);
    const write = await app.runtime.profileService.edit(
      (await app.profiles()).find((row) => row.id === id)!
    );
    expect(write.write.changedColumns).toEqual([]);
    expect(rawSsh(id)).toEqual(before);
  });

  it('turning SSH off drops the key', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({ name: 'Off', uri: 'mongodb://db:1', sshConfig: ssh() }),
      trustedHostKey: trusted()
    });
    await editConnection(app.caller, { id, name: 'Off', uri: 'mongodb://db:1' });
    expect((await stored(id))?.hostKey).toBeUndefined();
  });
});

describe('providerProfiles.trustHostKey and forgetHostKey', () => {
  it('a trust and a forget keep the revision and the SSH password envelope', async () => {
    const profile = await addConnection(app, {
      name: 'Trusted',
      uri: 'mongodb://db:1',
      sshConfig: ssh()
    });
    const envelope = rawSsh(profile.id)?.['password'];
    expect(typeof envelope).toBe('string');

    await app.caller.providerProfiles.trustHostKey({
      connectionId: profile.id,
      hostKey: trusted()
    });
    expect(rawSsh(profile.id)?.['hostKey']).toEqual(server.hostKey);
    expect(rawSsh(profile.id)?.['password']).toBe(envelope);
    expect(await revision(profile.id)).toBe(1);
    expect((await stored(profile.id))?.password).toBe('pw');

    await app.caller.providerProfiles.forgetHostKey({ connectionId: profile.id });
    expect(rawSsh(profile.id)).not.toHaveProperty('hostKey');
    expect(rawSsh(profile.id)?.['password']).toBe(envelope);
    expect(await revision(profile.id)).toBe(1);
  });

  it('a trust of the recorded key, or a forget with no key, writes nothing', async () => {
    const profile = await addConnection(app, {
      name: 'Idle',
      uri: 'mongodb://db:1',
      sshConfig: ssh()
    });
    const service = app.runtime.profileService;
    expect(await service.forgetHostKey(profile.id)).toBe(false);
    expect(await service.trustHostKey(profile.id, trusted())).toBe(true);
    const updatedAt = () =>
      app.db
        .select({ updatedAt: schema.connections.updatedAt })
        .from(schema.connections)
        .where(eq(schema.connections.id, profile.id))
        .get()?.updatedAt;
    const before = updatedAt();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await service.trustHostKey(profile.id, trusted())).toBe(false);
    expect(updatedAt()).toEqual(before);
    // The same fingerprint of another type is another key.
    expect(await service.trustHostKey(profile.id, trusted({ keyType: 'ssh-rsa' }))).toBe(true);
  });

  it('a trust for another SSH server, or for a profile with no SSH, answers CONFLICT', async () => {
    const withSsh = await addConnection(app, {
      name: 'S',
      uri: 'mongodb://db:1',
      sshConfig: ssh()
    });
    const withoutSsh = await addConnection(app, { name: 'N', uri: 'mongodb://db:1' });
    for (const [id, key] of [
      [withSsh.id, trusted({ host: 'elsewhere' })],
      [withSsh.id, trusted({ port: server.port + 1 })],
      [withoutSsh.id, trusted()]
    ] as const) {
      const error = await rejection<TrpcError>(
        app.caller.providerProfiles.trustHostKey({ connectionId: id, hostKey: key })
      );
      expect([error.code, error.message]).toEqual([
        'CONFLICT',
        'The SSH server of this connection changed. Connect again to check its key.'
      ]);
    }
    expect(rawSsh(withSsh.id)).not.toHaveProperty('hostKey');
    // A forget with no SSH changes nothing and does not fail.
    await app.caller.providerProfiles.forgetHostKey({ connectionId: withoutSsh.id });
  });

  it('answers NOT_FOUND for a missing profile, and refuses another provider’s row', async () => {
    const missing = await rejection<TrpcError>(
      app.caller.providerProfiles.trustHostKey({ connectionId: 'nope', hostKey: trusted() })
    );
    expect(missing.code).toBe('NOT_FOUND');
    seedConnection(app, { id: 'kv', name: 'KV', uri: 'kv://x', providerId: 'test-kv' });
    const other = await rejection<TrpcError>(
      app.caller.providerProfiles.forgetHostKey({ connectionId: 'kv' })
    );
    expect(other.code).toBe('PRECONDITION_FAILED');
    const write = await rejection<Error>(app.runtime.profileService.forgetHostKey('kv'));
    expect(write.name).toBe('ProviderUnavailableError');
  });

  it('refuses a fingerprint that is not the OpenSSH SHA-256 form', async () => {
    const profile = await addConnection(app, {
      name: 'F',
      uri: 'mongodb://db:1',
      sshConfig: ssh()
    });
    for (const sha256 of ['SHA256:short', `MD5:${'a'.repeat(43)}`, `SHA256:${'a'.repeat(43)}=`]) {
      const error = await rejection<TrpcError>(
        app.caller.providerProfiles.trustHostKey({
          connectionId: profile.id,
          hostKey: trusted({ sha256 })
        })
      );
      expect(error.code).toBe('BAD_REQUEST');
    }
  });
});

describe('every procedure that opens a client answers a refusal with its code', () => {
  it('connect, a sync and a Test answer PRECONDITION_FAILED with the untrusted key', async () => {
    const profile = await addConnection(app, {
      name: 'Unknown',
      uri: 'mongodb://127.0.0.1:27017',
      sshConfig: ssh()
    });
    server.resetCount();
    const calls: [string, Promise<unknown>][] = [
      ['connect', app.caller.connectionTree.connect({ connectionId: profile.id })],
      ['listChildren with refresh', refreshDatabases(app.caller, { connectionId: profile.id })],
      [
        'test',
        testConnection(app.caller, {
          name: 'Unknown',
          uri: 'mongodb://127.0.0.1:27017',
          sshConfig: ssh()
        })
      ]
    ];
    for (const [name, call] of calls) {
      const error = await rejection<TrpcError>(call);
      expect([name, error.code]).toEqual([name, 'PRECONDITION_FAILED']);
      expect(error.cause).toBeInstanceOf(HostKeyUntrustedError);
      expect(providerErrorCode(error.cause)).toBe('HOST_KEY_UNTRUSTED');
      expect(error.message).toBe(
        `The SSH host key of 127.0.0.1:${server.port} is not trusted yet. Connect to the connection from the Monghoul sidebar once to trust it.`
      );
    }
    expect(server.authAttempts()).toBe(0);
  });

  it('a Test of a saved profile checks the saved key while the SSH server stays', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: toMongoProfileInput({
        name: 'Saved',
        uri: 'mongodb://127.0.0.1:27017',
        sshConfig: ssh()
      }),
      trustedHostKey: trusted()
    });
    const testSpy = spyOn(app.runtime.profileService, 'test').mockResolvedValue(undefined);
    try {
      await testConnection(
        app.caller,
        { name: 'Saved', uri: 'mongodb://127.0.0.1:27017', sshConfig: ssh() },
        id
      );
      expect(testSpy.mock.calls[0]?.[0].sshConfig?.hostKey).toEqual(server.hostKey);

      await testConnection(
        app.caller,
        { name: 'Saved', uri: 'mongodb://127.0.0.1:27017', sshConfig: ssh({ host: 'localhost' }) },
        id
      );
      expect(testSpy.mock.calls[1]?.[0].sshConfig?.hostKey).toBeUndefined();

      await app.caller.providerProfiles.test({
        operationId: crypto.randomUUID(),
        profile: toMongoProfileInput({
          name: 'Saved',
          uri: 'mongodb://127.0.0.1:27017',
          sshConfig: ssh({ host: 'localhost' })
        }),
        saved: { connectionId: id },
        trustedHostKey: trusted({ host: 'localhost', sha256: OTHER })
      });
      expect(testSpy.mock.calls[2]?.[0].sshConfig?.hostKey).toEqual({
        keyType: server.hostKey.keyType,
        sha256: OTHER
      });
    } finally {
      testSpy.mockRestore();
    }
  });
});
