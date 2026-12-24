import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { favoriteSavedByStage } from '@sidecar/platform/storage/stages/favoriteSavedBy';

/** The stage `sv01-favorite-saved-by`: it adds `favorite_queries.saved_by`, NULL on every row. */
describe('the stage sv01-favorite-saved-by', () => {
  it("adds the column, reads every favorite as the user's, and changes no other value", () => {
    const sqlite = new Database(':memory:');
    createTables(sqlite);
    sqlite.exec('ALTER TABLE favorite_queries DROP COLUMN saved_by');
    sqlite.exec(
      `INSERT INTO favorite_queries (id, name, code, created_at, updated_at)
       VALUES ('a', 'Orders', 'db.orders.find()', 1, 1)`
    );
    const before = sqlite.query('SELECT * FROM favorite_queries').get() as object;

    expect(favoriteSavedByStage.apply(sqlite)).toEqual({ favorites: 1 });

    // Another text than the read before: `query` caches a statement with its old columns.
    const after = sqlite.query('SELECT * FROM favorite_queries ORDER BY id').get();
    expect(after).toEqual({ ...before, saved_by: null });
    sqlite.close();
  });
});
