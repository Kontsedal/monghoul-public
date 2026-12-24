/**
 * The Schema Analysis of a SQL table's sample: one pass over the rows of one sample read gives each
 * column its non-null count, its NULLs, its distinct values in
 * the sample, its smallest and largest value when its type has an order, and up to
 * `MAX_TRACKED_VALUES` values with their counts. One function serves both engines, and the counts
 * agree with each other because they come from the same rows. Pure.
 *
 * The answer is MongoDB's `SchemaField`, flat: `types` is the column's type text, `count` and
 * `present` the non-null values, `eligible` the rows read. A value longer than 200 characters is
 * text, not a category, so the column then tracks no values, as MongoDB's analyzer does.
 */
import type { SchemaField, SchemaValue } from '../../connectionTypes';
import { MAX_TRACKED_VALUES } from '../../schemaCuration';
import type { SqlCategory, SqlColumn } from './sqlResult';

/** A string longer than this is text rather than a category (MongoDB's `MAX_VALUE_LENGTH`). */
const SQL_SCHEMA_VALUE_LENGTH = 200;

/** The columns an analysis describes; a wider table describes its first ones. */
export const SQL_SCHEMA_MAX_COLUMNS = 512;

const INTEGER = /^-?\d+$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

/** -1, 0 or 1 for two decimal texts, exact, with no number in between. */
export function compareDecimalText(a: string, b: string): number {
  const negA = a.startsWith('-');
  const negB = b.startsWith('-');
  if (negA !== negB) return negA ? -1 : 1;
  const sign = negA ? -1 : 1;
  const [ia = '', fa = ''] = a.replace(/^-/, '').split('.');
  const [ib = '', fb = ''] = b.replace(/^-/, '').split('.');
  const intA = ia.replace(/^0+(?=\d)/, '');
  const intB = ib.replace(/^0+(?=\d)/, '');
  if (intA.length !== intB.length) return (intA.length < intB.length ? -1 : 1) * sign;
  if (intA !== intB) return (intA < intB ? -1 : 1) * sign;
  const width = Math.max(fa.length, fb.length);
  const fracA = fa.padEnd(width, '0');
  const fracB = fb.padEnd(width, '0');
  if (fracA === fracB) return 0;
  return (fracA < fracB ? -1 : 1) * sign;
}

/**
 * The order of two values of a category, or null when the category has none or a value is not one
 * the order reads (NaN, infinity in ClickHouse's text, a PostgreSQL `infinity` date).
 */
function compareIn(category: SqlCategory, a: string, b: string): number | null {
  switch (category) {
    case 'integer': {
      if (!INTEGER.test(a) || !INTEGER.test(b)) return null;
      const x = BigInt(a);
      const y = BigInt(b);
      return x === y ? 0 : x < y ? -1 : 1;
    }
    case 'decimal':
      return DECIMAL.test(a) && DECIMAL.test(b) ? compareDecimalText(a, b) : null;
    case 'float': {
      const x = Number(a);
      const y = Number(b);
      if (Number.isNaN(x) || Number.isNaN(y)) return null;
      return x === y ? 0 : x < y ? -1 : 1;
    }
    // One session writes every value of a column in one format and one zone, so the text order
    // is the time order for the years 1000 to 9999.
    case 'date':
    case 'time':
    case 'timestamp':
      if (!/^\d{4}-\d\d-\d\d|^\d\d:\d\d/.test(a) || !/^\d{4}-\d\d-\d\d|^\d\d:\d\d/.test(b)) {
        return null;
      }
      return a === b ? 0 : a < b ? -1 : 1;
    default:
      return null;
  }
}

interface ColumnAccumulator {
  nonNull: number;
  distinct: Set<string>;
  /** Keyed by the value's text; `null` once a value was long text. */
  values: Map<string, number> | null;
  overflow: boolean;
  min: string | undefined;
  max: string | undefined;
}

/** Each column of the sample as a `SchemaField`, in column order, at most `columnLimit`. */
export function analyzeSample(
  columns: readonly SqlColumn[],
  rows: readonly (readonly (string | null)[])[],
  columnLimit = SQL_SCHEMA_MAX_COLUMNS
): SchemaField[] {
  const described = columns.slice(0, columnLimit);
  const accumulators: ColumnAccumulator[] = described.map(() => ({
    nonNull: 0,
    distinct: new Set<string>(),
    values: new Map<string, number>(),
    overflow: false,
    min: undefined,
    max: undefined
  }));
  for (const row of rows) {
    described.forEach((column, index) => {
      const text = row[index];
      if (text === null || text === undefined) return;
      const acc = accumulators[index]!;
      acc.nonNull += 1;
      acc.distinct.add(text);
      if (acc.values !== null) {
        if (text.length > SQL_SCHEMA_VALUE_LENGTH) {
          acc.values = null;
        } else if (acc.values.has(text)) {
          acc.values.set(text, (acc.values.get(text) ?? 0) + 1);
        } else if (acc.values.size >= MAX_TRACKED_VALUES) {
          acc.overflow = true;
        } else {
          acc.values.set(text, 1);
        }
      }
      // Only a value the order reads takes part; `min` and `max` hold such values only.
      if (compareIn(column.category, text, text) === null) return;
      if (acc.min === undefined || (compareIn(column.category, text, acc.min) ?? 0) < 0) {
        acc.min = text;
      }
      if (acc.max === undefined || (compareIn(column.category, text, acc.max) ?? 0) > 0) {
        acc.max = text;
      }
    });
  }
  return described.map((column, index) => {
    const acc = accumulators[index]!;
    const values: SchemaValue[] = [...(acc.values ?? new Map<string, number>())]
      .map(([value, count]) => ({ value, type: column.typeName, count }))
      .sort((a, b) => b.count - a.count);
    return {
      name: column.name,
      types: [column.typeName],
      count: acc.nonNull,
      present: acc.nonNull,
      eligible: rows.length,
      typeCounts: { [column.typeName]: acc.nonNull },
      nulls: rows.length - acc.nonNull,
      distinct: acc.distinct.size,
      ...(acc.min === undefined ? {} : { min: acc.min }),
      ...(acc.max === undefined ? {} : { max: acc.max }),
      ...(acc.values === null ? {} : { values }),
      ...(acc.overflow && acc.values !== null ? { valuesOverflow: true as const } : {})
    };
  });
}
