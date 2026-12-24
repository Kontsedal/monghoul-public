import { describe, expect, it } from 'bun:test';
import type { NetworkProfileConfig, SqlProfileConfig } from '@shared/providers/sql/sqlProfile';
import {
  changesOf,
  type ProfileKeys,
  type SqlRowColumns,
  sameDatabaseIdentity
} from '@sidecar/providers/sql/profile/sqlProfileWrites';

/**
 * The kinds of change a profile save makes, with an engine's own keys: a SQL engine's by default,
 * and a network engine's that is not SQL.
 */

const columns = <Config extends SqlProfileConfig | NetworkProfileConfig>(
  config: Config,
  patch: Partial<SqlRowColumns<Config>> = {}
): SqlRowColumns<Config> => ({
  name: 'Profile',
  color: null,
  config,
  authConfig: { savePassword: true },
  sshConfig: null,
  storeResultDocs: null,
  writeProtection: null,
  ...patch
});

const postgresql = {
  version: 1,
  host: 'db.example',
  port: 5432,
  database: 'shop',
  username: 'app',
  tls: { mode: 'disable' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-only'
} as unknown as SqlProfileConfig;

/** A network engine that is not SQL: no result cap, and settings of its own. */
type KeyValueConfig = NetworkProfileConfig & { keySeparator: string; scanCount: number };
const keyValue: KeyValueConfig = {
  host: 'cache.example',
  port: 6379,
  username: '',
  tls: { mode: 'disable' },
  accessMode: 'read-only',
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  keySeparator: ':',
  scanCount: 500
};
const KEY_VALUE_KEYS: ProfileKeys<KeyValueConfig> = {
  policy: (config) => ({
    accessMode: config.accessMode,
    keySeparator: config.keySeparator,
    scanCount: config.scanCount
  }),
  client: (config) => ({ host: config.host, port: config.port, tls: config.tls }),
  view: () => null
};

describe('changesOf with a SQL engine', () => {
  it('reads an identical save, a display, a policy and a client change', () => {
    const before = columns(postgresql);
    expect(changesOf(before, columns(postgresql))).toEqual(new Set());
    expect(changesOf(before, columns(postgresql, { name: 'Renamed' }))).toEqual(
      new Set(['display'])
    );
    expect(changesOf(before, columns({ ...postgresql, resultCap: 500 }))).toEqual(
      new Set(['policy'])
    );
    // Run on open by meaning: absent and true are both on.
    expect(
      changesOf(before, columns({ ...postgresql, autoRunOnOpen: true } as SqlProfileConfig))
    ).toEqual(new Set());
    expect(
      changesOf(before, columns({ ...postgresql, autoRunOnOpen: false } as SqlProfileConfig))
    ).toEqual(new Set(['policy']));
    expect(
      changesOf(before, columns({ ...postgresql, host: 'other.example' } as SqlProfileConfig))
    ).toEqual(new Set(['client']));
  });
});

describe('changesOf with a network engine that is not SQL', () => {
  it("reads the engine's own settings as a policy change with its keys", () => {
    const before = columns(keyValue);
    const after = columns({ ...keyValue, keySeparator: '/' });
    expect(changesOf(before, after, false, KEY_VALUE_KEYS)).toEqual(new Set(['policy']));
    // With a SQL engine's keys the new setting is no change, and the save would write nothing.
    expect(changesOf(before, after)).toEqual(new Set());
    expect(changesOf(before, columns({ ...keyValue, port: 6380 }), false, KEY_VALUE_KEYS)).toEqual(
      new Set(['client'])
    );
    expect(
      changesOf(before, columns(keyValue, { storeResultDocs: 'off' }), false, KEY_VALUE_KEYS)
    ).toEqual(new Set(['policy']));
  });

  it('keeps a password while the host, the port, the user and the SSH hop stay, also through a TLS edit', () => {
    const fewer: KeyValueConfig = { ...keyValue, scanCount: 100 };
    expect(sameDatabaseIdentity(keyValue, fewer)).toBe(true);
    expect(sameDatabaseIdentity(keyValue, { ...keyValue, username: 'reader' })).toBe(false);
    // The edit form warns when TLS gets weaker, and says the password stays.
    expect(sameDatabaseIdentity(keyValue, { ...keyValue, tls: { mode: 'verify-system' } })).toBe(
      true
    );
  });
});
