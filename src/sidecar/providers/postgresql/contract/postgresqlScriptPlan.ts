/**
 * The plan of a PostgreSQL script: every statement of the selection, else of the whole text,
 * planned before anything runs. Each statement passes the checks of a single run
 * (`planPostgresqlRun`: the class, writes, its `$n` values), and a refusal names its statement, so
 * a script never runs part of itself up to a statement Monghoul would refuse.
 */
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  EMPTY_SCRIPT_TEXT,
  SQL_SCRIPT_MAX_STATEMENTS,
  scriptStatementText,
  scriptTooLongText
} from '@shared/providers/sql/sqlScript';
import { SqlSelectionError, StatementNotSupportedError } from '../../providerUnavailable';
import type {
  PostgresqlSourceOffsets,
  selectPostgresqlScript
} from '../statements/postgresqlAnalysis';
import { type PostgresqlRunPlan, planPostgresqlRun } from './postgresqlRunPlan';

/** The selection of a script, as `selectPostgresqlScript` gives it. */
export type SelectScript = typeof selectPostgresqlScript;

/** A planned script: its statements in order, and the part of the text it covers. */
export interface PostgresqlScriptPlan {
  steps: PostgresqlRunPlan[];
  sourceStartUtf16: number;
  sourceEndUtf16: number;
}

/**
 * The plan of a script of `source` at `offsets`. Throws `SqlSelectionError` (a parse error, no
 * statement) or `StatementNotSupportedError` (too many statements, or a statement a single run
 * refuses, with its number).
 */
export async function planPostgresqlScript(
  selectScript: SelectScript,
  source: string,
  offsets: PostgresqlSourceOffsets,
  options: {
    parameters: SqlRequest['parameters'];
    writes: boolean;
    /** The script runs in one transaction: SET LOCAL lasts in it. */
    transaction?: boolean;
    /** The tab's schema: a SET search_path does not run where each statement sets it. */
    schema?: string | null;
    /** DO and CALL run: the user's own draft. */
    opaqueCode?: boolean;
    /** The commands that run outside a transaction. */
    maintenance?: 'all' | 'light';
  }
): Promise<PostgresqlScriptPlan> {
  const script = await selectScript(source, offsets);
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
  const steps: PostgresqlRunPlan[] = [];
  for (const [index, picked] of script.statements.entries()) {
    try {
      // The checks of a single run, on the statement the script already picked.
      steps.push(
        await planPostgresqlRun(async () => picked, source, offsets, {
          explain: false,
          parameters: options.parameters,
          writes: options.writes,
          ...(options.opaqueCode ? { opaqueCode: true } : {}),
          ...(options.maintenance ? { maintenance: options.maintenance } : {}),
          script: { transaction: options.transaction === true, schema: options.schema ?? null }
        })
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
