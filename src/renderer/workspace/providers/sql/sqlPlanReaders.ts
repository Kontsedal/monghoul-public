/**
 * Each SQL engine's plan reader: the plan in a result, the
 * Explain view's document of it, and its badge. They load with the first result of a plan's shape
 * (`planShape` in `sqlClientAdapters.ts`), in the plan's chunk (`providerQuery.planMember.ts`), so
 * the boot does not read the plan models (`boot-critical-path.md`, "The plan and the chart load on
 * first use").
 */
import {
  clickhouseExplainDocument,
  clickhouseExplainStats
} from '@renderer/results/views/explainView/planModel/explainView.clickhouse';
import {
  postgresqlExplainDocument,
  postgresqlExplainStats
} from '@renderer/results/views/explainView/planModel/explainView.postgresql';
import {
  sqliteExplainDocument,
  sqliteExplainStats
} from '@renderer/results/views/explainView/planModel/explainView.sqlite';
import { readClickhouseExplain } from '@shared/providers/clickhouse/clickhouseAnalyze';
import type { ClickhousePlanNode } from '@shared/providers/clickhouse/clickhousePlan';
import {
  type PostgresqlPlanNode,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { readSqlitePlan, type SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import type { ExplainStats } from '@shared/types';

/** A plan's root node: every engine's plan names its node's kind. */
export interface SqlPlanNode {
  nodeType: string;
}

/** An engine's plan: the plan in a result, the Explain view's document of it, its stats. */
export interface SqlPlanReader<Plan extends SqlPlanNode = SqlPlanNode> {
  read(result: SqlResult | null): Plan | null;
  document(plan: Plan): Record<string, unknown>;
  /** The badge's stats; `statement` is the plan's text when the window knows it. */
  stats(plan: Plan, statement?: string): ExplainStats;
}

const POSTGRESQL_PLAN: SqlPlanReader<PostgresqlPlanNode> = {
  read: readPostgresqlPlan,
  document: postgresqlExplainDocument,
  stats: postgresqlExplainStats
};

const CLICKHOUSE_PLAN: SqlPlanReader<ClickhousePlanNode> = {
  // The JSON plan of a Plan, or the tree of an Analyze.
  read: readClickhouseExplain,
  document: clickhouseExplainDocument,
  stats: clickhouseExplainStats
};

const SQLITE_PLAN: SqlPlanReader<SqlitePlanNode> = {
  read: readSqlitePlan,
  document: sqliteExplainDocument,
  stats: sqliteExplainStats
};

const READERS: Readonly<Record<string, SqlPlanReader>> = {
  postgresql: POSTGRESQL_PLAN as unknown as SqlPlanReader,
  clickhouse: CLICKHOUSE_PLAN as unknown as SqlPlanReader,
  sqlite: SQLITE_PLAN as unknown as SqlPlanReader
};

/** The plan reader of `providerId`'s engine, or undefined for an engine with no plan view. */
export function sqlPlanReaderOf(providerId: string | undefined): SqlPlanReader | undefined {
  return providerId === undefined ? undefined : READERS[providerId];
}
