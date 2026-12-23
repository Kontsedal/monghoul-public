import { describe, expect, it } from 'bun:test';
import { sameStoredValue } from '@sidecar/connections/profileWrite';
import {
  encryptField,
  encryptSecretV2,
  secretAAD
} from '@sidecar/platform/secrets/fieldEncryption';
import { createSecretsContext } from '@sidecar/platform/secrets/secrets';
import * as schema from '@sidecar/platform/storage/schema';
import {
  bumpsMongoRevision,
  changesMongoClient,
  MONGODB_PROFILE_COLUMNS
} from '@sidecar/providers/profile/profileRevision';
import { TEST_DEVICE_ID, testKeyInfo, testRootKey } from '@tests/helpers/secrets';
import { getTableColumns } from 'drizzle-orm';

/**
 * The revision classes and the envelope rule behind "an identical save writes nothing".
 */

/** Columns a profile edit never writes: identity, order, timestamps, and the narrow writers' own. */
const NOT_EDITED = [
  'id',
  'providerId',
  'configRevision',
  'sortOrder',
  'createdAt',
  'updatedAt',
  'atlasConfig',
  'serverVersion',
  // Another provider's configuration: a MongoDB edit never writes them.
  'providerConfigVersion',
  'providerConfig'
];

describe('the revision classes', () => {
  it('every connections column an edit writes has a class, and only those', () => {
    const columns = Object.keys(getTableColumns(schema.connections)).filter(
      (column) => !NOT_EDITED.includes(column)
    );
    expect(Object.keys(MONGODB_PROFILE_COLUMNS).sort()).toEqual(columns.sort());
  });

  it('each column has its class (display, view or config)', () => {
    expect(MONGODB_PROFILE_COLUMNS).toEqual({
      name: 'display',
      color: 'display',
      filterConfig: 'view',
      autoSchemaAnalysis: 'view',
      schemaSampleSize: 'view',
      stageEdits: 'view',
      uri: 'config',
      connectionMode: 'config',
      host: 'config',
      port: 'config',
      defaultDatabase: 'config',
      connectionType: 'config',
      replicaSetName: 'config',
      readPreference: 'config',
      sshConfig: 'config',
      sslConfig: 'config',
      authConfig: 'config',
      timeout: 'config',
      resultCap: 'config',
      autoExplain: 'config',
      autoRunOnOpen: 'config',
      writeProtection: 'config',
      storeResultDocs: 'config'
    });
  });

  it('display and view columns keep the revision; any other, or an unknown one, raises it', () => {
    expect(bumpsMongoRevision(['name', 'color', 'filterConfig', 'schemaSampleSize'])).toBe(false);
    expect(bumpsMongoRevision([])).toBe(false);
    // Stage edits changes only what the window does with an edit (view).
    expect(bumpsMongoRevision(['stageEdits'])).toBe(false);
    expect(changesMongoClient(['stageEdits'])).toBe(false);
    expect(bumpsMongoRevision(['name', 'timeout'])).toBe(true);
    expect(bumpsMongoRevision(['aColumnALaterStageAdds'])).toBe(true);
  });
});

describe('sameStoredValue', () => {
  it('compares JSON by content, whatever the key order', () => {
    expect(sameStoredValue({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 })).toBe(true);
    expect(sameStoredValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameStoredValue([1, 2], [2, 1])).toBe(false);
  });

  it('an absent value keeps what is stored; null and a value differ', () => {
    expect(sameStoredValue(undefined, 'stored')).toBe(true);
    expect(sameStoredValue(null, undefined)).toBe(true);
    expect(sameStoredValue(null, 'stored')).toBe(false);
    expect(sameStoredValue('stored', null)).toBe(false);
  });
});

describe('keepsEnvelope', () => {
  const aad = secretAAD('connections', 'auth_config', 'password', 'conn-1');
  const v2 = encryptSecretV2('secret', testRootKey(1), aad);
  const legacy = encryptField('secret', TEST_DEVICE_ID);
  const noKey = { key: null, source: 'none', fingerprint: null } as const;

  it('keychain: a v2 envelope of the same value stays; another value or a legacy envelope does not', () => {
    const secrets = createSecretsContext(
      testKeyInfo(1),
      TEST_DEVICE_ID,
      testKeyInfo(1).fingerprint
    );
    expect(secrets.state).toBe('keychain');
    expect(secrets.keepsEnvelope(v2, 'secret', aad)).toBe(true);
    expect(secrets.keepsEnvelope(v2, 'other', aad)).toBe(false);
    // An older format is re-sealed by the save.
    expect(secrets.keepsEnvelope(legacy, 'secret', aad)).toBe(false);
    // The AAD binds the field and the row.
    expect(
      secrets.keepsEnvelope(
        v2,
        'secret',
        secretAAD('connections', 'auth_config', 'password', 'conn-2')
      )
    ).toBe(false);
  });

  it('legacy: a device-key envelope of the same value stays; plain text never does', () => {
    const secrets = createSecretsContext(noKey, TEST_DEVICE_ID, null);
    expect(secrets.state).toBe('legacy');
    expect(secrets.keepsEnvelope(legacy, 'secret', aad)).toBe(true);
    expect(secrets.keepsEnvelope('secret', 'secret', aad)).toBe(false);
    expect(secrets.keepsEnvelope(v2, 'secret', aad)).toBe(false);
  });

  it('degraded and mismatch keep nothing: degraded writes no secret, mismatch re-seals', () => {
    const degraded = createSecretsContext(noKey, TEST_DEVICE_ID, testKeyInfo(1).fingerprint);
    expect(degraded.state).toBe('degraded');
    // A legacy envelope reads in `degraded` (the device key is in the store), but nothing is
    // written there, so nothing is kept either: the save's preserve rules keep the stored value.
    expect(degraded.tryDecrypt(legacy, aad)).toBe('secret');
    expect(degraded.keepsEnvelope(legacy, 'secret', aad)).toBe(false);
    const mismatch = createSecretsContext(
      testKeyInfo(2),
      TEST_DEVICE_ID,
      testKeyInfo(1).fingerprint
    );
    expect(mismatch.state).toBe('mismatch');
    // The v2 envelope is under the other key and never decrypts.
    expect(mismatch.keepsEnvelope(v2, 'secret', aad)).toBe(false);
    // A save moves a readable legacy envelope onto the key this launch holds, as v1 did.
    expect(mismatch.keepsEnvelope(legacy, 'secret', aad)).toBe(false);
    expect(mismatch.keepsEnvelope('secret', 'secret', aad)).toBe(false);
  });

  it('an empty value is never a kept envelope', () => {
    const secrets = createSecretsContext(
      testKeyInfo(1),
      TEST_DEVICE_ID,
      testKeyInfo(1).fingerprint
    );
    expect(secrets.keepsEnvelope('', '', aad)).toBe(false);
    expect(secrets.keepsEnvelope(v2, '', aad)).toBe(false);
  });
});
