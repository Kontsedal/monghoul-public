import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { MongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import {
  encryptField,
  encryptSecretV2,
  secretAAD
} from '@sidecar/platform/secrets/fieldEncryption';
import { planSecretsMigration } from '@sidecar/platform/storage/secretsMigration';
import {
  __clearSessionPasswordsForTests,
  getSessionPassword,
  withSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { TEST_DEVICE_ID, testRootKey, testSecretsProvider } from '@tests/helpers/secrets';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The edges of the profile routes and the SecretUpdate intents: a legacy URI in the safe read, a
 * clear of an unreadable secret, two saves that change the session password out of order, a kept
 * credential after a repoint through the SSH route or of an AWS profile, and the URI's AWS token in
 * a Test.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`profile-edges-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => {
  __clearSessionPasswordsForTests();
  return app.cleanup();
});

type Payload = Parameters<typeof toMongoProfileInput>[0];
type Secrets = Partial<MongoProfileInput['secrets']>;

const FORM: Payload = {
  name: 'Review',
  uri: 'mongodb://app@old.example:27017',
  connectionMode: 'form',
  host: 'old.example',
  port: 27017,
  authMethod: 'username-password',
  username: 'app',
  password: 'original'
};
const KEEP = { action: 'keep' } as const;
const CLEAR = { action: 'clear' } as const;

function input(payload: Payload, secrets: Secrets = {}) {
  const profile = toMongoProfileInput(payload);
  return { ...profile, secrets: { ...profile.secrets, ...secrets } };
}
async function create(payload: Payload = FORM, secrets: Secrets = {}) {
  return (await app.caller.providerProfiles.create({ profile: input(payload, secrets) })).id;
}
function save(id: string, payload: Payload, secrets: Secrets = {}, revision = 1) {
  return app.caller.providerProfiles.update({
    connectionId: id,
    expectedConfigRevision: revision,
    profile: input(payload, secrets)
  });
}
function runTest(id: string, payload: Payload, secrets: Secrets = {}) {
  return app.caller.providerProfiles.test({
    operationId: crypto.randomUUID(),
    saved: { connectionId: id },
    profile: input(payload, secrets)
  });
}

/** Holds the first `connectionPool.close` until `release`: an edit's dispose waits there. */
function holdFirstClose() {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let calls = 0;
  const close = spyOn(app.runtime.connectionPool, 'close').mockImplementation(async () => {
    calls += 1;
    if (calls === 1) {
      entered();
      await gate;
    }
  });
  return { started, release, restore: () => close.mockRestore() };
}

describe('the safe read', () => {
  it('takes every secret out of a legacy URI the startup sweep left as it was', async () => {
    const id = 'legacy-uri';
    const uri =
      'mongodb://app:legacy-uri-password@old.example/?proxyHost=proxy.example&proxyUsername=proxy&proxyPassword=legacy-proxy-password';
    seedConnection(app, {
      id,
      name: 'Legacy URI',
      uri,
      authConfig: {
        method: 'none',
        password: encryptSecretV2(
          'newer-secret',
          testRootKey(2),
          secretAAD('connections', 'auth_config', 'password', id)
        )
      }
    });
    const migration = planSecretsMigration(app.sqlite, await testSecretsProvider('keychain')());
    // The sweep keeps the URI of a row whose stored credential it cannot read.
    expect(migration.updates.find((update) => update.id === id)?.uri ?? uri).toBe(uri);

    const view = JSON.stringify(await app.caller.providerProfiles.get({ connectionId: id }));

    expect(view).not.toContain('legacy-uri-password');
    expect(view).not.toContain('legacy-proxy-password');
  });

  it('holds no secret of a saved URI, an SSH hop or write protection', async () => {
    const uri =
      'mongodb://app:uri-secret@old.example/?proxyHost=proxy.example&proxyUsername=proxy&proxyPassword=proxy-secret&tlsCertificateKeyFile=key.pem&tlsCertificateKeyFilePassword=tls-secret&authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:uri-token';
    const id = await create({
      ...FORM,
      uri,
      password: undefined,
      connectionMode: 'uri',
      authMethod: 'none',
      sshConfig: {
        enabled: true,
        host: 'jump',
        port: 22,
        username: 'u',
        authMethod: 'password',
        password: 'ssh-secret'
      },
      writeProtection: {
        enabled: true,
        protectedDatabases: ['db'],
        protectedCollections: ['db.collection']
      }
    });

    const view = JSON.stringify(await app.caller.providerProfiles.get({ connectionId: id }));

    for (const secret of ['uri-secret', 'proxy-secret', 'tls-secret', 'uri-token', 'ssh-secret']) {
      expect(view).not.toContain(secret);
    }
  });

  it('answers the trusted SSH host key', async () => {
    const ssh = {
      enabled: true,
      host: 'jump.example',
      port: 22,
      username: 'u',
      authMethod: 'password' as const,
      password: 'ssh-secret'
    };
    const hostKey = {
      host: ssh.host,
      port: ssh.port,
      keyType: 'ssh-ed25519',
      sha256: `SHA256:${'a'.repeat(43)}`
    };
    const { id } = await app.caller.providerProfiles.create({
      profile: input({ ...FORM, sshConfig: ssh }),
      trustedHostKey: hostKey
    });

    const view = await app.caller.providerProfiles.get({ connectionId: id });

    expect(
      view.availability === 'available' && view.providerId === 'mongodb' && view.sshHostKey
    ).toEqual({
      keyType: hostKey.keyType,
      sha256: hostKey.sha256
    });
  });

  for (const state of ['keychain', 'legacy', 'degraded', 'mismatch'] as const) {
    it(`reads the presence of a v2, a legacy and a plain value, and keep carries each, in ${state}`, async () => {
      const db = createTestDatabase(
        `profile-edges-${state}-${Math.random().toString(36).slice(2)}`
      );
      try {
        const repo = new ConnectionsRepository(db.db, testSecretsProvider(state));
        const id = 'presence';
        const v2 = encryptSecretV2(
          'secret',
          testRootKey(state === 'mismatch' ? 2 : 1),
          secretAAD('connections', 'auth_config', 'password', id)
        );
        const v2Readable = state === 'keychain';
        const rows: [string, 'stored' | 'unreadable'][] = [
          [v2, v2Readable ? 'stored' : 'unreadable'],
          [encryptField('secret', TEST_DEVICE_ID), 'stored'],
          ['old-plaintext', 'stored']
        ];
        for (const [value, expected] of rows) {
          db.sqlite.query('DELETE FROM connections').run();
          db.sqlite
            .query(
              'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)'
            )
            .run(
              id,
              'Presence',
              FORM.uri,
              JSON.stringify({ method: 'username-password', username: 'app', password: value })
            );
          const read = await repo.profileForView(id);
          expect(read?.availability === 'available' ? read.presence.password : null).toBe(expected);
          await repo.update(
            { ...FORM, name: 'Presence', id, databases: [], password: undefined } as ConnectionData,
            { keepSecrets: ['password'] }
          );
          const raw = db.sqlite
            .query('SELECT auth_config FROM connections WHERE id = ?')
            .get(id) as {
            auth_config: string;
          };
          expect(JSON.parse(raw.auth_config).password).toBe(value);
        }
      } finally {
        db.sqlite.close();
        cleanupTestDatabase(db.path);
      }
    });
  }
});

describe('clear', () => {
  it('removes a password and an SSH password this launch cannot read', async () => {
    const id = 'unreadable';
    const ssh = {
      enabled: true,
      host: 'jump.example',
      port: 22,
      username: 'tunnel',
      authMethod: 'password' as const
    };
    seedConnection(app, {
      id,
      name: FORM.name,
      uri: FORM.uri,
      authConfig: {
        method: FORM.authMethod,
        username: FORM.username,
        password: encryptSecretV2(
          'old-password',
          testRootKey(2),
          secretAAD('connections', 'auth_config', 'password', id)
        )
      },
      sshConfig: {
        ...ssh,
        password: encryptSecretV2(
          'old-ssh',
          testRootKey(2),
          secretAAD('connections', 'ssh_config', 'password', id)
        )
      }
    });

    await save(
      id,
      { ...FORM, password: '', sshConfig: { ...ssh, password: '' } },
      { password: CLEAR, sshPassword: CLEAR }
    );

    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(
      view.availability === 'available' && [view.secrets.password, view.secrets.sshPassword]
    ).toEqual(['none', 'none']);
  });
});

describe('the session password follows the order of the saves', () => {
  it('an older session-only set does not land on a profile a newer save repointed', async () => {
    const id = await create();
    const held = holdFirstClose();
    const older = save(
      id,
      { ...FORM, password: undefined, savePassword: false },
      { password: { action: 'set', value: 'old-server-only', persist: false } }
    );
    try {
      await held.started;
      await save(
        id,
        {
          ...FORM,
          uri: 'mongodb://app@new.example:27017',
          host: 'new.example',
          password: undefined,
          savePassword: false
        },
        { password: KEEP },
        2
      );
    } finally {
      held.release();
      await older;
      held.restore();
    }

    const current = await app.runtime.connectionService.getById(id);
    expect(current && withSessionPassword(current).password).toBeUndefined();
  });

  it('an older clear does not erase a newer session-only set', async () => {
    const id = await create();
    const held = holdFirstClose();
    const older = save(id, { ...FORM, password: '' }, { password: CLEAR });
    try {
      await held.started;
      await save(
        id,
        { ...FORM, password: undefined, savePassword: false },
        { password: { action: 'set', value: 'new-password', persist: false } },
        2
      );
    } finally {
      held.release();
      await older;
      held.restore();
    }

    expect(getSessionPassword(id)).toBe('new-password');
  });
});

describe('a kept credential does not follow a repoint', () => {
  it('a database password through a changed SSH route: not sent by a Test, not stored', async () => {
    const original: Payload = {
      ...FORM,
      uri: 'mongodb://app@localhost:27017',
      host: 'localhost',
      sshConfig: {
        enabled: true,
        host: 'old-jump.example',
        port: 22,
        username: 'u',
        authMethod: 'privateKey',
        privateKeyPath: 'id_ed25519'
      }
    };
    const id = await create(original);
    const next: Payload = {
      ...original,
      password: undefined,
      sshConfig: { ...original.sshConfig!, host: 'new-jump.example' }
    };
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    await runTest(id, next, { password: KEEP });
    const sent = test.mock.calls[0]?.[0];
    test.mockRestore();
    await save(id, next, { password: KEEP });

    const stored = await app.runtime.connectionService.getById(id);
    expect([sent?.password, stored?.password]).toEqual([undefined, undefined]);
  });

  it('an AWS secret and token to another server: not sent by a Test, not stored', async () => {
    const aws: Payload = {
      ...FORM,
      uri: 'mongodb://old.example:27017',
      authMethod: 'aws-iam',
      password: undefined,
      awsAccessKeyId: 'AKIAREVIEW',
      awsSecretAccessKey: 'aws-private',
      awsSessionToken: 'aws-token'
    };
    const id = await create(aws);
    const next: Payload = {
      ...aws,
      uri: 'mongodb://new.example:27017',
      host: 'new.example',
      awsSecretAccessKey: undefined,
      awsSessionToken: undefined
    };
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    await runTest(id, next, { awsSecretAccessKey: KEEP, awsSessionToken: KEEP });
    const sent = test.mock.calls[0]?.[0];
    test.mockRestore();
    await save(id, next, { awsSecretAccessKey: KEEP, awsSessionToken: KEEP });

    const saved = await app.runtime.connectionService.getById(id);
    expect([
      sent?.awsSecretAccessKey,
      sent?.awsSessionToken,
      saved?.awsSecretAccessKey,
      saved?.awsSessionToken
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('a held password is not used by a Test after a repoint or a method switch', async () => {
    const id = await create(
      { ...FORM, password: undefined, savePassword: false },
      { password: { action: 'set', value: 'held-private', persist: false } }
    );
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    await runTest(
      id,
      {
        ...FORM,
        password: undefined,
        savePassword: false,
        uri: 'mongodb://app@new.example:27017'
      },
      { password: KEEP }
    );
    await runTest(
      id,
      { ...FORM, password: undefined, savePassword: false, authMethod: 'none' },
      { password: KEEP }
    );

    expect(test.mock.calls.map(([payload]) => payload.password)).toEqual([undefined, undefined]);
    test.mockRestore();
  });
});

describe('a Test of a saved URI-mode AWS profile', () => {
  it('sends the URI session token the save keeps', async () => {
    const uri =
      'mongodb://AKIAREVIEW:aws-private@old.example/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:uri-token';
    const id = await create({ name: 'URI AWS', uri, connectionMode: 'uri', authMethod: 'none' });
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    if (view.availability !== 'available' || view.providerId !== 'mongodb')
      throw new Error('the profile is MongoDB');
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    await app.caller.providerProfiles.test({
      operationId: crypto.randomUUID(),
      saved: { connectionId: id },
      profile: {
        ...view.profile,
        secrets: {
          password: KEEP,
          sshPassword: KEEP,
          x509CertificatePassphrase: KEEP,
          awsSecretAccessKey: KEEP,
          awsSessionToken: KEEP
        }
      }
    });

    const sent = test.mock.calls[0]?.[0] as { uriAwsSessionToken?: string } | undefined;
    expect(sent?.uriAwsSessionToken).toBe('uri-token');
    test.mockRestore();
  });
});

describe('updateDisplay', () => {
  it('refuses an empty name and a row of an unregistered provider, and writes nothing', async () => {
    const id = await create();
    const empty = await rejection<{ code: string }>(
      app.caller.providerProfiles.updateDisplay({ connectionId: id, name: '' })
    );
    expect(empty.code).toBe('BAD_REQUEST');
    seedConnection(app, {
      id: 'unknown',
      name: 'Unknown',
      uri: 'kv://host',
      providerId: 'unknown-provider'
    });

    await rejection(
      app.caller.providerProfiles.updateDisplay({ connectionId: 'unknown', name: 'X' })
    );

    const names = (await app.caller.providerProfiles.list()).map((row) => row.name).sort();
    expect(names).toEqual(['Review', 'Unknown']);
  });

  it('checks the name and writes in the critical section: a create of that name waits and fails', async () => {
    const id = await create();
    const model = (
      app.runtime.profileService as unknown as {
        profiles: { updateDisplay: (...args: unknown[]) => Promise<boolean> };
      }
    ).profiles;
    const original = model.updateDisplay.bind(model);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const spy = spyOn(model, 'updateDisplay').mockImplementation(async (...args: unknown[]) => {
      entered();
      await gate;
      return original(...args);
    });

    const display = app.caller.providerProfiles.updateDisplay({ connectionId: id, name: 'Race' });
    await started;
    const competing = app.caller.providerProfiles.create({
      profile: input({ ...FORM, name: 'Race' })
    });
    const settled = Promise.allSettled([display, competing]);
    await Bun.sleep(15);
    release();
    const [first, second] = await settled;
    spy.mockRestore();

    expect([first.status, second.status]).toEqual(['fulfilled', 'rejected']);
  });

  it('a display save beside a full save loses neither write', async () => {
    const id = await create();

    await Promise.all([
      save(id, { ...FORM, password: undefined, timeout: 9000 }, { password: KEEP }),
      app.caller.providerProfiles.updateDisplay({ connectionId: id, name: 'Later', color: null })
    ]);

    // Which save lands last is not fixed, and the full save carries the form's name. So the name
    // is the last writer's, while the timeout and both revisions must survive either order.
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    if (view.availability !== 'available' || view.providerId !== 'mongodb') {
      throw new Error('the profile is not readable');
    }
    expect([view.profile.native.timeout, view.configRevision]).toEqual([9000, 2]);
    expect(['Later', FORM.name]).toContain(view.profile.name);
  });

  it('a display save after a full save keeps the full save', async () => {
    const id = await create();

    await save(id, { ...FORM, password: undefined, timeout: 9000 }, { password: KEEP });
    await app.caller.providerProfiles.updateDisplay({
      connectionId: id,
      name: 'Later',
      color: null
    });

    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(
      view.availability === 'available' &&
        view.providerId === 'mongodb' && [
          view.profile.name,
          view.profile.native.timeout,
          view.configRevision
        ]
    ).toEqual(['Later', 9000, 2]);
  });
});

describe('a held session password and a TLS edit', () => {
  const SESSION: Payload = { ...FORM, password: undefined, savePassword: false };

  it('a TLS edit forgets the typed password; a timeout edit keeps it', async () => {
    const id = await create(SESSION);
    app.runtime.profileService.holdSessionPassword(id, 'typed');

    await save(id, { ...SESSION, timeout: 9000 }, { password: KEEP });
    expect(getSessionPassword(id)).toBe('typed');

    await save(
      id,
      { ...SESSION, timeout: 9000, sslConfig: { enabled: true, allowInvalidCertificates: true } },
      { password: KEEP },
      2
    );
    expect(getSessionPassword(id)).toBeUndefined();
  });
});
