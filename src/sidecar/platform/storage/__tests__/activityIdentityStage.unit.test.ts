import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { mcpActivityIdentityStage } from '@sidecar/platform/storage/stages/mcpActivityIdentity';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m07-mcp-activity-identity` on the v1 fixtures: it adds the four identity columns to
 * `mcp_activity` and rewrites no row.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = mcpActivityIdentityStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);
const ADDED = ['operation_id', 'submitted_digest', 'executed_digest', 'modified_by_user'];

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
const rows = (sqlite: Database) =>
  sqlite.query('SELECT rowid AS _rowid, * FROM mcp_activity ORDER BY id').all() as Row[];
const columns = (sqlite: Database) =>
  (sqlite.query('PRAGMA table_info(mcp_activity)').all() as { name: string }[]).map(
    (column) => column.name
  );

describe('m07-mcp-activity-identity on the v1 fixtures', () => {
  it('runs after the stages before it', () => {
    expect(INDEX).toBeGreaterThan(STAGES.findIndex((s) => s.id === 'm04-tree-child-ids'));
  });

  for (const fixture of ALL) {
    it(`${fixture}: adds the four columns and keeps every row as it was`, () => {
      const sqlite = load(fixture);
      run(sqlite, EARLIER);
      const before = rows(sqlite);

      expect(run(sqlite, THROUGH)).toEqual([STAGE_ID]);

      expect(columns(sqlite).slice(-4)).toEqual(ADDED);
      expect(rows(sqlite)).toEqual(
        before.map((row) => ({
          ...row,
          operation_id: null,
          submitted_digest: null,
          executed_digest: null,
          modified_by_user: null
        }))
      );
      const ledger = readLedger(sqlite)?.find((entry) => entry.stageId === STAGE_ID);
      expect(JSON.parse(ledger?.details ?? '{}')).toEqual({ activityRows: before.length });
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
