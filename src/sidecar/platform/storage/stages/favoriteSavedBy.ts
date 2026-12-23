/**
 * Stage 24, `sv01-favorite-saved-by`: a favorite remembers that an assistant saved it.
 *
 * It adds `favorite_queries.saved_by`: `assistant` for a favorite saved over MCP, NULL for one the
 * user saved. Opening a favorite an assistant saved runs nothing. The `ADD COLUMN` has no default
 * and rewrites no row, so every existing favorite reads NULL: no earlier build kept who saved it.
 * The ledger row counts the favorites, never a value.
 */
import type { MigrationStage } from './stage';

export const favoriteSavedByStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'sv01-favorite-saved-by',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('ALTER TABLE favorite_queries ADD COLUMN saved_by TEXT');
    const row = sqlite.query('SELECT count(*) AS n FROM favorite_queries').get() as { n: number };
    return { favorites: row.n };
  }
};
