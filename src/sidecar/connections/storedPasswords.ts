/**
 * The stored database passwords, read and deleted for the choice a device with no credential store
 * makes (`providers/profile/secretsFallback.ts`). A narrow writer of the connections table: it removes
 * `auth_config.password`, turns Save password off and raises the revision, and nothing else.
 */

import type { Database } from 'bun:sqlite';
import type { SecretsContext } from '../platform/secrets/secrets';
import { authAAD } from './profileSecretAAD';

/** The connection rows with a stored database password. */
const WITH_PASSWORD = `SELECT id, provider_id, config_revision, auth_config FROM connections
  WHERE json_valid(auth_config)
    AND json_type(auth_config, '$.password') = 'text'
    AND json_extract(auth_config, '$.password') != ''`;

export function countStoredPasswords(sqlite: Database): number {
  return (sqlite.query(WITH_PASSWORD).all() as unknown[]).length;
}

/**
 * Whether any secret is stored: an envelope in a connection's secret columns or in `kv`, where a
 * stored sign-in lives. The MCP token is left out: the app makes it itself.
 */
export function hasStoredSecrets(sqlite: Database): boolean {
  const row = sqlite
    .query(
      `SELECT
         EXISTS (SELECT 1 FROM connections
           WHERE auth_config LIKE ?1 OR ssh_config LIKE ?1 OR atlas_config LIKE ?1)
         OR EXISTS (SELECT 1 FROM kv WHERE value LIKE ?1) AS found`
    )
    .get('%$ENC$%') as { found: number };
  return row.found === 1;
}

/** A deleted password this launch could read, and where its engine looks for a session one. */
export interface HeldPassword {
  connectionId: string;
  providerId: string;
  /** The row's revision after the delete. */
  revision: number;
  password: string;
}

/**
 * Deletes each stored database password and turns Save password off on its connection, in one
 * transaction. Answers one entry per deleted row; the readable ones carry their password, so the
 * caller can hold it for this run and an open connection keeps working until the app quits.
 */
export function deleteStoredPasswords(sqlite: Database, secrets: SecretsContext): HeldPassword[] {
  const rows = sqlite.query(WITH_PASSWORD).all() as Array<{
    id: string;
    provider_id: string;
    config_revision: number;
    auth_config: string;
  }>;
  const update = sqlite.query(
    'UPDATE connections SET auth_config = ?, config_revision = config_revision + 1 WHERE id = ?'
  );
  const deleted: HeldPassword[] = [];
  sqlite.transaction(() => {
    for (const row of rows) {
      const { password, ...auth } = JSON.parse(row.auth_config) as Record<string, unknown>;
      const plain =
        typeof password === 'string'
          ? secrets.tryDecrypt(password, authAAD('password', row.id))
          : null;
      deleted.push({
        connectionId: row.id,
        providerId: row.provider_id,
        revision: row.config_revision + 1,
        password: plain ?? ''
      });
      update.run(JSON.stringify({ ...auth, savePassword: false }), row.id);
    }
  })();
  return deleted;
}
