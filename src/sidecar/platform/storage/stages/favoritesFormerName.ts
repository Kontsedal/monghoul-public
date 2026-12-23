/**
 * Stage 4, `m02-favorites-former-name`: a kept favorite remembers its connection's name.
 *
 * It adds `favorite_queries.former_connection_name`, display only. The profile delete writes the
 * deleted connection's name there for each favorite it keeps with no connection, so the list can
 * say "No connection (was Prod)". The `ADD COLUMN` has no default and rewrites no
 * row: every favorite keeps its bytes, and a favorite that already has no connection gets NULL,
 * because no name is known for it.
 */
import type { MigrationStage } from './stage';

export const favoritesFormerNameStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm02-favorites-former-name',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('ALTER TABLE favorite_queries ADD COLUMN former_connection_name TEXT');
    const { n } = sqlite.query('SELECT count(*) AS n FROM favorite_queries').get() as {
      n: number;
    };
    return { favorites: n };
  }
};
