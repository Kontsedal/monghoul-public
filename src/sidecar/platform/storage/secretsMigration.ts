import type { Database } from 'bun:sqlite';
import { CLICKHOUSE_CONFIG_VERSION } from '@shared/providers/clickhouse/clickhouseConfig';
import { POSTGRESQL_CONFIG_VERSION } from '@shared/providers/postgresql/postgresqlConfig';
import {
  CLICKHOUSE_PROVIDER_ID,
  MONGODB_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  REDIS_PROVIDER_ID,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import { REDIS_CONFIG_VERSION } from '@shared/providers/redis/redisConfig';
import { SQLITE_CONFIG_VERSION } from '@shared/providers/sqlite/sqliteConfig';
import { MCP_TOKEN_AAD } from '../../mcp/access/mcpSettingsRepository';
import {
  stripUriOptionSecrets,
  stripUriPassword,
  URI_OPTION_SECRET_NAMES
} from '../../providers/mongodb/auth/uriCredentials';
import { ENCRYPTED_AUTH_FIELDS as AUTH_FIELDS } from '../../providers/profile/secretRules';
import { stampSecretKeyIn } from '../../workspace/uiState/uiStateRepository';
import { logger } from '../logger';
import { isLegacyEnvelope, isV2Envelope, secretAAD } from '../secrets/fieldEncryption';
import type { SecretsContext, SecretsState } from '../secrets/secrets';

/**
 * Strip passwords from stored URIs and move every secret onto this launch's key. Idempotent by
 * content, not by the stamp, so a plain-text row saved after a downgrade is still found.
 */

export interface SecretsMigrationResult {
  /** Values re-encrypted under the root key. */
  secrets: number;
  /** Connection URIs that gave up a password. */
  uris: number;
  /** True when the sweep finished and the fingerprint was written. Never true in `legacy`. */
  stamped: boolean;
  /**
   * Unreadable values and unparsable rows; any withholds the stamp. Licence values do not count.
   */
  unreadable: number;
}

const ATLAS_FIELDS = ['privateKey', 'clientSecret'] as const;

/** The licence columns that hold a secret, paired with the field name their AAD uses. */
const LICENSE_COLUMNS = [
  ['license_key', 'licenseKey'],
  ['customer_email', 'customerEmail']
] as const;

/** The AAD the licence secrets were written under. */
const licenseAAD = (field: 'licenseKey' | 'customerEmail'): string =>
  secretAAD('license', field === 'licenseKey' ? 'license_key' : 'customer_email', field, 1);

interface LicenseUpdate {
  licenseKey: string | null;
  customerEmail: string | null;
}

interface ConnectionUpdate {
  id: string;
  /** NULL for a PostgreSQL row, which keeps none. */
  uri: string | null;
  authConfig: string | null;
  sshConfig: string | null;
  atlasConfig: string | null;
}

function parseJson(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = JSON.parse(value);
    // An array would silently drop properties through `JSON.stringify` and stamp a lost credential.
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The engines whose profile is a config and not a URI, with the config version this build knows.
 * They share one codec (`sqlProfilesRepository.ts`), so one sweep reads their sealed columns.
 */
const CONFIG_VERSIONS: ReadonlyMap<string, number> = new Map([
  [POSTGRESQL_PROVIDER_ID, POSTGRESQL_CONFIG_VERSION],
  [CLICKHOUSE_PROVIDER_ID, CLICKHOUSE_CONFIG_VERSION],
  [SQLITE_PROVIDER_ID, SQLITE_CONFIG_VERSION],
  [REDIS_PROVIDER_ID, REDIS_CONFIG_VERSION]
]);

/** Text that is not JSON: unsafe to replace, unlike an absent, empty or array column. */
function isUnparsableJson(value: string | null): boolean {
  if (typeof value !== 'string' || value === '') return false;
  try {
    JSON.parse(value);
    return false;
  } catch {
    return true;
  }
}

/** Already in this launch's envelope; a v2 value in `legacy` is unreadable and reported. */
function isAtRest(value: string, state: SecretsState): boolean {
  return state === 'legacy' ? isLegacyEnvelope(value) : isV2Envelope(value);
}

/** `'unchanged'`, `'unreadable'` (left as is, the only copy), or the new ciphertext. */
function reEncrypt(
  value: unknown,
  secrets: SecretsContext,
  aad: string
): string | 'unchanged' | 'unreadable' {
  if (typeof value !== 'string' || value === '') return 'unchanged';
  if (isAtRest(value, secrets.state)) {
    // Prove it opens: an envelope says nothing about whose key sealed it.
    return secrets.tryDecrypt(value, aad) === null ? 'unreadable' : 'unchanged';
  }
  const plain = secrets.tryDecrypt(value, aad);
  if (plain === null) return 'unreadable';
  return secrets.encrypt(plain, aad);
}

/** Whether this launch sweeps, and its stamp fingerprint. */
export function sweepPlan(
  state: SecretsState,
  fingerprint: string | null
): { sweep: false } | { sweep: true; stampWith: string | null } {
  // `legacy` sweeps (stripping URI passwords needs no key) but never stamps, or the next launch
  // would read as `degraded`.
  if (state === 'legacy') return { sweep: true, stampWith: null };
  // Never rewrite rows sealed under a key this launch has not got.
  if (state !== 'keychain') return { sweep: false };
  return { sweep: true, stampWith: fingerprint };
}

/** Plan the sweep. Reads only; the caller decides whether to apply it. */
export function planSecretsMigration(
  sqlite: Database,
  secrets: SecretsContext
): {
  updates: ConnectionUpdate[];
  mcpToken: string | null;
  license: LicenseUpdate;
  result: SecretsMigrationResult;
} {
  const result: SecretsMigrationResult = { secrets: 0, uris: 0, stamped: false, unreadable: 0 };
  const updates: ConnectionUpdate[] = [];

  // A store from before stage 11 has no config version column, and no PostgreSQL row either.
  const versioned =
    sqlite
      .query(
        "SELECT 1 FROM pragma_table_info('connections') WHERE name = 'provider_config_version'"
      )
      .get() !== null;
  const rows = sqlite
    .query(
      `SELECT id, provider_id, ${versioned ? 'provider_config_version' : '1 AS provider_config_version'}, uri, auth_config, ssh_config, atlas_config FROM connections`
    )
    .all() as Array<{
    id: string;
    provider_id: string;
    provider_config_version: number;
    uri: string | null;
    auth_config: string | null;
    ssh_config: string | null;
    atlas_config: string | null;
  }>;

  for (const row of rows) {
    // An unknown provider, a config version this build does not know and a MongoDB row with no URI
    // are left alone.
    const hasConfig = CONFIG_VERSIONS.get(row.provider_id) === row.provider_config_version;
    if (!hasConfig && (row.provider_id !== MONGODB_PROVIDER_ID || row.uri === null)) continue;
    /** Unparsable JSON skips the row, counted, withholding the stamp. */
    if (
      isUnparsableJson(row.auth_config) ||
      isUnparsableJson(row.ssh_config) ||
      isUnparsableJson(row.atlas_config)
    ) {
      result.unreadable++;
      logger.warn(
        { connectionId: row.id },
        'A connection row holds a JSON column that will not parse; the row was left untouched and the sweep did not stamp'
      );
      continue;
    }

    let changed = false;
    const authConfig = parseJson(row.auth_config) ?? {};
    const ssh = parseJson(row.ssh_config);
    const atlas = parseJson(row.atlas_config);

    // The URI first: its password lands in `authConfig.password` and the loop encrypts it. The
    // stored
    // field wins over a stale URI copy.
    let keepUri = false;
    /** True once the URI has handed a secret over. Counted ONCE, even when it held two. */
    let uriGaveUpSecret = false;
    const { uri: withoutUserInfo, password } =
      hasConfig || row.uri === null ? { uri: '', password: undefined } : stripUriPassword(row.uri);
    if (password !== undefined) {
      uriGaveUpSecret = true;
      const existing = authConfig['password'];
      const hasStored = typeof existing === 'string' && existing !== '';
      const aad = secretAAD('connections', 'auth_config', 'password', row.id);

      // `savePassword: false` means no password on disk, in the URI either.
      if (authConfig['savePassword'] === false) {
        delete authConfig['password'];
      } else if (!hasStored) {
        // No stored password at all. The URI copy is the only one there is.
        authConfig['password'] = password;
      } else if (secrets.tryDecrypt(existing, aad) === null) {
        /** An unreadable stored password: keep envelope and URI, count it, no stamp. */
        keepUri = true;
      }
      // Otherwise the stored value is readable and authoritative; the loop below re-encrypts it.
    }

    /** Option-borne passwords, which only older rows hold in the URI. `keepUri` wins. */
    const { uri, secrets: optionSecrets } = hasConfig
      ? { uri: '', secrets: {} as ReturnType<typeof stripUriOptionSecrets>['secrets'] }
      : stripUriOptionSecrets(withoutUserInfo);
    for (const field of URI_OPTION_SECRET_NAMES) {
      const value = optionSecrets[field];
      if (value === undefined) continue;
      uriGaveUpSecret = true;

      const existing = authConfig[field];
      const hasStored = typeof existing === 'string' && existing !== '';
      const aad = secretAAD('connections', 'auth_config', field, row.id);

      if (!hasStored) {
        authConfig[field] = value;
      } else if (secrets.tryDecrypt(existing, aad) === null) {
        keepUri = true;
      }
    }

    // Only when the URI really changed, or the row would be rewritten every boot.
    if (uriGaveUpSecret && !keepUri) {
      result.uris++;
      changed = true;
    }

    for (const field of AUTH_FIELDS) {
      const next = reEncrypt(
        authConfig[field],
        secrets,
        secretAAD('connections', 'auth_config', field, row.id)
      );
      if (next === 'unreadable') result.unreadable++;
      else if (next !== 'unchanged') {
        authConfig[field] = next;
        result.secrets++;
        changed = true;
      }
    }
    if (ssh) {
      const next = reEncrypt(
        ssh['password'],
        secrets,
        secretAAD('connections', 'ssh_config', 'password', row.id)
      );
      if (next === 'unreadable') result.unreadable++;
      else if (next !== 'unchanged') {
        ssh['password'] = next;
        result.secrets++;
        changed = true;
      }
    }

    if (atlas) {
      for (const field of ATLAS_FIELDS) {
        const next = reEncrypt(
          atlas[field],
          secrets,
          secretAAD('connections', 'atlas_config', field, row.id)
        );
        if (next === 'unreadable') result.unreadable++;
        else if (next !== 'unchanged') {
          atlas[field] = next;
          result.secrets++;
          changed = true;
        }
      }
    }

    if (changed) {
      updates.push({
        id: row.id,
        uri: hasConfig || keepUri ? row.uri : uri,
        // Unparsable columns were skipped above.
        authConfig: Object.keys(authConfig).length > 0 ? JSON.stringify(authConfig) : null,
        sshConfig: ssh ? JSON.stringify(ssh) : row.ssh_config,
        atlasConfig: atlas ? JSON.stringify(atlas) : row.atlas_config
      });
    }
  }

  const mcpRow = sqlite.query('SELECT token FROM mcp_settings WHERE id = 1').get() as
    | { token: string }
    | undefined;
  let mcpToken: string | null = null;
  if (mcpRow) {
    const next = reEncrypt(mcpRow.token, secrets, MCP_TOKEN_AAD);
    if (next === 'unreadable') result.unreadable++;
    else if (next !== 'unchanged') {
      mcpToken = next;
      result.secrets++;
    }
  }

  /**
   * The licence row's two secrets; unreadable ones stay uncounted, since the user cannot replace
   * them.
   */
  const licenseRow = sqlite
    .query('SELECT license_key, customer_email FROM license WHERE id = 1')
    .get() as { license_key: string | null; customer_email: string | null } | undefined;
  const license: LicenseUpdate = { licenseKey: null, customerEmail: null };
  if (licenseRow) {
    for (const [column, field] of LICENSE_COLUMNS) {
      const value = licenseRow[column];
      if (!value) continue;
      const next = reEncrypt(value, secrets, licenseAAD(field));
      if (next !== 'unreadable' && next !== 'unchanged') {
        license[field] = next;
        result.secrets++;
      }
    }
  }

  return { updates, mcpToken, license, result };
}

/** Run the sweep in `keychain` and `legacy`; `fingerprint` is null in `legacy`. */
export function migrateSecrets(
  sqlite: Database,
  secrets: SecretsContext,
  fingerprint: string | null
): SecretsMigrationResult {
  const { updates, mcpToken, license, result } = planSecretsMigration(sqlite, secrets);
  const licenseChanged = license.licenseKey !== null || license.customerEmail !== null;

  const alreadyStamped =
    fingerprint === null ||
    (
      sqlite.query('SELECT secret_key_id FROM ui_state WHERE id = 1').get() as
        | { secret_key_id: string | null }
        | undefined
    )?.secret_key_id === fingerprint;

  if (updates.length === 0 && mcpToken === null && !licenseChanged && alreadyStamped) {
    // Already done. `stamped` must never be true beside an unreadable value.
    return { ...result, stamped: fingerprint !== null && result.unreadable === 0 };
  }

  // Hand-rolled: drizzle commits when its synchronous callback returns. Nothing here awaits.
  sqlite.exec('BEGIN IMMEDIATE');
  try {
    const updateConnection = sqlite.query(
      'UPDATE connections SET uri = ?, auth_config = ?, ssh_config = ?, atlas_config = ? WHERE id = ?'
    );
    for (const u of updates) {
      updateConnection.run(u.uri, u.authConfig, u.sshConfig, u.atlasConfig, u.id);
    }
    if (mcpToken !== null) {
      sqlite.query('UPDATE mcp_settings SET token = ? WHERE id = 1').run(mcpToken);
    }
    // Column by column, so an absent value is not overwritten with null.
    if (license.licenseKey !== null) {
      sqlite.query('UPDATE license SET license_key = ? WHERE id = 1').run(license.licenseKey);
    }
    if (license.customerEmail !== null) {
      sqlite.query('UPDATE license SET customer_email = ? WHERE id = 1').run(license.customerEmail);
    }

    // The stamp last, only when every value is readable: it says every secret opens with this key.
    if (fingerprint !== null && result.unreadable === 0) {
      stampSecretKeyIn(sqlite, fingerprint, new Date());
      result.stamped = true;
    }

    sqlite.exec('COMMIT');
  } catch (err) {
    sqlite.exec('ROLLBACK');
    throw err;
  }

  if (result.secrets > 0 || result.uris > 0 || result.unreadable > 0) {
    logger.info(
      {
        state: secrets.state,
        secrets: result.secrets,
        uris: result.uris,
        unreadable: result.unreadable,
        stamped: result.stamped
      },
      // In `keychain` the sweep re-keys; in `legacy` it only strips URIs and wraps plain text.
      'Secrets swept'
    );
  }

  return result;
}
