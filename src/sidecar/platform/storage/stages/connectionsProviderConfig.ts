/**
 * Stage 11, `p01-connections-provider-config`: the profile table makes room for providers other
 * than MongoDB.
 *
 * The stage rebuilds `connections` through `rebuildTable.ts`, because SQLite cannot drop a NOT
 * NULL in place: `uri` becomes nullable, so a PostgreSQL profile needs no MongoDB URI as a
 * placeholder. It adds `provider_config_version` (1 for every row) and `provider_config` (NULL
 * for every row; a MongoDB profile keeps its own columns). Every other column, value, rowid, ID
 * and index survives, and so does every child row: the runner turns foreign keys off around the
 * stage and checks them before commit. Secret envelopes keep their bytes, and their AAD names the
 * row ID, which does not change.
 *
 * No stage before this one rebuilds `connections`, so a store may hold a column no release
 * creates there, which inspection kept. The rebuild carries it and the ledger row names it.
 *
 * The target DDL is frozen here, not read from `schemaSql.ts`, so a later stage cannot change what
 * this one does. The ledger row counts the profiles.
 */
import { rebuildTable } from '../rebuildTable';
import type { MigrationStage } from './stage';

/** `connections` after this stage, as inside `CREATE TABLE connections (…)`. */
const CONNECTIONS_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL DEFAULT 'mongodb',
  config_revision INTEGER NOT NULL DEFAULT 1,
  provider_config_version INTEGER NOT NULL DEFAULT 1,
  provider_config TEXT,
  name TEXT NOT NULL UNIQUE,
  uri TEXT,
  color TEXT,
  timeout INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  connection_mode TEXT CHECK(connection_mode IN ('uri', 'form')),
  host TEXT,
  port INTEGER,
  default_database TEXT,
  connection_type TEXT CHECK(connection_type IN ('direct', 'replica-set')),
  replica_set_name TEXT,
  read_preference TEXT CHECK(read_preference IN ('primary', 'primaryPreferred', 'secondary', 'secondaryPreferred', 'nearest')),
  result_cap INTEGER,
  auto_explain INTEGER,
  auto_run_on_open INTEGER,
  auto_schema_analysis TEXT,
  schema_sample_size TEXT,
  store_result_docs TEXT,
  auth_config TEXT,
  ssh_config TEXT,
  ssl_config TEXT,
  filter_config TEXT,
  write_protection TEXT,
  atlas_config TEXT,
  server_version TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
`;

export const connectionsProviderConfigStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'p01-connections-provider-config',
  rebuilds: () => ['connections'],
  carries: ['connections'],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const { rows, carried } = rebuildTable(sqlite, {
      table: 'connections',
      columnsSql: CONNECTIONS_COLUMNS_SQL,
      indexes: [],
      carryUnknown: true
    });
    return carried.length > 0 ? { profiles: rows, carried } : { profiles: rows };
  }
};
