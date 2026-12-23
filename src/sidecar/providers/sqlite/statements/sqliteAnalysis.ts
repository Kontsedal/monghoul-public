/**
 * The editor's analysis of SQLite source: the statements, the one a run
 * takes, and each one's class, command and refusal for the editor's markers. It reads keywords
 * only, so typing never starts a host process. The class is a guess from the verb; Run asks the
 * host for the real class from SQLite's bytecode, and the plan's refusals come from that.
 */
import {
  type SqlAnalysis,
  type SqlAnalyzedStatement,
  WRITE_NOT_AVAILABLE_TEXT
} from '@shared/providers/sql/sqlAnalysis';
import type { SqlSourceOffsets } from '../../sql/run/sqlProviders';
import { sqlSourceHash } from '../../sql/run/sqlSelection';
import { sqliteCommandOf, sqliteReviewReasons } from '../run/sqliteRunPlan';
import type { SqliteStatementClass } from './sqliteClassify';
import { sqlitePragmaOf, sqlitePragmaReads } from './sqlitePragma';
import {
  type SqliteStatement,
  selectSqliteStatement,
  splitSqlite,
  sqliteStatementRefusal
} from './sqliteStatements';

const READ_VERBS = new Set(['SELECT', 'VALUES', 'EXPLAIN']);
const TRANSACTION_VERBS = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE']);

/** The class the verb suggests: a PRAGMA reads only when `sqlitePragmaReads` says so. */
export function sqliteKeywordClass(statement: SqliteStatement): SqliteStatementClass {
  const { command } = sqliteCommandOf(statement, 'read');
  if (command === 'ATTACH' || command === 'DETACH') return 'attach';
  if (TRANSACTION_VERBS.has(command)) return 'transaction';
  if (READ_VERBS.has(command)) return 'read';
  if (command === 'PRAGMA') {
    // Only a PRAGMA of the read list reads: the bytecode misses some that write.
    const pragma = sqlitePragmaOf(statement.tokens);
    return pragma && sqlitePragmaReads(pragma) ? 'read' : 'write';
  }
  return 'write';
}

function analyzed(statement: SqliteStatement, writes: boolean): SqlAnalyzedStatement {
  const { startUtf16, endUtf16 } = statement;
  const hostClass = sqliteKeywordClass(statement);
  const { command, statementClass } = sqliteCommandOf(statement, hostClass);
  const shown = {
    startUtf16,
    endUtf16,
    command,
    statementClass,
    requiresDestructiveReview: hostClass !== 'read' && sqliteReviewReasons(statement).length > 0
  };
  const refusal = sqliteStatementRefusal(statement, hostClass);
  if (refusal) {
    return { ...shown, allowed: false, reasonCode: 'refused-statement', reason: refusal };
  }
  if (hostClass !== 'read' && !writes) {
    return {
      ...shown,
      allowed: false,
      reasonCode: 'write-not-available',
      reason: WRITE_NOT_AVAILABLE_TEXT
    };
  }
  return { ...shown, allowed: true };
}

/** The analysis the editor shows: the statements and the one a run takes. Pure. */
export function analyzeSqliteSql(
  input: SqlSourceOffsets & { text: string; requestRevision: number },
  writes = false
): SqlAnalysis {
  const whole = splitSqlite(input.text);
  const picked = selectSqliteStatement(input.text, input);
  return {
    sourceHash: sqlSourceHash(input.text),
    requestRevision: input.requestRevision,
    statements: whole.ok ? whole.statements.map((statement) => analyzed(statement, writes)) : [],
    diagnostics: whole.ok ? [] : [whole.diagnostic],
    selection:
      picked.state === 'statement'
        ? { state: 'statement', statement: analyzed(picked.statement, writes) }
        : picked
  };
}
