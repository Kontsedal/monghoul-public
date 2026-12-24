import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { autoSavedSplitsStage } from '@sidecar/platform/storage/stages/autoSavedSplits';

/**
 * The stage `ed04-auto-saved-splits`: a tab that stored one of the old automatic splits 35, 55 or
 * 60 keeps no split, so it fits its editor to its code; a dragged split and a tab whose data is not
 * JSON stay as they are.
 */

function store(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  return sqlite;
}

const tab = (sqlite: Database, id: string, data: string | null) =>
  sqlite
    .query(
      `INSERT INTO tabs (id, type, title, created_at, updated_at) VALUES (?, 'query', ?, 1, 1)`
    )
    .run(id, id) && sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run(data, id);

const dataOf = (sqlite: Database, id: string) =>
  (sqlite.query('SELECT data FROM tabs WHERE id = ?').get(id) as { data: string | null }).data;

describe('the stage ed04-auto-saved-splits', () => {
  it('removes 35, 55 and 60 only, and keeps the rest of the data', () => {
    const sqlite = store();
    tab(sqlite, 'a', JSON.stringify({ code: 'db.x.find()', editorSplitSize: 35 }));
    tab(sqlite, 'b', JSON.stringify({ code: 'q', editorSplitSize: 55 }));
    tab(sqlite, 'c', JSON.stringify({ editorSplitSize: 60.0 }));
    tab(sqlite, 'd', JSON.stringify({ code: 'q', editorSplitSize: 36 }));
    tab(sqlite, 'e', JSON.stringify({ code: 'q' }));
    tab(sqlite, 'f', 'not json');
    tab(sqlite, 'g', null);
    expect(autoSavedSplitsStage.apply(sqlite)).toEqual({ tabs: 3 });
    expect(JSON.parse(dataOf(sqlite, 'a') as string)).toEqual({ code: 'db.x.find()' });
    expect(JSON.parse(dataOf(sqlite, 'b') as string)).toEqual({ code: 'q' });
    expect(JSON.parse(dataOf(sqlite, 'c') as string)).toEqual({});
    expect(JSON.parse(dataOf(sqlite, 'd') as string)).toEqual({ code: 'q', editorSplitSize: 36 });
    expect(dataOf(sqlite, 'f')).toBe('not json');
    expect(dataOf(sqlite, 'g')).toBeNull();
    // A second run changes nothing.
    expect(autoSavedSplitsStage.apply(sqlite)).toEqual({ tabs: 0 });
  });
});
