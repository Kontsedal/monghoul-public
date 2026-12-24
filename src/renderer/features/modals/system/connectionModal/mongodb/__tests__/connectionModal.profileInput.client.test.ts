/**
 * The strict input the connection modal saves and tests: every field in the spelling the row codec
 * stores, and one intent per secret. An empty box keeps the stored secret, a typed value sets it,
 * and a cleared box clears it.
 */
import type { ConnectionFormSnapshot } from '@renderer/features/modals/system/connectionModal/connectionModal.helpers';
import {
  buildProfileInput,
  changesDisplayOnly
} from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.profileInput';
import type { MongoSecretField } from '@shared/providers/mongodb/mongoProfileInput';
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
    autoRunOnOpen: true,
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

const NONE_CLEARED: ReadonlySet<MongoSecretField> = new Set();
const cleared = (...fields: MongoSecretField[]) => new Set(fields);
const build = (
  over: Partial<ConnectionFormSnapshot> = {},
  clears: ReadonlySet<MongoSecretField> = NONE_CLEARED,
  name?: string
) => buildProfileInput(snapshot(over), clears, name);

/** A form-mode username and password connection, the commonest edit. */
const FORM: Partial<ConnectionFormSnapshot> = {
  connectionMode: 'form',
  host: 'db.example.com',
  authMethod: 'username-password',
  username: 'app'
};

describe('URI mode', () => {
  it('a password typed into the string leaves it and becomes the set, persisted while Save password is on', () => {
    const input = build({ uri: 'mongodb://app:s3cret@db.example.com:27017/shop' });
    expect(input.native.uri).toBe('mongodb://app@db.example.com:27017/shop');
    expect(input.secrets.password).toEqual({ action: 'set', value: 's3cret', persist: true });
    expect(input.native.auth.authMethod).toBe('none');
    expect(input.native.auth.savePassword).toBe(true);
  });

  it('with Save password off, the typed password is held for the session only', () => {
    const input = build({ uri: 'mongodb://app:s3cret@db.example.com', savePassword: false });
    expect(input.native.uri).toBe('mongodb://app@db.example.com');
    expect(input.secrets.password).toEqual({ action: 'set', value: 's3cret', persist: false });
    expect(input.native.auth.savePassword).toBe(false);
  });

  it('a string with no password keeps the stored one, and Clear clears it', () => {
    expect(build({ uri: 'mongodb://app@db.example.com' }).secrets.password).toEqual({
      action: 'keep'
    });
    expect(
      build({ uri: 'mongodb://app@db.example.com' }, cleared('password')).secrets.password
    ).toEqual({ action: 'clear' });
  });

  it('carries no form authentication field: the string describes it', () => {
    const input = build({
      uri: 'mongodb://db.example.com',
      authMethod: 'x509',
      x509CertificatePath: '/c.pem',
      x509Passphrase: 'pp',
      host: 'other',
      defaultDatabase: 'x'
    });
    expect(input.native.auth.x509CertificatePath).toBeNull();
    expect(input.secrets.x509CertificatePassphrase).toEqual({ action: 'keep' });
    expect([input.native.host, input.native.port, input.native.defaultDatabase]).toEqual([
      null,
      null,
      null
    ]);
  });
});

describe('form mode', () => {
  it('builds the URI without the password, and the box is the set', () => {
    const input = build({ ...FORM, password: 'pw' });
    expect(input.native.uri).not.toContain('pw');
    expect(input.native.uri).toContain('app@db.example.com');
    expect(input.secrets.password).toEqual({ action: 'set', value: 'pw', persist: true });
    expect([input.native.auth.username, input.native.auth.authSource]).toEqual(['app', 'admin']);
  });

  it('an empty box keeps the stored password, a cleared one clears it', () => {
    expect(build(FORM).secrets.password).toEqual({ action: 'keep' });
    expect(build(FORM, cleared('password')).secrets.password).toEqual({ action: 'clear' });
  });

  it('a typed value wins over a Clear, because Clear empties the box first', () => {
    expect(build({ ...FORM, password: 'new' }, cleared('password')).secrets.password).toEqual({
      action: 'set',
      value: 'new',
      persist: true
    });
  });

  it('Save password off makes a typed password session-only', () => {
    expect(build({ ...FORM, password: 'pw', savePassword: false }).secrets.password).toEqual({
      action: 'set',
      value: 'pw',
      persist: false
    });
  });

  it('a method with no password sends no username and keeps the password intent', () => {
    const input = build({ ...FORM, authMethod: 'none', password: 'left-over' });
    expect(input.secrets.password).toEqual({ action: 'keep' });
    expect([input.native.auth.username, input.native.auth.savePassword]).toEqual([null, null]);
  });

  it('SCRAM-SHA-1 and SCRAM-SHA-256 send the username, the auth source and the password', () => {
    for (const authMethod of ['scram-sha-1', 'scram-sha-256'] as const) {
      const input = build({ ...FORM, authMethod, password: 'pw' });
      expect([input.native.auth.username, input.native.auth.authSource]).toEqual(['app', 'admin']);
      expect(input.secrets.password).toEqual({ action: 'set', value: 'pw', persist: true });
    }
  });

  it('LDAP takes the password box, persisted, and its own username', () => {
    const input = build({ ...FORM, authMethod: 'ldap', ldapUsername: 'cn=app', password: 'lp' });
    expect(input.secrets.password).toEqual({ action: 'set', value: 'lp', persist: true });
    expect([input.native.auth.ldapUsername, input.native.auth.username]).toEqual(['cn=app', null]);
  });
});

describe('the enterprise methods', () => {
  it('X.509: the path, and the passphrase as an intent', () => {
    const typed = build({
      ...FORM,
      authMethod: 'x509',
      x509CertificatePath: '/c.pem',
      x509Passphrase: 'pp'
    });
    expect(typed.native.auth.x509CertificatePath).toBe('/c.pem');
    expect(typed.secrets.x509CertificatePassphrase).toEqual({
      action: 'set',
      value: 'pp',
      persist: true
    });
    expect(
      build({ ...FORM, authMethod: 'x509' }, cleared('x509CertificatePassphrase')).secrets
        .x509CertificatePassphrase
    ).toEqual({ action: 'clear' });
  });

  it('Kerberos: the service and cache; the canonicalization only when chosen', () => {
    const base = { ...FORM, authMethod: 'kerberos' as const, kerberosCredentialCache: '/cc' };
    expect(build(base).native.auth).toMatchObject({
      kerberosServiceName: 'mongodb',
      kerberosCredentialCache: '/cc',
      kerberosCanonicalizeHostName: null
    });
    expect(
      build({ ...base, kerberosCanonicalizeHostName: 'forward' }).native.auth
        .kerberosCanonicalizeHostName
    ).toBe('forward');
    expect(
      build({ ...FORM, kerberosCanonicalizeHostName: 'forward' }).native.auth
        .kerberosCanonicalizeHostName
    ).toBeNull();
  });

  it('AWS IAM: the key ID, and the secret and token as intents', () => {
    const input = build(
      {
        ...FORM,
        authMethod: 'aws-iam',
        awsAccessKeyId: 'AKIA',
        awsSecretAccessKey: 'sk'
      },
      cleared('awsSessionToken')
    );
    expect(input.native.auth.awsAccessKeyId).toBe('AKIA');
    expect(input.secrets.awsSecretAccessKey).toEqual({ action: 'set', value: 'sk', persist: true });
    expect(input.secrets.awsSessionToken).toEqual({ action: 'clear' });
    // A typed session token is its set.
    expect(
      build({ ...FORM, authMethod: 'aws-iam', awsSessionToken: 'tok' }).secrets.awsSessionToken
    ).toEqual({ action: 'set', value: 'tok', persist: true });
  });

  it('another method keeps their secrets and sends none of their fields', () => {
    const input = build({
      ...FORM,
      awsSecretAccessKey: 'sk',
      x509Passphrase: 'pp',
      awsAccessKeyId: 'AKIA'
    });
    expect([
      input.secrets.awsSecretAccessKey,
      input.secrets.x509CertificatePassphrase,
      input.native.auth.awsAccessKeyId
    ]).toEqual([{ action: 'keep' }, { action: 'keep' }, null]);
  });
});

describe('SSH and TLS', () => {
  const ssh = {
    sshEnabled: true,
    sshHost: 'jump',
    sshUsername: 'u',
    sshPassword: 'sp',
    sshPrivateKeyPath: '/k'
  };

  it('a password hop sends the password as the set and no key path', () => {
    const input = build(ssh);
    expect(input.native.ssh).toEqual({
      enabled: true,
      host: 'jump',
      port: 22,
      username: 'u',
      authMethod: 'password',
      privateKeyPath: null
    });
    expect(input.secrets.sshPassword).toEqual({ action: 'set', value: 'sp', persist: true });
  });

  it('a key hop sends the path and keeps the password intent', () => {
    const input = build({ ...ssh, sshAuthMethod: 'privateKey' });
    expect(input.native.ssh?.privateKeyPath).toBe('/k');
    expect(input.secrets.sshPassword).toEqual({ action: 'keep' });
  });

  it('SSH off sends no hop; a cleared SSH password clears', () => {
    expect(build({ sshPassword: 'sp' }).native.ssh).toBeNull();
    expect(build({ ...ssh, sshPassword: '' }, cleared('sshPassword')).secrets.sshPassword).toEqual({
      action: 'clear'
    });
  });

  it('TLS: the CA path, or null for an empty one; nothing when off', () => {
    expect(
      build({ sslEnabled: true, caCertificatePath: '/ca.pem', allowInvalidCertificates: true })
        .native.ssl
    ).toEqual({ enabled: true, allowInvalidCertificates: true, caCertificatePath: '/ca.pem' });
    expect(build({ sslEnabled: true }).native.ssl?.caCertificatePath).toBeNull();
    expect(build({ caCertificatePath: '/ca.pem' }).native.ssl).toBeNull();
  });
});

describe('the other settings, in the stored spelling', () => {
  it('replica set fields only for a replica set', () => {
    const rs = build({
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'secondary'
    });
    expect([rs.native.replicaSetName, rs.native.readPreference]).toEqual(['rs0', 'secondary']);
    const direct = build({ replicaSetName: 'rs0', readPreference: 'secondary' });
    expect([direct.native.replicaSetName, direct.native.readPreference]).toEqual([null, null]);
  });

  it('write protection: its lists or null, and nothing when off', () => {
    const on = build({
      writeProtectionEnabled: true,
      protectedDatabases: ['a'],
      protectedCollections: ['c']
    });
    expect(on.writeProtection).toEqual({ enabled: true, protectedDatabases: ['a'] });
    expect(on.native.protectedCollections).toEqual(['c']);
    const empty = build({ writeProtectionEnabled: true });
    expect([empty.writeProtection?.protectedDatabases, empty.native.protectedCollections]).toEqual([
      null,
      null
    ]);
    const off = build({ protectedDatabases: ['a'], protectedCollections: ['c'] });
    expect([off.writeProtection, off.native.protectedCollections]).toEqual([null, null]);
  });

  it('the name, the color, the cap and the run defaults', () => {
    expect(build({ name: 'Field' }, NONE_CLEARED, 'Effective').name).toBe('Effective');
    expect(build({ name: 'Field' }).name).toBe('Field');
    expect([build({ color: '  ' }).color, build({ color: '#f00' }).color]).toEqual([null, '#f00']);
    expect(build({ resultCap: 0 }).native.resultCap).toBeNull();
    const defaults = build();
    expect([defaults.native.autoExplain, defaults.native.autoRunOnOpen]).toEqual([null, null]);
    // Both run settings are on by default; an off is stored as false.
    const changed = build({ autoExplain: false, autoRunOnOpen: false });
    expect([changed.native.autoExplain, changed.native.autoRunOnOpen]).toEqual([false, false]);
  });

  it('Stage edits is off by default, and an on is stored as true', () => {
    expect(build().native.stageEdits).toBeNull();
    expect(build({ stageEdits: true }).native.stageEdits).toBe(true);
  });

  it("the three overrides are null while they say 'default'", () => {
    const input = build();
    expect([
      input.storeResultDocs,
      input.native.autoSchemaAnalysis,
      input.native.schemaSampleSize
    ]).toEqual([null, null, null]);
    const set = build({ storeResultDocs: 'off', autoSchemaAnalysis: 'on', schemaSampleSize: 500 });
    expect([
      set.storeResultDocs,
      set.native.autoSchemaAnalysis,
      set.native.schemaSampleSize
    ]).toEqual(['off', 'on', 500]);
  });

  it('the filter lists, the child rules and the timeout pass straight through', () => {
    const childFilters = [{ path: ['shop'], mode: 'ignore' as const, names: ['logs'] }];
    const input = build({
      dbFilterMode: 'allow',
      filteredDatabases: ['shop'],
      childFilters,
      timeoutMs: 5000
    });
    expect(input.native.filter).toEqual({
      dbFilterMode: 'allow',
      filteredDatabases: ['shop'],
      collectionFilterMode: 'ignore',
      filteredCollections: [],
      childFilters
    });
    // The form's rules win: an empty list removes the stored ones.
    expect(build({}).native.filter.childFilters).toEqual([]);
    expect(input.native.timeout).toBe(5000);
  });
});

describe('changesDisplayOnly', () => {
  const base = build({ ...FORM, name: 'Prod', color: '#f00' });

  it('true for a change of the name or the color, or no change', () => {
    expect(changesDisplayOnly(base, build({ ...FORM, name: 'Renamed', color: '#0f0' }))).toBe(true);
    expect(changesDisplayOnly(base, build({ ...FORM, name: 'Prod', color: '#f00' }))).toBe(true);
  });

  it('false once any other field changes', () => {
    expect(changesDisplayOnly(base, build({ ...FORM, name: 'Prod', timeoutMs: 1000 }))).toBe(false);
    expect(changesDisplayOnly(base, build({ ...FORM, name: 'Prod', host: 'other' }))).toBe(false);
  });

  it('false for a typed or a cleared secret', () => {
    expect(changesDisplayOnly(base, build({ ...FORM, name: 'Prod', password: 'pw' }))).toBe(false);
    expect(changesDisplayOnly(base, build({ ...FORM, name: 'Prod' }, cleared('password')))).toBe(
      false
    );
  });
});

describe('MONGODB-OIDC', () => {
  const OIDC: Partial<ConnectionFormSnapshot> = {
    connectionMode: 'form',
    host: 'db.example.com',
    authMethod: 'oidc',
    username: 'alice@example.com',
    authSource: 'admin'
  };

  it('sends the hint, the settings, no auth database and no password', () => {
    const input = build({
      ...OIDC,
      oidcRedirectUri: ' http://localhost:28000/callback ',
      oidcTrustServer: true,
      oidcStaySignedIn: false
    });
    expect(input.native.uri).toBe(
      'mongodb://alice%40example.com@db.example.com:27017?authMechanism=MONGODB-OIDC'
    );
    expect(input.native.auth).toMatchObject({
      authMethod: 'oidc',
      authSource: null,
      username: 'alice@example.com',
      savePassword: null,
      oidcRedirectUri: 'http://localhost:28000/callback',
      oidcTrustServer: true,
      oidcStaySignedIn: false
    });
    expect(input.secrets.password).toEqual({ action: 'keep' });
  });

  it('sends null for each default: the default address, no trust, stay signed in, no hint', () => {
    const input = build({ ...OIDC, username: '  ' });
    expect(input.native.auth).toMatchObject({
      username: null,
      oidcRedirectUri: null,
      oidcTrustServer: null,
      oidcStaySignedIn: null
    });
  });

  it('a password typed for another method is not sent; Clear still clears a stored one', () => {
    expect(build({ ...OIDC, password: 'left over' }).secrets.password).toEqual({ action: 'keep' });
    expect(build(OIDC, cleared('password')).secrets.password).toEqual({ action: 'clear' });
  });

  it('URI mode sends the settings for an OIDC string, and not for another string', () => {
    const settings = { oidcRedirectUri: 'http://127.0.0.1:28001/r', oidcStaySignedIn: false };
    const oidcString = build({
      ...settings,
      uri: 'mongodb://alice@db.example.com:27017/?authMechanism=MONGODB-OIDC'
    });
    expect(oidcString.native.auth).toMatchObject({
      authMethod: 'none',
      oidcRedirectUri: 'http://127.0.0.1:28001/r',
      oidcStaySignedIn: false
    });
    const plain = build({ ...settings, uri: 'mongodb://db.example.com:27017' });
    expect(plain.native.auth).toMatchObject({ oidcRedirectUri: null, oidcStaySignedIn: null });
  });

  it('another method sends none of the settings', () => {
    const input = build({ ...FORM, oidcTrustServer: true, oidcStaySignedIn: false });
    expect(input.native.auth).toMatchObject({
      oidcRedirectUri: null,
      oidcTrustServer: null,
      oidcStaySignedIn: null
    });
  });
});
