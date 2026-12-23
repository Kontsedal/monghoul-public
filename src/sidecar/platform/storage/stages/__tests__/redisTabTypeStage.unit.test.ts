import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TAB_TYPES } from '@shared/tabTypes';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { redisTabTypeStage } from '@sidecar/platform/storage/stages/redisTabType';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';

/**
 * The stage `sn05-redis-tab-type` on the v1 fixtures: the tabs CHECK takes `redis`, and every tab,
 * child row, index and carried column stays.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const STAGE_ID = redisTabTypeStage.id;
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

const run = (sqlite: Database, stages: readonly MigrationStage[] = THROUGH) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.1.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

function beforeStage(fixture: string): Database {
  const sqlite = load(fixture);
  run(sqlite, EARLIER);
  return sqlite;
}

type Row = Record<string, unknown>;
const all = (sqlite: Database, sql: string) => sqlite.query(sql).all() as Row[];
/** The rows the stage must keep: the tabs and their child rows, with rowids. */
const kept = (sqlite: Database) =>
  Object.fromEntries(
    ['tabs', 'tab_results', 'detached_windows'].map((table) => [
      table,
      all(sqlite, `SELECT rowid AS _rowid, * FROM ${table} ORDER BY rowid`)
    ])
  );
const indexesOf = (sqlite: Database) =>
  all(
    sqlite,
    "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tabs' ORDER BY name"
  );
const details = (sqlite: Database) =>
  JSON.parse(readLedger(sqlite)?.find((row) => row.stageId === STAGE_ID)?.details ?? '{}');
const fails = (sqlite: Database, sql: string) => {
  try {
    sqlite.exec(sql);
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('sn05-redis-tab-type on the v1 fixtures', () => {
  it('is the last stage that rebuilds a table, and rebuilds only the tabs', () => {
    // A later stage rebuilds nothing, so the head tabs DDL is the one this stage leaves.
    expect(
      STAGES.slice(INDEX + 1).flatMap((stage) => stage.rebuilds(new Database(':memory:')))
    ).toEqual([]);
    expect(redisTabTypeStage.rebuilds(new Database(':memory:'))).toEqual(['tabs']);
    expect(redisTabTypeStage.drops).toEqual({ columns: [], tables: [] });
    // Last in the tuple, so the head CHECK text equals the stage's.
    expect(TAB_TYPES.at(-1)).toBe('redis');
  });

  for (const fixture of SEEDED) {
    it(`${fixture}: keeps every tab, child row and index, and counts the tabs`, () => {
      const sqlite = beforeStage(fixture);
      const before = kept(sqlite);
      const indexes = indexesOf(sqlite);
      expect((before['tabs'] ?? []).length).toBeGreaterThan(0);

      expect(run(sqlite)).toEqual([STAGE_ID]);

      expect(kept(sqlite)).toEqual(before);
      expect(indexesOf(sqlite)).toEqual(indexes);
      expect(details(sqlite)).toEqual({ tabs: (before['tabs'] ?? []).length });
      expect(all(sqlite, 'PRAGMA foreign_key_check')).toEqual([]);
    });

    it(`${fixture}: the CHECK takes redis after the stage and refuses an unknown kind`, () => {
      const sqlite = beforeStage(fixture);
      const tab = all(sqlite, 'SELECT id FROM tabs LIMIT 1')[0]?.['id'] as string;
      expect(fails(sqlite, `UPDATE tabs SET type = 'redis' WHERE id = '${tab}'`)).not.toBeNull();

      run(sqlite);

      for (const type of TAB_TYPES) {
        expect(fails(sqlite, `UPDATE tabs SET type = '${type}' WHERE id = '${tab}'`)).toBeNull();
      }
      expect(fails(sqlite, `UPDATE tabs SET type = 'valkey' WHERE id = '${tab}'`)).not.toBeNull();
    });
  }

  it('leaves the tabs table equal to the head schema', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const head = new Database(':memory:');
    createTables(head);
    const key = 'table tabs';
    expect({ key, shape: structure(sqlite)[key] }).toEqual({ key, shape: structure(head)[key] });
  });

  it('carries a tabs column no release creates, and names it', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    sqlite.exec('ALTER TABLE tabs ADD COLUMN user_color TEXT');
    sqlite.query("UPDATE tabs SET user_color = 'teal'").run();
    const before = kept(sqlite);

    run(sqlite);

    expect(kept(sqlite)).toEqual(before);
    expect(details(sqlite).carried).toEqual(['tabs.user_color']);
  });

  it('runs once: a second start applies nothing and changes no row', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const after = kept(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(kept(sqlite)).toEqual(after);
  });
});
