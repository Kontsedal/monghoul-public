/**
 * The plan of a SQLite script: every statement of the selection, else of the whole text, planned before anything
 * runs, as ClickHouse's (`clickhouseScriptPlan.ts`). Each statement passes the checks of a single
 * run (`planSqliteStatement`: the refusals, the class, writes, its bound values), and a refusal
 * names its statement. Each statement runs in its own host, as a single Run does.
 */
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  EMPTY_SCRIPT_TEXT,
  SQL_SCRIPT_MAX_STATEMENTS,
  scriptStatementText,
  scriptTooLongText
} from '@shared/providers/sql/sqlScript';
import { SqlSelectionError, StatementNotSupportedError } from '../../providerUnavailable';
import type { SqlSourceOffsets } from '../../sql/run/sqlProviders';
import { selectSqliteScript } from '../statements/sqliteStatements';
import { planSqliteStatement, type SqliteClassOf, type SqliteRunPlan } from './sqliteRunPlan';

/** A planned SQLite script: its statements in order, and the part of the text it covers. */
export interface SqliteScriptPlan {
  steps: SqliteRunPlan[];
  sourceStartUtf16: number;
  sourceEndUtf16: number;
}

/**
 * The plan of a script of `source` at `offsets`. Throws `SqlSelectionError` (an unclosed string or
 * comment, no statement), the host's error for a statement that does not prepare, or
 * `StatementNotSupportedError` (too many statements, or a statement a single run refuses, with its
 * number).
 */
export async function planSqliteScript(
  source: string,
  offsets: SqlSourceOffsets,
  options: { writes: boolean; parameters?: SqlRequest['parameters'] },
  classOf: SqliteClassOf
): Promise<SqliteScriptPlan> {
  const script = selectSqliteScript(source, offsets);
  if (!script.ok) throw new SqlSelectionError('PARSE_ERROR', script.diagnostic.message);
  if (script.statements.length === 0) throw new SqlSelectionError('EMPTY_QUERY', EMPTY_SCRIPT_TEXT);
  if (script.statements.length > SQL_SCRIPT_MAX_STATEMENTS) {
    throw new StatementNotSupportedError(
      'script-too-long',
      scriptTooLongText(script.statements.length)
    );
  }
  const steps: SqliteRunPlan[] = [];
  for (const [index, statement] of script.statements.entries()) {
    try {
      steps.push(
        await planSqliteStatement(source, statement, { explain: false, ...options }, classOf)
      );
    } catch (error) {
      if (error instanceof StatementNotSupportedError) {
        throw new StatementNotSupportedError(
          error.reason,
          scriptStatementText(index, error.message)
        );
      }
      throw error;
    }
  }
  return {
    steps,
    sourceStartUtf16: steps[0]?.sourceStartUtf16 ?? 0,
    sourceEndUtf16: steps.at(-1)?.sourceEndUtf16 ?? 0
  };
}
