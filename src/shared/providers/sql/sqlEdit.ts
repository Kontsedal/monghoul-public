/**
 * A SQL result's edit facts for every engine: whether the grid may stage changes to the result,
 * for each column whether it may be edited, and for each row whether it may, with the reason when
 * not. PostgreSQL's names (`postgresqlEdit.ts`) are aliases of these.
 *
 * The sidecar keeps the edit snapshot (the row versions and the table fingerprint); the client
 * gets only opaque row tokens, which it cannot forge or read. A result with no `edit`
 * sidecar, or with `editable: false`, stays a read: its cells open the value inspector.
 */

/** Why a whole result is not editable. */
export type SqlResultEditRefusal =
  /** The capability is not in this build. */
  /** The profile is read-only, or the server user is (ClickHouse `readonly`). */
  | 'read-only'
  /** The statement is not one simple SELECT (a join, a CTE, an aggregate, a set operation...). */
  | 'shape'
  /** A column is computed, or comes from another table, or comes two times. */
  | 'columns'
  /** The relation is a view, a materialized view, a foreign table or a system table. */
  | 'relation-kind'
  /** The table is partitioned, a partition, or has inheritance children or parents. */
  | 'inheritance'
  /** The table has rewrite rules. */
  | 'rules'
  /** The login has SELECT on some columns only: a row's version needs the whole table. */
  | 'no-select-privilege'
  /** The table has no primary key, or a deferrable one; ClickHouse: no sorting key. */
  | 'no-key'
  /** A key column is not in the result, or its type has no exact codec. */
  | 'key-columns'
  /** The rows could not be matched to the table in time (2 s), or the read failed. */
  | 'capture'
  /** The edit snapshot expired, or a rerun, an edit of the profile or a write replaced it. */
  | 'expired'
  /** ClickHouse: the table's engine is not of the MergeTree family. */
  | 'engine'
  /**
   * ClickHouse: the table has a row policy. A policy can hide rows from the probe that a
   * change by key reaches too, so a shared key can read as unique.
   */
  | 'row-policy';

/** Why one column of an editable result is not editable. */
export type SqlColumnEditRefusal =
  | 'key'
  | 'identity'
  | 'generated'
  | 'type'
  | 'no-update-privilege'
  /** ClickHouse: a column of the partition key. */
  | 'partition-key'
  /** ClickHouse: the engine reads the column (a version, a sign, a summed column). */
  | 'engine-column'
  /** ClickHouse: a MATERIALIZED, ALIAS or EPHEMERAL column. */
  | 'computed';

/** Why one row of an editable result is not editable. */
export type SqlRowEditRefusal =
  /** Another row has the same key: an UPDATE by the key would change both. */
  | 'duplicate-key'
  /** A key cell can be text or bytes shown as `\x..`: the row cannot be found again exactly. */
  | 'ambiguous-key'
  /** A key cell is NULL or cut: no literal names the row. */
  | 'unknown-key';

export interface SqlEditColumn {
  /** The result column's ID (`cN`). */
  columnId: string;
  /** The table column's name and position. */
  name: string;
  attnum: number;
  /** The catalog type for the cast of a bound value, as the server writes it. */
  type: string;
  /** Null when the column may be edited. */
  refusal: SqlColumnEditRefusal | null;
  /** An enum column's labels in their sort order, for the editor's choice. */
  enumLabels?: string[];
  /** The column has a default: Set DEFAULT, also for a login with no INSERT. */
  hasDefault?: boolean;
  /**
   * A PostgreSQL domain's base type (`format_type`, through a domain over a domain): the editor
   * picks its input by it, a calendar or true and false. Absent for a column that is no domain.
   */
  baseType?: string;
}

/** One column an Add row form offers: every insertable column of the table. */
export interface SqlInsertField {
  /** A stable ID for the form; never a position. */
  fieldId: string;
  name: string;
  attnum: number;
  type: string;
  /** NOT NULL with no default, identity or generation: the form needs a value. */
  required: boolean;
  /** The column has a default the server fills: the form may leave it to DEFAULT. */
  hasDefault: boolean;
  /** The result column that shows this table column, when the SELECT has one. */
  columnId: string | null;
  /** An enum column's labels in their sort order, for the form's choice. */
  enumLabels?: string[];
  /** A PostgreSQL domain's base type, as `SqlEditColumn.baseType`. */
  baseType?: string;
}

export interface SqlInsertDescriptor {
  fields: SqlInsertField[];
  /** Null when Add row works; else why it does not (a required column the login cannot write). */
  refusal: 'no-insert-privilege' | 'required-column' | null;
}

/** The result's edit sidecar (envelope field `edit`). */
export type SqlResultEdit =
  | { editable: false; refusal: SqlResultEditRefusal }
  | {
      editable: true;
      /** The snapshot this result's tokens belong to. */
      snapshotId: string;
      /** The table: schema (ClickHouse: the database) and name, as the catalog has them. */
      relation: { schema: string; name: string };
      columns: SqlEditColumn[];
      /** One opaque token for each loaded row, in the result's row order. */
      rowTokens: string[];
      /** A token whose row may not be edited, and why. Absent when no row is refused. */
      rowRefusals?: Record<string, SqlRowEditRefusal>;
      insert: SqlInsertDescriptor;
      canDelete: boolean;
    };

/** The text a refusal shows on the cells and the menus. */
export const RESULT_EDIT_REFUSAL_TEXT: Record<SqlResultEditRefusal, string> = {
  'read-only': 'The connection is read-only.',
  shape: 'Only a SELECT of one table, with plain columns, can be edited.',
  columns: 'A column is computed or comes from another table, so the rows cannot be edited.',
  'relation-kind': 'Only the rows of a table can be edited, not of a view or a foreign table.',
  inheritance: 'The rows of a partitioned or inherited table cannot be edited here.',
  rules: 'The table has rewrite rules, so its rows cannot be edited here.',
  'no-select-privilege':
    // `has_table_privilege` is false also when column grants cover every column.
    'The login has SELECT on columns, not on the table. Editing needs the SELECT privilege on the whole table.',
  'no-key': 'The table has no primary key, so a row cannot be found again.',
  'key-columns': 'Add every primary key column to the SELECT to edit the rows.',
  capture: 'The rows could not be matched to the table. Run the query again to edit.',
  expired: 'Run the query again to edit.',
  engine: 'Only the rows of a MergeTree table can be edited.',
  'row-policy':
    'The table has a row policy. It can hide rows that a change would reach too, so the rows cannot be edited here.'
};

export const COLUMN_EDIT_REFUSAL_TEXT: Record<SqlColumnEditRefusal, string> = {
  key: 'A primary key value cannot be changed here.',
  identity: 'The server sets an identity column.',
  generated: 'The server computes a generated column.',
  type: 'This column type cannot be edited yet.',
  'no-update-privilege': 'The login may not change this column.',
  'partition-key': 'A partition key value cannot be changed here.',
  'engine-column':
    'The table engine reads this column (a version, a sign or a sum), so it cannot be changed here.',
  computed: 'The server computes this column.'
};

export const ROW_EDIT_REFUSAL_TEXT: Record<SqlRowEditRefusal, string> = {
  'duplicate-key': 'Another row has the same key, so this row cannot be found again.',
  'ambiguous-key':
    'The key of this row can be text or bytes, so the row cannot be found again exactly.',
  'unknown-key': 'A key value of this row is NULL or too long to show, so the row cannot be found.'
};
