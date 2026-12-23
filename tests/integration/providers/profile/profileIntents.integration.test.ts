import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { MongoProfileInput, SecretUpdate } from '@shared/providers/mongodb/mongoProfileInput';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { encryptSecretV2, secretAAD } from '@sidecar/platform/secrets/fieldEncryption';
import {
  __clearSessionPasswordsForTests,
  hasSessionPassword,
  withSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';
import { rejection } from '@tests/helpers/rejection';
import { testRootKey } from '@tests/helpers/secrets';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { secretsOnTheWire } from '@tests/helpers/wire';

/**
 * The profile routes the connection modal reads and saves through: the safe read, the display
 * save, and the SecretUpdate intents with their meaning.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`profile-intents-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => {
  __clearSessionPasswordsForTests();
  return app.cleanup();
});

type TrpcError = { code: string; message: string };
type Payload = Parameters<typeof toMongoProfileInput>[0];

/** A form-mode profile with a password and an SSH password, as the modal builds it. */
const FORM: Payload = {
  name: 'Form',
  connectionMode: 'form',
  host: '127.0.0.1',
  port: 1,
  uri: 'mongodb://app@127.0.0.1:1',
  authMethod: 'username-password',
  username: 'app',
  password: 'hunter2',
  sshConfig: {
    enabled: true,
    host: 'jump.example',
    port: 22,
    username: 'tunnel',
    authMethod: 'password',
    password: 'sshpass'
  }
};

/** A URI-mode profile: the URI carries the password, and the save takes it out. */
const URI_MODE: Payload = {
  name: 'Uri',
  connectionMode: 'uri',
  authMethod: 'none',
  uri: 'mongodb://app:hunter2@127.0.0.1:1'
};

function input(payload: Payload, secrets: Partial<MongoProfileInput['secrets']> = {}) {
  const profile = toMongoProfileInput(payload);
  return { ...profile, secrets: { ...profile.secrets, ...secrets } };
}

const KEEP: SecretUpdate = { action: 'keep' };
const CLEAR: SecretUpdate = { action: 'clear' };

function row(id: string): {
  auth_config: string | null;
  ssh_config: string | null;
  config_revision: number;
} {
  return app.sqlite
    .query('SELECT auth_config, ssh_config, config_revision FROM connections WHERE id = ?')
    .get(id) as never;
}

const storedPassword = (id: string) =>
  (JSON.parse(row(id).auth_config ?? '{}') as Record<string, string>)['password'];
const storedSshPassword = (id: string) =>
  (JSON.parse(row(id).ssh_config ?? '{}') as Record<string, string>)['password'];

async function create(payload: Payload, secrets: Partial<MongoProfileInput['secrets']> = {}) {
  return (await app.caller.providerProfiles.create({ profile: input(payload, secrets) })).id;
}

async function save(
  id: string,
  payload: Payload,
  secrets: Partial<MongoProfileInput['secrets']> = {}
) {
  const current = (await app.caller.providerProfiles.list()).find((r) => r.id === id);
  return app.caller.providerProfiles.update({
    connectionId: id,
    expectedConfigRevision: current?.configRevision ?? 1,
    profile: input(payload, secrets)
  });
}

describe('providerProfiles.get', () => {
  it('answers the safe configuration with no secret value, and each secret as present', async () => {
    const form = await create(FORM);
    const aws = await create({
      name: 'Aws',
      connectionMode: 'form',
      host: '127.0.0.1',
      port: 1,
      uri: 'mongodb://127.0.0.1:1',
      authMethod: 'aws-iam',
      awsAccessKeyId: 'AKIAEXAMPLE',
      awsSecretAccessKey: 'aws-secret-value',
      awsSessionToken: 'aws-token-value'
    });

    const formView = await app.caller.providerProfiles.get({ connectionId: form });
    const awsView = await app.caller.providerProfiles.get({ connectionId: aws });

    // Each secret's value, anywhere in the answer the HTTP link sends. The control is the access
    // key id, which is not a secret: the same search finds it.
    expect(
      secretsOnTheWire([formView, awsView], {
        secrets: ['hunter2', 'sshpass', 'aws-secret-value', 'aws-token-value'],
        control: 'AKIAEXAMPLE'
      })
    ).toEqual([]);
    if (
      formView.availability !== 'available' ||
      formView.providerId !== 'mongodb' ||
      awsView.availability !== 'available' ||
      awsView.providerId !== 'mongodb'
    ) {
      throw new Error('both profiles are MongoDB');
    }
    expect(formView.secrets).toEqual({
      password: 'stored',
      sshPassword: 'stored',
      x509CertificatePassphrase: 'none',
      awsSecretAccessKey: 'none',
      awsSessionToken: 'none'
    });
    expect([awsView.secrets.awsSecretAccessKey, awsView.secrets.awsSessionToken]).toEqual([
      'stored',
      'stored'
    ]);
    expect((formView.profile as Record<string, unknown>)['secrets']).toBeUndefined();
    expect(formView.profile.native.auth.username).toBe('app');
    expect(formView.profile.native.ssh?.host).toBe('jump.example');
    expect(awsView.profile.native.auth.awsAccessKeyId).toBe('AKIAEXAMPLE');
    expect([formView.configRevision, formView.sshHostKey]).toEqual([1, null]);
  });

  it('a password held for the session reads as session; one sealed under another key as unreadable', async () => {
    const session = await create(
      { ...FORM, password: undefined, savePassword: false, sshConfig: undefined },
      { password: { action: 'set', value: 'typed-once', persist: false } }
    );
    const sealed = 'sealed-elsewhere';
    const unreadable = seedConnection(app, {
      id: 'unreadable-1',
      name: 'Unreadable',
      uri: 'mongodb://app@127.0.0.1:1',
      authConfig: {
        method: 'username-password',
        username: 'app',
        password: encryptSecretV2(
          sealed,
          testRootKey(2),
          secretAAD('connections', 'auth_config', 'password', 'unreadable-1')
        )
      }
    });

    const sessionView = await app.caller.providerProfiles.get({ connectionId: session });
    const unreadableView = await app.caller.providerProfiles.get({ connectionId: unreadable });

    expect(JSON.stringify(sessionView)).not.toContain('typed-once');
    expect(
      sessionView.availability === 'available' &&
        sessionView.providerId === 'mongodb' &&
        sessionView.secrets.password
    ).toBe('session');
    expect(
      unreadableView.availability === 'available' &&
        unreadableView.providerId === 'mongodb' &&
        unreadableView.secrets.password
    ).toBe('unreadable');
  });

  it('a stored password reads as stored while one is held too, the order a connect uses', async () => {
    const id = await create(FORM);
    app.runtime.profileService.holdSessionPassword(id, 'typed');

    const view = await app.caller.providerProfiles.get({ connectionId: id });

    expect(
      view.availability === 'available' && view.providerId === 'mongodb' && view.secrets.password
    ).toBe('stored');
  });

  it('answers the server version the catalog last read', async () => {
    seedConnection(app, {
      id: 'versioned',
      name: 'Versioned',
      uri: 'mongodb://h',
      serverVersion: '7.0.14'
    });
    const fresh = await create({ ...FORM, name: 'Fresh' });

    const versioned = await app.caller.providerProfiles.get({ connectionId: 'versioned' });
    const unread = await app.caller.providerProfiles.get({ connectionId: fresh });

    expect(
      versioned.availability === 'available' &&
        versioned.providerId === 'mongodb' &&
        versioned.serverVersion
    ).toBe('7.0.14');
    expect(
      unread.availability === 'available' && unread.providerId === 'mongodb' && unread.serverVersion
    ).toBeNull();
  });

  it('a profile of an unregistered provider answers its identity; a missing one NOT_FOUND', async () => {
    seedConnection(app, { id: 'kv-1', name: 'Cache', uri: 'kv://cache', providerId: 'test-kv' });

    expect(await app.caller.providerProfiles.get({ connectionId: 'kv-1' })).toEqual({
      id: 'kv-1',
      providerId: 'test-kv',
      availability: 'unsupported',
      configRevision: 1,
      name: 'Cache',
      color: null
    });
    const error = await rejection<TrpcError>(
      app.caller.providerProfiles.get({ connectionId: 'gone' })
    );
    expect([error.code, error.message]).toEqual(['NOT_FOUND', 'Connection gone not found']);
  });
});

describe('providerProfiles.updateDisplay', () => {
  it('saves the name and the color only, at the same revision, and tells every window', async () => {
    const id = await create(FORM);
    await save(id, { ...FORM, timeout: 9000 }, { password: KEEP, sshPassword: KEEP });
    const before = app.sqlite.query('SELECT * FROM connections WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    const events: string[] = [];
    const off = subscribe((event) => events.push(event.type));

    const summary = await app.caller.providerProfiles.updateDisplay({
      connectionId: id,
      name: 'Renamed',
      color: '#00ff00'
    });
    off();

    expect([summary.name, summary.color, summary.configRevision]).toEqual([
      'Renamed',
      '#00ff00',
      2
    ]);
    const after = app.sqlite.query('SELECT * FROM connections WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    const { name: _n1, color: _c1, updated_at: _u1, ...restBefore } = before;
    const { name: _n2, color: _c2, updated_at: _u2, ...restAfter } = after;
    expect(restAfter).toEqual(restBefore);
    expect(events).toEqual(['providerProfiles:invalidate']);

    // Each field alone leaves the other; the same name passes its own check.
    await app.caller.providerProfiles.updateDisplay({ connectionId: id, name: 'Again' });
    const renamed = (await app.caller.providerProfiles.list()).find((r) => r.id === id);
    expect([renamed?.name, renamed?.color]).toEqual(['Again', '#00ff00']);
    await app.caller.providerProfiles.updateDisplay({
      connectionId: id,
      name: 'Again',
      color: null
    });
    const cleared = (await app.caller.providerProfiles.list()).find((r) => r.id === id);
    expect([cleared?.name, cleared?.color]).toEqual(['Again', null]);
  });

  it('a taken name answers its old text and writes nothing; a missing profile NOT_FOUND', async () => {
    const id = await create(FORM);
    await create({ ...FORM, name: 'Other' });

    const taken = await rejection<TrpcError>(
      app.caller.providerProfiles.updateDisplay({ connectionId: id, name: 'Other', color: '#111' })
    );
    expect([taken.code, taken.message]).toEqual([
      'CONFLICT',
      'Connection with name Other already exists'
    ]);
    const kept = (await app.caller.providerProfiles.list()).find((r) => r.id === id);
    expect([kept?.name, kept?.color]).toEqual(['Form', null]);

    const missing = await rejection<TrpcError>(
      app.caller.providerProfiles.updateDisplay({ connectionId: 'gone', name: 'X' })
    );
    expect([missing.code, missing.message]).toEqual(['NOT_FOUND', 'Connection gone not found']);
  });

  it('keeps the connected client and the running work', async () => {
    await waitForMongo(TEST_PORTS.MONGODB_PLAIN);
    const { profile } = await app.runtime.profileService.create({
      name: 'Live',
      uri: `mongodb://localhost:${TEST_PORTS.MONGODB_PLAIN}`
    });
    await app.caller.connectionTree.connect({ connectionId: profile.id });
    app.operationsModel.register('export-live', () => {}, {
      kind: 'export',
      title: 'Export',
      connectionId: profile.id
    });

    await app.caller.providerProfiles.updateDisplay({ connectionId: profile.id, name: 'Still' });

    expect(app.runtime.connectionPool.has(profile.id)).toBe(true);
    expect(app.operationsModel.getAll().find((op) => op.id === 'export-live')?.status).toBe(
      'running'
    );
    app.operationsModel.stop('export-live');
  });
});

describe('the SecretUpdate intents', () => {
  it('keep keeps the stored envelopes byte for byte in form mode, where an absent field used to remove', async () => {
    const id = await create(FORM);
    const password = storedPassword(id);
    const sshPassword = storedSshPassword(id);

    await save(
      id,
      {
        ...FORM,
        password: undefined,
        timeout: 9000,
        sshConfig: { ...FORM.sshConfig!, password: undefined }
      },
      { password: KEEP, sshPassword: KEEP }
    );

    expect(row(id).config_revision).toBe(2);
    expect(storedPassword(id)).toBe(password);
    expect(storedSshPassword(id)).toBe(sshPassword);
  });

  it('keep keeps the password in URI mode', async () => {
    const id = await create(URI_MODE);
    const password = storedPassword(id);

    await save(
      id,
      { ...URI_MODE, uri: 'mongodb://app@127.0.0.1:1', timeout: 9000 },
      { password: KEEP }
    );

    expect(storedPassword(id)).toBe(password);
  });

  it('a kept secret still goes when the save removes it: a method switch, a repoint, Save password off', async () => {
    const switched = await create(FORM);
    await save(
      switched,
      {
        ...FORM,
        password: undefined,
        authMethod: 'none',
        sshConfig: { ...FORM.sshConfig!, authMethod: 'privateKey', password: undefined }
      },
      { password: KEEP, sshPassword: KEEP }
    );
    expect(storedPassword(switched) ?? '').toBe('');
    expect(storedSshPassword(switched) ?? '').toBe('');

    const repointed = await create({ ...FORM, name: 'Repointed' });
    await save(
      repointed,
      {
        ...FORM,
        name: 'Repointed',
        host: 'other.example',
        uri: 'mongodb://app@other.example:1',
        password: undefined,
        sshConfig: { ...FORM.sshConfig!, host: 'jump2.example', password: undefined }
      },
      { password: KEEP, sshPassword: KEEP }
    );
    expect(storedPassword(repointed) ?? '').toBe('');
    expect(storedSshPassword(repointed) ?? '').toBe('');

    const off = await create({ ...FORM, name: 'Off' });
    await save(
      off,
      { ...FORM, name: 'Off', password: undefined, savePassword: false },
      { password: KEEP, sshPassword: KEEP }
    );
    expect(storedPassword(off) ?? '').toBe('');
  });

  it('clear removes the stored password and forgets a held one', async () => {
    const id = await create(FORM);

    await save(id, { ...FORM, password: '' }, { password: CLEAR, sshPassword: KEEP });
    expect(storedPassword(id) ?? '').toBe('');

    const session = await create(
      { ...FORM, name: 'Held', password: undefined, savePassword: false },
      { password: { action: 'set', value: 'typed', persist: false } }
    );
    expect(hasSessionPassword(session)).toBe(true);
    await save(
      session,
      { ...FORM, name: 'Held', password: '', savePassword: false },
      { password: CLEAR, sshPassword: KEEP }
    );
    expect(hasSessionPassword(session)).toBe(false);
  });

  it('a session-only set stores nothing and holds the password, after the edit closed the old generation', async () => {
    const id = await create(FORM);
    expect(storedPassword(id)).toBeTruthy();

    // The edit removes the stored password, an identity change: the old generation's dispose
    // forgets any held password, and the session set comes after it.
    await save(
      id,
      { ...FORM, password: undefined, savePassword: false },
      { password: { action: 'set', value: 'typed-now', persist: false }, sshPassword: KEEP }
    );

    expect(storedPassword(id) ?? '').toBe('');
    expect(JSON.stringify(row(id))).not.toContain('typed-now');
    expect(hasSessionPassword(id)).toBe(true);
    const read = (await app.runtime.connectionService.getById(id)) as ConnectionData;
    expect(withSessionPassword(read).password).toBe('typed-now');
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(
      view.availability === 'available' && view.providerId === 'mongodb' && view.secrets.password
    ).toBe('session');
  });

  it('a set that persists stores the value and holds nothing', async () => {
    const id = await create({ ...FORM, password: undefined }, { password: KEEP });

    await save(id, { ...FORM, password: 'new-pass' });

    expect(storedPassword(id)).toBeTruthy();
    expect(hasSessionPassword(id)).toBe(false);
    const read = (await app.runtime.connectionService.getById(id)) as ConnectionData;
    expect(read.password).toBe('new-pass');
  });

  it('create and update tell every window', async () => {
    const events: string[] = [];
    const payloads: unknown[] = [];
    const off = subscribe((event) => {
      events.push(event.type);
      if (event.type === 'providerProfiles:invalidate') {
        payloads.push((event as { payload?: unknown }).payload);
      }
    });

    const id = await create(FORM);
    await save(id, { ...FORM, timeout: 9000 });
    off();

    expect(events.filter((type) => type === 'providerProfiles:invalidate')).toHaveLength(2);
    // A save is not a delete: the windows keep their favorites and pins.
    expect(payloads).toEqual([undefined, undefined]);
  });
});

describe('providerProfiles.test with kept secrets', () => {
  function runTest(id: string, payload: Payload, secrets: Partial<MongoProfileInput['secrets']>) {
    return app.caller.providerProfiles.test({
      operationId: crypto.randomUUID(),
      profile: input(payload, secrets),
      saved: { connectionId: id }
    });
  }

  it('uses the stored secrets the save would keep, and none it would remove', async () => {
    const id = await create(FORM);
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});
    const unchanged = {
      ...FORM,
      password: undefined,
      sshConfig: { ...FORM.sshConfig!, password: undefined }
    };

    await runTest(id, unchanged, { password: KEEP, sshPassword: KEEP });
    await runTest(
      id,
      {
        ...unchanged,
        host: 'other.example',
        uri: 'mongodb://app@other.example:1',
        sshConfig: { ...unchanged.sshConfig, host: 'jump2.example' }
      },
      { password: KEEP, sshPassword: KEEP }
    );
    await runTest(id, { ...unchanged, password: 'typed' }, { sshPassword: KEEP });

    const [kept, repointed, typed] = test.mock.calls.map(([payload]) => payload);
    expect([kept?.password, kept?.sshConfig?.password]).toEqual(['hunter2', 'sshpass']);
    expect([repointed?.password, repointed?.sshConfig?.password]).toEqual([undefined, undefined]);
    expect(typed?.password).toBe('typed');
    test.mockRestore();
  });

  it('a kept password the profile holds for the session only is the held one', async () => {
    const id = await create(
      { ...FORM, password: undefined, savePassword: false, sshConfig: undefined },
      { password: { action: 'set', value: 'held', persist: false } }
    );
    const test = spyOn(app.runtime.profileService, 'test').mockImplementation(async () => {});

    await runTest(
      id,
      { ...FORM, password: undefined, savePassword: false, sshConfig: undefined },
      {
        password: KEEP
      }
    );

    expect(test.mock.calls[0]?.[0]?.password).toBe('held');
    test.mockRestore();
  });
});
