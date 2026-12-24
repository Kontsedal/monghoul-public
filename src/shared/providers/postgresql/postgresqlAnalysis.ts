/**
 * PostgreSQL's own parts of the analysis: its refusal and review reasons. The shape every SQL
 * engine shares is `shared/providers/sql/sqlAnalysis.ts`.
 */

/** Why the allowlist refuses a statement. */
export type PostgresqlRefusalReason =
  | 'select-into'
  | 'row-lock'
  | 'explain-analyze'
  | 'explain-other'
  | 'call'
  | 'do'
  | 'copy'
  | 'prepared-statement'
  | 'session-setting'
  | 'transaction-control'
  | 'maintenance'
  | 'administration'
  | 'concurrent-index'
  | 'unlisted-ddl'
  | 'unlisted-statement';

/**
 * The sidecar's log line at the first parse, with `fromBytes` and `wasmBytes`. The packaged smoke
 * reads it to prove that the WASM came from the binary.
 */
export const PARSER_LOADED_MESSAGE = 'The PostgreSQL parser loaded';

/** Why a write needs the user's review. */
export type PostgresqlDestructiveReason =
  | 'no-where'
  | 'drop'
  | 'truncate'
  | 'cascade'
  | 'drop-column'
  | 'alter-column-type'
  | 'merge-delete'
  | 'merge-by-source'
  /** DO or CALL: code Monghoul cannot read, which can write anything. */
  | 'opaque-code'
  /** CREATE OR REPLACE of a view, a routine or a trigger: the old definition is gone. */
  | 'or-replace'
  /** ALTER SEQUENCE ... RESTART: the sequence can give values the table has already. */
  | 'sequence-restart'
  /** REFRESH MATERIALIZED VIEW: every row of the view is replaced. */
  | 'refresh'
  /** CLUSTER: the table is rewritten under a lock that blocks its reads. */
  | 'rewrite'
  /** CREATE RULE: later statements on the table run as the rule says. */
  | 'rule'
  /** ALTER TABLE ... DISABLE TRIGGER: the trigger's checks stop. */
  | 'disable-trigger';

/** Each reason as the confirm's protection strip lists it. */
export const DESTRUCTIVE_REASON_LABELS: Record<PostgresqlDestructiveReason, string> = {
  'no-where': 'every row (no WHERE)',
  drop: 'DROP',
  truncate: 'TRUNCATE',
  cascade: 'CASCADE',
  'drop-column': 'DROP COLUMN',
  'alter-column-type': 'ALTER COLUMN TYPE',
  'merge-delete': 'MERGE ... DELETE',
  'merge-by-source': 'MERGE ... NOT MATCHED BY SOURCE',
  'opaque-code': 'code Monghoul cannot read (DO, CALL)',
  'or-replace': 'OR REPLACE',
  'sequence-restart': 'RESTART of a sequence, which can repeat values',
  refresh: 'REFRESH, which replaces every row of the view',
  rewrite: 'CLUSTER or VACUUM FULL, which rewrite the table under a lock',
  rule: 'a RULE, which changes what later statements do',
  'disable-trigger': "DISABLE TRIGGER, which stops the trigger's checks"
};

/** SET or RESET outside a script: each run has its own session. */
export const SETTING_ONLY_IN_SCRIPT_TEXT =
  'SET lasts only for Run all or a Manual-commit transaction: each Run starts a new session.';

/** SET LOCAL in a script that commits each statement. */
export const SET_LOCAL_IN_SCRIPT_TEXT =
  'SET LOCAL ends with its own statement here. Use SET, or run it in Manual commit.';

/** SET search_path on a tab that selects a schema: each run sets the tab's. */
export const searchPathOnSchemaText = (schema: string) =>
  `This tab selects the schema ${schema}, so each statement uses it. Clear the schema, or qualify the names.`;

/** DO or CALL where only the user's own draft may run them. */
export const OPAQUE_CODE_NOT_HERE_TEXT =
  'DO and CALL run code Monghoul cannot read, so only your own SQL draft runs them.';

/** A command that runs outside a transaction, from where only a statement in one runs. */
export const MAINTENANCE_NOT_HERE_TEXT =
  'VACUUM, the CONCURRENTLY forms and REINDEX SCHEMA run outside a transaction, so only your own SQL draft runs them.';

/** What an AI assistant may run outside a transaction: a plain VACUUM. */
export const MAINTENANCE_LIGHT_TEXT =
  'An AI assistant may run a plain VACUUM or VACUUM ANALYZE only. Ask the user to run the rest.';

/** A command that runs outside a transaction, in one. */
export const maintenanceInTransactionText = (command: string) =>
  `${command} cannot run inside a transaction. Run it alone, in Run all with Auto-commit, or after you commit or roll back.`;

/** A routine, a trigger or a rule from an AI assistant or a run on open. */
export const ROUTINE_NOT_HERE_TEXT =
  'A function, a procedure, a trigger or a rule holds code that runs later, so only your own SQL draft creates one.';

/** The refusal of a SET of a setting a script may not change. */
export const unsafeSettingText = (command: string, name: string) =>
  `${command} ${name} does not run in Monghoul: a script may change the planner and memory settings and search_path only.`;

/** The refusal of a SET whose value is not a plain constant. */
export const settingValueText = (name: string) =>
  `SET ${name} takes a plain value here: a number, a string, on or off.`;

/** A reset in one transaction that would clear the run's own settings. */
export const RESET_ALL_IN_TRANSACTION_TEXT =
  'RESET ALL also clears the settings Monghoul sets for the transaction. RESET each setting instead.';
