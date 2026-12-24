/**
 * The pure half of `ConnectionModal`: `buildUriFromForm`, `parseMongoUri`,
 * `generateConnectionName` and the autocomplete derivations, tested directly. The strict input
 * builder has its own file (`connectionModal.profileInput.client.test.ts`), and the controller's suite
 * keeps the cases about the controller (that a test *is* sent, and what happens after).
 */

import {
  buildUriFromForm,
  type CatalogDatabase,
  type ConnectionFormSnapshot,
  collectionAutocompleteOptions,
  databaseAutocompleteOptions,
  endpointKey,
  generateConnectionName,
  PRESET_COLORS,
  parseMongoUri,
  timeoutMsFromSecondsInput,
  type UriFormFields
} from '@renderer/features/modals/system/connectionModal/connectionModal.helpers';
import { describe, expect, it } from 'vitest';

/** The controller's add-mode seeds, so an override reads as "the user changed X". */
function snapshot(over: Partial<ConnectionFormSnapshot> = {}): ConnectionFormSnapshot {
  return {
    connectionMode: 'uri',
    uri: 'mongodb://localhost:27017',
    storeResultDocs: 'default',
    name: '',
    color: '',
    host: 'localhost',
    port: 27017,
    srvMode: false,
    extraParams: '',
    defaultDatabase: '',
    authMethod: 'none',
    username: '',
    password: '',
    authSource: 'admin',
    savePassword: true,
    x509CertificatePath: '',
    x509Passphrase: '',
    ldapUsername: '',
    kerberosServiceName: 'mongodb',
    kerberosCredentialCache: '',
    kerberosCanonicalizeHostName: 'default',
    awsAccessKeyId: '',
    awsSecretAccessKey: '',
    awsSessionToken: '',
    oidcRedirectUri: '',
    oidcTrustServer: false,
    oidcStaySignedIn: true,
    sshEnabled: false,
    sshHost: '',
    sshPort: 22,
    sshUsername: '',
    sshAuthMethod: 'password',
    sshPassword: '',
    sshPrivateKeyPath: '',
    sslEnabled: false,
    allowInvalidCertificates: false,
    caCertificatePath: '',
    timeoutMs: 30000,
    connectionType: 'direct',
    replicaSetName: '',
    readPreference: 'primary',
    resultCap: undefined,
    autoExplain: true,
    autoRunOnOpen: false,
    stageEdits: false,
    autoSchemaAnalysis: 'default',
    schemaSampleSize: 'default',
    writeProtectionEnabled: false,
    protectedDatabases: [],
    protectedCollections: [],
    dbFilterMode: 'ignore',
    filteredDatabases: ['admin', 'config', 'local'],
    collectionFilterMode: 'ignore',
    filteredCollections: [],
    childFilters: [],
    ...over
  };
}

/** `buildUriFromForm` reads a subset; a form-mode host/port is the usual starting point. */
function uriForm(over: Partial<UriFormFields> = {}): UriFormFields {
  return { ...snapshot({ host: 'db.example.com', port: 27017 }), ...over };
}

const DATABASES: CatalogDatabase[] = [
  {
    name: 'shop',
    collections: [{ name: 'orders' }, { name: 'users' }]
  },
  {
    name: 'analytics',
    collections: [{ name: 'events' }]
  }
];

describe('parseMongoUri', () => {
  it('returns null for anything that is not a mongodb URI', () => {
    expect(parseMongoUri('not-a-valid-uri')).toBeNull();
    expect(parseMongoUri('http://localhost:27017')).toBeNull();
    expect(parseMongoUri('')).toBeNull();
  });

  it('accepts a leading/trailing space around a valid URI', () => {
    // `parseMongoUri` trims; note that `validate()` deliberately does not — see
    // the controller's raw-vs-trimmed note.
    expect(parseMongoUri('  mongodb://localhost:27017  ')?.host).toBe('localhost');
  });

  it('defaults the port to 27017 when the URI omits it', () => {
    expect(parseMongoUri('mongodb://db.example.com/mydb')?.port).toBe(27017);
  });

  it('reads a replica-set seed list and reports the hosts it cannot carry', () => {
    // The comma is legal MongoDB and illegal to `new URL()`, so the parse must not throw, and
    // `applyParsedUri` must not return on a null with nothing shown.
    const parsed = parseMongoUri(
      'mongodb://a.example.com:27017,b.example.com:27018/db?replicaSet=rs0'
    );
    expect(parsed?.host).toBe('a.example.com');
    expect(parsed?.port).toBe(27017);
    expect(parsed?.additionalHosts).toEqual(['b.example.com:27018']);
    expect(parsed?.replicaSetName).toBe('rs0');
    expect(parsed?.connectionType).toBe('replica-set');
    expect(parsed?.defaultDatabase).toBe('db');
  });

  it('keeps credentials in front of a seed list', () => {
    const parsed = parseMongoUri('mongodb://bob:p%40ss@a:27017,b:27017/shop?replicaSet=rs0');
    expect(parsed?.username).toBe('bob');
    expect(parsed?.password).toBe('p@ss');
    expect(parsed?.host).toBe('a');
    expect(parsed?.additionalHosts).toEqual(['b:27017']);
  });

  it('reports no additional hosts for an ordinary single-host URI', () => {
    expect(parseMongoUri('mongodb://localhost:27017')?.additionalHosts).toEqual([]);
  });

  it('keeps params the form has no field for, so a round trip does not drop them', () => {
    const parsed = parseMongoUri(
      'mongodb://host:27017/?retryWrites=true&w=majority&authSource=admin'
    );
    // `authSource` IS modelled, so it is not repeated in extraParams.
    expect(parsed?.extraParams).toBe('retryWrites=true&w=majority');
    expect(parsed?.authSource).toBe('admin');
  });

  it('url-encodes the extra params it collects', () => {
    expect(parseMongoUri('mongodb://host:27017/?appName=my app')?.extraParams).toBe(
      'appName=my%20app'
    );
  });

  it('infers authSource from the path database, and admin only when the path is empty', () => {
    expect(parseMongoUri('mongodb://bob:pw@host:27017')?.authSource).toBe('admin');
    expect(parseMongoUri('mongodb://bob:pw@host:27017/')?.authSource).toBe('admin');
    // The driver's own rule. Defaulting this to `admin` would make a URI → fields → URI round trip
    // rewrite the auth database, and the rewritten connection would then fail to authenticate.
    expect(parseMongoUri('mongodb://bob:pw@host:27017/mydb')?.authSource).toBe('mydb');
    expect(parseMongoUri('mongodb://bob:pw@host:27017/mydb?authSource=admin')?.authSource).toBe(
      'admin'
    );
    expect(parseMongoUri('mongodb://host:27017/mydb')?.authSource).toBe('');
    expect(parseMongoUri('mongodb://host:27017')?.authSource).toBe('');
  });

  it('reads sslAllowInvalidCertificates as well as the tls spelling', () => {
    expect(
      parseMongoUri('mongodb://host:27017/?sslAllowInvalidCertificates=true')
        ?.allowInvalidCertificates
    ).toBe(true);
  });
});

/**
 * `AWS_SESSION_TOKEN` is a credential, and `extraParams` is where unknown options go to be
 * rebuilt into the URI a form-mode save writes. Leaving the token there would send it back into
 * the string, where the sidecar strips it into `uriAwsSessionToken`, a field the AWS IAM
 * strategy does not read, so a temporary credential would fail to authenticate with nothing
 * saying why.
 */
describe('parseMongoUri and the AWS session token', () => {
  it('lifts the token out of the record and off extraParams', () => {
    const parsed = parseMongoUri(
      'mongodb://AKID:SECRET@host:27017/?authMechanism=MONGODB-AWS&authMechanismProperties=AWS_SESSION_TOKEN:FwoGZXIvExample'
    );
    expect(parsed?.awsSessionToken).toBe('FwoGZXIvExample');
    expect(parsed?.extraParams).not.toContain('AWS_SESSION_TOKEN');
    // The option held nothing else, so it does not come back at all: the driver refuses
    // `authMechanismProperties=` with no value.
    expect(parsed?.extraParams).not.toContain('authMechanismProperties');
  });

  it('keeps the entries beside it', () => {
    const parsed = parseMongoUri(
      'mongodb://user:pass@host:27017/?authMechanism=GSSAPI&authMechanismProperties=SERVICE_NAME:mongodb,AWS_SESSION_TOKEN:tok'
    );
    expect(parsed?.awsSessionToken).toBe('tok');
    expect(parsed?.extraParams).toContain('SERVICE_NAME');
    expect(parsed?.extraParams).not.toContain('AWS_SESSION_TOKEN');
  });

  it('matches the key without case, the way the record does', () => {
    const parsed = parseMongoUri(
      'mongodb://host:27017/?authMechanismProperties=aws_session_token:tok'
    );
    expect(parsed?.awsSessionToken).toBe('tok');
  });

  it('is empty for a URI that carries no token', () => {
    expect(parseMongoUri('mongodb://host:27017/?authMechanism=GSSAPI')?.awsSessionToken).toBe('');
  });
});

describe('buildUriFromForm', () => {
  it('builds basic URI with host and port', () => {
    expect(buildUriFromForm(uriForm())).toBe('mongodb://db.example.com:27017');
  });

  it('builds URI with defaultDatabase', () => {
    expect(buildUriFromForm(uriForm({ defaultDatabase: 'mydb' }))).toBe(
      'mongodb://db.example.com:27017/mydb'
    );
  });

  it('builds URI with username-password credentials', () => {
    expect(
      buildUriFromForm(
        uriForm({
          authMethod: 'username-password',
          username: 'admin',
          password: 'pass',
          authSource: 'admin'
        })
      )
    ).toBe('mongodb://admin:pass@db.example.com:27017?authSource=admin');
  });

  it('builds URI with SCRAM-SHA-256 mechanism', () => {
    expect(
      buildUriFromForm(
        uriForm({
          authMethod: 'scram-sha-256',
          username: 'admin',
          password: 'pass',
          authSource: 'admin'
        })
      )
    ).toBe(
      'mongodb://admin:pass@db.example.com:27017?authSource=admin&authMechanism=SCRAM-SHA-256'
    );
  });

  it('builds URI with SCRAM-SHA-1 mechanism', () => {
    expect(
      buildUriFromForm(
        uriForm({
          authMethod: 'scram-sha-1',
          username: 'admin',
          password: 'pass',
          authSource: 'admin'
        })
      )
    ).toBe('mongodb://admin:pass@db.example.com:27017?authSource=admin&authMechanism=SCRAM-SHA-1');
  });

  it('builds URI with replicaSet parameter', () => {
    expect(
      buildUriFromForm(uriForm({ connectionType: 'replica-set', replicaSetName: 'rs0' }))
    ).toBe('mongodb://db.example.com:27017?replicaSet=rs0');
  });

  it('builds URI with ssl parameter', () => {
    expect(buildUriFromForm(uriForm({ sslEnabled: true }))).toBe(
      'mongodb://db.example.com:27017?ssl=true'
    );
  });

  it('builds URI with ssl and tlsAllowInvalidCertificates', () => {
    expect(buildUriFromForm(uriForm({ sslEnabled: true, allowInvalidCertificates: true }))).toBe(
      'mongodb://db.example.com:27017?ssl=true&tlsAllowInvalidCertificates=true'
    );
  });

  it('encodes special characters in username and password', () => {
    expect(
      buildUriFromForm(
        uriForm({
          authMethod: 'username-password',
          username: 'user@domain',
          password: 'p@ss:word',
          authSource: 'admin'
        })
      )
    ).toBe('mongodb://user%40domain:p%40ss%3Aword@db.example.com:27017?authSource=admin');
  });

  it('omits the port for an SRV host', () => {
    expect(buildUriFromForm(uriForm({ srvMode: true }))).toBe('mongodb+srv://db.example.com');
  });

  it('omits the password separator when only a username is set', () => {
    expect(
      buildUriFromForm(
        uriForm({ authMethod: 'username-password', username: 'admin', authSource: '' })
      )
    ).toBe('mongodb://admin@db.example.com:27017');
  });

  it('drops credentials entirely for a non-credential auth method', () => {
    expect(buildUriFromForm(uriForm({ authMethod: 'x509', username: 'admin' }))).toBe(
      'mongodb://db.example.com:27017'
    );
  });

  it('appends extraParams last, after every modelled param', () => {
    expect(
      buildUriFromForm(uriForm({ sslEnabled: true, extraParams: 'retryWrites=true&w=majority' }))
    ).toBe('mongodb://db.example.com:27017?ssl=true&retryWrites=true&w=majority');
  });

  it('round-trips a URI through parse and rebuild', () => {
    const original =
      'mongodb://admin:pass@db.example.com:27018/shop?authSource=admin&replicaSet=rs0&retryWrites=true';
    const parsed = parseMongoUri(original);
    expect(parsed).not.toBeNull();
    expect(
      buildUriFromForm({
        srvMode: parsed!.isSrv,
        authMethod: parsed!.authMethod,
        username: parsed!.username,
        password: parsed!.password,
        host: parsed!.host,
        port: parsed!.port,
        defaultDatabase: parsed!.defaultDatabase,
        authSource: parsed!.authSource,
        connectionType: parsed!.connectionType,
        replicaSetName: parsed!.replicaSetName,
        sslEnabled: parsed!.sslEnabled,
        allowInvalidCertificates: parsed!.allowInvalidCertificates,
        extraParams: parsed!.extraParams
      })
    ).toBe(original);
  });
});

describe('endpointKey', () => {
  const form = snapshot({
    connectionMode: 'form',
    host: 'db.example.com',
    port: 27017,
    authMethod: 'username-password',
    username: 'app',
    password: 'typed'
  });

  it('is one key for the fields and for the string they build, password or not', () => {
    const uri = buildUriFromForm({ ...form });
    expect(endpointKey({ ...form, connectionMode: 'uri', uri })).toBe(endpointKey(form));
    expect(endpointKey({ ...form, password: '' })).toBe(endpointKey(form));
  });

  it('changes with the host, the user, an option and the replica-set settings', () => {
    const base = endpointKey(form);
    expect(endpointKey({ ...form, host: 'other' })).not.toBe(base);
    expect(endpointKey({ ...form, username: 'other' })).not.toBe(base);
    expect(endpointKey({ ...form, extraParams: 'retryWrites=false' })).not.toBe(base);
    expect(endpointKey({ ...form, readPreference: 'secondary' })).not.toBe(base);
  });

  it('a string that does not parse is compared as typed, without its password', () => {
    const odd = snapshot({ connectionMode: 'uri', uri: 'not a uri' });
    expect(endpointKey(odd)).toBe(endpointKey({ ...odd }));
    expect(endpointKey(odd)).not.toBe(endpointKey({ ...odd, uri: 'still not a uri' }));
  });
});

describe('generateConnectionName', () => {
  const base = {
    connectionMode: 'uri' as const,
    uri: 'mongodb://localhost:27017',
    host: 'localhost',
    port: 27017,
    defaultDatabase: '',
    existingNames: new Set<string>()
  };

  it('names a default-port connection after its host alone', () => {
    expect(generateConnectionName(base)).toBe('localhost');
  });

  it('appends a non-default port', () => {
    expect(generateConnectionName({ ...base, uri: 'mongodb://db.example.com:27018' })).toBe(
      'db.example.com:27018'
    );
  });

  it('appends the default database', () => {
    expect(generateConnectionName({ ...base, uri: 'mongodb://localhost:27017/shop' })).toBe(
      'localhost/shop'
    );
  });

  it('reads the form fields in form mode instead of parsing the URI', () => {
    expect(
      generateConnectionName({
        ...base,
        connectionMode: 'form',
        uri: 'mongodb://ignored:27017',
        host: 'db.example.com',
        port: 27018,
        defaultDatabase: 'shop'
      })
    ).toBe('db.example.com:27018/shop');
  });

  it('falls back to localhost:27017 when the URI cannot be parsed', () => {
    expect(generateConnectionName({ ...base, uri: 'garbage' })).toBe('localhost');
  });

  it('falls back to localhost when form mode has an empty host', () => {
    expect(generateConnectionName({ ...base, connectionMode: 'form', host: '', port: 0 })).toBe(
      'localhost'
    );
  });

  it('deduplicates with a counter that starts at 2 and keeps counting', () => {
    expect(generateConnectionName({ ...base, existingNames: new Set(['localhost']) })).toBe(
      'localhost (2)'
    );
    expect(
      generateConnectionName({
        ...base,
        existingNames: new Set(['localhost', 'localhost (2)', 'localhost (3)'])
      })
    ).toBe('localhost (4)');
  });
});

describe('autocomplete options', () => {
  it('offers every database, described by its collection count', () => {
    expect(databaseAutocompleteOptions(DATABASES, [])).toEqual([
      { value: 'shop', label: 'shop', description: '2 collections' },
      { value: 'analytics', label: 'analytics', description: '1 collections' }
    ]);
  });

  it('hides databases already in the list being edited', () => {
    expect(databaseAutocompleteOptions(DATABASES, ['shop'])).toEqual([
      { value: 'analytics', label: 'analytics', description: '1 collections' }
    ]);
  });

  it('flattens collections across databases, described by their database', () => {
    expect(collectionAutocompleteOptions(DATABASES, [])).toEqual([
      { value: 'orders', label: 'orders', description: 'shop' },
      { value: 'users', label: 'users', description: 'shop' },
      { value: 'events', label: 'events', description: 'analytics' }
    ]);
  });

  it('hides collections already in the list being edited', () => {
    expect(collectionAutocompleteOptions(DATABASES, ['orders', 'events'])).toEqual([
      { value: 'users', label: 'users', description: 'shop' }
    ]);
  });

  it('returns nothing when the connection has no databases yet', () => {
    expect(databaseAutocompleteOptions(undefined, [])).toEqual([]);
    expect(collectionAutocompleteOptions(undefined, [])).toEqual([]);
  });
});

describe('timeoutMsFromSecondsInput', () => {
  it('converts seconds to milliseconds', () => {
    expect(timeoutMsFromSecondsInput('45')).toBe(45_000);
    expect(timeoutMsFromSecondsInput(30)).toBe(30_000);
  });

  it('clamps to the 1-3600s bounds the field advertises', () => {
    expect(timeoutMsFromSecondsInput('5000')).toBe(3_600_000);
    expect(timeoutMsFromSecondsInput('0')).toBe(1000);
    expect(timeoutMsFromSecondsInput('-10')).toBe(1000);
    expect(timeoutMsFromSecondsInput('3600')).toBe(3_600_000);
    expect(timeoutMsFromSecondsInput('1')).toBe(1000);
  });

  it('lands on the minimum for an emptied field', () => {
    // `Number('')` is 0, which the clamp lifts to the minimum. The field cannot be left holding
    // nothing, and the minimum is an answer the driver can actually use.
    expect(timeoutMsFromSecondsInput('')).toBe(1000);
  });

  it('never yields NaN, which the inline version could', () => {
    // A naive `Math.max(1000, Math.min(3600000, Number(v) * 1000))` returns NaN for a non-numeric
    // value, because `Math.max(1000, NaN)` is NaN, and the NaN would become the connection's
    // timeout. A `type="number"` input makes that hard to reach from the UI, so only a test catches
    // it.
    expect(timeoutMsFromSecondsInput('abc')).toBe(1000);
    expect(timeoutMsFromSecondsInput(Number.NaN)).toBe(1000);
  });

  it('sends an infinite value to the ceiling, not the floor', () => {
    // The NaN guard is deliberately NaN-only for this: `1e999` parses to Infinity and the clamp
    // answers 3600s.
    expect(timeoutMsFromSecondsInput('1e999')).toBe(3_600_000);
    expect(timeoutMsFromSecondsInput(Number.NEGATIVE_INFINITY)).toBe(1000);
  });
});

describe('constants', () => {
  it('exports 12 preset colors', () => {
    expect(PRESET_COLORS).toHaveLength(12);
    for (const color of PRESET_COLORS) {
      expect(color).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });
});

describe('MONGODB-OIDC in the connection string', () => {
  it('maps the mechanism to the OIDC method, with the username as the hint', () => {
    const parsed = parseMongoUri(
      'mongodb://alice@db.example.com:27026/?authMechanism=MONGODB-OIDC'
    );
    expect(parsed).toMatchObject({
      authMethod: 'oidc',
      username: 'alice',
      password: '',
      oidcMachineSignIn: false,
      extraParams: ''
    });
    expect(parseMongoUri('mongodb://h:1/?authMechanism=MONGODB-OIDC')?.authMethod).toBe('oidc');
  });

  it('marks a machine sign-in and leaves its ENVIRONMENT and TOKEN_RESOURCE out', () => {
    const parsed = parseMongoUri(
      'mongodb+srv://c.example.net/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:azure,TOKEN_RESOURCE:api%3A%2F%2Fx,OTHER:1'
    );
    expect(parsed?.authMethod).toBe('oidc');
    expect(parsed?.oidcMachineSignIn).toBe(true);
    expect(parsed?.extraParams).toBe('authMechanismProperties=OTHER:1');
  });

  it('builds the mechanism and the hint, and never a password or an auth database', () => {
    expect(
      buildUriFromForm(
        uriForm({ authMethod: 'oidc', username: 'alice', password: 'pw', authSource: 'admin' })
      )
    ).toBe('mongodb://alice@db.example.com:27017?authMechanism=MONGODB-OIDC');
    expect(buildUriFromForm(uriForm({ authMethod: 'oidc', username: '' }))).toBe(
      'mongodb://db.example.com:27017?authMechanism=MONGODB-OIDC'
    );
  });

  it('round trips: the built string parses back to the same method and hint', () => {
    const built = buildUriFromForm(uriForm({ authMethod: 'oidc', username: 'bob@corp.example' }));
    const parsed = parseMongoUri(built);
    expect(parsed?.authMethod).toBe('oidc');
    expect(parsed?.username).toBe('bob@corp.example');
    expect(
      buildUriFromForm(
        uriForm({ authMethod: parsed!.authMethod, username: parsed!.username, password: '' })
      )
    ).toBe(built);
  });
});
