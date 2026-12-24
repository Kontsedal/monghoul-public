/**
 * The Explain parts of a draft's Run route: the engine's check of a planned Explain
 * against its server, and the result limit of an Explain.
 */
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import { TRPCError } from '@trpc/server';
import { StatementNotSupportedError } from '../../providers/providerUnavailable';
import type { SqlRun, SqlRunPlan } from '../../providers/sql/run/sqlProviders';

/**
 * Refuses an Explain the server of `connectionId` does not run, before anything registers:
 * ClickHouse's Analyze where the probe did not answer `supported` (`SqlRun.explainRefusal`).
 */
export async function refuseUnrunExplain(
  run: SqlRun,
  connectionId: string,
  plan: SqlRunPlan
): Promise<void> {
  if (!plan.explain || !run.explainRefusal) return;
  const refused = await run.explainRefusal(connectionId, plan);
  if (refused === null) return;
  const cause = new StatementNotSupportedError('explain-option', refused);
  throw new TRPCError({ code: 'BAD_REQUEST', message: refused, cause });
}

/**
 * The rows a run may answer: an Explain's answer is one plan, never cut at the rows per fetch,
 * because ClickHouse's Analyze and Pipeline answer a row for each line. A read takes the asked
 * limit, else the profile's cap.
 */
export const runResultLimit = (plan: SqlRunPlan, asked: number | undefined, cap: number): number =>
  plan.explain ? SQL_RESULT_CAP.max : (asked ?? cap);
