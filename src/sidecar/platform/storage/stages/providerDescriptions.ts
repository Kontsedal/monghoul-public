/**
 * Stage 17, `ch04-provider-descriptions`: the stored copy of each object's description. Every
 * describe of a SQL object writes its answer here, and Browse builds its SELECT from it at once,
 * so a tab opens with no wait on the server.
 *
 * One row for each profile and locator key, at the profile's revision when it was described; a
 * read takes only the row of the current revision. A profile delete removes its rows. The DDL is
 * copied here, so this body never changes after it lands.
 */
import type { MigrationStage } from './stage';

export const providerDescriptionsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'ch04-provider-descriptions',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec(`
      CREATE TABLE provider_descriptions (
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        locator_key TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        config_revision INTEGER NOT NULL CHECK (config_revision >= 1),
        description TEXT NOT NULL,
        described_at INTEGER NOT NULL,
        PRIMARY KEY (connection_id, locator_key)
      );
    `);
    return { tables: 1 };
  }
};
