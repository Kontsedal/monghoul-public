/**
 * Stage 2, `m01-connections-identity`: provider identity on profiles.
 *
 * It adds `connections.provider_id`, which every v1 profile gets as `mongodb` (a v1 profile has no
 * identity, and a missing one means MongoDB), and `config_revision`, which starts at 1. Both
 * are `ADD COLUMN`s with a default, so no row is rewritten: IDs, names, URIs and secret envelopes
 * keep their bytes, and so does every AAD.
 *
 * Before commit it decodes the identity of every profile row. A row that does not decode as
 * `mongodb` at revision 1 stops the stage, and it rolls back. The ledger row records the count.
 */
import type { Database } from 'bun:sqlite';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { decodeProfileIdentity } from '../../../providers/profile/profileIdentity';
import type { MigrationStage } from './stage';

/**
 * Throws unless every `connections` row decodes as `mongodb` at revision 1, and returns the row
 * count. After the stage's `ADD COLUMN`s every row has the defaults, so this guards the stage
 * against a change of its own body; the tests drive the throw on rows they write.
 */
export function assertProfileIdentities(sqlite: Database): number {
  const rows = sqlite.query('SELECT provider_id, config_revision FROM connections').all() as {
    provider_id: unknown;
    config_revision: unknown;
  }[];
  const undecoded = rows.filter((row) => {
    const identity = decodeProfileIdentity(row);
    return identity?.providerId !== MONGODB_PROVIDER_ID || identity.configRevision !== 1;
  }).length;
  if (undecoded > 0) {
    // Counts only: the message reaches the user, so it names no row (stage.ts).
    throw new Error(
      `${undecoded} of ${rows.length} profile rows did not decode as ${MONGODB_PROVIDER_ID} at revision 1`
    );
  }
  return rows.length;
}

export const connectionsIdentityStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm01-connections-identity',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec("ALTER TABLE connections ADD COLUMN provider_id TEXT NOT NULL DEFAULT 'mongodb'");
    sqlite.exec('ALTER TABLE connections ADD COLUMN config_revision INTEGER NOT NULL DEFAULT 1');
    return { profiles: assertProfileIdentities(sqlite) };
  }
};
