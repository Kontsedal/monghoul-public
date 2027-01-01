/**
 * What a launch stores in `ui_state`: the version that ran, and a telemetry column that stays off.
 */

import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

let repo: UIStateRepository;
let sqlite: Database;
let dbPath: string;

beforeEach(() => {
  const created = createTestDatabase(`launch-${Math.random().toString(36).slice(2)}`);
  sqlite = created.sqlite;
  dbPath = created.path;
  repo = new UIStateRepository(created.db);
});

afterEach(() => {
  sqlite.close();
  cleanupTestDatabase(dbPath);
});

/** `storeBackup.ts` names the backup before an upgrade after this value. */
describe('recordVersion', () => {
  const lastVersion = () => sqlite.query('SELECT last_version AS v FROM ui_state').all();

  it('stores the version on the first launch', async () => {
    await repo.recordVersion('3.1.0');

    expect(lastVersion()).toEqual([{ v: '3.1.0' }]);
  });

  it('replaces the version an earlier launch stored', async () => {
    await repo.recordVersion('3.0.2');
    await repo.recordVersion('3.1.0');

    expect(lastVersion()).toEqual([{ v: '3.1.0' }]);
  });
});

/**
 * No code reads the column, but a release before 3.1.0 that opens the same store sends telemetry
 * when it is true. Its SQL default is 1, so a new row must store the `false` itself.
 */
describe('the telemetry column that older releases read', () => {
  it.each([
    ['recordVersion', () => repo.recordVersion('3.1.0')],
    ['get', () => repo.get()]
  ])('is off in the row that %s makes', async (_name, makeRow) => {
    await makeRow();

    expect(sqlite.query('SELECT telemetry_enabled AS v FROM ui_state').get()).toEqual({ v: 0 });
  });
});
