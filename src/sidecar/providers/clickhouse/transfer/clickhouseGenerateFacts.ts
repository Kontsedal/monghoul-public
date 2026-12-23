/**
 * ClickHouse's facts for Generate Data, beside the import's `describe`, from `system.tables` and
 * `system.columns` (no row reads). ClickHouse has no unique or foreign key, so the facts are the
 * parsed types, the sorting key, the CHECK count and generation's refusals.
 * - Types are parsed under `Nullable`, `LowCardinality` and `SimpleAggregateFunction`. A zoneless
 *   `DateTime` takes the session's `timezone()`, so no value falls in a skipped hour.
 * - Array, Map, Tuple, Nested, Variant, Dynamic, JSON and geo columns are not generated (the writer
 *   cannot write them exactly); the server fills their default.
 * - The CHECK count comes from `create_table_query`.
 */
import {
  generateAggregateText,
  generateNestedText,
  type SqlGenerationFacts
} from '@shared/providers/sql/sqlGenerate';
import { parseClickhouseType, type SqlValueType } from '@shared/providers/sql/sqlGenerateTypes';
import { isNestedType, unwrapType } from './clickhouseImportStatements';

/** One column as `system.columns` gives it. */
export interface GenerateColumnRow {
  name: string;
  type: string;
  /** `DEFAULT`, `MATERIALIZED`, `ALIAS`, `EPHEMERAL` or empty. */
  defaultKind: string;
  inKey: boolean;
}

/** The default kinds whose column the server computes: the import's own text says so. */
const COMPUTED = new Set(['MATERIALIZED', 'ALIAS', 'EPHEMERAL']);

/** The CHECK constraints of a `CREATE TABLE` text; an ASSUME constraint is not one. */
export function checkCountOf(createQuery: string): number {
  return [
    ...createQuery.matchAll(
      /\bCONSTRAINT\s+(?:`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|\S+)\s+CHECK\b/gi
    )
  ].length;
}

/** A column's type for the generator: under its wrappers, with the session's zone for a time. */
export function typeOfColumn(type: string, sessionZone: string): SqlValueType {
  const parsed = { ...parseClickhouseType(unwrapType(type)), text: type };
  if (parsed.kind === 'timestamp' && parsed.timeZone === undefined) parsed.timeZone = sessionZone;
  return parsed;
}

/** The facts of the table's columns. */
export function generationFactsOf(
  columns: readonly GenerateColumnRow[],
  sessionZone: string,
  createQuery: string
): SqlGenerationFacts {
  const refusals: Record<string, string> = {};
  for (const column of columns) {
    if (COMPUTED.has(column.defaultKind.toUpperCase())) continue;
    const inner = unwrapType(column.type);
    if (isNestedType(inner)) refusals[column.name] = generateNestedText(column.name, inner);
    if (inner.startsWith('AggregateFunction(')) {
      refusals[column.name] = generateAggregateText(column.name);
    }
  }
  return {
    types: Object.fromEntries(columns.map((c) => [c.name, typeOfColumn(c.type, sessionZone)])),
    uniqueKeys: [],
    foreignKeys: [],
    checkCount: checkCountOf(createQuery),
    maxima: {},
    sortingKey: columns.filter((column) => column.inKey).map((column) => column.name),
    refusals
  };
}
