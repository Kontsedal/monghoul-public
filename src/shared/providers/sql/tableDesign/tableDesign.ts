/**
 * The one entry of the table-dialog builders: the statement of a design on its engine, or every
 * problem it has. The renderer's preview, Open as Draft and the sidecar's `prepareDesign` and
 * `executeDesign` all call it. Pure.
 */
import { clickhouseDesignStatement } from './clickhouseDesign';
import { postgresqlDesignStatement } from './postgresqlDesign';
import { sqliteDesignStatement } from './sqliteDesign';
import type {
  DesignCommand,
  DesignResult,
  TableDesign,
  TableDesignEngine
} from './tableDesign.types';

export function designStatement(design: TableDesign): DesignResult {
  switch (design.target.providerId) {
    case 'postgresql':
      return postgresqlDesignStatement(design);
    case 'clickhouse':
      return clickhouseDesignStatement(design);
    default:
      return sqliteDesignStatement(design);
  }
}

/** The design's table, as the dialogs and the toasts name it: `schema.table` or `table`. */
export function designTableName(design: TableDesign): string {
  const table = design.action === 'create-table' ? design.name : design.target.table;
  const target = design.target;
  if (target.providerId === 'postgresql') return `${target.schema}.${table}`;
  if (target.providerId === 'clickhouse') return `${target.database}.${table}`;
  return table;
}

/**
 * Whether the planner's command is the builder's: PostgreSQL and ClickHouse name the whole command,
 * such as `CREATE INDEX`; SQLite's planner names the verb only, such as `CREATE`.
 */
export function designCommandMatches(
  engine: TableDesignEngine,
  planned: string,
  expected: DesignCommand
): boolean {
  if (engine === 'sqlite') return planned === expected.split(' ')[0];
  return planned === expected;
}
