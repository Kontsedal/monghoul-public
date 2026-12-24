import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type {
  PostgresqlProfileInput,
  PostgresqlProfileView
} from '@shared/providers/postgresql/postgresqlProfile';
import { authAAD, sshPasswordAAD } from '@sidecar/connections/profileSecretAAD';
import { planSecretsMigration } from '@sidecar/platform/storage/secretsMigration';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import {
  forgetSessionSecrets,
  holdSessionSecret,
  sessionSecret
} from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import { KEEPS_ITS_TYPE } from '@sidecar/providers/profile/providerProfilesShared';
import { createProviderRegistry, MONGODB_PROVIDER } from '@sidecar/providers/providerRegistry';
import { providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * PostgreSQL profile writes and secret intents: create and update through the one writer, the
 * revision classes, the session cache, the host key, the type a saved profile keeps, the delete,
 * and the sweep.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-profile-writes-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: unknown };

const CONFIG: PostgresqlConfig = {
  version: 1,
  host: 'db.example',
  port: 5432,
  database: 'Analytics',
  username: 'Reader',
  tls: { mode: 'verify-full' },
  ssh: { host: 'bastion.example', port: 22, username: 'tunnel', authMethod: 'password' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-write'
};
const KEEP = { action: 'keep' } as const;

function input(over: Partial<PostgresqlProfileInput> = {}): PostgresqlProfileInput {
  return {
    providerId: 'postgresql',
    name: 'Analytics',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: CONFIG,
    secrets: {
      password: { action: 'set', value: 'db-secret', persist: true },
      sshPassword: { action: 'set', value: 'ssh-secret', persist: true }
    },
    ...over
  };
}

/** The same profile with every secret kept. */
function kept(over: Partial<PostgresqlProfileInput> = {}): PostgresqlProfileInput {
  return input({ secrets: { password: KEEP, sshPassword: KEEP }, ...over });
}

type Row = {
  provider_id: string;
  provider_config_version: number;
  provider_config: string;
  uri: string | null;
  config_revision: number;
  auth_config: string | null;
  ssh_config: string | null;
  updated_at: number;
  name: string;
};
function row(id: string): Row {
  return app.sqlite.query('SELECT * FROM connections WHERE id = ?').get(id) as Row;
}

async function view(id: string): Promise<PostgresqlProfileView> {
  const answer = await app.caller.providerProfiles.get({ connectionId: id });
  if (answer.availability !== 'available' || answer.providerId !== 'postgresql') {
    throw new Error(`${id} is not a PostgreSQL view`);
  }
  return answer;
}

async function create(profile = input()): Promise<string> {
  return (await app.caller.providerProfiles.create({ profile })).id;
}

async function update(id: string, profile: PostgresqlProfileInput, revision?: number) {
  return app.caller.providerProfiles.update({
    connectionId: id,
    expectedConfigRevision: revision ?? row(id).config_revision,
    profile
  });
}

async function plain(stored: string, aad: string): Promise<string | null> {
  return (await app.getSecrets()).tryDecrypt(stored, aad);
}

describe('providerProfiles.create for PostgreSQL', () => {
  it('writes the row, the envelopes under their AAD labels, and the sidebar node', async () => {
    const summary = await app.caller.providerProfiles.create({ profile: input() });
    expect([summary.providerId, summary.configRevision, summary.availability]).toEqual([
      'postgresql',
      1,
      'available'
    ]);
    const stored = row(summary.id);
    expect([stored.provider_id, stored.provider_config_version, stored.uri]).toEqual([
      'postgresql',
      1,
      null
    ]);
    expect(JSON.parse(stored.provider_config)).toEqual(CONFIG);
    const auth = JSON.parse(stored.auth_config ?? '{}');
    const ssh = JSON.parse(stored.ssh_config ?? '{}');
    expect(auth.savePassword).toBe(true);
    expect(await plain(auth.password, authAAD('password', summary.id))).toBe('db-secret');
    expect(await plain(ssh.password, sshPasswordAAD(summary.id))).toBe('ssh-secret');
    expect(JSON.stringify(stored)).not.toContain('db-secret');
    const node = app.sqlite
      .query('SELECT section, node_type FROM sidebar_tree_nodes WHERE item_id = ?')
      .get(summary.id);
    expect(node).toEqual({ section: 'connections', node_type: 'connection' });
    expect((await view(summary.id)).secrets).toEqual({ password: 'stored', sshPassword: 'stored' });
  });

  it('refuses a session password with Save password on, an SSH session password, and a host key in the config', async () => {
    const bad: PostgresqlProfileInput[] = [
      input({
        secrets: { password: { action: 'set', value: 'x', persist: false }, sshPassword: KEEP }
      }),
      input({ savePassword: false }),
      input({
        secrets: { password: KEEP, sshPassword: { action: 'set', value: 'x', persist: false } }
      }),
      input({
        config: {
          ...CONFIG,
          ssh: { ...CONFIG.ssh!, authMethod: 'privateKey', privateKeyPath: '/k' }
        }
      }),
      input({
        config: {
          ...CONFIG,
          ssh: {
            ...CONFIG.ssh!,
            hostKey: { keyType: 'ssh-ed25519', sha256: `SHA256:${'A'.repeat(43)}` }
          }
        }
      })
    ];
    for (const profile of bad) {
      const error = await rejection<TrpcError>(app.caller.providerProfiles.create({ profile }));
      expect(error.code).toBe('BAD_REQUEST');
    }
    expect(app.sqlite.query('SELECT COUNT(*) AS n FROM connections').get()).toEqual({ n: 0 });
  });

  it('an empty password is a password, and a taken name is refused', async () => {
    const id = await create(
      input({
        secrets: { password: { action: 'set', value: '', persist: true }, sshPassword: KEEP }
      })
    );
    const auth = JSON.parse(row(id).auth_config ?? '{}');
    expect(await plain(auth.password, authAAD('password', id))).toBe('');
    expect((await view(id)).secrets.password).toBe('stored');
    const taken = await rejection<TrpcError>(create(input()));
    expect(taken.message).toContain('Analytics');
  });
});

describe('the session cache', () => {
  it('a password with Save password off is held for the run, never stored', async () => {
    const id = await create(
      input({
        savePassword: false,
        secrets: { password: { action: 'set', value: 'typed', persist: false }, sshPassword: KEEP }
      })
    );
    expect(JSON.parse(row(id).auth_config ?? '{}')).toEqual({ savePassword: false });
    const held = await view(id);
    expect([held.secrets.password, held.hasPassword, held.credentialsRequired]).toEqual([
      'session',
      true,
      false
    ]);
    // A restart of the sidecar empties the cache.
    forgetSessionSecrets(id);
    const after = await view(id);
    expect([after.secrets.password, after.credentialsRequired]).toEqual(['none', true]);
  });

  it('a policy change moves the held value; an identity change or a clear drops it', async () => {
    const session = { action: 'set', value: 'typed', persist: false } as const;
    const id = await create(
      input({ savePassword: false, secrets: { password: session, sshPassword: KEEP } })
    );
    const unsaved = { savePassword: false };

    await update(id, kept({ ...unsaved, config: { ...CONFIG, resultCap: 50 } }));
    expect(row(id).config_revision).toBe(2);
    expect((await view(id)).secrets.password).toBe('session');

    await update(
      id,
      kept({ ...unsaved, config: { ...CONFIG, resultCap: 50, host: 'other.example' } })
    );
    expect(row(id).config_revision).toBe(3);
    expect((await view(id)).secrets.password).toBe('none');

    await update(
      id,
      input({
        ...unsaved,
        secrets: { password: session, sshPassword: KEEP },
        config: { ...CONFIG, resultCap: 50, host: 'other.example' }
      })
    );
    expect((await view(id)).secrets.password).toBe('session');
    await update(
      id,
      input({
        ...unsaved,
        secrets: { password: { action: 'clear' }, sshPassword: KEEP },
        config: { ...CONFIG, resultCap: 50, host: 'other.example' }
      })
    );
    expect((await view(id)).secrets.password).toBe('none');
  });

  it('a delete and a disconnect forget the held value', async () => {
    const session = { action: 'set', value: 'typed', persist: false } as const;
    const id = await create(
      input({ savePassword: false, secrets: { password: session, sshPassword: KEEP } })
    );
    await app.caller.providerProfiles.disconnect({ connectionId: id });
    expect((await view(id)).secrets.password).toBe('none');

    // The delete: the profile is gone, so the cache itself is asked.
    const other = await create(
      input({
        name: 'Other',
        savePassword: false,
        secrets: { password: session, sshPassword: KEEP }
      })
    );
    expect(sessionSecret(other, 1, 'database')).toBe('typed');
    await app.caller.providerProfiles.delete({ connectionId: other, favorites: 'keep' });
    expect(sessionSecret(other, 1, 'database')).toBeUndefined();
  });
});

describe('providerProfiles.update for PostgreSQL', () => {
  it('an identical save writes nothing; a name or color change keeps the revision', async () => {
    const id = await create();
    // An old `updated_at`, so a write in the same second still shows.
    app.sqlite.query('UPDATE connections SET updated_at = 1 WHERE id = ?').run(id);
    const before = row(id);
    await update(id, kept());
    expect(row(id)).toEqual(before);
    // `set` with the value the envelope holds keeps the envelope.
    await update(id, input());
    expect(row(id)).toEqual(before);

    await update(id, kept({ name: 'Renamed', color: '#00ff00' }));
    expect([row(id).name, row(id).config_revision]).toEqual(['Renamed', 1]);
    // A color change alone is saved too.
    await update(id, kept({ name: 'Renamed', color: '#0000ff' }));
    expect(
      app.sqlite.query('SELECT color, config_revision FROM connections WHERE id = ?').get(id)
    ).toEqual({ color: '#0000ff', config_revision: 1 });
    await app.caller.providerProfiles.updateDisplay({ connectionId: id, name: 'Shown' });
    expect([row(id).name, row(id).config_revision]).toEqual(['Shown', 1]);
  });

  it('a policy or a client change raises the revision once', async () => {
    const id = await create();
    for (const [change, revision] of [
      [kept({ config: { ...CONFIG, resultCap: 10 } }), 2],
      [kept({ config: { ...CONFIG, resultCap: 10, accessMode: 'read-only' } }), 3],
      [
        kept({
          config: { ...CONFIG, resultCap: 10, accessMode: 'read-only' },
          storeResultDocs: 'off'
        }),
        4
      ],
      [
        kept({
          config: { ...CONFIG, resultCap: 10, accessMode: 'read-only' },
          storeResultDocs: 'off',
          writeProtection: { enabled: true }
        }),
        5
      ],
      [
        kept({
          config: { ...CONFIG, resultCap: 10, accessMode: 'read-only', queryTimeoutMs: 5000 },
          storeResultDocs: 'off',
          writeProtection: { enabled: true }
        }),
        6
      ]
    ] as const) {
      await update(id, change as PostgresqlProfileInput);
      expect(row(id).config_revision).toBe(revision);
    }
  });

  it('a stale revision is refused and writes nothing', async () => {
    const id = await create();
    await update(id, kept({ config: { ...CONFIG, resultCap: 10 } }));
    const before = row(id);
    const error = await rejection<TrpcError>(
      update(id, kept({ config: { ...CONFIG, resultCap: 20 } }), 1)
    );
    expect(providerErrorCode(error.cause)).toBe('PROFILE_CONFLICT');
    expect(row(id)).toEqual(before);
  });

  it('a kept password stays while the host, port and user stay, and goes when one changes', async () => {
    const id = await create();
    const envelope = JSON.parse(row(id).auth_config ?? '{}').password;
    await update(id, kept({ config: { ...CONFIG, database: 'Other' } }));
    expect(JSON.parse(row(id).auth_config ?? '{}').password).toBe(envelope);
    // A TLS edit keeps it too: the form warns about a weaker mode and says that it stays.
    const weaker = { ...CONFIG, database: 'Other', tls: { mode: 'disable' as const } };
    await update(id, kept({ config: weaker }));
    expect(JSON.parse(row(id).auth_config ?? '{}').password).toBe(envelope);
    for (const config of [
      { ...CONFIG, database: 'Other', port: 6543 },
      { ...CONFIG, database: 'Other', username: 'writer' },
      { ...CONFIG, database: 'Other', host: 'db2.example' }
    ]) {
      const fresh = await create(input({ name: `n-${Math.random()}` }));
      await update(fresh, kept({ name: row(fresh).name, config }));
      expect(JSON.parse(row(fresh).auth_config ?? '{}').password).toBeUndefined();
    }
    // Save password off removes the stored one.
    await update(id, kept({ savePassword: false, config: { ...CONFIG, database: 'Other' } }));
    expect(JSON.parse(row(id).auth_config ?? '{}')).toEqual({ savePassword: false });
  });

  it('a kept SSH password stays while the SSH host, port, user and method stay', async () => {
    const id = await create();
    const envelope = JSON.parse(row(id).ssh_config ?? '{}').password;
    await update(id, kept({ config: { ...CONFIG, host: 'db2.example' } }));
    expect(JSON.parse(row(id).ssh_config ?? '{}').password).toBe(envelope);
    await update(
      id,
      kept({ config: { ...CONFIG, host: 'db2.example', ssh: { ...CONFIG.ssh!, host: 'jump2' } } })
    );
    expect(row(id).ssh_config).toBeNull();
  });

  it('set seals a new value, clear removes it', async () => {
    const id = await create();
    await update(
      id,
      input({
        secrets: {
          password: { action: 'set', value: 'next', persist: true },
          sshPassword: { action: 'clear' }
        }
      })
    );
    const auth = JSON.parse(row(id).auth_config ?? '{}');
    expect(await plain(auth.password, authAAD('password', id))).toBe('next');
    expect(row(id).ssh_config).toBeNull();
    expect(row(id).config_revision).toBe(2);
    await update(id, input({ secrets: { password: { action: 'clear' }, sshPassword: KEEP } }));
    expect(JSON.parse(row(id).auth_config ?? '{}').password).toBeUndefined();
  });
});

describe('a row whose config this build cannot read', () => {
  it('refuses an update and keeps the row as it is', async () => {
    const id = await create();
    app.sqlite.query('UPDATE connections SET provider_config_version = 2 WHERE id = ?').run(id);
    const before = row(id);
    const error = await rejection<TrpcError>(
      update(id, kept({ config: { ...CONFIG, resultCap: 5 } }))
    );
    expect(providerErrorCode(error.cause)).toBe('PROVIDER_UNAVAILABLE');
    expect(error.message).toContain('cannot read its saved postgresql configuration');
    expect(row(id)).toEqual(before);
  });
});

describe('the type a saved profile keeps', () => {
  it('a PostgreSQL input for a MongoDB row and a MongoDB input for a PostgreSQL row are refused', async () => {
    const mongo = seedConnection(app, { name: 'Mongo', uri: 'mongodb://h' });
    const pg = await create();
    const toMongo = await rejection<TrpcError>(update(mongo, kept({ name: 'Mongo' }), 1));
    expect([toMongo.code, toMongo.message]).toEqual(['BAD_REQUEST', KEEPS_ITS_TYPE]);
    const { toMongoProfileInput } = await import('@shared/providers/mongodb/mongoProfileInput');
    const toPg = await rejection<TrpcError>(
      app.caller.providerProfiles.update({
        connectionId: pg,
        expectedConfigRevision: 1,
        profile: toMongoProfileInput({ name: 'Analytics', uri: 'mongodb://h' })
      })
    );
    expect(providerErrorCode(toPg.cause)).toBe('PROVIDER_UNAVAILABLE');
    expect(row(pg).config_revision).toBe(1);
  });
});

describe('the SSH host key', () => {
  const offered = {
    host: 'bastion.example',
    port: 22,
    keyType: 'ssh-ed25519',
    sha256: `SHA256:${'B'.repeat(43)}`
  };

  it('a save stores the trusted key; the key stays while the SSH server stays', async () => {
    const id = (
      await app.caller.providerProfiles.create({ profile: input(), trustedHostKey: offered })
    ).id;
    const key = { keyType: offered.keyType, sha256: offered.sha256 };
    expect(JSON.parse(row(id).provider_config).ssh.hostKey).toEqual(key);
    await update(id, kept({ config: { ...CONFIG, resultCap: 7 } }));
    expect(JSON.parse(row(id).provider_config).ssh.hostKey).toEqual(key);
    await update(
      id,
      kept({ config: { ...CONFIG, resultCap: 7, ssh: { ...CONFIG.ssh!, port: 2222 } } })
    );
    expect(JSON.parse(row(id).provider_config).ssh.hostKey).toBeUndefined();
  });

  it('trust and forget write the key and keep the revision; a trust for another server is refused', async () => {
    const id = await create();
    await app.caller.providerProfiles.trustHostKey({ connectionId: id, hostKey: offered });
    expect(JSON.parse(row(id).provider_config).ssh.hostKey.sha256).toBe(offered.sha256);
    expect((await view(id)).config.ssh?.hostKey?.sha256).toBe(offered.sha256);
    await app.caller.providerProfiles.forgetHostKey({ connectionId: id });
    expect(JSON.parse(row(id).provider_config).ssh.hostKey).toBeUndefined();
    expect(row(id).config_revision).toBe(1);
    const other = await rejection<TrpcError>(
      app.caller.providerProfiles.trustHostKey({
        connectionId: id,
        hostKey: { ...offered, host: 'x' }
      })
    );
    expect(other.message).toContain('SSH server');
  });
});

describe('the delete of a PostgreSQL profile', () => {
  it('removes the row and its node; favorites move only to a PostgreSQL profile', async () => {
    const id = await create();
    const mongo = seedConnection(app, { name: 'Mongo', uri: 'mongodb://h' });
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.delete({ connectionId: id, favorites: { moveTo: mongo } })
    );
    expect(refused.message).toContain('provider');
    expect(row(id)).not.toBeNull();
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    expect(row(id)).toBeNull();
    expect(
      app.sqlite.query('SELECT COUNT(*) AS n FROM sidebar_tree_nodes WHERE item_id = ?').get(id)
    ).toEqual({ n: 0 });
  });
});

describe('the secrets of a PostgreSQL row in each secret state', () => {
  it('the sweep seals a plain password under its label and counts an unreadable one; no URI is written', async () => {
    const id = await create();
    const secrets = await app.getSecrets();
    app.sqlite
      .query('UPDATE connections SET auth_config = ?, ssh_config = ? WHERE id = ?')
      .run(
        JSON.stringify({ savePassword: true, password: 'plain-text' }),
        JSON.stringify({ password: secrets.encrypt('moved', authAAD('password', 'elsewhere')) }),
        id
      );
    const plan = planSecretsMigration(app.sqlite, secrets);
    const update = plan.updates.find((u) => u.id === id);
    expect(update?.uri).toBeNull();
    const auth = JSON.parse(update?.authConfig ?? '{}');
    expect(await plain(auth.password, authAAD('password', id))).toBe('plain-text');
    expect(plan.result.unreadable).toBe(1);
  });

  it('a degraded launch refuses a new secret and keeps a stored one; the other states read and write', async () => {
    const id = await create();
    const stored = JSON.parse(row(id).auth_config ?? '{}').password;
    const codec = (state: 'keychain' | 'legacy' | 'degraded' | 'mismatch') =>
      new PostgresqlProfilesRepository(app.db, testSecretsProvider(state));
    const refused = await rejection<Error>(
      codec('degraded').update(
        id,
        input({
          secrets: { password: { action: 'set', value: 'new', persist: true }, sshPassword: KEEP }
        })
      )
    );
    expect(refused.message).toContain('cannot be saved');
    // A keep needs no key: the envelope stays as it was.
    await codec('degraded').update(id, kept({ config: { ...CONFIG, resultCap: 3 } }));
    expect(JSON.parse(row(id).auth_config ?? '{}').password).toBe(stored);
    for (const state of ['keychain', 'legacy', 'mismatch'] as const) {
      const write = await codec(state).update(
        id,
        input({
          secrets: {
            password: { action: 'set', value: `v-${state}`, persist: true },
            sshPassword: KEEP
          }
        })
      );
      expect(write.changes.has('client')).toBe(true);
      const next = JSON.parse(row(id).auth_config ?? '{}').password;
      const reader = await testSecretsProvider(state)();
      expect(reader.tryDecrypt(next, authAAD('password', id))).toBe(`v-${state}`);
    }
  });
});

describe('the SSH route, meanings and the session value', () => {
  /** The service's effects, observed. */
  function effects() {
    const service = app.runtime.profileService as unknown as {
      deleteEffects: Record<string, (...args: unknown[]) => unknown>;
      resources: { dispose: (...args: unknown[]) => Promise<void> };
    };
    return {
      end: spyOn(service.deleteEffects, 'endConfiguration'),
      stop: spyOn(service.deleteEffects, 'stopQueries'),
      broadcast: spyOn(service.deleteEffects, 'broadcast'),
      dispose: spyOn(service.resources, 'dispose')
    };
  }

  it('a kept password and a held value do not follow a new SSH route', async () => {
    const id = await create();
    await update(
      id,
      kept({ config: { ...CONFIG, ssh: { ...CONFIG.ssh!, host: 'bastion-staging' } } })
    );
    expect(JSON.parse(row(id).auth_config ?? '{}').password).toBeUndefined();

    const direct = await create(input({ name: 'direct' }));
    const { ssh: _ssh, ...noSsh } = CONFIG;
    await update(direct, kept({ name: 'direct', config: noSsh }));
    expect(JSON.parse(row(direct).auth_config ?? '{}').password).toBeUndefined();

    const session = { action: 'set', value: 'typed', persist: false } as const;
    const held = await create(
      input({
        name: 'held',
        savePassword: false,
        secrets: { password: session, sshPassword: KEEP }
      })
    );
    await update(
      held,
      kept({
        name: 'held',
        savePassword: false,
        config: { ...CONFIG, ssh: { ...CONFIG.ssh!, port: 2200 } }
      })
    );
    expect((await view(held)).secrets.password).toBe('none');
  });

  it('values that mean the same are no change', async () => {
    const id = await create();
    await app.caller.providerProfiles.trustHostKey({
      connectionId: id,
      hostKey: {
        host: 'bastion.example',
        port: 22,
        keyType: 'ssh-ed25519',
        sha256: `SHA256:${'C'.repeat(43)}`
      }
    });
    app.sqlite.query('UPDATE connections SET updated_at = 1 WHERE id = ?').run(id);
    const before = row(id);
    // The view's own values sent back: `on`, write protection off.
    await update(id, kept({ storeResultDocs: 'on', writeProtection: { enabled: false } }));
    expect(row(id)).toEqual(before);
    // A row with no `savePassword` key, saved with Save password on.
    app.sqlite
      .query('UPDATE connections SET auth_config = json_remove(auth_config, ?) WHERE id = ?')
      .run('$.savePassword', id);
    const noKey = row(id);
    await update(id, kept());
    expect(row(id)).toEqual(noKey);
  });

  it('an empty password saved again writes nothing', async () => {
    const empty = { action: 'set', value: '', persist: true } as const;
    const id = await create(input({ secrets: { password: empty, sshPassword: KEEP } }));
    app.sqlite.query('UPDATE connections SET updated_at = 1 WHERE id = ?').run(id);
    const before = row(id);
    await update(id, input({ secrets: { password: empty, sshPassword: KEEP } }));
    expect(row(id)).toEqual(before);
  });

  it('a new or forgotten session value is a client change', async () => {
    const id = await create(
      input({ savePassword: false, secrets: { password: KEEP, sshPassword: KEEP } })
    );
    const spies = effects();
    try {
      const typed = { action: 'set', value: 'typed', persist: false } as const;
      await update(
        id,
        kept({ savePassword: false, secrets: { password: typed, sshPassword: KEEP } })
      );
      expect(row(id).config_revision).toBe(2);
      expect(spies.end).toHaveBeenCalledWith(id, 2);
      await update(
        id,
        kept({ savePassword: false, secrets: { password: { action: 'clear' }, sshPassword: KEEP } })
      );
      expect(row(id).config_revision).toBe(3);
      // A clear with nothing held changes nothing.
      await update(
        id,
        kept({ savePassword: false, secrets: { password: { action: 'clear' }, sshPassword: KEEP } })
      );
      expect(row(id).config_revision).toBe(3);
    } finally {
      for (const spy of Object.values(spies)) spy.mockRestore();
    }
  });

  it('a stored password replaces a held one, which does not come back', async () => {
    const old = { action: 'set', value: 'old', persist: false } as const;
    const id = await create(
      input({ savePassword: false, secrets: { password: old, sshPassword: KEEP } })
    );
    await update(
      id,
      input({
        secrets: { password: { action: 'set', value: 'new', persist: true }, sshPassword: KEEP }
      })
    );
    await update(id, kept({ savePassword: false }));
    const after = await view(id);
    expect([after.secrets.password, after.credentialsRequired]).toEqual(['none', true]);
  });

  it('a held value does not hide a stored password', async () => {
    const id = await create();
    holdSessionSecret(id, 1, 'database', 'other');
    expect((await view(id)).secrets.password).toBe('stored');
  });

  it('a client change ends the work and closes the generation; a policy change does not; stricter protection stops queries', async () => {
    const id = await create();
    const spies = effects();
    try {
      for (const config of [
        { ...CONFIG, database: 'Other' },
        { ...CONFIG, database: 'Other', tls: { mode: 'require' as const } },
        {
          ...CONFIG,
          database: 'Other',
          tls: { mode: 'require' as const },
          connectTimeoutMs: 20_000
        }
      ]) {
        const revision = row(id).config_revision;
        spies.end.mockClear();
        spies.dispose.mockClear();
        await update(id, kept({ config }));
        expect(row(id).config_revision).toBe(revision + 1);
        expect(JSON.parse(row(id).provider_config)).toEqual(config);
        expect(spies.end).toHaveBeenCalledWith(id, revision + 1);
        expect(spies.dispose).toHaveBeenCalledTimes(1);
        // The marker is no MongoDB run-policy column, so the dispose closes every client of the old
        // generation.
        expect(spies.dispose).toHaveBeenCalledWith(id, 'edit', {
          changedColumns: ['postgresqlClientKey'],
          revision: revision + 1
        });
      }
      const ssh = row(id).config_revision;
      spies.end.mockClear();
      await update(
        id,
        input({
          secrets: {
            password: KEEP,
            sshPassword: { action: 'set', value: 'ssh-2', persist: true }
          },
          config: JSON.parse(row(id).provider_config)
        })
      );
      expect(spies.end).toHaveBeenCalledWith(id, ssh + 1);

      spies.end.mockClear();
      spies.dispose.mockClear();
      spies.stop.mockClear();
      const policy = JSON.parse(row(id).provider_config);
      await update(id, kept({ config: { ...policy, resultCap: 9 } }));
      expect([
        spies.end.mock.calls.length,
        spies.dispose.mock.calls.length,
        spies.stop.mock.calls.length
      ]).toEqual([0, 0, 0]);
      await update(
        id,
        kept({ config: { ...policy, resultCap: 9 }, writeProtection: { enabled: true } })
      );
      expect(spies.stop).toHaveBeenCalledTimes(1);
      expect(spies.broadcast).toHaveBeenCalledWith({ type: 'providerProfiles:invalidate' });
    } finally {
      for (const spy of Object.values(spies)) spy.mockRestore();
    }
  });

  it('update checks the name, and a trust for another SSH port is refused', async () => {
    const id = await create();
    await create(input({ name: 'Taken' }));
    const taken = await rejection<TrpcError>(update(id, kept({ name: 'Taken' })));
    expect(taken.message).toContain('Taken');
    const port = await rejection<TrpcError>(
      app.caller.providerProfiles.trustHostKey({
        connectionId: id,
        hostKey: {
          host: 'bastion.example',
          port: 2222,
          keyType: 'ssh-ed25519',
          sha256: `SHA256:${'D'.repeat(43)}`
        }
      })
    );
    expect(port.message).toContain('SSH server');
  });

  it('trusting the key the profile has writes nothing', async () => {
    const id = await create();
    const hostKey = {
      host: 'bastion.example',
      port: 22,
      keyType: 'ssh-ed25519',
      sha256: `SHA256:${'E'.repeat(43)}`
    };
    await app.caller.providerProfiles.trustHostKey({ connectionId: id, hostKey });
    app.sqlite.query('UPDATE connections SET updated_at = 1 WHERE id = ?').run(id);
    const before = row(id);
    await app.caller.providerProfiles.trustHostKey({ connectionId: id, hostKey });
    expect(row(id)).toEqual(before);
  });

  it('the PostgreSQL delete has no await between the cancel and the transaction', async () => {
    const id = await create();
    let seen: boolean | undefined;
    app.operationsModel.register(
      'pg-export',
      () =>
        queueMicrotask(() => {
          seen = row(id) !== null;
        }),
      { kind: 'export', title: 'Export', connectionId: id }
    );
    await app.runtime.profileService.delete(id, 'keep');
    expect(seen).toBe(false);
  });

  it('the delete takes the pins, the catalog rows and the scopes', async () => {
    const id = await create();
    const now = Date.now();
    app.sqlite
      .query(
        "INSERT INTO provider_pins (id, connection_id, provider_id, locator_version, locator_key, locator, display_name, sort_order, created_at) VALUES ('pin-1', ?, 'postgresql', 1, 'k', '{}', 'orders', 0, ?)"
      )
      .run(id, now);
    app.sqlite
      .query(
        "INSERT INTO provider_resources (id, connection_id, provider_id, config_revision, locator_version, locator_key, locator, parent_key, kind, name, metadata, observed_at) VALUES ('pr:1', ?, 'postgresql', 1, 1, 'k', '{}', 'root', 'database', 'a', '{}', ?)"
      )
      .run(id, now);
    app.sqlite
      .query(
        "INSERT INTO provider_catalog_scopes (connection_id, config_revision, parent_key, filter_key, filter, listing_generation, coverage, observed_at) VALUES (?, 1, 'root', 'f', '[1,[],false]', 1, 'complete', ?)"
      )
      .run(id, now);
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    for (const table of ['provider_pins', 'provider_resources', 'provider_catalog_scopes']) {
      expect([table, app.sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get()]).toEqual([
        table,
        { n: 0 }
      ]);
    }
  });

  it('the routes keep the MongoDB check for a MongoDB row', async () => {
    const mongo = seedConnection(app, { name: 'Mongo', uri: 'mongodb://h' });
    app.sqlite.query('UPDATE connections SET uri = NULL WHERE id = ?').run(mongo);
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.delete({ connectionId: mongo, favorites: 'keep' })
    );
    expect(providerErrorCode(refused.cause)).toBe('PROVIDER_UNAVAILABLE');
    expect(row(mongo)).not.toBeNull();
  });

  it('a build without PostgreSQL renames and deletes no PostgreSQL row', async () => {
    const id = await create();
    const releaseCodec = new PostgresqlProfilesRepository(
      app.db,
      app.getSecrets,
      createProviderRegistry([MONGODB_PROVIDER])
    );
    expect(releaseCodec.ownsRow(id)).toBe(false);
    for (const write of [
      () => releaseCodec.updateDisplay(id, { name: 'x' }),
      () => releaseCodec.checkDelete(id, 'keep'),
      () => releaseCodec.delete(id, 'keep')
    ]) {
      expect(write).toThrow('PROVIDER_UNAVAILABLE');
    }
    expect(row(id).name).toBe('Analytics');
  });

  it('the sweep in the legacy state, and a later version row left alone', async () => {
    const id = await create();
    const later = await create(input({ name: 'later' }));
    app.sqlite
      .query('UPDATE connections SET auth_config = ?, provider_config_version = 2 WHERE id = ?')
      .run(JSON.stringify({ savePassword: true, password: 'plain-later' }), later);
    app.sqlite
      .query('UPDATE connections SET auth_config = ? WHERE id = ?')
      .run(JSON.stringify({ savePassword: true, password: 'plain-text' }), id);
    const legacy = await testSecretsProvider('legacy')();
    const plan = planSecretsMigration(app.sqlite, legacy);
    const update = plan.updates.find((u) => u.id === id);
    expect(
      legacy.tryDecrypt(JSON.parse(update?.authConfig ?? '{}').password, authAAD('password', id))
    ).toBe('plain-text');
    expect(plan.updates.some((u) => u.id === later)).toBe(false);
  });

  it('create in each secret state', async () => {
    for (const state of ['keychain', 'legacy', 'mismatch'] as const) {
      const codec = new PostgresqlProfilesRepository(app.db, testSecretsProvider(state));
      const { id } = await codec.add(input({ name: `pg-${state}` }));
      const reader = await testSecretsProvider(state)();
      expect(
        reader.tryDecrypt(JSON.parse(row(id).auth_config ?? '{}').password, authAAD('password', id))
      ).toBe('db-secret');
    }
    const degraded = new PostgresqlProfilesRepository(app.db, testSecretsProvider('degraded'));
    const refused = await rejection<Error>(degraded.add(input({ name: 'pg-degraded' })));
    expect(refused.message).toContain('cannot be saved');
  });
});
