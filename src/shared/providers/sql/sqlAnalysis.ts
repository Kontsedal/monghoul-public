/**
 * The analysis of SQL source, for every SQL engine. The sidecar makes it and never connects:
 * PostgreSQL's from its parser, ClickHouse's from its tokenizer. Every offset is a UTF-16 offset
 * into the analyzed text, and every range is half-open.
 */

/** The class of an allowed statement, or `unsupported` for one the allowlist refuses. */
export type SqlStatementClass = 'read' | 'dml' | 'ddl' | 'unsupported';

export interface SqlAnalyzedStatement {
  startUtf16: number;
  endUtf16: number;
  /** The engine's name of the statement, such as `SELECT` or `CREATE TABLE`. */
  command: string;
  statementClass: SqlStatementClass;
  allowed: boolean;
  /** A write that asks the user's confirm first, whatever the profile says. */
  requiresDestructiveReview: boolean;
  /** The engine's own code of why the allowlist refuses the statement. */
  reasonCode?: string;
  /** The engine's text of the refusal; the marker shows it. */
  reason?: string;
}

/** A parse error. `message` is the parser's text and can quote the source. */
export interface SqlDiagnostic {
  message: string;
  startUtf16: number;
  endUtf16: number;
}

/** Why no statement can run from the selection or the caret. */
export type SqlSelectionRefusal = 'EMPTY_QUERY' | 'MULTIPLE_STATEMENTS' | 'PARSE_ERROR';

type SqlSelection =
  | { state: 'statement'; statement: SqlAnalyzedStatement }
  | {
      state: 'refused';
      reasonCode: SqlSelectionRefusal;
      diagnostic?: SqlDiagnostic;
    };

export interface SqlAnalysis {
  /** SHA-256 of the exact UTF-8 text, as lowercase hex. */
  sourceHash: string;
  requestRevision: number;
  /** The statements of the whole text; empty when the whole text does not parse. */
  statements: SqlAnalyzedStatement[];
  /** The parse errors of the whole text. */
  diagnostics: SqlDiagnostic[];
  /** The statement a run takes from the selection or the caret. */
  selection: SqlSelection;
}

/** The refusal of a statement that is not a read where only reads run: Count rows, an export. */
export const WRITE_NOT_AVAILABLE_TEXT = 'Only a read statement runs here.';

/**
 * The editor's mark of a destructive write: a write to every row, DROP,
 * TRUNCATE and the other forms of the engine's list.
 */
export const DESTRUCTIVE_REVIEW_TEXT =
  'This statement can drop data or change every row. Run asks you to confirm it.';
