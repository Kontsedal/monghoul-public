import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { mongodbStageEditsStage } from '@sidecar/platform/storage/stages/mongodbStageEdits';

/**
 * The stage `ms01-mongodb-stage-edits`: a MongoDB connection's Stage edits setting. It adds
 * `connections.stage_edits` with no default, so every profile reads NULL, which is off.
 */

/** The head schema less the new column: the shape the stage meets on an existing store. */
function storeBeforeTheStage(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  sqlite.exec('ALTER TABLE connections DROP COLUMN stage_edits');
  return sqlite;
}

function profile(sqlite: Database, id: string, providerId = 'mongodb'): void {
  sqlite
    .query(
      `INSERT INTO connections (id, provider_id, name, uri, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 'mongodb://localhost:27017', 0, 1, 1)`
    )
    .run(id, providerId, id);
}

describe('the stage ms01-mongodb-stage-edits', () => {
  it('adds the column, every profile reads off, and the ledger row counts the profiles', () => {
    const sqlite = storeBeforeTheStage();
    profile(sqlite, 'a');
    profile(sqlite, 'b', 'postgresql');
    const before = sqlite.query('SELECT * FROM connections ORDER BY id').all() as Record<
      string,
      unknown
    >[];

    const detail = mongodbStageEditsStage.apply(sqlite);

    expect(detail).toEqual({ profiles: 2 });
    // Another text than the read before: `query` caches a statement with its old columns.
    const after = sqlite.query('SELECT * FROM connections ORDER BY id ASC').all() as Record<
      string,
      unknown
    >[];
    expect(after.map((row) => row['stage_edits'])).toEqual([null, null]);
    // Every other value stays as it was.
    expect(after.map(({ stage_edits: _added, ...rest }) => rest)).toEqual(before);
    sqlite.close();
  });

  it('names no rebuild and drops nothing', () => {
    expect(mongodbStageEditsStage.rebuilds(new Database(':memory:'))).toEqual([]);
    expect(mongodbStageEditsStage.drops).toEqual({ columns: [], tables: [] });
  });
});
