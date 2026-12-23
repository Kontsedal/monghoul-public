import { afterEach, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import {
  encryptField,
  encryptSecretV2,
  secretAAD
} from '@sidecar/platform/secrets/fieldEncryption';
import * as schema from '@sidecar/platform/storage/schema';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { TEST_DEVICE_ID, testRootKey, testSecretsProvider } from '@tests/helpers/secrets';
import { eq } from 'drizzle-orm';

/**
 * What happens to a stored secret when this launch cannot read it.
 *
 * `degraded` is a keychain that is not answering; `mismatch` is a keychain answering with a
 * different key. The rule is the same for both, and it decides whether this feature loses
 * passwords: **an unreadable secret reads back as an empty string, and an empty string on the
 * next save is indistinguishable from the user clearing the field.** Without an explicit
 * carry-forward, just RENAMING a connection would overwrite a credential the keychain key still
 * protects with `''`, and a re-key that could have recovered it would find nothing.
 *
 * Each state seals its fixture with the key the DATABASE was stamped under, which is the key the
 * launch does not have. Sealing with the key that arrives would make the value readable, and the
 * suite would pass while proving nothing.
 */

const CONN_ID = 'conn-1';
const AAD = secretAAD('connections', 'auth_config', 'password', CONN_ID);

/** `degraded` has no key at all and its rows were written under key 1; `mismatch` gets key 1
 *  while its rows were written under key 2. */
const SEALING_KEY = { degraded: 1, mismatch: 2 } as const;

describe('a launch that cannot read the stored secrets', () => {
  const open: Array<{ close: () => void }> = [];
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
  });

  function seed(sealingKeySeed: number) {
    const created = createTestDatabase(`degraded-${Math.random().toString(36).slice(2)}`);
    open.push(created.sqlite);
    const sealed = encryptSecretV2('hunter2', testRootKey(sealingKeySeed), AAD);
    created.sqlite
      .query(
        'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        CONN_ID,
        'prod',
        'mongodb://app@localhost:27017',
        JSON.stringify({ method: 'username-password', username: 'app', password: sealed }),
        Date.now(),
        Date.now()
      );

    const storedPassword = () => {
      const row = created.db
        .select({ authConfig: schema.connections.authConfig })
        .from(schema.connections)
        .where(eq(schema.connections.id, CONN_ID))
        .get();
      return (row?.authConfig as Record<string, string> | null)?.['password'];
    };

    return { ...created, sealed, storedPassword };
  }

  for (const state of ['degraded', 'mismatch'] as const) {
    describe(state, () => {
      const setup = () => {
        const s = seed(SEALING_KEY[state]);
        return { ...s, repo: () => new ConnectionsRepository(s.db, testSecretsProvider(state)) };
      };

      it('reads the secret as empty rather than failing the whole list', async () => {
        const { repo } = setup();
        const all = await repo().getAll();
        expect(all).toHaveLength(1);
        expect(all[0]?.name).toBe('prod');
        expect(all[0]?.password).toBe('');
      });

      it('keeps the stored ciphertext byte for byte across a rename', async () => {
        const { repo, sealed, storedPassword } = setup();
        const connection = (await repo().getAll())[0]!;

        await repo().update({ ...connection, name: 'renamed' });

        expect(storedPassword()).toBe(sealed);
        expect((await repo().getAll())[0]?.name).toBe('renamed');
      });

      it('keeps it even when the save carries the empty string it was handed', async () => {
        // The renderer round-trips what it read. `''` here is not an intent to clear; it is the
        // unreadable secret coming back.
        const { repo, sealed, storedPassword } = setup();
        const connection = (await repo().getAll())[0]!;

        await repo().update({ ...connection, name: 'renamed', password: '' });

        expect(storedPassword()).toBe(sealed);
      });

      it('keeps it through a FORM-mode edit too, where absent means "clear"', async () => {
        // The narrowed carry-forward treats an absent password in form mode as an intent to
        // clear, which is right when the key is healthy. The unreadable arm has to hold anyway,
        // or this exact combination would destroy a credential the keychain key still protects.
        const { repo, sealed, storedPassword } = setup();
        const connection = (await repo().getAll())[0]!;

        await repo().update({ ...connection, connectionMode: 'form', name: 'renamed' });

        expect(storedPassword()).toBe(sealed);
      });

      it('never blanks the stored URI, so host and port stay usable', async () => {
        const { repo, db } = setup();
        const connection = (await repo().getAll())[0]!;
        await repo().update({ ...connection, name: 'renamed' });

        const row = db
          .select({ uri: schema.connections.uri })
          .from(schema.connections)
          .where(eq(schema.connections.id, CONN_ID))
          .get();
        expect(row?.uri).toBe('mongodb://app@localhost:27017');
      });
    });
  }

  /**
   * A LEGACY secret is readable in the degraded state, because `tryDecrypt` falls back to the
   * device key. So the "never blank an unreadable value" rule does not fire for it, and an
   * unrelated edit must not discard it: `encryptAuthFields` drops the field because writes are
   * suppressed, and nothing puts it back.
   *
   * A downgrade leaves this shape behind: 1.12 stamps the fingerprint, an older build writes a
   * `$ENC$` connection, then 1.12 starts without the keychain.
   */
  describe('a readable LEGACY secret in a read-only launch', () => {
    /**
     * The auth config names ONE method and carries only the secrets that method uses. A row
     * pairing `method: 'x509'` with an AWS secret is not a shape the app can produce, and the rule
     * that clears a field the method does not use would delete it. Such a fixture tests the
     * clearing rule, not the carry-forward.
     */
    function seedLegacy() {
      const created = createTestDatabase(`legacy-${Math.random().toString(36).slice(2)}`);
      open.push(created.sqlite);
      created.sqlite
        .query(
          'INSERT INTO connections (id, name, uri, auth_config, ssh_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          CONN_ID,
          'prod',
          'mongodb://app@localhost:27017',
          JSON.stringify({
            method: 'x509',
            x509CertificatePath: '/certs/c.pem',
            x509CertificatePassphrase: encryptField('cert-pass', TEST_DEVICE_ID)
          }),
          JSON.stringify({
            enabled: true,
            host: 'jump',
            authMethod: 'password',
            password: encryptField('ssh-pass', TEST_DEVICE_ID)
          }),
          Date.now(),
          Date.now()
        );
      return created;
    }

    function rawAuth(db: ReturnType<typeof createTestDatabase>['db']) {
      const row = db
        .select({
          authConfig: schema.connections.authConfig,
          sshConfig: schema.connections.sshConfig
        })
        .from(schema.connections)
        .where(eq(schema.connections.id, CONN_ID))
        .get();
      return {
        auth: row?.authConfig as Record<string, string> | null,
        ssh: row?.sshConfig as Record<string, string> | null
      };
    }

    /**
     * The two states differ in HOW the secret survives, and both are correct. `degraded` cannot
     * write at all, so the bytes are untouched. `mismatch` has a working key, so saving
     * re-encrypts the value under it: an upgrade, not a loss. In both, the secret must still be
     * there and still readable.
     */
    /**
     * The other half of the same rule: a field the connection's auth method no longer uses IS
     * cleared, in every state, because the switch that produced it asked the user to confirm
     * exactly that. Carrying an unreadable value forward must not outrank an explicit removal.
     */
    it('clears a secret the auth method no longer uses, even in a read-only launch', async () => {
      const { db } = seedLegacy();
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo().getAll())[0]!;

      // X.509 to a plain connection string, which is the confirmed switch.
      await repo().update({ ...connection, authMethod: 'none', x509CertificatePassphrase: '' });

      // Absent or empty; either way the ciphertext is gone.
      expect(rawAuth(db).auth?.['x509CertificatePassphrase'] ?? '').toBe('');
    });

    it('clears the SSH password when SSH is turned off', async () => {
      const { db } = seedLegacy();
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo().getAll())[0]!;

      await repo().update({ ...connection, sshConfig: undefined });

      expect(rawAuth(db).ssh?.['password'] ?? '').toBe('');
    });

    /**
     * An SSH password belongs to ONE jump host, and repointing the tunnel must not carry it over.
     * This is the twin of the mongo URI's endpoint rule: the read-only carry-forward would keep the
     * envelope on a row that now names another box, and the password would go to that box when the
     * key came back.
     */
    it.each([
      ['another host', { host: 'other-jump' }],
      ['another port', { port: 2222 }],
      ['another user', { username: 'someone-else' }]
    ])('drops the SSH password when the tunnel is repointed at %s', async (_name, change) => {
      const { db } = seedLegacy();
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo().getAll())[0]!;

      await repo().update({
        ...connection,
        sshConfig: { ...connection.sshConfig!, ...change } as ConnectionData['sshConfig']
      });

      expect(rawAuth(db).ssh?.['password'] ?? '').toBe('');
    });

    it('keeps the SSH password when only the HOST CASE changed, which is the same box', async () => {
      // The endpoint check answering "repointed" for a case-only edit deletes a working password.
      const { db } = seedLegacy();
      const before = rawAuth(db);
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo().getAll())[0]!;

      await repo().update({
        ...connection,
        sshConfig: { ...connection.sshConfig!, host: 'JUMP' } as ConnectionData['sshConfig']
      });

      expect(rawAuth(db).ssh?.['password']).toBe(before.ssh?.['password']);
    });

    /**
     * The healthy state, where the user CAN see the field, and the rule is the opposite one.
     *
     * `preserveSshPassword` returns early on a truthy incoming password, so the endpoint check
     * never runs for a save that carries one. That is deliberate and matches the mongo password
     * in form mode: the field is on screen, the value round-trips through it, and a save that
     * sends a password means "use it". The endpoint check is for the ambiguous case, a value that
     * is absent because the write was SUPPRESSED, not because the user removed it.
     */
    it('keeps a readable SSH password across a host change, because the save carries it', async () => {
      const { db } = seedLegacy();
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('keychain'));
      const connection = (await repo().getAll())[0]!;
      expect(connection.sshConfig?.password).toBe('ssh-pass');

      await repo().update({
        ...connection,
        sshConfig: { ...connection.sshConfig!, host: 'other-jump' } as ConnectionData['sshConfig']
      });

      expect((await repo().getAll())[0]!.sshConfig?.password).toBe('ssh-pass');
    });

    it('keeps the SSH password when the tunnel still names the same box', async () => {
      const { db } = seedLegacy();
      const before = rawAuth(db);
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo().getAll())[0]!;

      await repo().update({ ...connection, name: 'renamed' });

      expect(rawAuth(db).ssh?.['password']).toBe(before.ssh?.['password']);
    });

    it('is untouched by an unrelated edit in the degraded state', async () => {
      const { db } = seedLegacy();
      const before = rawAuth(db);
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));

      const connection = (await repo().getAll())[0]!;
      // The legacy values ARE readable here, which is what made this case invisible.
      expect(connection.x509CertificatePassphrase).toBe('cert-pass');

      await repo().update({ ...connection, name: 'renamed' });

      const after = rawAuth(db);
      expect(after.auth?.['x509CertificatePassphrase']).toBe(
        before.auth?.['x509CertificatePassphrase']
      );
      expect(after.ssh?.['password']).toBe(before.ssh?.['password']);
    });

    it('stays readable through an unrelated edit in the mismatch state', async () => {
      const { db } = seedLegacy();
      const repo = () => new ConnectionsRepository(db, testSecretsProvider('mismatch'));

      await repo().update({ ...(await repo().getAll())[0]!, name: 'renamed' });

      const after = (await repo().getAll())[0]!;
      expect(after.name).toBe('renamed');
      expect(after.x509CertificatePassphrase).toBe('cert-pass');
      expect(after.sshConfig?.password).toBe('ssh-pass');
      // Moved onto the key this launch holds rather than left on the device key.
      expect(rawAuth(db).auth?.['x509CertificatePassphrase']).toStartWith('$ENC$v2.');
    });
  });

  /**
   * The opposite direction must keep working too: an explicit delete must delete, even when the
   * stored value is unreadable. Carrying the envelope forward would bring back the removed
   * credential, and `applyStoredPassword` would authenticate with it again the moment the key
   * came back.
   */
  it('honours "Save password off" against an unreadable stored password', async () => {
    const { db } = seed(1);
    const repo = () => new ConnectionsRepository(db, testSecretsProvider('degraded'));
    const connection = (await repo().getAll())[0]!;

    await repo().update({ ...connection, savePassword: false });

    const row = db
      .select({ authConfig: schema.connections.authConfig })
      .from(schema.connections)
      .where(eq(schema.connections.id, CONN_ID))
      .get();
    expect((row?.authConfig as Record<string, string> | null)?.['password']).toBeUndefined();
  });

  /**
   * `degraded` and `mismatch` are NOT the same for writing. `degraded` has no key, so there is
   * nothing safe to write a new secret with. `mismatch` has a working key that is not the one the
   * old rows used, so a save writes with it. Refusing would drop the password on every save on a
   * new machine, a brand-new connection included, and the app would prompt forever.
   */
  describe('storing a NEW credential', () => {
    it('is dropped in degraded, where there is no key to store it with', async () => {
      const { db } = seed(SEALING_KEY.degraded);
      const repo = new ConnectionsRepository(db, testSecretsProvider('degraded'));

      const created = await repo.add({
        name: 'new-one',
        uri: 'mongodb://app@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'a-new-password'
      });

      const row = db
        .select({ authConfig: schema.connections.authConfig, uri: schema.connections.uri })
        .from(schema.connections)
        .where(eq(schema.connections.id, created.id))
        .get();
      expect((row?.authConfig as Record<string, string> | null)?.['password']).toBeUndefined();
      expect(row?.uri).not.toContain('a-new-password');
    });

    it('is stored in mismatch, under the key this launch does have', async () => {
      const { db } = seed(SEALING_KEY.mismatch);
      const repo = new ConnectionsRepository(db, testSecretsProvider('mismatch'));

      const created = await repo.add({
        name: 'new-one',
        uri: 'mongodb://app@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'a-new-password'
      });

      // Readable back through the same launch, which is what makes the connection usable.
      const read = (await repo.getAll()).find((c) => c.id === created.id)!;
      expect(read.password).toBe('a-new-password');

      const row = db
        .select({ authConfig: schema.connections.authConfig, uri: schema.connections.uri })
        .from(schema.connections)
        .where(eq(schema.connections.id, created.id))
        .get();
      expect(row?.uri).not.toContain('a-new-password');
      expect((row?.authConfig as Record<string, string> | null)?.['password']).toStartWith('$ENC$');
    });

    it('replaces an unreadable password when the user types a new one, in mismatch', async () => {
      const { db, sealed } = seed(SEALING_KEY.mismatch);
      const repo = new ConnectionsRepository(db, testSecretsProvider('mismatch'));
      const connection = (await repo.getAll())[0]!;
      expect(connection.password).toBe('');

      await repo.update({ ...connection, password: 'typed-fresh' });

      const stored = (
        db
          .select({ authConfig: schema.connections.authConfig })
          .from(schema.connections)
          .where(eq(schema.connections.id, CONN_ID))
          .get()?.authConfig as Record<string, string> | null
      )?.['password'];
      expect(stored).not.toBe(sealed);
      expect((await repo.getAll())[0]?.password).toBe('typed-fresh');
    });
  });

  /**
   * A dropped credential does not always prompt.
   *
   * The `savePassword: false` recovery covers the username/password family only:
   * `uriNeedsPassword` looks for `user@host` and the renderer prompts. Nothing prompts for an
   * X.509 passphrase, an AWS secret or an SSH password; those fail their strategy's ordinary
   * required-field check, which tells the user nothing about what happened. So a launch that
   * cannot write refuses the save instead, the way `setAtlasConfig` already does.
   */
  describe('a secret with no prompt to fall back on', () => {
    const noPrompt = [
      ['x509CertificatePassphrase', { authMethod: 'x509', x509CertificatePassphrase: 'typed' }],
      ['awsSecretAccessKey', { authMethod: 'aws-iam', awsSecretAccessKey: 'typed' }],
      ['awsSessionToken', { authMethod: 'aws-iam', awsSessionToken: 'typed' }]
    ] as const;

    for (const [field, patch] of noPrompt) {
      it(`refuses a NEW ${field} rather than dropping it`, async () => {
        const { db } = seed(1);
        const repo = new ConnectionsRepository(db, testSecretsProvider('degraded'));
        const connection = (await repo.getAll())[0]!;

        const error = await rejection(repo.update({ ...connection, ...patch }));

        expect(error.message).toContain('cannot be saved');
      });
    }

    it('refuses a NEW SSH password too', async () => {
      const { db } = seed(1);
      const repo = new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo.getAll())[0]!;

      const error = await rejection(
        repo.update({
          ...connection,
          sshConfig: {
            enabled: true,
            host: 'jump',
            port: 22,
            username: 'me',
            authMethod: 'password',
            password: 'typed'
          }
        })
      );

      expect(error.message).toContain('cannot be saved');
    });

    it('refuses one on ADD, where there is no existing value to compare against', async () => {
      const { db } = seed(1);
      const repo = new ConnectionsRepository(db, testSecretsProvider('degraded'));

      const error = await rejection(
        repo.add({
          name: 'new-one',
          uri: 'mongodb://localhost:27017',
          authMethod: 'x509',
          x509CertificatePassphrase: 'typed'
        })
      );

      expect(error.message).toContain('cannot be saved');
    });

    it('does NOT refuse an unrelated edit that round-trips the same value', async () => {
      // A rename cannot be made to fail because the keychain is missing. The value the form sends
      // back is the one already stored, so it is not a new secret.
      const { db } = seed(1);
      const legacy = encryptField('cert-pass', TEST_DEVICE_ID);
      db.$client
        .query('UPDATE connections SET auth_config = ? WHERE id = ?')
        .run(JSON.stringify({ method: 'x509', x509CertificatePassphrase: legacy }), CONN_ID);

      const repo = new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo.getAll())[0]!;
      expect(connection.x509CertificatePassphrase).toBe('cert-pass');

      await repo.update({ ...connection, name: 'renamed' });

      expect((await repo.getAll())[0]?.name).toBe('renamed');
    });

    it('does NOT refuse an edit that leaves the field empty', async () => {
      const { db } = seed(1);
      const repo = new ConnectionsRepository(db, testSecretsProvider('degraded'));
      const connection = (await repo.getAll())[0]!;

      await repo.update({ ...connection, authMethod: 'x509', x509CertificatePassphrase: '' });

      expect((await repo.getAll())[0]).toBeDefined();
    });

    it('accepts all of them once a key is available', async () => {
      const { db } = seed(1);
      const repo = new ConnectionsRepository(db, testSecretsProvider('keychain'));
      const connection = (await repo.getAll())[0]!;

      await repo.update({
        ...connection,
        authMethod: 'x509',
        x509CertificatePassphrase: 'typed'
      });

      expect((await repo.getAll())[0]?.x509CertificatePassphrase).toBe('typed');
    });
  });

  it('reads the secret again once the key comes back, because nothing overwrote it', async () => {
    const { db } = seed(1);

    const degraded = new ConnectionsRepository(db, testSecretsProvider('degraded'));
    const connection = (await degraded.getAll())[0]!;
    await degraded.update({ ...connection, name: 'renamed' });

    const healthy = new ConnectionsRepository(db, testSecretsProvider('keychain'));
    const after = (await healthy.getAll())[0]!;

    expect(after.name).toBe('renamed');
    expect(after.password).toBe('hunter2');
  });
});
