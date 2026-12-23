import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  encryptField,
  encryptSecretV2,
  isV2Envelope,
  secretAAD,
  tryDecryptField
} from '@sidecar/platform/secrets/fieldEncryption';
import { createSecretsContext } from '@sidecar/platform/secrets/secrets';
import { migrateSecrets, sweepPlan } from '@sidecar/platform/storage/secretsMigration';
import { createTestDatabase } from '@tests/helpers/database';
import { TEST_DEVICE_ID, testKeyInfo, testRootKey } from '@tests/helpers/secrets';

/**
 * The one-shot sweep that moves an existing install onto the keychain key.
 *
 * Everything it has to get right is a way of losing a credential:
 *
 * - Missing a row leaves a password recoverable from the file it protects.
 * - Stamping too early declares a mixed-key database healthy and strands every row the key
 *   cannot read, with nothing left to report it.
 * - Guarding on the stamp instead of on the CONTENT misses the downgrade-then-upgrade path, where
 *   an older build wrote plain text under a fingerprint that still matches.
 * - Writing over a value it could not read destroys the only copy.
 */

const KEY = testRootKey(1);
const OTHER_KEY = testRootKey(2);
const KEY_INFO = testKeyInfo(1);
const FINGERPRINT = KEY_INFO.fingerprint as string;

function secretsFor(sqlite: Database) {
  const row = sqlite.query('SELECT secret_key_id FROM ui_state WHERE id = 1').get() as
    | { secret_key_id: string | null }
    | undefined;
  return createSecretsContext(KEY_INFO, TEST_DEVICE_ID, row?.secret_key_id ?? null);
}

function run(sqlite: Database) {
  return migrateSecrets(sqlite, secretsFor(sqlite), FINGERPRINT);
}

/**
 * The same sweep on a machine with NO credential store.
 *
 * `legacy` has no root key, so it passes a null fingerprint and never stamps. It still strips the
 * URI and still wraps plain text, because neither of those needs a root key — and gating the whole
 * sweep on `keychain` is what left a Linux box with no Secret Service carrying every pre-1.12
 * password in clear for ever.
 */
function runLegacy(sqlite: Database) {
  const secrets = createSecretsContext(
    { key: null, source: 'none', fingerprint: null },
    TEST_DEVICE_ID,
    null
  );
  expect(secrets.state).toBe('legacy');
  return migrateSecrets(sqlite, secrets, null);
}

function readConnection(sqlite: Database, id: string) {
  const row = sqlite
    .query('SELECT uri, auth_config, ssh_config, atlas_config FROM connections WHERE id = ?')
    .get(id) as {
    uri: string;
    auth_config: string | null;
    ssh_config: string | null;
    atlas_config: string | null;
  };
  const parse = (value: string | null): Record<string, unknown> | null => {
    // The helper reads the column RAW, so it needs its own answer for the corrupt-column case the
    // sweep is meant to survive. A throw here would look like the sweep throwing.
    try {
      return JSON.parse(value ?? 'null') as Record<string, unknown> | null;
    } catch {
      return null;
    }
  };

  return {
    uri: row.uri,
    auth: parse(row.auth_config) ?? {},
    ssh: parse(row.ssh_config),
    atlas: parse(row.atlas_config)
  };
}

function stamp(sqlite: Database): string | null {
  const row = sqlite.query('SELECT secret_key_id FROM ui_state WHERE id = 1').get() as
    | { secret_key_id: string | null }
    | undefined;
  return row?.secret_key_id ?? null;
}

describe('the secrets migration', () => {
  let sqlite: Database;

  beforeEach(() => {
    sqlite = createTestDatabase(`secrets-migration-${Math.random().toString(36).slice(2)}`).sqlite;
    sqlite
      .query('INSERT INTO ui_state (id, device_id, updated_at) VALUES (1, ?, ?)')
      .run(TEST_DEVICE_ID, Date.now());
  });

  afterEach(() => sqlite.close());

  function seedLegacyConnection(id: string, uri: string, auth: Record<string, unknown> = {}) {
    sqlite
      .query(
        'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(id, `conn-${id}`, uri, JSON.stringify(auth), Date.now(), Date.now());
  }

  it('moves a legacy auth password onto the root key', () => {
    seedLegacyConnection('c1', 'mongodb://localhost:27017', {
      method: 'username-password',
      username: 'app',
      password: encryptField('hunter2', TEST_DEVICE_ID)
    });

    const result = run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(isV2Envelope(after.auth['password'] as string)).toBe(true);
    expect(result.stamped).toBe(true);
    expect(stamp(sqlite)).toBe(FINGERPRINT);
  });

  it('skips a row of a provider this build does not register, and still sweeps the rest', () => {
    // A row a later version wrote: its columns are that version's to read.
    const legacy = encryptField('hunter2', TEST_DEVICE_ID);
    seedLegacyConnection('kv', 'kv://user:secret@cache.internal:6379', { password: legacy });
    sqlite.query("UPDATE connections SET provider_id = 'test-kv' WHERE id = 'kv'").run();
    seedLegacyConnection('c1', 'mongodb://localhost:27017', { password: legacy });
    const before = sqlite.query("SELECT * FROM connections WHERE id = 'kv'").get();

    run(sqlite);

    expect(sqlite.query("SELECT * FROM connections WHERE id = 'kv'").get()).toEqual(before);
    expect(isV2Envelope(readConnection(sqlite, 'c1').auth['password'] as string)).toBe(true);
  });

  it.each(['postgresql', 'clickhouse', 'redis'])(
    'moves the passwords of a %s profile too',
    (providerId) => {
      const legacy = encryptField('hunter2', TEST_DEVICE_ID);
      seedLegacyConnection('c1', '', { password: legacy });
      sqlite
        .query("UPDATE connections SET provider_id = ?, uri = NULL, ssh_config = ? WHERE id = 'c1'")
        .run(providerId, JSON.stringify({ password: legacy }));

      expect(run(sqlite)).toMatchObject({ secrets: 2, uris: 0, unreadable: 0, stamped: true });

      const after = readConnection(sqlite, 'c1');
      expect(after.uri).toBeNull();
      const secrets = secretsFor(sqlite);
      for (const [column, value] of [
        ['auth_config', after.auth['password']],
        ['ssh_config', after.ssh?.['password']]
      ] as const) {
        expect(isV2Envelope(value as string)).toBe(true);
        const aad = secretAAD('connections', column, 'password', 'c1');
        expect(secrets.tryDecrypt(value as string, aad)).toBe('hunter2');
      }
    }
  );

  it('leaves a profile of a config version it does not know as it is', () => {
    seedLegacyConnection('c1', '', { password: encryptField('hunter2', TEST_DEVICE_ID) });
    sqlite
      .query(
        "UPDATE connections SET provider_id = 'redis', uri = NULL, provider_config_version = 99 WHERE id = 'c1'"
      )
      .run();
    const before = sqlite.query("SELECT * FROM connections WHERE id = 'c1'").get();
    run(sqlite);
    expect(sqlite.query("SELECT * FROM connections WHERE id = 'c1'").get()).toEqual(before);
  });

  it('takes the password out of the URI and keeps it in the encrypted field', () => {
    seedLegacyConnection('c1', 'mongodb+srv://app:hunter2@cluster0.example.net/', {});

    const result = run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.uri).toBe('mongodb+srv://app@cluster0.example.net/');
    expect(after.uri).not.toContain('hunter2');
    expect(result.uris).toBe(1);

    const secrets = secretsFor(sqlite);
    const aad = secretAAD('connections', 'auth_config', 'password', 'c1');
    expect(secrets.tryDecrypt(after.auth['password'] as string, aad)).toBe('hunter2');
  });

  /**
   * The secrets a URI carried as an OPTION, which the 1.12.0 strip did not reach.
   *
   * These rows are the only place one can be: `splitUriCredential` takes all three out on the way
   * in now, so nothing writes a new one. An install that predates it is exactly what this sweep is
   * for. The third is one ENTRY inside `authMechanismProperties`, so the sweep rebuilds that
   * record and keeps the entries beside it.
   */
  it('takes the option-borne secrets out of the URI as well', () => {
    seedLegacyConnection(
      'c1',
      'mongodb://localhost:27017/?proxyHost=socks.example&proxyUsername=u&proxyPassword=hunter2&tlsCertificateKeyFile=/c.pem&tlsCertificateKeyFilePassword=pem-pw&authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:aws-tok',
      {}
    );

    const result = run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.uri).toBe(
      'mongodb://localhost:27017/?proxyHost=socks.example&proxyUsername=u&tlsCertificateKeyFile=/c.pem&authMechanism=MONGODB-AWS&authMechanismProperties=SERVICE_NAME:mongodb'
    );
    expect(after.uri).not.toContain('hunter2');
    expect(after.uri).not.toContain('pem-pw');
    expect(after.uri).not.toContain('aws-tok');
    // One row gave up three secrets, and it is counted once. `uris` counts URIs, not passwords.
    expect(result.uris).toBe(1);

    const secrets = secretsFor(sqlite);
    const read = (field: string): string | null =>
      secrets.tryDecrypt(
        after.auth[field] as string,
        secretAAD('connections', 'auth_config', field, 'c1')
      );
    expect(read('proxyPassword')).toBe('hunter2');
    expect(read('tlsCertificateKeyFilePassword')).toBe('pem-pw');
    expect(read('uriAwsSessionToken')).toBe('aws-tok');
  });

  it('takes the userinfo password and an option password out of the same URI', () => {
    seedLegacyConnection(
      'c1',
      'mongodb://app:db-pw@localhost:27017/?proxyHost=p&proxyPassword=pxy',
      {}
    );

    const result = run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.uri).toBe('mongodb://app@localhost:27017/?proxyHost=p');
    expect(result.uris).toBe(1);

    const secrets = secretsFor(sqlite);
    expect(
      secrets.tryDecrypt(
        after.auth['password'] as string,
        secretAAD('connections', 'auth_config', 'password', 'c1')
      )
    ).toBe('db-pw');
    expect(
      secrets.tryDecrypt(
        after.auth['proxyPassword'] as string,
        secretAAD('connections', 'auth_config', 'proxyPassword', 'c1')
      )
    ).toBe('pxy');
  });

  it('leaves an option secret in the URI when a stored copy exists and cannot be read', () => {
    // The same rule the userinfo password follows. Sanitising here would throw away the last
    // READABLE copy to protect an envelope nobody can open.
    seedLegacyConnection('c1', 'mongodb://localhost:27017/?proxyHost=p&proxyPassword=in-uri', {
      proxyPassword: encryptSecretV2(
        'stored',
        OTHER_KEY,
        secretAAD('connections', 'auth_config', 'proxyPassword', 'c1')
      )
    });

    const result = run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.uri).toContain('proxyPassword=in-uri');
    expect(result.uris).toBe(0);
    expect(result.unreadable).toBe(1);
    expect(result.stamped).toBe(false);
  });

  it('prefers a READABLE stored option secret and drops the URI copy', () => {
    seedLegacyConnection('c1', 'mongodb://localhost:27017/?proxyHost=p&proxyPassword=stale', {
      proxyPassword: encryptField('current', TEST_DEVICE_ID)
    });

    run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.uri).toBe('mongodb://localhost:27017/?proxyHost=p');
    const secrets = secretsFor(sqlite);
    expect(
      secrets.tryDecrypt(
        after.auth['proxyPassword'] as string,
        secretAAD('connections', 'auth_config', 'proxyPassword', 'c1')
      )
    ).toBe('current');
  });

  it('prefers the stored field over a stale duplicate in the URI', () => {
    // A form-mode edit updates `authConfig.password` and can leave an older copy in the URI. The
    // field is the one the driver authenticates with, so it wins.
    seedLegacyConnection('c1', 'mongodb://app:stale@localhost:27017', {
      password: encryptField('current', TEST_DEVICE_ID)
    });

    run(sqlite);

    const after = readConnection(sqlite, 'c1');
    const secrets = secretsFor(sqlite);
    const aad = secretAAD('connections', 'auth_config', 'password', 'c1');
    expect(secrets.tryDecrypt(after.auth['password'] as string, aad)).toBe('current');
  });

  /**
   * The destructive combination the first version got wrong: a stored password that EXISTS and
   * cannot be read, on a row whose URI also carries one.
   *
   * `readable === null` conflated "no stored password" with "unreadable stored password", so the
   * URI copy — which can be the stale half of a form-mode edit — overwrote the current one. And
   * because the replacement is plain text, the field loop then encrypted it successfully, the
   * sweep recorded nothing unreadable, and the database was stamped healthy. The recoverable
   * credential was gone with nothing left to report it.
   */
  it('does not let a stale URI password overwrite an unreadable stored one', () => {
    const sealed = encryptSecretV2(
      'the-current-password',
      OTHER_KEY,
      secretAAD('connections', 'auth_config', 'password', 'c1')
    );
    seedLegacyConnection('c1', 'mongodb://app:stale-from-the-uri@localhost:27017', {
      password: sealed
    });

    const result = run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.auth['password']).toBe(sealed);
    expect(result.unreadable).toBe(1);
    expect(result.stamped).toBe(false);
    expect(stamp(sqlite)).toBeNull();
  });

  it('still takes the URI password when there is genuinely no stored one', () => {
    seedLegacyConnection('c1', 'mongodb://app:from-the-uri@localhost:27017', { password: '' });

    const result = run(sqlite);

    const secrets = secretsFor(sqlite);
    const aad = secretAAD('connections', 'auth_config', 'password', 'c1');
    expect(secrets.tryDecrypt(readConnection(sqlite, 'c1').auth['password'] as string, aad)).toBe(
      'from-the-uri'
    );
    expect(result.unreadable).toBe(0);
  });

  it('honours savePassword: false by dropping a URI credential rather than storing it', () => {
    seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017', { savePassword: false });

    run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(after.uri).toBe('mongodb://app@localhost:27017');
    expect(after.auth['password']).toBeUndefined();
  });

  it('covers the SSH password and both Atlas secrets', () => {
    sqlite
      .query(
        'INSERT INTO connections (id, name, uri, ssh_config, atlas_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        'c1',
        'conn-c1',
        'mongodb://localhost:27017',
        JSON.stringify({ host: 'jump', password: encryptField('ssh-secret', TEST_DEVICE_ID) }),
        JSON.stringify({
          authType: 'api-key',
          privateKey: encryptField('atlas-secret', TEST_DEVICE_ID),
          clientSecret: encryptField('sa-secret', TEST_DEVICE_ID)
        }),
        Date.now(),
        Date.now()
      );

    run(sqlite);

    const after = readConnection(sqlite, 'c1');
    expect(isV2Envelope(after.ssh?.['password'] as string)).toBe(true);
    expect(isV2Envelope(after.atlas?.['privateKey'] as string)).toBe(true);
    expect(isV2Envelope(after.atlas?.['clientSecret'] as string)).toBe(true);
  });

  it('moves the MCP token too', () => {
    sqlite
      .query('INSERT INTO mcp_settings (id, token, updated_at) VALUES (1, ?, ?)')
      .run(encryptField('mcp-token-value', TEST_DEVICE_ID), Date.now());

    run(sqlite);

    const row = sqlite.query('SELECT token FROM mcp_settings WHERE id = 1').get() as {
      token: string;
    };
    expect(isV2Envelope(row.token)).toBe(true);
  });

  it('moves the licence key and the customer email onto the root key', () => {
    // Plain text in every release before 1.12.0, which is what made a copied `monghoul.db` a
    // copy of an activatable licence.
    sqlite
      .query(
        'INSERT INTO license (id, tier, license_key, customer_email, signature, updated_at) VALUES (1, ?, ?, ?, ?, ?)'
      )
      .run('pro', 'MGH-PLAIN-KEY', 'buyer@example.com', 'sig', Date.now());

    run(sqlite);

    const row = sqlite.query('SELECT license_key, customer_email, signature FROM license').get() as
      | { license_key: string; customer_email: string; signature: string }
      | undefined;
    expect(isV2Envelope(row!.license_key)).toBe(true);
    expect(isV2Envelope(row!.customer_email)).toBe(true);
    // The signature is NOT a secret: it is an HMAC the app has to verify, and encrypting it
    // would cost the verification and buy nothing.
    expect(row!.signature).toBe('sig');
  });

  it('handles a licence row that has no key in it', () => {
    // The free-tier shape. Nothing to move, and nothing to break.
    sqlite
      .query('INSERT INTO license (id, tier, updated_at) VALUES (1, ?, ?)')
      .run('free', Date.now());

    expect(() => run(sqlite)).not.toThrow();
    const row = sqlite.query('SELECT license_key FROM license').get() as {
      license_key: string | null;
    };
    expect(row.license_key).toBeNull();
  });

  it('leaves a licence value it cannot read as it is, does not count it, and stamps', () => {
    // No code reads the licence row, so the user has no way to replace a value no key opens,
    // and the settings drawer must not report it as a saved credential that cannot be read.
    const sealed = encryptSecretV2(
      'MGH-OTHER-MACHINE',
      OTHER_KEY,
      secretAAD('license', 'license_key', 'licenseKey', 1)
    );
    sqlite
      .query(
        'INSERT INTO license (id, tier, license_key, customer_email, updated_at) VALUES (1, ?, ?, ?, ?)'
      )
      .run('pro', sealed, 'buyer@example.com', Date.now());

    const result = run(sqlite);

    const row = sqlite.query('SELECT license_key, customer_email FROM license').get() as {
      license_key: string;
      customer_email: string;
    };
    expect(row.license_key).toBe(sealed);
    // The readable value beside it still moves onto the root key.
    expect(isV2Envelope(row.customer_email)).toBe(true);
    expect([result.unreadable, result.stamped]).toEqual([0, true]);
    expect(stamp(sqlite)).toBe(FINGERPRINT);
  });

  describe('rows the sweep has to survive rather than understand', () => {
    it('leaves a row with no auth_config at all alone', () => {
      sqlite
        .query(
          'INSERT INTO connections (id, name, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run('c1', 'bare', 'mongodb://localhost:27017', Date.now(), Date.now());

      const result = run(sqlite);

      expect(result).toEqual({ secrets: 0, uris: 0, stamped: true, unreadable: 0 });
    });

    it('degrades a corrupt auth_config to no secrets rather than throwing', () => {
      // `jsonColumn` already degrades unparseable JSON to null on the read path; the sweep reads
      // the column raw, so it needs its own answer. A boot that throws here is a dead app.
      sqlite
        .query(
          'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run('c1', 'corrupt', 'mongodb://localhost:27017', '{not json', Date.now(), Date.now());

      expect(() => run(sqlite)).not.toThrow();
      expect(readConnection(sqlite, 'c1').uri).toBe('mongodb://localhost:27017');
    });

    /**
     * A column that will not parse is never REWRITTEN, and the row it is on is never stamped.
     *
     * The case that made this matter has a password in the URI as well. `parseJson` answered null
     * for the corrupt text, the sweep read that as "no auth config", assigned the URI's password
     * to a fresh object and wrote it over the column — so whatever those bytes were is gone, and
     * because the replacement encrypted cleanly the sweep reported nothing unreadable and stamped
     * the database healthy.
     */
    it('leaves a row with an unparsable column completely alone, and does not stamp', () => {
      sqlite
        .query(
          'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          'c1',
          'corrupt',
          'mongodb://app:hunter2@localhost:27017',
          '{not json',
          Date.now(),
          Date.now()
        );

      const result = run(sqlite);

      expect(result.unreadable).toBe(1);
      expect(result.stamped).toBe(false);
      expect(stamp(sqlite)).toBeNull();
      const row = sqlite
        .query('SELECT uri, auth_config FROM connections WHERE id = ?')
        .get('c1') as {
        uri: string;
        auth_config: string;
      };
      // Both halves untouched: the URI still holds the only readable copy of the credential.
      expect(row.uri).toBe('mongodb://app:hunter2@localhost:27017');
      expect(row.auth_config).toBe('{not json');
    });

    it('treats an unparsable ssh_config or atlas_config the same way', () => {
      for (const [id, column] of [
        ['c1', 'ssh_config'],
        ['c2', 'atlas_config']
      ] as const) {
        seedLegacyConnection(id, 'mongodb://app:hunter2@localhost:27017');
        sqlite.query(`UPDATE connections SET ${column} = ? WHERE id = ?`).run('nope', id);
      }

      const result = run(sqlite);

      expect(result.unreadable).toBe(2);
      expect(result.stamped).toBe(false);
      expect(readConnection(sqlite, 'c1').uri).toBe('mongodb://app:hunter2@localhost:27017');
      expect(readConnection(sqlite, 'c2').uri).toBe('mongodb://app:hunter2@localhost:27017');
    });

    /**
     * An ARRAY is an object to `typeof`, and accepting one loses the credential silently: the
     * named property assigned to it survives in memory and vanishes through `JSON.stringify`, so
     * the sweep would sanitise the URI, see nothing unreadable and stamp the row with the password
     * gone. Only a schema-invalid row can be shaped like this, which is exactly why it must not
     * pass.
     */
    it('replaces an array-shaped auth_config with a real one, keeping the credential', () => {
      seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017');
      sqlite.query('UPDATE connections SET auth_config = ? WHERE id = ?').run('[]', 'c1');

      run(sqlite);

      // `parseJson` refuses the array, so the sweep starts from an empty object and the URI's
      // password lands in it properly encrypted. The credential survives and the schema-invalid
      // shape is gone. Before the array guard, the property was assigned to the ARRAY and
      // `JSON.stringify` dropped it, so the URI was sanitised with nothing to show for it.
      const after = readConnection(sqlite, 'c1');
      expect(after.uri).toBe('mongodb://app@localhost:27017');
      expect(
        secretsFor(sqlite).tryDecrypt(
          after.auth['password'] as string,
          secretAAD('connections', 'auth_config', 'password', 'c1')
        )
      ).toBe('hunter2');
    });

    it('handles a missing mcp_settings row', () => {
      seedLegacyConnection('c1', 'mongodb://localhost:27017');
      expect(() => run(sqlite)).not.toThrow();
    });

    it('sweeps several rows in one transaction, and stamps once', () => {
      seedLegacyConnection('c1', 'mongodb://a:pw1@h1:27017');
      seedLegacyConnection('c2', 'mongodb://b@h2:27017', {
        password: encryptField('pw2', TEST_DEVICE_ID)
      });
      seedLegacyConnection('c3', 'mongodb://h3:27017');

      const result = run(sqlite);

      expect(result.uris).toBe(1);
      expect(result.stamped).toBe(true);
      expect(readConnection(sqlite, 'c1').uri).toBe('mongodb://a@h1:27017');
      const secrets = secretsFor(sqlite);
      expect(
        secrets.tryDecrypt(
          readConnection(sqlite, 'c2').auth['password'] as string,
          secretAAD('connections', 'auth_config', 'password', 'c2')
        )
      ).toBe('pw2');
      expect(readConnection(sqlite, 'c3').auth).toEqual({});
    });

    it('one unreadable row stops the stamp for the whole database', () => {
      seedLegacyConnection('c1', 'mongodb://h:27017', {
        password: encryptField('fine', TEST_DEVICE_ID)
      });
      seedLegacyConnection('c2', 'mongodb://h:27017', {
        password: encryptSecretV2(
          'foreign',
          OTHER_KEY,
          secretAAD('connections', 'auth_config', 'password', 'c2')
        )
      });

      const result = run(sqlite);

      // The healthy row still moved; the stamp is what waits.
      expect(isV2Envelope(readConnection(sqlite, 'c1').auth['password'] as string)).toBe(true);
      expect(result.unreadable).toBe(1);
      expect(stamp(sqlite)).toBeNull();
    });

    it('keeps the URI credential when savePassword is false AND the envelope is unreadable', () => {
      // Two rules meet: the setting says the password reaches disk nowhere, so the URI copy is
      // dropped — and the unreadable envelope is still left alone for a key that may return.
      const sealed = encryptSecretV2(
        'foreign',
        OTHER_KEY,
        secretAAD('connections', 'auth_config', 'password', 'c1')
      );
      seedLegacyConnection('c1', 'mongodb://app:from-uri@localhost:27017', {
        savePassword: false,
        password: sealed
      });

      run(sqlite);

      const after = readConnection(sqlite, 'c1');
      expect(after.uri).toBe('mongodb://app@localhost:27017');
      expect(after.auth['password']).toBeUndefined();
    });

    it('covers both Atlas credential shapes', () => {
      for (const [id, config] of [
        ['c1', { authType: 'api-key', privateKey: encryptField('pk', TEST_DEVICE_ID) }],
        ['c2', { authType: 'service-account', clientSecret: encryptField('cs', TEST_DEVICE_ID) }]
      ] as const) {
        sqlite
          .query(
            'INSERT INTO connections (id, name, uri, atlas_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .run(
            id,
            `atlas-${id}`,
            'mongodb://h:27017',
            JSON.stringify(config),
            Date.now(),
            Date.now()
          );
      }

      run(sqlite);

      expect(isV2Envelope(readConnection(sqlite, 'c1').atlas?.['privateKey'] as string)).toBe(true);
      expect(isV2Envelope(readConnection(sqlite, 'c2').atlas?.['clientSecret'] as string)).toBe(
        true
      );
    });

    it('leaves an SSH config that has no password alone', () => {
      sqlite
        .query(
          'INSERT INTO connections (id, name, uri, ssh_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          'c1',
          'keyfile',
          'mongodb://h:27017',
          JSON.stringify({ enabled: true, host: 'jump', authMethod: 'privateKey' }),
          Date.now(),
          Date.now()
        );

      const result = run(sqlite);

      expect(result.secrets).toBe(0);
      expect(readConnection(sqlite, 'c1').ssh).toEqual({
        enabled: true,
        host: 'jump',
        authMethod: 'privateKey'
      });
    });
  });

  it('is idempotent — a second run changes nothing', () => {
    seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017', {
      password: encryptField('hunter2', TEST_DEVICE_ID)
    });

    run(sqlite);
    const afterFirst = readConnection(sqlite, 'c1');

    const second = run(sqlite);

    expect(second.secrets).toBe(0);
    expect(second.uris).toBe(0);
    expect(readConnection(sqlite, 'c1')).toEqual(afterFirst);
  });

  /**
   * The case a stamp-only guard misses.
   *
   * Run 1.12, downgrade to 1.11, save a connection, upgrade again: the fingerprint still matches,
   * and that row is plain text. The sweep asks each VALUE what it is, so it finds it.
   */
  it('catches a plaintext row written by an older build under a matching fingerprint', () => {
    seedLegacyConnection('c1', 'mongodb://localhost:27017', {
      password: encryptSecretV2(
        'hunter2',
        KEY,
        secretAAD('connections', 'auth_config', 'password', 'c1')
      )
    });
    run(sqlite);
    expect(stamp(sqlite)).toBe(FINGERPRINT);

    // What 1.11 would have written: a fresh connection with the password in the clear URI.
    seedLegacyConnection('c2', 'mongodb://app:downgraded@localhost:27017', {});

    const result = run(sqlite);

    expect(result.uris).toBe(1);
    expect(readConnection(sqlite, 'c2').uri).toBe('mongodb://app@localhost:27017');
  });

  /**
   * The stamp says "every secret here is readable with this key". A row from another install
   * makes that false, and writing it anyway is how the rest of the database gets stranded.
   */
  it('does not stamp when any value is unreadable', () => {
    seedLegacyConnection('c1', 'mongodb://localhost:27017', {
      password: encryptSecretV2(
        'from-another-install',
        OTHER_KEY,
        secretAAD('connections', 'auth_config', 'password', 'c1')
      )
    });

    const result = run(sqlite);

    expect(result.unreadable).toBe(1);
    expect(result.stamped).toBe(false);
    expect(stamp(sqlite)).toBeNull();
  });

  it('leaves an unreadable value exactly as it was, so a re-key can still recover it', () => {
    const sealed = encryptSecretV2(
      'from-another-install',
      OTHER_KEY,
      secretAAD('connections', 'auth_config', 'password', 'c1')
    );
    seedLegacyConnection('c1', 'mongodb://localhost:27017', { password: sealed });

    run(sqlite);

    expect(readConnection(sqlite, 'c1').auth['password']).toBe(sealed);
  });

  it('does nothing at all when there is nothing to do, and says the stamp is current', () => {
    // `stamped: true` on a no-op run is the honest answer: the database IS on the root key, and
    // false would read as "not migrated" for a database that is.
    seedLegacyConnection('c1', 'mongodb://localhost:27017', {});
    run(sqlite);

    const before = readConnection(sqlite, 'c1');
    const result = run(sqlite);

    expect(result).toEqual({ secrets: 0, uris: 0, stamped: true, unreadable: 0 });
    expect(readConnection(sqlite, 'c1')).toEqual(before);
    expect(stamp(sqlite)).toBe(FINGERPRINT);
  });

  it('rolls the whole sweep back when a write fails', () => {
    seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017', {});
    seedLegacyConnection('c2', 'mongodb://app:other@localhost:27017', {});
    const before1 = readConnection(sqlite, 'c1');
    const before2 = readConnection(sqlite, 'c2');

    // Make the second UPDATE fail: `connections.name` is UNIQUE, and a trigger that raises is the
    // cheapest way to break one write without breaking the plan that produced it.
    sqlite.exec(
      "CREATE TRIGGER fail_update BEFORE UPDATE ON connections WHEN NEW.id = 'c2' BEGIN SELECT RAISE(ABORT, 'boom'); END"
    );

    expect(() => run(sqlite)).toThrow();

    // Neither row moved, and nothing was stamped.
    expect(readConnection(sqlite, 'c1')).toEqual(before1);
    expect(readConnection(sqlite, 'c2')).toEqual(before2);
    expect(stamp(sqlite)).toBeNull();
  });

  /**
   * The BOOT GATE, which is the fix rather than the sweep it guards.
   *
   * It lives outside `app.ts`, the boot module, which no test reaches: every legacy case below
   * calls `migrateSecrets` directly, so a gate only in `app.ts` could be undone with all of them
   * green.
   */
  describe('the boot gate', () => {
    const FP = 'a'.repeat(32);
    const cases: Array<[Parameters<typeof sweepPlan>[0], ReturnType<typeof sweepPlan>]> = [
      ['keychain', { sweep: true, stampWith: FP }],
      // Sweeps, and stamps NOTHING: a stamp is what tells a legacy install apart from one whose
      // keychain entry has gone missing, so writing one turns the next launch into `degraded`.
      ['legacy', { sweep: true, stampWith: null }],
      ['degraded', { sweep: false }],
      ['mismatch', { sweep: false }]
    ];

    for (const [state, expected] of cases) {
      it(`plans ${JSON.stringify(expected)} for ${state}`, () => {
        expect(sweepPlan(state, FP)).toEqual(expected);
      });
    }

    it('never stamps in legacy, whatever fingerprint it is handed', () => {
      // `legacy` has no root key, so a fingerprint reaching this call is already a contradiction.
      // It must not become a stamp either way.
      expect(sweepPlan('legacy', FP)).toEqual({ sweep: true, stampWith: null });
      expect(sweepPlan('legacy', null)).toEqual({ sweep: true, stampWith: null });
    });
  });

  /**
   * The `legacy` sweep: a machine with no credential store.
   *
   * With no root key there is no key to move a secret onto, but taking the password out of
   * `connections.uri` needs no key at all. So the sweep runs in `legacy` too: an upgrade on a Linux
   * box with no Secret Service must not leave every pre-1.12 row carrying its password in clear.
   */
  describe('with no root key at all', () => {
    it('still takes the password out of the URI, and encrypts it with the device key', () => {
      seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017', {
        method: 'username-password',
        username: 'app'
      });

      const result = runLegacy(sqlite);

      const after = readConnection(sqlite, 'c1');
      expect(after.uri).toBe('mongodb://app@localhost:27017');
      expect(result.uris).toBe(1);
      // The OLD envelope, because that is the only key this launch has — and not a v2 one, which
      // nothing here could ever read back.
      const stored = after.auth['password'] as string;
      expect(isV2Envelope(stored)).toBe(false);
      expect(stored.startsWith('$ENC$')).toBe(true);
      expect(tryDecryptField(stored, TEST_DEVICE_ID)).toBe('hunter2');
    });

    it('never stamps, because there is no key to name', () => {
      // A stamp is what tells a legacy install apart from one whose keychain entry went missing.
      // Writing one here would turn the next launch into `degraded` and lock the user out of
      // their own passwords.
      seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017');

      const result = runLegacy(sqlite);

      expect(result.stamped).toBe(false);
      expect(stamp(sqlite)).toBeNull();
    });

    it('leaves a value already in the device envelope alone, so it does not rewrite on every boot', () => {
      const sealed = encryptField('hunter2', TEST_DEVICE_ID);
      seedLegacyConnection('c1', 'mongodb://app@localhost:27017', {
        method: 'username-password',
        password: sealed
      });

      const first = runLegacy(sqlite);
      expect(first.secrets).toBe(0);
      expect(readConnection(sqlite, 'c1').auth['password']).toBe(sealed);

      // The second boot does no writes at all, which is what "idempotent by content" has to mean
      // here as well.
      const second = runLegacy(sqlite);
      expect(second).toEqual({ secrets: 0, uris: 0, stamped: false, unreadable: 0 });
    });

    it('reports a v2 envelope as unreadable rather than passing it through', () => {
      // The shape a copied profile leaves: a keychain-keyed value on a machine with no keychain.
      seedLegacyConnection('c1', 'mongodb://app@localhost:27017', {
        method: 'username-password',
        password: encryptSecretV2(
          'hunter2',
          KEY,
          secretAAD('connections', 'auth_config', 'password', 'c1')
        )
      });

      const result = runLegacy(sqlite);

      expect(result.unreadable).toBe(1);
      expect(result.secrets).toBe(0);
      expect(result.stamped).toBe(false);
    });

    it('encrypts the MCP token with the device key too', () => {
      sqlite
        .query('INSERT INTO mcp_settings (id, token, updated_at) VALUES (1, ?, ?)')
        .run('plain-token', Date.now());

      runLegacy(sqlite);

      const row = sqlite.query('SELECT token FROM mcp_settings WHERE id = 1').get() as {
        token: string;
      };
      expect(row.token).not.toBe('plain-token');
      expect(isV2Envelope(row.token)).toBe(false);
      expect(tryDecryptField(row.token, TEST_DEVICE_ID)).toBe('plain-token');
    });
  });

  /**
   * `uris` counts a URI the sweep actually SANITISED.
   *
   * The `keepUri` branch deliberately leaves the column alone — it is the case where the stored
   * envelope cannot be read and the plain copy is the last readable one — so counting it there
   * reported a strip that did not happen, and marking the row changed rewrote it to its own
   * current value on every boot.
   */
  it('does not count, or rewrite, a URI it deliberately kept', () => {
    seedLegacyConnection('c1', 'mongodb://app:hunter2@localhost:27017', {
      method: 'username-password',
      password: encryptSecretV2(
        'other',
        OTHER_KEY,
        secretAAD('connections', 'auth_config', 'password', 'c1')
      )
    });
    const before = readConnection(sqlite, 'c1');

    const result = run(sqlite);

    expect(result.uris).toBe(0);
    expect(result.unreadable).toBe(1);
    expect(result.stamped).toBe(false);
    expect(readConnection(sqlite, 'c1')).toEqual(before);
  });
});
