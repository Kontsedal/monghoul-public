/**
 * Stage 14, `p01-operation-logs-activity`: the operation logs take the canonical activity record.
 * It rebuilds `operation_logs` through `rebuildTable.ts`, because SQLite cannot change a CHECK or
 * drop a NOT NULL in place:
 * - `operation_type` becomes nullable; new rows use `category` and `action`, and the type stays for
 *   decoding older rows.
 * - `duration_ms` becomes nullable: an active row has none.
 * - `status` takes the seven canonical states and stays the one stored lifecycle state.
 * - `provider_id`, `provider_request`, `operation_id`, `parent_operation_id`, `activity_version`,
 *   `category`, `action`, `source`, `target_snapshot`, `started_at`, `finished_at` and
 *   `activity_metadata` are added as NULL: a row with no `activity_version` is legacy, and the
 *   reader derives its activity without a rewrite. `started_at` and `finished_at` hold seconds,
 *   like `created_at`.
 * No earlier stage rebuilds `operation_logs`, so an unknown column that inspection kept is carried.
 *
 * Then the unique index on `operation_id` (a legacy NULL repeats), the step table (whose foreign
 * key needs it) and the list indexes. `(created_at, id)` and `(status, created_at, id)` cover the
 * two old one-column indexes, which are dropped first so the rebuild does not recreate them. The
 * DDL is frozen here, not read from `schemaSql.ts`. The ledger row counts the logs.
 */
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage } from './stage';

/** `operation_logs` after this stage, as inside `CREATE TABLE operation_logs (…)`. */
const OPERATION_LOGS_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  operation_type TEXT CHECK(operation_type IN ('query', 'export', 'import', 'rename', 'copy', 'delete', 'create', 'other')),
  connection_id TEXT,
  connection_name TEXT,
  db_name TEXT,
  collection_name TEXT,
  query_code TEXT,
  query_response TEXT,
  duration_ms INTEGER,
  status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'success', 'error', 'cancelled', 'unknown', 'interrupted')),
  error TEXT,
  result_metadata TEXT,
  origin TEXT,
  created_at INTEGER NOT NULL,
  provider_id TEXT,
  provider_request TEXT,
  operation_id TEXT,
  parent_operation_id TEXT,
  activity_version INTEGER,
  category TEXT,
  action TEXT,
  source TEXT,
  target_snapshot TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  activity_metadata TEXT,
  FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE SET NULL
`;

export const operationLogsActivityStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'p01-operation-logs-activity',
  rebuilds: () => ['operation_logs'],
  carries: ['operation_logs'],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('DROP INDEX IF EXISTS idx_operation_logs_created_at');
    sqlite.exec('DROP INDEX IF EXISTS idx_operation_logs_status');
    const { rows, carried } = rebuildTable(sqlite, {
      table: 'operation_logs',
      columnsSql: OPERATION_LOGS_COLUMNS_SQL,
      indexes: [],
      carryUnknown: true
    });
    sqlite.exec(`
      CREATE UNIQUE INDEX idx_operation_logs_operation_id ON operation_logs(operation_id);
      CREATE TABLE operation_log_steps (
        operation_id TEXT NOT NULL REFERENCES operation_logs(operation_id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 64),
        phase TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        outcome TEXT,
        metadata TEXT,
        PRIMARY KEY (operation_id, sequence)
      );
      CREATE INDEX idx_operation_logs_created ON operation_logs(created_at, id);
      CREATE INDEX idx_operation_logs_provider ON operation_logs(provider_id, created_at, id);
      CREATE INDEX idx_operation_logs_category ON operation_logs(category, created_at, id);
      CREATE INDEX idx_operation_logs_state ON operation_logs(status, created_at, id);
      CREATE INDEX idx_operation_logs_parent ON operation_logs(parent_operation_id);
    `);
    return carried.length > 0 ? { logs: rows, carried } : { logs: rows };
  }
};
