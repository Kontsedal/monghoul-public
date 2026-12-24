import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { encryptField } from '@sidecar/platform/secrets/fieldEncryption';
import * as schema from '@sidecar/platform/storage/schema';
import { applyStoredPassword } from '@sidecar/providers/profile/sessionPasswords';
import { addConnection, deleteConnection, editConnection } from '@tests/helpers/app/profileRoutes';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';

/** The cached listing through the v2 route. */
async function listed(app: TestApp, connectionId: string, dbName?: string) {
  const page = await app.caller.providerCatalog.listChildren({
    connectionId,
    parent: dbName
      ? { providerId: 'mongodb', version: 1, kind: 'database', database: dbName }
      : null,
    refresh: false,
    pageSize: 500
  });
  return page.items;
}

/**
 * Secrets at rest, through the router rather than through `fieldEncryption` in isolation.
 *
 * `connectionsRepository` encrypts four auth fields plus the SSH password on the way into SQLite
 * and decrypts them on the way out, keyed by `ui_state.device_id`. The unit tests prove the
 * primitive; what only shows up here is the WIRING — that the ciphertext really lands in the
 * `auth_config` JSON column, that a round trip through the router returns the plaintext, and what
 * `connectionTree.get` does when a row cannot be decrypted.
 *
 * `connectionTree.get` is the sidebar's whole read, so its failure mode is the app's failure mode.
 */
describe('connection secrets at rest', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('connection-secrets');
  });

  afterEach(() => app.cleanup());

  /** The `auth_config` JSON column exactly as it sits on disk, no decryption in the path. */
  function rawAuthConfig(id: string): Record<string, unknown> | null {
    const row = app.db
      .select({ authConfig: schema.connections.authConfig })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get();
    return (row?.authConfig as Record<string, unknown> | null) ?? null;
  }

  function rawSshConfig(id: string): Record<string, unknown> | null {
    const row = app.db
      .select({ sshConfig: schema.connections.sshConfig })
      .from(schema.connections)
      .where(eq(schema.connections.id, id))
      .get();
    return (row?.sshConfig as Record<string, unknown> | null) ?? null;
  }

  /**
   * The URI was the OTHER half of the problem, and the bigger one.
   *
   * `connections.uri` is a plain text column, and `buildUriFromForm` embedded the password in it.
   * For a form-mode connection that made the encrypted `authConfig.password` a duplicate of a
   * credential sitting in the clear one column over; for a URI-mode connection, where the auth
   * method is forced to `none`, the plain URI WAS the only credential. Since 1.12.0 the password
   * is taken out on the way in and put back when a client is opened.
   */
  describe('the stored URI never carries a password', () => {
    function rawUri(id: string): string {
      const row = app.db
        .select({ uri: schema.connections.uri })
        .from(schema.connections)
        .where(eq(schema.connections.id, id))
        .get();
      return row?.uri ?? '';
    }

    it('strips the credential a form-mode save embeds', async () => {
      const created = await addConnection(app, {
        name: 'form-conn',
        connectionMode: 'form',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      expect(rawUri(created.id)).toBe('mongodb://app@localhost:27017');
      expect(rawUri(created.id)).not.toContain('hunter2');
    });

    it('strips the credential out of a pasted URI, where it was the ONLY copy', async () => {
      const created = await addConnection(app, {
        name: 'uri-conn',
        connectionMode: 'uri',
        uri: 'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/'
      });

      expect(rawUri(created.id)).toBe('mongodb+srv://app@cluster0.ab12c.mongodb.net/');
      // It moved into the encrypted field rather than being thrown away.
      const stored = rawAuthConfig(created.id);
      expect(String(stored?.['password']).startsWith('$ENC$')).toBe(true);
    });

    it('gives the password back to the reader, so the edit form still shows it', async () => {
      const created = await addConnection(app, {
        name: 'uri-conn',
        connectionMode: 'uri',
        uri: 'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/'
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.password).toBe('hunter2');
    });

    /**
     * The OTHER place a URI carries one, through the router.
     *
     * Everything above is about `user:password@host`. An option is the second location, and it
     * reached the plain column untouched until it was handled: the app's own strip read the
     * userinfo section only.
     */
    it('strips a proxy password out of the options and keeps it encrypted', async () => {
      const created = await addConnection(app, {
        name: 'proxied',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?proxyHost=socks.example&proxyUsername=u&proxyPassword=hunter2'
      });

      expect(rawUri(created.id)).toBe(
        'mongodb://host:27017/?proxyHost=socks.example&proxyUsername=u'
      );
      expect(rawUri(created.id)).not.toContain('hunter2');
      expect(String(rawAuthConfig(created.id)?.['proxyPassword']).startsWith('$ENC$')).toBe(true);

      // And the driver still gets it. The stored URI on its own is not even parseable: the driver
      // refuses `proxyUsername` with no `proxyPassword`, so the reinjection is what makes the
      // connection work rather than an optimisation.
      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(applyStoredPassword(read)).toBe(
        'mongodb://host:27017/?proxyHost=socks.example&proxyUsername=u&proxyPassword=hunter2'
      );
    });

    it('keeps a proxy password across an edit that says nothing about it', async () => {
      const created = await addConnection(app, {
        name: 'proxied',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?proxyHost=socks.example&proxyPassword=hunter2'
      });

      // Exactly what the renderer sends: the sanitised URI it read back, and no option secret.
      await editConnection(app.caller, {
        id: created.id,
        name: 'proxied prod',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb://host:27017/?proxyHost=socks.example'
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.proxyPassword).toBe('hunter2');
    });

    it('drops it once the proxy itself has left the URI', async () => {
      const created = await addConnection(app, {
        name: 'proxied',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?proxyHost=socks.example&proxyPassword=hunter2'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'proxied',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb://host:27017/'
      });

      // The only delete gesture there is for it, and the app can never use the value again:
      // `injectUriOptionSecrets` refuses to write it without its owner.
      expect(rawAuthConfig(created.id)?.['proxyPassword']).toBeUndefined();
    });

    /**
     * The THIRD place, and the one that is an entry inside an option.
     *
     * `authMechanismProperties=AWS_SESSION_TOKEN:...` is a comma-and-colon record, so the strip
     * has to rebuild it rather than drop an option. The entries beside the token stay.
     */
    it('strips an AWS session token out of the record and keeps the entries beside it', async () => {
      const created = await addConnection(app, {
        name: 'aws',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:tok'
      });

      expect(rawUri(created.id)).toBe(
        'mongodb://host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb'
      );
      expect(rawUri(created.id)).not.toContain('tok');
      expect(String(rawAuthConfig(created.id)?.['uriAwsSessionToken']).startsWith('$ENC$')).toBe(
        true
      );

      // And it does NOT go back into the URI. The driver refuses `AWS_SESSION_TOKEN` under the
      // one mechanism that reads it, so the string the driver is handed stays clean and the token
      // reaches it through `AWS_CREDENTIAL_PROVIDER` instead. The userinfo is stripped by the same
      // rule, which is why this URI names no user.
      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(applyStoredPassword(read)).toBe(
        'mongodb://host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb'
      );
      expect(read.uriAwsSessionToken).toBe('tok');
    });

    it('drops the whole option when the token was the only entry in it', async () => {
      const created = await addConnection(app, {
        name: 'aws',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok'
      });

      // `authMechanismProperties=` with no value is a parse error, so an emptied record cannot
      // stay in the string.
      expect(rawUri(created.id)).toBe('mongodb://host:27017/?authMechanism=MONGODB-AWS');

      // The stored URI is also what the driver gets, unchanged: nothing puts the token back.
      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(applyStoredPassword(read)).toBe('mongodb://host:27017/?authMechanism=MONGODB-AWS');
      expect(read.uriAwsSessionToken).toBe('tok');
    });

    it('keeps the token across an edit that says nothing about it', async () => {
      const created = await addConnection(app, {
        name: 'aws',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok'
      });

      // Exactly what the renderer sends: the sanitised URI it read back, and no option secret. It
      // withholds this one on a Test as well, unlike the two above.
      await editConnection(app.caller, {
        id: created.id,
        name: 'aws prod',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb://host:27017/?authMechanism=MONGODB-AWS'
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.uriAwsSessionToken).toBe('tok');
    });

    it('drops the token once authMechanism has left the URI', async () => {
      const created = await addConnection(app, {
        name: 'aws',
        connectionMode: 'uri',
        uri: 'mongodb://host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:tok'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'aws',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb://host:27017/'
      });

      // The only delete gesture there is for it. `authMechanism` owns it because the option it
      // lived in is gone the moment it is stored.
      expect(rawAuthConfig(created.id)?.['uriAwsSessionToken']).toBeUndefined();
    });

    it('honours savePassword: false by dropping the credential entirely', async () => {
      const created = await addConnection(app, {
        name: 'no-save',
        connectionMode: 'form',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2',
        savePassword: false
      });

      expect(rawUri(created.id)).toBe('mongodb://app@localhost:27017');
      expect(rawAuthConfig(created.id)?.['password']).toBeUndefined();
    });
  });

  /**
   * A rename must not delete a password.
   *
   * URI mode forces `authMethod: none`, so the renderer sends `password: undefined` and
   * `packAuthConfig` leaves the key out. `update` replaces the whole auth blob, so without patch
   * semantics the second save below would wipe a credential the user never touched.
   *
   * **Every URI-mode payload here sends `authMethod: 'none'`, because the renderer does.** A
   * payload that omitted it would never run the rule that reads it (1b, "a field the auth method
   * no longer uses"), and that rule is the one that could delete the password on every URI-mode
   * save.
   */
  describe('an edit that says nothing about the password keeps it', () => {
    it('survives a rename of a URI-mode connection', async () => {
      const created = await addConnection(app, {
        name: 'uri-conn',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'renamed',
        connectionMode: 'uri',
        // Exactly what the edit form sends: `authMethod: 'none'`, the sanitised URI it was given,
        // and no password field.
        authMethod: 'none',
        uri: 'mongodb+srv://app@cluster0.ab12c.mongodb.net/'
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.name).toBe('renamed');
      expect(read.password).toBe('hunter2');
    });

    /**
     * The same connection edited over and over, which is what a user does.
     *
     * One rename was not enough to catch the defect on its own — the first save could have
     * survived on the URI copy — so this walks the shape a real session has: rename, recolour,
     * change the database, and check the credential is still there and still injected.
     */
    it('survives repeated URI-mode edits, and still reaches the driver', async () => {
      const created = await addConnection(app, {
        name: 'atlas',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/'
      });

      const edits = [
        { name: 'atlas prod', uri: 'mongodb+srv://app@cluster0.ab12c.mongodb.net/' },
        { name: 'atlas prod', uri: 'mongodb+srv://app@cluster0.ab12c.mongodb.net/shop' },
        { name: 'atlas', uri: 'mongodb+srv://app@cluster0.ab12c.mongodb.net/shop' }
      ];
      for (const edit of edits) {
        await editConnection(app.caller, {
          id: created.id,
          connectionMode: 'uri',
          authMethod: 'none',
          ...edit
        });
      }

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.password).toBe('hunter2');
      // The stored URI still carries no credential, and the injected one does.
      expect(read.uri).not.toContain('hunter2');
      expect(applyStoredPassword(read)).toBe(
        'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/shop'
      );
    });

    /**
     * The other half of the same rule, and the direction it is easy to get wrong.
     *
     * "Absent means unchanged" is correct for URI mode, where the renderer never round-trips the
     * password. In FORM mode the renderer always sends the field when the chosen method has one,
     * so an absent password there means the method has no password field at all. Switching from
     * SCRAM to X.509 is exactly that, and the first version of the carry-forward kept a credential
     * the user had navigated away from.
     */
    it('clears the password when a form-mode edit switches to an auth method without one', async () => {
      const created = await addConnection(app, {
        name: 'switcher',
        connectionMode: 'form',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'switcher',
        connectionMode: 'form',
        uri: 'mongodb://localhost:27017',
        authMethod: 'x509',
        x509CertificatePath: '/tmp/client.pem'
      });

      expect(rawAuthConfig(created.id)?.['password']).toBeUndefined();
    });

    /**
     * Repointing a URI-mode connection must NOT carry its password to the new server.
     *
     * "Absent means unchanged" is right while the URI describes the same endpoint. Once the user
     * pastes another cluster's string, the old credential would be injected toward a host it was
     * never issued for, at connect and at Test alike.
     */
    it('drops the password when the URI is repointed at another server', async () => {
      const created = await addConnection(app, {
        name: 'uri-conn',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'uri-conn',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb+srv://app@cluster9.zz99z.mongodb.net/'
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.password ?? '').toBe('');
    });

    it('keeps it when only the database or an option changed', async () => {
      const created = await addConnection(app, {
        name: 'uri-conn',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb+srv://app:hunter2@cluster0.ab12c.mongodb.net/shop'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'uri-conn',
        connectionMode: 'uri',
        authMethod: 'none',
        uri: 'mongodb+srv://app@cluster0.ab12c.mongodb.net/reports?retryWrites=true'
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.password).toBe('hunter2');
    });

    it('still lets a form-mode edit CLEAR the password, which is a different intent', async () => {
      // Absent means unchanged; empty means clear. Conflating them would make the password
      // impossible to remove.
      const created = await addConnection(app, {
        name: 'form-conn',
        connectionMode: 'form',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'form-conn',
        connectionMode: 'form',
        uri: 'mongodb://app@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: ''
      });

      const read = (await app.profiles()).find((c) => c.id === created.id)!;
      expect(read.password ?? '').toBe('');
    });
  });

  describe('encryption on the way in', () => {
    it('does not store an auth password as plaintext', async () => {
      const created = await addConnection(app, {
        name: 'secret-conn',
        uri: 'mongodb://localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      const stored = rawAuthConfig(created.id);
      expect(stored?.['password']).toBeDefined();
      expect(stored?.['password']).not.toBe('hunter2');
      expect(String(stored?.['password']).startsWith('$ENC$')).toBe(true);
    });

    /** The username is deliberately NOT encrypted — only the four secret fields are. */
    it('leaves the username readable alongside the encrypted password', async () => {
      const created = await addConnection(app, {
        name: 'secret-conn',
        uri: 'mongodb://localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      expect(rawAuthConfig(created.id)?.['username']).toBe('app');
    });

    it('does not store an SSH password as plaintext', async () => {
      const created = await addConnection(app, {
        name: 'ssh-conn',
        uri: 'mongodb://localhost:27017',
        sshConfig: {
          enabled: true,
          host: 'bastion.example.com',
          port: 22,
          username: 'admin',
          authMethod: 'password' as const,
          password: 'ssh-secret'
        }
      });

      const stored = rawSshConfig(created.id);
      expect(stored?.['password']).not.toBe('ssh-secret');
      expect(String(stored?.['password']).startsWith('$ENC$')).toBe(true);
      // The rest of the SSH config stays readable.
      expect(stored?.['host']).toBe('bastion.example.com');
    });

    it('encrypts the x509 passphrase', async () => {
      const created = await addConnection(app, {
        name: 'x509-conn',
        uri: 'mongodb://localhost:27017',
        authMethod: 'x509',
        x509CertificatePassphrase: 'cert-pass'
      });

      const stored = rawAuthConfig(created.id);
      expect(String(stored?.['x509CertificatePassphrase']).startsWith('$ENC$')).toBe(true);
    });

    it('does not double-encrypt on a subsequent edit', async () => {
      const created = await addConnection(app, {
        name: 'secret-conn',
        uri: 'mongodb://localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      await editConnection(app.caller, {
        id: created.id,
        name: 'renamed',
        uri: 'mongodb://localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      const all = await app.profiles();
      expect(all[0]!.password).toBe('hunter2');
      // One envelope, not an envelope wrapped in an envelope.
      const stored = String(rawAuthConfig(created.id)?.['password']);
      expect(stored.slice('$ENC$'.length).split('$')).toHaveLength(3);
    });
  });

  /**
   * `savePassword: false` — the password does not reach the disk at all, encrypted or not.
   *
   * The renderer already blanks it out of both the URI and the payload before saving, so this is
   * the SECOND door: a caller that sends a password with the flag off (the MCP surface, a future
   * import, a hand-written call) must not get it written either. That makes the guarantee a
   * property of the store rather than of one form's submit handler, which is what a user who
   * unticked the box is actually being promised.
   */
  describe('when savePassword is off', () => {
    it('writes no password into auth_config even when one is sent', async () => {
      const created = await addConnection(app, {
        name: 'no-save',
        uri: 'mongodb://app@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2',
        savePassword: false
      });

      const stored = rawAuthConfig(created.id);
      expect(stored?.['password']).toBeUndefined();
      // The username and the flag itself DO persist — the connection must still know who it is,
      // and the edit form has to render the checkbox in the state the user left it.
      expect(stored?.['username']).toBe('app');
      expect(stored?.['savePassword']).toBe(false);
    });

    it('round-trips the flag through the router so the form can render it', async () => {
      const created = await addConnection(app, {
        name: 'no-save',
        uri: 'mongodb://app@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        savePassword: false
      });

      const [read] = await app.profiles();
      expect(read!.id).toBe(created.id);
      expect(read!.savePassword).toBe(false);
      expect(read!.password).toBeUndefined();
    });

    it('drops a stored password when the flag is turned off by an edit', async () => {
      // Unticking the box on a connection that already stored one has to REMOVE it, not just stop
      // writing new ones — otherwise the setting silently does nothing for every existing
      // connection, which is the majority of the ones a user would want it for.
      const created = await addConnection(app, {
        name: 'was-saving',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });
      expect(rawAuthConfig(created.id)?.['password']).toBeDefined();

      await editConnection(app.caller, {
        id: created.id,
        name: 'was-saving',
        uri: 'mongodb://app@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2',
        savePassword: false
      });

      expect(rawAuthConfig(created.id)?.['password']).toBeUndefined();
    });

    it('still stores the password when the flag is absent or true', async () => {
      // The default has to stay "save it": the flag is opt-in, and a caller that has never heard
      // of it (every pre-existing connection) must behave exactly as before.
      const withFlag = await addConnection(app, {
        name: 'saving-explicitly',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2',
        savePassword: true
      });
      const withoutFlag = await addConnection(app, {
        name: 'saving-by-default',
        uri: 'mongodb://app:hunter2@localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      expect(rawAuthConfig(withFlag.id)?.['password']).toBeDefined();
      expect(rawAuthConfig(withoutFlag.id)?.['password']).toBeDefined();
    });
  });

  describe('decryption on the way out', () => {
    it('returns the plaintext password through the router', async () => {
      await addConnection(app, {
        name: 'secret-conn',
        uri: 'mongodb://localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'hunter2'
      });

      const all = await app.profiles();
      expect(all[0]!.password).toBe('hunter2');
    });

    it('returns the plaintext SSH password through the router', async () => {
      await addConnection(app, {
        name: 'ssh-conn',
        uri: 'mongodb://localhost:27017',
        sshConfig: {
          enabled: true,
          host: 'bastion.example.com',
          port: 22,
          username: 'admin',
          authMethod: 'password' as const,
          password: 'ssh-secret'
        }
      });

      const all = await app.profiles();
      expect((all[0]!.sshConfig as { password?: string }).password).toBe('ssh-secret');
    });

    /**
     * Rows written before encryption shipped hold bare plaintext. `decryptField` returns anything
     * without the `$ENC$` prefix unchanged, so those rows keep working — pinned here through the
     * router because it is a migration guarantee, not an implementation detail.
     */
    it('reads a legacy plaintext password written before encryption existed', async () => {
      const id = seedConnection(app, {
        name: 'legacy',
        uri: 'mongodb://localhost:27017',
        authConfig: { method: 'username-password', username: 'app', password: 'legacy-plain' }
      });

      const all = await app.profiles();
      expect(all.find((c) => c.id === id)!.password).toBe('legacy-plain');
    });
  });

  /**
   * A secret this device's key cannot read: a database carried in from another install, or any
   * state where `ui_state.device_id` no longer matches what encrypted the row.
   *
   * An unreadable secret is a MISSING secret: the field reads empty, the row behaves like any
   * other, and the sidecar logs which field it could not read. A decrypt that threw would take the
   * whole sidebar with it (`getAll` maps every row inside a `Promise.all`), and the bad row could
   * be neither removed nor renamed from inside the app, because `deleteConnection` and
   * `editConnection` both read the connection first.
   */
  describe('when a stored secret cannot be decrypted', () => {
    /** A row whose password was encrypted under a device id that is not this database's. */
    function seedForeignEncrypted(name: string) {
      return seedConnection(app, {
        name,
        uri: 'mongodb://localhost:27017',
        authConfig: {
          method: 'username-password',
          username: 'app',
          password: encryptField('hunter2', 'a-different-devices-id')
        }
      });
    }

    it('still returns every connection, with the unreadable password blank', async () => {
      seedConnection(app, { name: 'healthy-one', uri: 'mongodb://localhost:27017' });
      seedConnection(app, { name: 'healthy-two', uri: 'mongodb://localhost:27017' });
      seedForeignEncrypted('undecryptable');

      const all = await app.profiles();

      expect(all.map((c) => c.name).sort()).toEqual([
        'healthy-one',
        'healthy-two',
        'undecryptable'
      ]);
      const bad = all.find((c) => c.name === 'undecryptable')!;
      expect(bad.password).toBe('');
      // Everything that is NOT the secret still reads, so the row is recognisable.
      expect(bad.username).toBe('app');
    });

    it('reads a single connection too, rather than throwing in the mapper', async () => {
      const id = seedForeignEncrypted('undecryptable');

      // `requireConnection` reads through the same mapper, so it must not die on the decrypt before
      // it looks at anything. It answers the (unsynced, so empty) database list.
      expect(await listed(app, id)).toEqual([]);
    });

    it('still lists connection names, since that read never decrypts', async () => {
      seedConnection(app, { name: 'healthy-one', uri: 'mongodb://localhost:27017' });
      seedForeignEncrypted('undecryptable');

      const listed = await app.caller.providerProfiles.list();

      expect(listed.map((c) => c.name).sort()).toEqual(['healthy-one', 'undecryptable']);
    });

    /** The remedy: the bad row can be deleted from inside the app. */
    it('can delete the offending connection', async () => {
      seedConnection(app, { name: 'healthy', uri: 'mongodb://localhost:27017' });
      const badId = seedForeignEncrypted('undecryptable');

      await deleteConnection(app.caller, { id: badId });

      const all = await app.profiles();
      expect(all.map((c) => c.name)).toEqual(['healthy']);
    });

    it('can edit it, which is how a password gets replaced', async () => {
      const badId = seedForeignEncrypted('undecryptable');

      await editConnection(app.caller, {
        id: badId,
        name: 'renamed',
        uri: 'mongodb://localhost:27017',
        authMethod: 'username-password',
        username: 'app',
        password: 'a-new-one'
      });

      const all = await app.profiles();
      const fixed = all.find((c) => c.id === badId)!;
      expect(fixed.name).toBe('renamed');
      // Re-encrypted under THIS device's key, so it reads back.
      expect(fixed.password).toBe('a-new-one');
    });

    it('survives an unreadable SSH password the same way', async () => {
      const id = seedConnection(app, {
        name: 'ssh-undecryptable',
        uri: 'mongodb://localhost:27017',
        sshConfig: {
          enabled: true,
          host: 'jump',
          port: 22,
          username: 'me',
          authMethod: 'password',
          password: encryptField('hunter2', 'a-different-devices-id')
        }
      });

      const all = await app.profiles();

      const bad = all.find((c) => c.id === id)!;
      expect(bad.sshConfig?.password).toBe('');
      expect(bad.sshConfig?.username).toBe('me');
    });
  });
});
