/**
 * Stage 23, `ms01-mongodb-stage-edits`: a MongoDB connection's Stage edits setting.
 *
 * It adds `connections.stage_edits`. With the setting on (1), the inline edits and deletes of a
 * result wait in a draft until Apply. NULL and 0 are off, so MongoDB writes each edit when it is
 * saved, as before. The `ADD COLUMN` has no default and rewrites no row: every profile reads NULL,
 * which is off. A PostgreSQL, SQLite or Redis profile keeps its setting in `provider_config`, and
 * its row reads NULL here too. The ledger row counts the profiles, never a value.
 */
import type { MigrationStage } from './stage';

export const mongodbStageEditsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'ms01-mongodb-stage-edits',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('ALTER TABLE connections ADD COLUMN stage_edits INTEGER');
    const row = sqlite
      .query('SELECT count(*) AS n, count(stage_edits) AS set_count FROM connections')
      .get() as { n: number; set_count: number };
    if (row.set_count !== 0) throw new Error('A profile has a Stage edits value after the stage');
    return { profiles: row.n };
  }
};
