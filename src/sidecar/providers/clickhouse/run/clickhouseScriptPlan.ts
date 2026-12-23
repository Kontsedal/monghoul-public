/**
 * The plan of a ClickHouse script: every statement of the selection, else of the whole text, planned before anything runs, as PostgreSQL's (`postgresqlScriptPlan.ts`). Each
 * statement passes the checks of a single run (`planClickhouseStatement`: the class, writes, its
 * `{name:Type}` values), and a refusal names its statement. ClickHouse has no transactions and no
 * session here: each statement runs on its own request.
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
import {
  type ClickhouseRunPlan,
  planClickhouseStatement,
  selectClickhouseScript
} from '../statements/clickhouseStatements';

/** A planned ClickHouse script: its statements in order, and the part of the text it covers. */
export interface ClickhouseScriptPlan {
  steps: ClickhouseRunPlan[];
  sourceStartUtf16: number;
  sourceEndUtf16: number;
}

/**
 * The plan of a script of `source` at `offsets`. Throws `SqlSelectionError` (an unclosed string or
 * comment, no statement) or `StatementNotSupportedError` (too many statements, or a statement a
 * single run refuses, with its number).
 */
export function planClickhouseScript(
  source: string,
  offsets: SqlSourceOffsets,
  options: { parameters: SqlRequest['parameters']; writes: boolean }
): ClickhouseScriptPlan {
  const script = selectClickhouseScript(source, offsets);
  if (script.state === 'refused') {
    const message =
      script.reasonCode === 'EMPTY_QUERY'
        ? EMPTY_SCRIPT_TEXT
        : (script.diagnostic?.message ?? `No statement runs: ${script.reasonCode}`);
    throw new SqlSelectionError(script.reasonCode, message);
  }
  if (script.statements.length > SQL_SCRIPT_MAX_STATEMENTS) {
    throw new StatementNotSupportedError(
      'script-too-long',
      scriptTooLongText(script.statements.length)
    );
  }
  const steps = script.statements.map((picked, index) => {
    try {
      return planClickhouseStatement(source, picked, { explain: false, ...options });
    } catch (error) {
      if (error instanceof StatementNotSupportedError) {
        throw new StatementNotSupportedError(
          error.reason,
          scriptStatementText(index, error.message)
        );
      }
      throw error;
    }
  });
  return {
    steps,
    sourceStartUtf16: steps[0]?.sourceStartUtf16 ?? 0,
    sourceEndUtf16: steps.at(-1)?.sourceEndUtf16 ?? 0
  };
}
