import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { operationLogsActivityStage } from '@sidecar/platform/storage/stages/operationLogsActivity';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { BACKUP_DIR } from '@sidecar/platform/storage/storeBackup';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import {
  markStoreServed,
  prepareStore,
  V1_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';

/**
 * The stage `p01-operation-logs-activity` on the v1 fixtures: `operation_logs` takes the canonical
 * activity columns and states, every legacy row stays as it was, and the step table hangs off the
 * unique operation ID.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = operationLogsActivityStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);
const APP_VERSION = '2.1.0-test';
const NEW_COLUMNS = [
  'provider_id',
  'provider_request',
  'operation_id',
  'parent_operation_id',
  'activity_version',
  'category',
  'action',
  'source',
  'target_snapshot',
  'started_at',
  'finished_at',
  'activity_metadata'
];
const STATES = ['queued', 'running', 'success', 'error', 'cancelled', 'unknown', 'interrupted'];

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
    appVersion: APP_VERSION,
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
const logs = (sqlite: Database) =>
  all(sqlite, 'SELECT rowid AS _rowid, * FROM operation_logs ORDER BY rowid');
const withoutNew = (rows: Row[]) =>
  rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([k]) => !NEW_COLUMNS.includes(k)))
  );
const indexNames = (sqlite: Database) =>
  all(
    sqlite,
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'operation_logs' AND sql IS NOT NULL ORDER BY name"
  ).map((row) => row['name']);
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
const insertLog = (id: string, extra: Record<string, string | number | null> = {}) => {
  const values: Record<string, string | number | null> = {
    id,
    status: 'success',
    created_at: 1,
    ...extra
  };
  const columns = Object.keys(values);
  const sql = (value: string | number | null) =>
    value === null ? 'NULL' : typeof value === 'number' ? String(value) : `'${value}'`;
  return `INSERT INTO operation_logs (${columns.join(', ')}) VALUES (${columns
    .map((column) => sql(values[column] ?? null))
    .join(', ')})`;
};

function stopOf(action: () => unknown): StoreStartupError {
  try {
    action();
  } catch (error) {
    return error as StoreStartupError;
  }
  throw new Error('the start did not stop');
}

describe('p01-operation-logs-activity on the v1 fixtures', () => {
  it('follows the saved-work stage, rebuilds and carries operation_logs', () => {
    expect(STAGES[INDEX - 1]?.id).toBe('p01-saved-work-variants');
    expect(operationLogsActivityStage.rebuilds(new Database(':memory:'))).toEqual([
      'operation_logs'
    ]);
    expect(operationLogsActivityStage.carries).toEqual(['operation_logs']);
    expect(operationLogsActivityStage.drops).toEqual({ columns: [], tables: [] });
  });

  for (const fixture of ALL) {
    it(`${fixture}: keeps every legacy row and value, and takes the new indexes`, () => {
      const sqlite = beforeStage(fixture);
      const rows = logs(sqlite);
      const links =
        'SELECT a.id, l.id AS log FROM mcp_activity a LEFT JOIN operation_logs l ON l.id = a.operation_log_id WHERE a.operation_log_id IS NOT NULL ORDER BY a.id';
      const hasActivity =
        all(sqlite, "SELECT 1 FROM sqlite_master WHERE name = 'mcp_activity'").length > 0;
      const linksBefore = hasActivity ? all(sqlite, links) : [];
      expect(indexNames(sqlite)).toEqual([
        'idx_operation_logs_connection_id',
        'idx_operation_logs_created_at',
        'idx_operation_logs_operation_type',
        'idx_operation_logs_status'
      ]);

      expect(run(sqlite)).toEqual([STAGE_ID]);

      // Every legacy row keeps its rowid and every value; the new columns are NULL.
      expect(withoutNew(logs(sqlite))).toEqual(rows);
      for (const row of logs(sqlite)) {
        for (const column of NEW_COLUMNS)
          expect({ column, value: row[column] }).toEqual({ column, value: null });
      }
      if (hasActivity) expect(all(sqlite, links)).toEqual(linksBefore);
      expect(indexNames(sqlite)).toEqual([
        'idx_operation_logs_category',
        'idx_operation_logs_connection_id',
        'idx_operation_logs_created',
        'idx_operation_logs_operation_id',
        'idx_operation_logs_operation_type',
        'idx_operation_logs_parent',
        'idx_operation_logs_provider',
        'idx_operation_logs_state'
      ]);
      expect(all(sqlite, 'PRAGMA foreign_key_check')).toEqual([]);
      expect(details(sqlite)).toEqual({ logs: rows.length });
    });
  }

  it('the two tables and their indexes equal the head schema', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const head = new Database(':memory:');
    createTables(head);
    const upgraded = structure(sqlite);
    const fresh = structure(head);
    const keys = Object.keys(fresh).filter(
      (key) =>
        key === 'table operation_logs' ||
        key === 'table operation_log_steps' ||
        key.startsWith('index idx_operation_logs')
    );
    expect(keys.length).toBe(10);
    for (const key of keys)
      expect({ key, shape: upgraded[key] }).toEqual({ key, shape: fresh[key] });
  });

  it('the status CHECK takes the seven states and the legacy types; the rest is refused', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);

    STATES.forEach((state, n) => {
      expect(fails(sqlite, insertLog(`s${n}`, { status: state }))).toBeNull();
    });
    expect(fails(sqlite, insertLog('bad-state', { status: 'done' }))).not.toBeNull();
    // A canonical row has no type and, while active, no duration.
    expect(
      fails(
        sqlite,
        insertLog('active', { status: 'running', operation_type: null, duration_ms: null })
      )
    ).toBeNull();
    expect(
      fails(sqlite, insertLog('legacy-type', { operation_type: 'export', duration_ms: 3 }))
    ).toBeNull();
    expect(fails(sqlite, insertLog('bad-type', { operation_type: 'select' }))).not.toBeNull();
    expect(fails(sqlite, insertLog('no-created', { created_at: null }))).not.toBeNull();
  });

  it('the operation ID is unique where it is set; legacy rows repeat NULL', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);

    expect(fails(sqlite, insertLog('a'))).toBeNull();
    expect(fails(sqlite, insertLog('b'))).toBeNull();
    expect(fails(sqlite, insertLog('c', { operation_id: 'op-1' }))).toBeNull();
    expect(fails(sqlite, insertLog('d', { operation_id: 'op-1' }))).not.toBeNull();
  });

  it('a step needs its parent, cascades with it, and takes sequences 1 to 64', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    sqlite.exec(insertLog('parent', { operation_id: 'op-1', status: 'running' }));
    const step = (operation: string, sequence: number) =>
      `INSERT INTO operation_log_steps (operation_id, sequence, phase, started_at) VALUES ('${operation}', ${sequence}, 'executing', 1)`;

    expect(fails(sqlite, step('op-1', 1))).toBeNull();
    expect(fails(sqlite, step('op-1', 64))).toBeNull();
    expect(fails(sqlite, step('op-1', 0))).not.toBeNull();
    expect(fails(sqlite, step('op-1', 65))).not.toBeNull();
    expect(fails(sqlite, step('op-1', 1))).not.toBeNull();
    expect(fails(sqlite, step('op-missing', 1))).not.toBeNull();
    expect(
      fails(
        sqlite,
        "INSERT INTO operation_log_steps (operation_id, sequence, started_at) VALUES ('op-1', 2, 1)"
      )
    ).not.toBeNull();

    sqlite.exec("DELETE FROM operation_logs WHERE id = 'parent'");

    expect(all(sqlite, 'SELECT count(*) AS n FROM operation_log_steps')).toEqual([{ n: 0 }]);
  });

  it('a deleted profile still sets its logs to no connection', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const owner = all(
      sqlite,
      'SELECT connection_id FROM operation_logs WHERE connection_id IS NOT NULL'
    )[0]?.['connection_id'] as string;
    expect(owner).toBeDefined();

    sqlite.query('DELETE FROM connections WHERE id = ?').run(owner);

    expect(all(sqlite, `SELECT 1 FROM operation_logs WHERE connection_id = '${owner}'`)).toEqual(
      []
    );
    expect(all(sqlite, 'SELECT count(*) AS n FROM operation_logs')[0]?.['n']).toBeGreaterThan(0);
  });

  it('carries a log column a 2.0 store kept, and names it', () => {
    const sqlite = load(SEEDED[0] as string);
    sqlite.exec('ALTER TABLE operation_logs ADD COLUMN user_tag TEXT');
    sqlite.query("UPDATE operation_logs SET user_tag = 'mine'").run();
    run(sqlite, EARLIER);
    const before = logs(sqlite);

    run(sqlite);

    expect(withoutNew(logs(sqlite))).toEqual(before);
    expect(details(sqlite)).toEqual({ logs: before.length, carried: ['user_tag'] });
  });

  it('runs once: a second start applies nothing and changes no log', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const after = logs(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(logs(sqlite)).toEqual(after);
  });
});

describe('a failure in p01-operation-logs-activity', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best effort: Windows may hold a file a finalizer has not released.
      }
    }
  });

  function start(dir: string, stages: readonly MigrationStage[]): string[] {
    const plan = prepareStore(dir, { stages, appVersion: APP_VERSION });
    const sqlite = new Database(plan.dbPath);
    try {
      sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
      const applied = upgradeStore(sqlite, { stages, appVersion: APP_VERSION, dataDir: dir, plan });
      markStoreServed(sqlite);
      return applied;
    } finally {
      sqlite.close();
    }
  }

  const failsAfterSteps: MigrationStage = {
    ...operationLogsActivityStage,
    apply(sqlite) {
      operationLogsActivityStage.apply(sqlite);
      throw new Error('injected after the step table');
    }
  };

  it('a failure after the rebuild and the step table rolls back and keeps the backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'logs-stage-'));
    dirs.push(dir);
    const v1 = new Database(join(dir, V1_STORE_FILE));
    v1.exec('PRAGMA foreign_keys = OFF');
    v1.exec(`BEGIN;\n${readFileSync(join(FIXTURES, SEEDED[0] as string), 'utf8')}\nCOMMIT;`);
    v1.close();
    start(dir, EARLIER);
    const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
    const store = new Database(plan.dbPath, { readonly: true });
    const rows = logs(store);
    const shape = structure(store);
    store.close();
    const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    const v1Hash = hashOf(join(dir, V1_STORE_FILE));

    const stop = stopOf(() =>
      start(dir, [...EARLIER, failsAfterSteps, ...STAGES.slice(INDEX + 1)])
    );

    expect(stop.code).toBe('STORE_STAGE_FAILED');
    expect(stop.message).toContain(`${STAGE_ID} failed and changed nothing`);
    const backups = readdirSync(join(dir, BACKUP_DIR));
    expect(backups.length).toBe(1);
    const after = new Database(plan.dbPath, { readonly: true });
    try {
      expect(logs(after)).toEqual(rows);
      expect(structure(after)).toEqual(shape);
      expect(readLedger(after)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
    } finally {
      after.close();
    }
    expect(hashOf(join(dir, V1_STORE_FILE))).toBe(v1Hash);
  });
});
