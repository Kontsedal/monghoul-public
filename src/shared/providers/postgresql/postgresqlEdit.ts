/**
 * A SQL result's edit facts: whether the grid may stage changes to the result, and for each
 * column whether it may be edited, with the reason when it may not.
 *
 * The sidecar keeps the edit snapshot (the row versions and the table fingerprint); the client
 * gets only opaque row tokens, which it cannot forge or read. A result with no `edit`
 * sidecar, or with `editable: false`, stays a read: its cells open the value inspector.
 */

import type {
  SqlColumnEditRefusal,
  SqlEditColumn,
  SqlInsertDescriptor,
  SqlInsertField,
  SqlResultEdit,
  SqlResultEditRefusal
} from '../sql/sqlEdit';
import type { SqlResult } from '../sql/sqlResult';

// The result's edit facts are every SQL engine's (`sql/sqlEdit.ts`): these are PostgreSQL's names
// for them.
export type PgResultEditRefusal = SqlResultEditRefusal;
export type PgColumnEditRefusal = SqlColumnEditRefusal;
export type PgEditColumn = SqlEditColumn;
export type PgInsertField = SqlInsertField;
export type PgInsertDescriptor = SqlInsertDescriptor;
export type PgResultEdit = SqlResultEdit;
export { COLUMN_EDIT_REFUSAL_TEXT, RESULT_EDIT_REFUSAL_TEXT } from '../sql/sqlEdit';

/** One cell's new value: exact text, SQL NULL, or the column's DEFAULT (a keyword, never text). */
export type PgEditValue = { kind: 'value'; text: string } | { kind: 'null' } | { kind: 'default' };

/** One staged change. An update names result columns; an insert names insert fields. */
export type PgRowChange =
  | { kind: 'update'; rowToken: string; values: Record<string, PgEditValue> }
  | { kind: 'delete'; rowToken: string }
  | { kind: 'insert'; draftId: string; values: Record<string, PgEditValue> };

/** What the client sends to prepare: the snapshot and its staged changes. */
export interface PgMutationInput {
  snapshotId: string;
  changes: PgRowChange[];
}

export const PG_MUTATION_LIMITS = {
  changes: 100,
  batchBytes: 4 * 1024 * 1024,
  cellBytes: 1024 * 1024
} as const;

/** One bound parameter as the review shows it: its place, its cast, and its text or NULL. */
export interface PgPreviewParameter {
  index: number;
  type: string;
  /** The value's text, or null for SQL NULL and for a row version. */
  text: string | null;
  /** A row version the read captured (`tableoid`, `xmin`, `ctid`): the client never sees it. */
  version?: true;
}

/** One statement of a prepared batch, in the order it runs. */
export interface PgPreviewStatement {
  /** The place of the change in the canonical order; the receipt's ordinal too. */
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  /** The SQL with placeholders; the values are in `parameters`, never in the text. */
  sql: string;
  parameters: PgPreviewParameter[];
  /** The row the change acts on: its token, or the new row's draft ID. */
  target: { rowToken: string } | { draftId: string };
  /**
   * The columns the change sets and their new values, by attnum order. The old values are the
   * client's own result: the sidecar keeps the keys and the versions only.
   */
  cells: { column: string; value: PgEditValue }[];
  /**
   * ClickHouse: one statement is a stage, and it runs every change of its kind, in this
   * order. PostgreSQL's statement is one change, `changeIndex`.
   */
  changeIndexes?: number[];
}

/** One change of a prepared batch, for a review whose statements are stages (ClickHouse). */
export interface PgPreviewChange {
  changeIndex: number;
  kind: 'update' | 'delete' | 'insert';
  target: { rowToken: string } | { draftId: string };
  cells: { column: string; value: PgEditValue }[];
}

/** What prepare answers: the batch to review, with no write done and no lock held. */
export interface PgPreparedMutation {
  /** The preview's single-use ID; apply names it (60 s, one per tab). */
  previewId: string;
  /** The batch digest the apply must match. */
  digest: string;
  /** When the preview expires, in epoch milliseconds. */
  expiresAt: number;
  relation: { schema: string; name: string };
  /** The database the batch runs in, for the review's place line. */
  database: string;
  statements: PgPreviewStatement[];
  counts: { updates: number; deletes: number; inserts: number };
  /** The connection's name, for the review's protection strip. */
  connectionName: string;
  /** The connection is write-protected: Apply asks MongoDB's confirm first. */
  writeProtected: boolean;
  /**
   * ClickHouse: the table's active parts hold over 10 GiB, so the review says
   * that ClickHouse rewrites every data part that holds a changed row.
   */
  largeTable?: true;
  /**
   * ClickHouse: the server user cannot read `system.row_policies`, so a row policy may
   * hide rows that the changes reach too. The review shows the risk.
   */
  rowPolicyUnread?: true;
  /**
   * ClickHouse: each change in the server's order. A statement is a stage that runs
   * many changes, so the review lists the changes from here. PostgreSQL leaves it out.
   */
  changes?: PgPreviewChange[];
}

/**
 * What `providerMutations.applyBatch` answers (tRPC keeps the name `apply` for itself): the
 * apply's operation, its status, and its result. A committed batch's payload has one returned
 * row a change, in `changeIndex` order; a rolled-back one names the change in
 * `error.changeIndex` when one statement failed.
 */
export interface PgApplyAnswer {
  operationId: string;
  /** `rejected`: nothing ran (a run of the tab in flight, a refused profile). */
  status: 'success' | 'error' | 'cancelled' | 'unknown' | 'rejected';
  result: SqlResult;
}

/** The command a grid batch's receipt, result and log row name: one batch has no one tag. */
export const ROW_CHANGES_COMMAND = 'ROW CHANGES';

/** The command an import batch's receipt and result name: its error can quote a value. */
export { TABLE_IMPORT_COMMAND } from '../sql/sqlTableImport';

/** A prepared preview lives this long. */
export const PG_PREVIEW_TTL_MS = 60_000;
