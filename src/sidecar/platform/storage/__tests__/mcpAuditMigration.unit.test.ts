import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import * as schema from '@sidecar/platform/storage/schema';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { testSecretsProvider } from '@tests/helpers/secrets';
import type { SqliteSchemaDump } from '@tests/helpers/store/sqliteSchema';
import { asV1Store } from '@tests/helpers/store/v1StoreFile';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * The UPGRADE path for the 1.10.0 audit schema — the half `schemaParity.unit.test.ts` cannot see. Parity
 * compares a FRESH database against the test helper's DDL, and both have the new shape, so they
 * agree whether or not the upgrade does anything at all. What a real user carries is a
 * database WITHOUT `operation_logs.origin`, without the two `mcp_settings` columns and without
 * the `mcp_activity` table, and the only thing that adds them is the reopen.
 *
 * The second reopen is the other half: every ALTER here is guarded on "column already exists",
 * and a guard that is actually catching something else would only show up on the run after the
 * one that worked.
 *
 * `AppDatabase` is constructed in a CHILD process for the reason `dumpRealSchema.ts` documents:
 * it is a module-level singleton holding the log file and the paths captured at import.
 */
let dataDir: string;
let dbFile: string;
let fresh: SqliteSchemaDump;
let afterFirstUpgrade: SqliteSchemaDump;
let afterSecondUpgrade: SqliteSchemaDump;
let activityRowsAfterSecondUpgrade: number;

const dumpRealSchema = async (dir: string): Promise<SqliteSchemaDump> => {
  const proc = Bun.spawn(['bun', 'tests/helpers/store/dumpRealSchema.ts', dir], {
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const [, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);
  if (exitCode !== 0) {
    throw new Error(`dumpRealSchema.ts exited ${exitCode}: ${stderr || '(no stderr)'}`);
  }
  return JSON.parse(readFileSync(join(dir, 'schema.json'), 'utf8')) as SqliteSchemaDump;
};

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'monghoul-mcp-audit-migration-'));
  dbFile = join(dataDir, 'monghoul-v2.db');

  // 1. A real, current database - the shape a fresh install gets, and the target the upgraded
  //    one has to reach.
  fresh = await dumpRealSchema(dataDir);

  // 2. Put it back into the shape a pre-1.10.0 install is in.
  const seeded = new Database(asV1Store(dataDir));
  seeded.exec('ALTER TABLE operation_logs DROP COLUMN origin');
  seeded.exec('ALTER TABLE mcp_settings DROP COLUMN tool_policy');
  seeded.exec('ALTER TABLE mcp_settings DROP COLUMN activity_args_mode');
  seeded.exec('DROP TABLE mcp_activity');
  seeded.exec(
    `INSERT INTO operation_logs (id, operation_type, duration_ms, status, created_at)
     VALUES ('pre192', 'query', 5, 'success', 1000)`
  );
  seeded.exec(
    `INSERT INTO mcp_settings (id, enabled, token, review_mode_enabled, port, updated_at)
     VALUES (1, 1, 'legacy', 1, 27320, 0)`
  );
  seeded.close();

  // 3. Reopen through AppDatabase, which copies `monghoul.db` into `monghoul-v2.db` and runs the
  //    `v1-baseline` stage there, which adds the missing tables and columns, each checked.
  afterFirstUpgrade = await dumpRealSchema(dataDir);

  // A row written between the two opens: it must survive the second one. A `CREATE TABLE` that
  // stopped being `IF NOT EXISTS`, or a rebuild that forgot to copy, is invisible any other way.
  const between = new Database(dbFile);
  between.exec(
    `INSERT INTO mcp_activity (id, type, tool_name, outcome, created_at)
     VALUES ('a1', 'tool_call', 'execute_query', 'success', 2000)`
  );
  between.close();

  // 4. And again — every ALTER above must no-op rather than throw.
  afterSecondUpgrade = await dumpRealSchema(dataDir);

  const reopened = new Database(dbFile);
  activityRowsAfterSecondUpgrade = (
    reopened.query('SELECT COUNT(*) AS n FROM mcp_activity').get() as { n: number }
  ).n;
  reopened.close();
}, 90_000);

afterAll(() => {
  // Best-effort: on Windows the child's logger may still hold <dataDir>/logs/app.log briefly.
  try {
    if (dataDir && existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true });
  } catch {}
});

describe('the 1.10.0 audit migration, against a database that predates it', () => {
  it('adds operation_logs.origin', () => {
    expect(Object.keys(afterFirstUpgrade.columns['operation_logs'] ?? {})).toContain('origin');
  });

  it('adds both mcp_settings columns', () => {
    const columns = Object.keys(afterFirstUpgrade.columns['mcp_settings'] ?? {});
    // Named individually rather than in a loop: which one is missing is the whole diagnosis.
    expect(columns).toContain('tool_policy');
    expect(columns).toContain('activity_args_mode');
  });

  /** `v1-baseline` creates a missing 1.14.1 table from its frozen DDL, with every column. */
  it('creates the mcp_activity table with no migration entry of its own', () => {
    expect(Object.keys(afterFirstUpgrade.columns)).toContain('mcp_activity');
    expect(Object.keys(afterFirstUpgrade.columns['mcp_activity'] ?? {})).toEqual(
      expect.arrayContaining(['id', 'type', 'outcome', 'args_full', 'args_summary', 'created_at'])
    );
  });

  it('leaves the table free of CHECK constraints, so its vocabularies can grow', () => {
    // SQLite cannot ALTER a CHECK; widening one means rebuilding the table, which is exactly the
    // migration the `tabs` table needed for a single new tab type.
    expect(afterFirstUpgrade.checks['mcp_activity']).toEqual([]);
  });

  /**
   * The assertion the column-by-column ones above cannot make on their own: an upgraded database
   * is DEFINITIONALLY the same as a fresh one, so no integration test ends up running against a
   * shape only half this repo's users have. The dump is keyed by column name and carries type,
   * nullability, default and CHECKs - not ordinal position, which `ALTER TABLE ADD COLUMN`
   * legitimately appends differently from the `CREATE TABLE` a fresh install runs.
   */
  it('reaches the same schema a fresh install gets', () => {
    expect(afterFirstUpgrade).toEqual(fresh);
  });

  it('is idempotent — a second open changes nothing and throws nothing', () => {
    expect(afterSecondUpgrade).toEqual(afterFirstUpgrade);
  });

  it('keeps the rows written between the two opens', () => {
    expect(activityRowsAfterSecondUpgrade).toBe(1);
  });

  describe('what the new NULLs mean on the way out', () => {
    it("reads a pre-1.10.0 operation log's NULL origin as 'user'", async () => {
      const sqlite = new Database(dbFile);
      try {
        const db = drizzle(sqlite, { schema });
        const model = new OperationLogsModel(
          new OperationLogsRepository(db),
          new UIStateModel(new UIStateRepository(db))
        );

        expect(model.getActivity('pre192', undefined)?.activity.origin).toBe('user');
      } finally {
        sqlite.close();
      }
    });

    it('reads the NULL policy columns as the derivation and summary-only args', async () => {
      const sqlite = new Database(dbFile);
      try {
        const settings = await new MCPSettingsRepository(
          drizzle(sqlite, { schema }),
          testSecretsProvider()
        ).get();

        // review_mode_enabled was 1 on the seeded row, so the derived policy gates destructive.
        expect(settings.toolPolicy).toEqual({
          workspace: 'allow',
          appDelete: 'ask',
          database: 'ask'
        });
        expect(settings.activityArgsMode).toBe('summary');
      } finally {
        sqlite.close();
      }
    });
  });
});
