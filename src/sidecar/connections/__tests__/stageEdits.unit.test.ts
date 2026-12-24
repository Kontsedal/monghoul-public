import { afterEach, describe, expect, it } from 'bun:test';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { bumpsMongoRevision } from '@sidecar/providers/profile/profileRevision';
import { createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';

/**
 * A MongoDB connection's Stage edits setting is off by default: only an explicit on is stored, as
 * 1. No value and 0 are off. A save of only the setting writes the row and keeps the revision.
 */

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

function repository(name: string) {
  const created = createTestDatabase(name);
  open.push(created.sqlite);
  return {
    ...created,
    repo: new ConnectionsRepository(created.db, testSecretsProvider('keychain'))
  };
}

const storedOf = (
  sqlite: { query: (sql: string) => { get: (id: string) => unknown } },
  id: string
) =>
  sqlite
    .query('SELECT stage_edits AS v, config_revision AS r FROM connections WHERE id = ?')
    .get(id) as { v: number | null; r: number };

describe('a MongoDB connection stages its edits only when the setting is on', () => {
  it('reads no value and 0 as off, and 1 as on', async () => {
    const { sqlite, repo } = repository('stage-edits-read');
    const insert = sqlite.query(
      'INSERT INTO connections (id, provider_id, name, uri, sort_order, stage_edits, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1)'
    );
    insert.run('none', 'mongodb', 'None', 'mongodb://localhost:27017', 0, null);
    insert.run('off', 'mongodb', 'Off', 'mongodb://localhost:27017', 1, 0);
    insert.run('on', 'mongodb', 'On', 'mongodb://localhost:27017', 2, 1);
    const byId = Object.fromEntries((await repo.getAll()).map((c) => [c.id, c.stageEdits]));
    expect(byId).toEqual({ none: undefined, off: undefined, on: true });
  });

  it('a round trip: add stores 1, a save of only the setting writes it and keeps the revision', async () => {
    const { sqlite, repo } = repository('stage-edits-write');
    const added = await repo.add({ name: 'A', uri: 'mongodb://localhost:27017', stageEdits: true });
    expect(storedOf(sqlite, added.id)).toEqual({ v: 1, r: 1 });
    expect((await repo.getConfigById(added.id))?.stageEdits).toBe(true);

    const off = await repo.update(
      { ...added, stageEdits: undefined },
      { bumpsRevision: bumpsMongoRevision }
    );
    expect(off).toMatchObject({ changedColumns: ['stageEdits'], bumped: false, revision: 1 });
    expect(storedOf(sqlite, added.id)).toEqual({ v: null, r: 1 });
    expect((await repo.getConfigById(added.id))?.stageEdits).toBeUndefined();

    const on = await repo.update(
      { ...added, stageEdits: true },
      { bumpsRevision: bumpsMongoRevision }
    );
    expect(on).toMatchObject({ changedColumns: ['stageEdits'], bumped: false, revision: 1 });
    expect(storedOf(sqlite, added.id)).toEqual({ v: 1, r: 1 });
  });
});
