import { describe, expect, it } from 'bun:test';
import {
  fromMongoProfileInput,
  MONGO_SECRET_FIELDS,
  type MongoProfileInput,
  toMongoProfileInput
} from '@shared/providers/mongodb/mongoProfileInput';
import { mongoProfileInputSchema } from '@sidecar/providers/profile/profileInputSchema';

/**
 * The v2 MongoDB profile input and its mapping from and to the modal's payload. The mapping must
 * lose nothing, or a secret rule of the row codec would decide on a different payload than before.
 */

const PAYLOADS = {
  'URI mode with a password': {
    name: 'Prod',
    uri: 'mongodb://app:hunter2@db.example:27017/?replicaSet=rs0',
    connectionMode: 'uri' as const,
    authMethod: 'none' as const,
    password: 'hunter2',
    savePassword: true
  },
  'form mode, every field': {
    name: 'Everything',
    uri: 'mongodb://db.example:27017',
    color: '#ff0000',
    timeout: 9000,
    dbFilterMode: 'allow' as const,
    filteredDatabases: ['shop'],
    collectionFilterMode: 'ignore' as const,
    filteredCollections: [],
    connectionMode: 'form' as const,
    sshConfig: {
      enabled: true,
      host: 'bastion',
      port: 22,
      username: 'tunnel',
      authMethod: 'password' as const,
      password: 'ssh-secret'
    },
    sslConfig: { enabled: true, allowInvalidCertificates: false, caCertificatePath: '/ca.pem' },
    authMethod: 'aws-iam' as const,
    authSource: '$external',
    username: 'app',
    savePassword: false,
    x509CertificatePath: '/cert.pem',
    x509CertificatePassphrase: '',
    ldapUsername: 'ldap-user',
    kerberosServiceName: 'mongodb',
    kerberosCredentialCache: '/tmp/krb5cc',
    kerberosCanonicalizeHostName: 'forward' as const,
    awsAccessKeyId: 'AKIA',
    awsSecretAccessKey: 'aws-secret',
    awsSessionToken: 'aws-token',
    connectionType: 'replica-set' as const,
    replicaSetName: 'rs0',
    readPreference: 'secondary' as const,
    resultCap: 500,
    autoExplain: true,
    autoRunOnOpen: false,
    stageEdits: true,
    autoSchemaAnalysis: 'off' as const,
    storeResultDocs: 'on' as const,
    schemaSampleSize: 100 as const,
    writeProtection: { enabled: true, protectedDatabases: ['shop'], protectedCollections: [] },
    host: 'db.example',
    port: 27017,
    defaultDatabase: 'shop'
  },
  'only a name and a URI': { name: 'Bare', uri: 'mongodb://localhost:27017' }
};

describe('the modal payload and the strict input', () => {
  for (const [name, payload] of Object.entries(PAYLOADS)) {
    it(`${name}: maps to a valid input and back with nothing lost`, () => {
      const input = toMongoProfileInput(payload);

      expect(mongoProfileInputSchema.safeParse(input).success).toBe(true);
      expect(fromMongoProfileInput(input)).toEqual(payload);
    });
  }

  it('an absent secret is keep, an empty one is clear, a value is set', () => {
    const input = toMongoProfileInput(PAYLOADS['form mode, every field']);

    expect(input.secrets).toEqual({
      password: { action: 'keep' },
      sshPassword: { action: 'set', value: 'ssh-secret', persist: true },
      x509CertificatePassphrase: { action: 'clear' },
      awsSecretAccessKey: { action: 'set', value: 'aws-secret', persist: true },
      awsSessionToken: { action: 'set', value: 'aws-token', persist: true }
    });
    expect(Object.keys(input.secrets)).toEqual([...MONGO_SECRET_FIELDS]);
  });

  it('a password follows the save-password setting: a test of an unsaved one is a session secret', () => {
    const test = toMongoProfileInput({
      name: 'T',
      uri: 'mongodb://h',
      password: 'typed',
      savePassword: false
    });

    expect(test.secrets.password).toEqual({ action: 'set', value: 'typed', persist: false });
    expect(mongoProfileInputSchema.safeParse(test).success).toBe(true);
  });

  it("the form's 'default' spelling is not set", () => {
    const input = toMongoProfileInput({
      name: 'D',
      uri: 'mongodb://h',
      autoSchemaAnalysis: 'default',
      schemaSampleSize: 'default',
      storeResultDocs: 'default'
    });

    expect([
      input.native.autoSchemaAnalysis,
      input.native.schemaSampleSize,
      input.storeResultDocs
    ]).toEqual([null, null, null]);
  });

  it('the option-borne passwords and the URI session token never enter the input', () => {
    const input = toMongoProfileInput({
      name: 'P',
      uri: 'mongodb://h',
      proxyPassword: 'proxy',
      tlsCertificateKeyFilePassword: 'tls',
      uriAwsSessionToken: 'token'
    });

    expect(JSON.stringify(input)).not.toMatch(/proxy|tls|token/);
  });
});

describe('the strict input schema', () => {
  const valid = (): MongoProfileInput => toMongoProfileInput(PAYLOADS['form mode, every field']);
  const refused = (input: unknown) => mongoProfileInputSchema.safeParse(input).success === false;

  /**
   * Every object of the input, as a path from the root. Each case below edits the object at one
   * path, so a level that is not strict, or a field that is optional, fails its own row.
   */
  const OBJECTS: readonly (readonly string[])[] = [
    [],
    ['writeProtection'],
    ['native'],
    ['native', 'filter'],
    ['native', 'ssh'],
    ['native', 'ssl'],
    ['native', 'auth'],
    ['secrets'],
    ['secrets', 'password'],
    ['secrets', 'sshPassword'],
    ['secrets', 'x509CertificatePassphrase']
  ];

  /** A copy of `input` with the object at `path` replaced by `change(it)`. */
  function edited(
    input: MongoProfileInput,
    path: readonly string[],
    change: (object: Record<string, unknown>) => Record<string, unknown>
  ): unknown {
    if (path.length === 0) return change(input as unknown as Record<string, unknown>);
    const [head, ...rest] = path as [string, ...string[]];
    const parent = input as unknown as Record<string, unknown>;
    return {
      ...parent,
      [head]: edited(parent[head] as MongoProfileInput, rest, change)
    };
  }

  it('the base input holds a value at every object path, so each row below edits something', () => {
    for (const path of OBJECTS) {
      let object: unknown = valid();
      for (const key of path) object = (object as Record<string, unknown>)[key];
      expect({ path, isObject: typeof object === 'object' && object !== null }).toEqual({
        path,
        isObject: true
      });
    }
  });

  it('refuses an unknown key at every level', () => {
    for (const path of OBJECTS) {
      expect({
        path,
        refused: refused(edited(valid(), path, (o) => ({ ...o, extra: 1 })))
      }).toEqual({ path, refused: true });
    }
  });

  it('refuses each object with any one of its fields missing', () => {
    for (const path of OBJECTS) {
      let object: unknown = valid();
      for (const key of path) object = (object as Record<string, unknown>)[key];
      for (const field of Object.keys(object as object)) {
        // The one optional field: an input from before the setting existed means off.
        if (path.join('.') === 'native' && field === 'stageEdits') continue;
        // The child rules: absent keeps the stored ones, so a form with no field for them saves.
        if (path.join('.') === 'native.filter' && field === 'childFilters') continue;
        const without = edited(valid(), path, (o) => {
          const { [field]: _gone, ...rest } = o;
          return rest;
        });
        expect({ path, field, refused: refused(without) }).toEqual({ path, field, refused: true });
      }
    }
  });

  it('Stage edits may be left out, which is off; only true is on', () => {
    const { stageEdits: _gone, ...native } = valid().native;
    const parsed = mongoProfileInputSchema.safeParse({ ...valid(), native });
    expect(parsed.success && parsed.data.native.stageEdits).toBeNull();
    const off = toMongoProfileInput({ name: 'A', uri: 'mongodb://a', stageEdits: false });
    expect(off.native.stageEdits).toBeNull();
    expect(fromMongoProfileInput(off)).toEqual({ name: 'A', uri: 'mongodb://a' });
  });

  it('refuses a missing field: null stands for "not set", absence means nothing', () => {
    const { color: _color, ...noColor } = valid();
    expect(refused(noColor)).toBe(true);
    const { timeout: _timeout, ...native } = valid().native;
    expect(refused({ ...valid(), native })).toBe(true);
  });

  it('refuses an empty set, a persist that disagrees with save-password, and a session secret other than the password', () => {
    const base = valid();
    expect(
      refused({
        ...base,
        secrets: { ...base.secrets, password: { action: 'set', value: '', persist: false } }
      })
    ).toBe(true);
    // savePassword is false here, so a stored password contradicts it.
    expect(
      refused({
        ...base,
        secrets: { ...base.secrets, password: { action: 'set', value: 'p', persist: true } }
      })
    ).toBe(true);
    expect(
      refused({
        ...base,
        secrets: {
          ...base.secrets,
          awsSecretAccessKey: { action: 'set', value: 'k', persist: false }
        }
      })
    ).toBe(true);
  });

  it('refuses an SSH password with no SSH configuration, and protected collections with no protection', () => {
    const base = valid();
    expect(refused({ ...base, native: { ...base.native, ssh: null } })).toBe(true);
    expect(
      refused({
        ...base,
        writeProtection: null,
        native: { ...base.native, protectedCollections: ['a'] }
      })
    ).toBe(true);
    // Each alone is accepted.
    const noSsh = {
      ...base,
      native: { ...base.native, ssh: null },
      secrets: { ...base.secrets, sshPassword: { action: 'keep' as const } }
    };
    expect(refused(noSsh)).toBe(false);
  });
});
