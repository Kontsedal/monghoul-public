import { afterEach, describe, expect, it } from 'bun:test';
import type { MongoSecretField } from '@shared/providers/mongodb/mongoProfileInput';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import {
  encryptField,
  encryptSecretV2,
  secretAAD
} from '@sidecar/platform/secrets/fieldEncryption';
import * as schema from '@sidecar/platform/storage/schema';
import { sameSshRoute } from '@sidecar/providers/profile/secretRules';
import { ProviderUnavailableError } from '@sidecar/providers/providerUnavailable';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import {
  TEST_DEVICE_ID,
  type TestSecretsState,
  testRootKey,
  testSecretsProvider
} from '@tests/helpers/secrets';
import { eq } from 'drizzle-orm';

/**
 * The decision table behind `update`, driven end to end.
 *
 * The rules run in a fixed order, and each one exists for a case the previous one gets wrong, so
 * the table is written as the ORDER rather than as a list of examples.
 *
 * ```
 * 1.  password + "Save password" off     -> clear     (the one unambiguous delete)
 * 1b. field the auth method no longer uses -> clear    (the switch asked the user to confirm)
 * 1c. password + URI names another host   -> clear     (it does not follow a repoint)
 * 1d. option secret + its option is gone  -> clear     (the driver refuses it alone)
 * 1e. field absent + the save keeps it    -> preserve  (the `keep` intent)
 * 2.  cannot write + field absent         -> preserve  (the write was suppressed, not cleared)
 * 3.  password absent, URI mode           -> preserve  (that mode never round-trips it)
 * 3b. option secret absent                -> preserve  (nothing round-trips these, ever)
 * 4.  stored value unreadable             -> preserve  (never blank what you cannot read)
 * 5.  anything else                       -> clear
 * ```
 *
 * `packAuthConfig` maps the incoming value onto those cases: `undefined` leaves the key out
 * (absent), `''` writes an empty string, a string writes it. `encryptAuthFields` then DELETES the
 * key when the launch may not write, which is why rule 2 sees `absent` for a value the user could
 * see on screen.
 *
 * ## Every URI-mode case here sends `authMethod: 'none'`, because the renderer does
 *
 * A URI-mode row never carries `'username-password'`: `buildConnectionData` forces `'none'` in
 * URI mode (`connectionModal.helpers.client.test.ts` pins it). Rule 1b reads that field, so a fixture
 * with another value would skip the rule under test. A fixture the app cannot build is not a
 * weaker test, it is a test of different code.
 */

const CONN_ID = 'c1';
const PW_AAD = secretAAD('connections', 'auth_config', 'password', CONN_ID);
const URI = 'mongodb://app@localhost:27017';

/**
 * The stored URI for an option-secret row, and the shape a save of one sends.
 *
 * `proxyHost` is what OWNS `proxyPassword`. The driver refuses the password without it, so rule 1d
 * reads the URI a save is writing rather than the auth method: take the proxy out of the string
 * and the stored password can never be put back.
 */
const PROXY_URI = 'mongodb://app@localhost:27017/?proxyHost=socks.example&proxyUsername=u';

/**
 * The stored URI for an AWS session-token row.
 *
 * `authMechanism` is what OWNS `uriAwsSessionToken`, and NOT the `authMechanismProperties` the
 * token came out of: the strip drops that option when the token was its only entry, so an owner
 * test on it would be false the moment the secret was stored and rule 1d would clear the value
 * the same save had just written. `URI_RECORD_SECRETS` states it.
 */
const AWS_URI = 'mongodb://app@localhost:27017/?authMechanism=MONGODB-AWS';

/**
 * What a URI-mode row actually holds, and what a URI-mode save actually sends.
 *
 * `buildConnectionData` forces `authMethod: 'none'` in URI mode and leaves `password` out, so the
 * stored blob names `'none'` too. Rule 1b reads that method, which is why every URI-mode case has
 * to carry it: with `'username-password'` there instead, these tests exercise a row the app cannot
 * produce and skip the rule they exist to check.
 */
const URI_MODE_AUTH = { method: 'none' } as const;
const URI_MODE_SAVE = {
  connectionMode: 'uri',
  authMethod: 'none',
  password: undefined
} as const satisfies Partial<ConnectionData>;

/**
 * What a SAVE sends for the two option-borne passwords: neither of them.
 *
 * `buildConnectionData` withholds both when `forPersistence` is true, and the edit procedure
 * passes the renderer's payload straight through, so the repository never sees them on a save.
 * Every option-secret case below has to spell that out, because the fixture starts from
 * `getAll()` and that read DECRYPTS them onto the object. Leaving them there tests a payload the
 * app cannot send and hides rules 1d and 3b: a present value is one every preserve rule skips.
 *
 * They ARE sent for a Test, which is a different call and does not write.
 */
const OPTION_SECRETS_SAVE = {
  proxyPassword: undefined,
  tlsCertificateKeyFilePassword: undefined,
  uriAwsSessionToken: undefined
} as const satisfies Partial<ConnectionData>;

/**
 * What a FORM-mode save of a username and password row sends when the user did not touch the
 * password: no value. In this mode an absent password means "this method has none" and is
 * cleared, unless the save carries the `keep` intent.
 */
const FORM_SAVE = {
  ...OPTION_SECRETS_SAVE,
  connectionMode: 'form',
  authMethod: 'username-password',
  password: undefined,
  uri: URI
} as const satisfies Partial<ConnectionData>;

/** Which key each state's stored rows were written under: the one the launch does NOT hold. */
const SEALING_SEED: Record<TestSecretsState, number> = {
  keychain: 1,
  legacy: 1,
  degraded: 1,
  mismatch: 2
};

interface Scenario {
  name: string;
  /** The rule this case exists for, so a failure says which one moved. */
  rule: '1' | '1b' | '1c' | '1d' | '1e' | '2' | '3' | '3b' | '4' | '5';
  /** The secrets the save keeps with the `keep` intent. */
  kept?: MongoSecretField[];
  state?: TestSecretsState;
  /** `legacy` seeds an `$ENC$` value readable by the device key in every state. */
  storedAs?: 'v2' | 'legacy';
  storedAuth?: Record<string, unknown>;
  /** The row's own URI. Only an option-secret case needs one that is not `URI`. */
  storedUri?: string;
  patch: Partial<ConnectionData>;
  /** `keep` = the stored bytes survive. `gone` = empty or absent. `replaced` = new and readable. */
  expect: 'keep' | 'gone' | 'replaced';
  field?:
    | 'password'
    | 'x509CertificatePassphrase'
    | 'awsSecretAccessKey'
    | 'proxyPassword'
    | 'tlsCertificateKeyFilePassword'
    | 'uriAwsSessionToken';
}

const SCENARIOS: Scenario[] = [
  {
    name: 'Save password off clears a readable password',
    rule: '1',
    patch: { savePassword: false },
    expect: 'gone'
  },
  {
    name: 'Save password off clears an UNREADABLE password too',
    rule: '1',
    state: 'degraded',
    patch: { savePassword: false },
    expect: 'gone'
  },
  {
    name: 'Save password off wins over URI-mode absence',
    rule: '1',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, savePassword: false },
    expect: 'gone'
  },

  {
    name: 'switching away from x509 clears its passphrase',
    rule: '1b',
    field: 'x509CertificatePassphrase',
    storedAuth: { method: 'x509' },
    patch: { authMethod: 'none', x509CertificatePassphrase: undefined },
    expect: 'gone'
  },
  {
    name: 'switching away from x509 clears it even when unreadable',
    rule: '1b',
    field: 'x509CertificatePassphrase',
    state: 'degraded',
    storedAuth: { method: 'x509' },
    patch: { authMethod: 'none', x509CertificatePassphrase: undefined },
    expect: 'gone'
  },
  {
    name: 'staying on x509 keeps the passphrase',
    rule: '2',
    field: 'x509CertificatePassphrase',
    state: 'degraded',
    storedAuth: { method: 'x509' },
    patch: { authMethod: 'x509', x509CertificatePassphrase: '' },
    expect: 'keep'
  },
  {
    name: 'switching away from aws-iam clears its secret',
    rule: '1b',
    field: 'awsSecretAccessKey',
    storedAuth: { method: 'aws-iam' },
    patch: { authMethod: 'username-password', awsSecretAccessKey: undefined },
    expect: 'gone'
  },
  {
    name: 'an unspecified auth method does not clear anything',
    rule: '2',
    state: 'degraded',
    storedAuth: {},
    patch: { authMethod: undefined },
    expect: 'keep'
  },

  {
    name: 'degraded rename keeps the password',
    rule: '2',
    state: 'degraded',
    patch: { name: 'renamed' },
    expect: 'keep'
  },
  {
    name: 'degraded rename keeps a READABLE legacy password',
    rule: '2',
    state: 'degraded',
    storedAs: 'legacy',
    patch: { name: 'renamed', password: 'hunter2' },
    expect: 'keep'
  },
  {
    name: 'degraded save of an empty password still clears, because nothing suppressed it',
    rule: '5',
    state: 'degraded',
    storedAs: 'legacy',
    patch: { connectionMode: 'form', password: '' },
    expect: 'gone'
  },

  {
    name: 'URI-mode rename keeps the password',
    rule: '3',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, name: 'renamed' },
    expect: 'keep'
  },
  {
    name: 'URI-mode edit of the database keeps it',
    rule: '3',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, uri: 'mongodb://app@localhost:27017/other' },
    expect: 'keep'
  },
  {
    // Tagged 4, not 3. Rule 3 is what FIRES here (a URI-mode absent password), but rule 4 holds
    // the same cell, because the value is unreadable in `mismatch`. So a rule-3 revert would not
    // fail this case, and a tag it cannot support is a claim the test does not hold. It earns its
    // place as the URI-mode half of "editing an affected connection does not destroy it".
    name: 'URI-mode rename keeps an UNREADABLE password, which the docs promise',
    rule: '4',
    state: 'mismatch',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, name: 'renamed' },
    expect: 'keep'
  },

  {
    name: 'URI-mode repointed at another host drops it',
    rule: '1c',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, uri: 'mongodb://app@elsewhere.example:27017' },
    expect: 'gone'
  },
  {
    name: 'URI-mode with a changed username drops it',
    rule: '1c',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, uri: 'mongodb://other@localhost:27017' },
    expect: 'gone'
  },
  {
    name: 'a DEGRADED repoint drops it too, ahead of the suppression carry-forward',
    rule: '1c',
    // Rule 2 would otherwise keep the envelope on a row that now names another cluster, and
    // `applyStoredPassword` would inject it toward that cluster the moment the key came back.
    state: 'degraded',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, uri: 'mongodb://app@elsewhere.example:27017' },
    expect: 'gone'
  },
  {
    name: 'URI-mode with a NEW password in the string replaces it',
    rule: '5',
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, uri: 'mongodb://app:brand-new@localhost:27017' },
    expect: 'replaced'
  },
  {
    name: 'FORM-mode absence clears, because that mode always sends the field',
    rule: '5',
    patch: { connectionMode: 'form', authMethod: 'username-password', password: undefined },
    expect: 'gone'
  },

  {
    name: 'mismatch rename keeps the unreadable password',
    rule: '4',
    state: 'mismatch',
    patch: { connectionMode: 'form', name: 'renamed', password: '' },
    expect: 'keep'
  },
  {
    name: 'mismatch accepts a typed replacement',
    rule: '5',
    state: 'mismatch',
    patch: { password: 'typed-fresh' },
    expect: 'replaced'
  },

  {
    name: 'a healthy form-mode clear removes it',
    rule: '5',
    patch: { connectionMode: 'form', authMethod: 'username-password', password: '' },
    expect: 'gone'
  },
  {
    name: 'a healthy typed password replaces it',
    rule: '5',
    patch: { password: 'a-new-one' },
    expect: 'replaced'
  },
  {
    name: 'legacy state re-encrypts under the device key and stays readable',
    rule: '5',
    state: 'legacy',
    storedAs: 'legacy',
    patch: { password: 'a-new-one' },
    expect: 'replaced'
  },

  {
    // Rule 3b, not rule 3. Rule 3 keeps a URI-mode password; this one is kept in BOTH modes,
    // because no mode round-trips it: the renderer has no field for it, and the URI it sends no
    // longer carries it.
    name: 'a URI-mode rename keeps the proxy password',
    rule: '3b',
    field: 'proxyPassword',
    storedUri: PROXY_URI,
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, ...OPTION_SECRETS_SAVE, uri: PROXY_URI, name: 'renamed' },
    expect: 'keep'
  },
  {
    name: 'a FORM-mode save keeps it too, which is what makes it rule 3b and not rule 3',
    rule: '3b',
    field: 'proxyPassword',
    storedUri: PROXY_URI,
    patch: {
      ...OPTION_SECRETS_SAVE,
      connectionMode: 'form',
      authMethod: 'username-password',
      uri: PROXY_URI,
      password: 'hunter2'
    },
    expect: 'keep'
  },
  {
    // The exemption in rule 1b, pinned. A proxy password belongs to no auth mechanism, so "the
    // method does not use it" has no answer, and answering it would clear a working credential on
    // every save that changed the method.
    name: 'switching the auth method does NOT clear it, because no method owns it',
    rule: '3b',
    field: 'proxyPassword',
    storedUri: PROXY_URI,
    storedAuth: { method: 'username-password' },
    patch: { ...OPTION_SECRETS_SAVE, connectionMode: 'form', authMethod: 'x509', uri: PROXY_URI },
    expect: 'keep'
  },
  {
    name: 'taking the proxy out of the URI clears its password',
    rule: '1d',
    field: 'proxyPassword',
    storedUri: PROXY_URI,
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, ...OPTION_SECRETS_SAVE, uri: URI },
    expect: 'gone'
  },
  {
    // Cleared in every state, for rule 1b's reason: "keep what you cannot read" must not outrank
    // "the user removed this". And this one can never be used again either way.
    name: 'a DEGRADED save with the proxy gone clears it too',
    rule: '1d',
    field: 'proxyPassword',
    state: 'degraded',
    storedUri: PROXY_URI,
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, ...OPTION_SECRETS_SAVE, uri: URI },
    expect: 'gone'
  },
  {
    name: 'a new proxy password typed into the URI replaces the stored one',
    rule: '5',
    field: 'proxyPassword',
    storedUri: PROXY_URI,
    storedAuth: URI_MODE_AUTH,
    patch: {
      ...URI_MODE_SAVE,
      ...OPTION_SECRETS_SAVE,
      uri: `${PROXY_URI}&proxyPassword=brand-new`
    },
    expect: 'replaced'
  },
  {
    name: 'a certificate password is kept while the URI still names the certificate',
    rule: '3b',
    field: 'tlsCertificateKeyFilePassword',
    storedUri: 'mongodb://app@localhost:27017/?tlsCertificateKeyFile=/c.pem',
    storedAuth: URI_MODE_AUTH,
    patch: {
      ...URI_MODE_SAVE,
      ...OPTION_SECRETS_SAVE,
      uri: 'mongodb://app@localhost:27017/?tlsCertificateKeyFile=/c.pem',
      name: 'renamed'
    },
    expect: 'keep'
  },
  {
    // The third URI secret, and the one that is an ENTRY inside an option rather than an option.
    // Its owner is `authMechanism` rather than the `authMechanismProperties` it came out of,
    // because the strip drops that option when the token was its only entry. See
    // `URI_RECORD_SECRETS`.
    name: 'a URI-mode rename keeps the AWS session token',
    rule: '3b',
    field: 'uriAwsSessionToken',
    storedUri: AWS_URI,
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, ...OPTION_SECRETS_SAVE, uri: AWS_URI, name: 'renamed' },
    expect: 'keep'
  },
  {
    name: 'taking authMechanism out of the URI clears the token',
    rule: '1d',
    field: 'uriAwsSessionToken',
    storedUri: AWS_URI,
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, ...OPTION_SECRETS_SAVE, uri: URI },
    expect: 'gone'
  },
  {
    name: 'a DEGRADED save with authMechanism gone clears the token too',
    rule: '1d',
    field: 'uriAwsSessionToken',
    state: 'degraded',
    storedUri: AWS_URI,
    storedAuth: URI_MODE_AUTH,
    patch: { ...URI_MODE_SAVE, ...OPTION_SECRETS_SAVE, uri: URI },
    expect: 'gone'
  },
  {
    // Rule 1b's exemption again. A URI-mode save always sends `authMethod: 'none'`, so a method
    // list for this field would clear it on every save and rule 1d would be unreachable.
    name: 'switching the auth method does NOT clear the token',
    rule: '3b',
    field: 'uriAwsSessionToken',
    storedUri: AWS_URI,
    storedAuth: { method: 'username-password' },
    patch: { ...OPTION_SECRETS_SAVE, connectionMode: 'form', authMethod: 'x509', uri: AWS_URI },
    expect: 'keep'
  },
  {
    name: 'a new token typed into the record replaces the stored one',
    rule: '5',
    field: 'uriAwsSessionToken',
    storedUri: AWS_URI,
    storedAuth: URI_MODE_AUTH,
    patch: {
      ...URI_MODE_SAVE,
      ...OPTION_SECRETS_SAVE,
      uri: `${AWS_URI}&authMechanismProperties=AWS_SESSION_TOKEN:brand-new`
    },
    expect: 'replaced'
  },

  {
    name: 'a kept password stays in FORM mode, where an absent one is otherwise cleared',
    rule: '1e',
    kept: ['password'],
    patch: { ...FORM_SAVE },
    expect: 'keep'
  },
  {
    name: 'the same save without the intent clears it',
    rule: '5',
    patch: { ...FORM_SAVE },
    expect: 'gone'
  },
  {
    name: 'a kept password this launch cannot read stays byte for byte',
    rule: '1e',
    state: 'mismatch',
    kept: ['password'],
    patch: { ...FORM_SAVE },
    expect: 'keep'
  },
  {
    name: 'a kept X.509 passphrase stays while the method is X.509',
    rule: '1e',
    field: 'x509CertificatePassphrase',
    storedAuth: { method: 'x509' },
    kept: ['x509CertificatePassphrase'],
    patch: { ...FORM_SAVE, authMethod: 'x509' },
    expect: 'keep'
  },
  {
    name: 'a kept password still goes when Save password is turned off',
    rule: '1',
    kept: ['password'],
    patch: { ...FORM_SAVE, savePassword: false },
    expect: 'gone'
  },
  {
    name: 'a kept password still goes when the method no longer uses it',
    rule: '1b',
    kept: ['password'],
    patch: { ...FORM_SAVE, authMethod: 'none' },
    expect: 'gone'
  },
  {
    name: 'a kept password still goes when the URI names another server',
    rule: '1c',
    kept: ['password'],
    patch: { ...FORM_SAVE, uri: 'mongodb://app@elsewhere.example:27017' },
    expect: 'gone'
  }
];

describe('the update preserve matrix', () => {
  const open: Array<{ close: () => void }> = [];
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
  });

  function run(scenario: Scenario) {
    const state = scenario.state ?? 'keychain';
    const field = scenario.field ?? 'password';
    const aad =
      field === 'password' ? PW_AAD : secretAAD('connections', 'auth_config', field, CONN_ID);

    const sealed =
      scenario.storedAs === 'legacy'
        ? encryptField('hunter2', TEST_DEVICE_ID)
        : encryptSecretV2('hunter2', testRootKey(SEALING_SEED[state]), aad);

    const created = createTestDatabase(`matrix-${Math.random().toString(36).slice(2)}`);
    open.push(created.sqlite);
    created.sqlite
      .query(
        'INSERT INTO connections (id, name, uri, auth_config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        CONN_ID,
        'prod',
        scenario.storedUri ?? URI,
        JSON.stringify({
          method: 'username-password',
          username: 'app',
          ...scenario.storedAuth,
          [field]: sealed
        }),
        Date.now(),
        Date.now()
      );

    const repo = new ConnectionsRepository(created.db, testSecretsProvider(state));
    const stored = () => {
      const row = created.db
        .select({ authConfig: schema.connections.authConfig })
        .from(schema.connections)
        .where(eq(schema.connections.id, CONN_ID))
        .get();
      return (row?.authConfig as Record<string, string> | null)?.[field];
    };

    return { repo, sealed, stored, created };
  }

  for (const scenario of SCENARIOS) {
    it(`rule ${scenario.rule}: ${scenario.name}`, async () => {
      const { repo, sealed, stored } = run(scenario);
      const current = (await repo.getAll())[0]!;

      await repo.update(
        { ...current, ...scenario.patch } as ConnectionData,
        scenario.kept ? { keepSecrets: scenario.kept } : {}
      );

      const after = stored();
      if (scenario.expect === 'keep') {
        expect(after).toBe(sealed);
      } else if (scenario.expect === 'gone') {
        expect(after ?? '').toBe('');
      } else {
        expect(after ?? '').not.toBe('');
        expect(after).not.toBe(sealed);
      }
    });
  }

  it('an update writes neither provider_id nor config_revision', async () => {
    const { repo, created } = run(SCENARIOS[0]!);
    created.sqlite.query('UPDATE connections SET config_revision = 7 WHERE id = ?').run(CONN_ID);
    const current = (await repo.getAll())[0]!;

    await repo.update({ ...current, name: 'renamed', timeout: 5000 } as ConnectionData);

    expect(
      created.sqlite
        .query('SELECT provider_id, config_revision, name FROM connections WHERE id = ?')
        .get(CONN_ID)
    ).toEqual({ provider_id: 'mongodb', config_revision: 7, name: 'renamed' });
  });

  it('an update refuses a row of an unregistered provider and leaves it as it is', async () => {
    const { repo, created } = run(SCENARIOS[0]!);
    const current = (await repo.getAll())[0]!;
    created.sqlite
      .query("UPDATE connections SET provider_id = 'test-kv' WHERE id = ?")
      .run(CONN_ID);
    const before = created.sqlite.query('SELECT * FROM connections WHERE id = ?').get(CONN_ID);

    const error = await rejection(repo.update({ ...current, name: 'renamed' } as ConnectionData));

    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(created.sqlite.query('SELECT * FROM connections WHERE id = ?').get(CONN_ID)).toEqual(
      before
    );
  });

  /** Every rule above is reachable: a rule nothing exercises is a rule nobody has checked. */
  it('exercises every rule in the table', () => {
    const covered = new Set(SCENARIOS.map((s) => s.rule));
    expect([...covered].sort()).toEqual(['1', '1b', '1c', '1d', '1e', '2', '3', '3b', '4', '5']);
  });
});

describe('sameSshRoute: the SSH half of rule 1c', () => {
  const hop = { enabled: true, host: 'Jump.example', port: 22, username: 'u' };
  const cases: [
    string,
    Record<string, unknown> | undefined,
    Record<string, unknown> | undefined,
    boolean
  ][] = [
    ['no SSH on either side', undefined, { enabled: false }, true],
    [
      'the same hop, the host in another case, another user',
      { ...hop, host: 'jump.EXAMPLE', username: 'v' },
      hop,
      true
    ],
    ['SSH turned on', hop, undefined, false],
    ['SSH turned off', { enabled: false }, hop, false],
    ['another jump host', { ...hop, host: 'other.example' }, hop, false],
    ['another port', { ...hop, port: 2222 }, hop, false]
  ];
  for (const [name, next, existing, same] of cases) {
    it(name, () => {
      expect(sameSshRoute(next, existing)).toBe(same);
    });
  }
});
