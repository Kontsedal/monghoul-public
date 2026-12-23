/**
 * The plan model of an Explain view's document: the engine's plan
 * in the document, through its adapter. Pure. The Explain controller and the tab's plan history
 * both read it, so a plan of the history and the shown plan are one model.
 */
import type { PlanModel } from '@shared/providers/plan/planModel';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { mongodbPlanModel } from '@shared/providers/plan/planModel.mongodb';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import { sqliteNamesOf } from '@shared/providers/plan/planStatement';
import { clickhousePlanOf } from './explainView.clickhouse';
import { postgresqlPlanOf } from './explainView.postgresql';
import { sqlitePlanOf } from './explainView.sqlite';

/**
 * The plan model of a document: a SQL engine's plan, or MongoDB's explain; `undefined`
 * for a document that is neither. `statement` is the text the plan is of, when the window knows
 * it: SQLite names a table by its alias, and the statement's aliases (`sqliteNamesOf`) give the
 * table back.
 */
export function planModelOfDocument(
  data: Record<string, unknown>,
  statement?: string
): PlanModel | undefined {
  const postgresql = postgresqlPlanOf(data);
  if (postgresql) return postgresqlPlanModel(postgresql, statement);
  const clickhouse = clickhousePlanOf(data);
  if (clickhouse) return clickhousePlanModel(clickhouse);
  const sqlite = sqlitePlanOf(data);
  if (sqlite) {
    return sqlitePlanModel(sqlite, statement === undefined ? undefined : sqliteNamesOf(statement));
  }
  return mongodbPlanModel(data);
}
