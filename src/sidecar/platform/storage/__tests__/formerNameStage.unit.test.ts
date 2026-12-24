import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { favoritesFormerNameStage } from '@sidecar/platform/storage/stages/favoritesFormerName';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m02-favorites-former-name` on the v1 fixtures: it adds
 * `favorite_queries.former_connection_name` and changes no favorite.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = favoritesFormerNameStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const run = (sqlite: Database, stages: readonly MigrationStage[]) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

type Row = Record<string, unknown>;
const favorites = (sqlite: Database) =>
  sqlite.query('SELECT rowid AS _rowid, * FROM favorite_queries ORDER BY id').all() as Row[];
const columns = (sqlite: Database) =>
  (sqlite.query('PRAGMA table_info(favorite_queries)').all() as { name: string }[]).map(
    (column) => column.name
  );

describe('m02-favorites-former-name on the v1 fixtures', () => {
  it('runs after the favorites rebuild', () => {
    expect(INDEX).toBeGreaterThan(STAGES.findIndex((s) => s.id === 'm01-favorites-set-null'));
  });

  for (const fixture of ALL) {
    it(`${fixture}: adds the column and keeps every favorite as it was`, () => {
      const sqlite = load(fixture);
      run(sqlite, EARLIER);
      const before = favorites(sqlite);

      expect(run(sqlite, THROUGH)).toEqual([STAGE_ID]);

      expect(columns(sqlite).at(-1)).toBe('former_connection_name');
      // No row is rewritten: every value and rowid stays, and no favorite has a former name.
      expect(favorites(sqlite)).toEqual(
        before.map((row) => ({ ...row, former_connection_name: null }))
      );
      const ledger = readLedger(sqlite)?.find((entry) => entry.stageId === STAGE_ID);
      expect(JSON.parse(ledger?.details ?? '{}')).toEqual({ favorites: before.length });
      sqlite.close();
    });
  }

  it('a second run applies nothing', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, THROUGH);
    expect(run(sqlite, THROUGH)).toEqual([]);
    sqlite.close();
  });
});
