/**
 * What a chart rounds. Charts draw IEEE doubles: safe integers and finite doubles are exact, but a
 * 64-bit integer past 2^53, a Decimal128 and a PostgreSQL numeric are rounded, so the chart draws
 * them with a note naming the field; the table, copy and export keep exact values. The documents
 * are relaxed Extended JSON: a reached Long or Decimal128 stays wrapped (`{$numberLong: '…'}`),
 * Int32 and Double are numbers, and a Long inside a script-built object is an already-rounded
 * number whose digits the exact-type marks keep, so the check reads those too.
 */

import type { ChartConfig, ExactTypeMark } from '../types';
import { CANONICAL_NUMBER } from './chartProfileScan';

/** A field of a chart and the kind of value that stops it. */
export interface InexactChartField {
  field: string;
  /** `text` is a number written as text that the chart reads as a number. */
  kind: 'long' | 'decimal' | 'text';
  /** The chart aggregates the field's values, so a count of the documents can replace it. */
  measured: boolean;
}

/** The parts of a chart configuration the rule reads. */
export type ChartExactnessConfig = Pick<
  ChartConfig,
  'chartType' | 'xAxisField' | 'yAxisField' | 'yAxisFields' | 'aggregation' | 'groupByFields'
> &
  Partial<Pick<ChartConfig, 'yCategoryField'>>;

/** The exact-type marks of the result the documents come from. */
export interface ResultMarks {
  /** The mark at `path` inside `doc`, the document at `index` of the result. */
  markOf: (doc: unknown, index: number, path: readonly string[]) => ExactTypeMark | undefined;
  /** The result dropped its marks past their bound, so a plain number may be a rounded Long. */
  truncated?: boolean;
}

const LIMIT = BigInt(Number.MAX_SAFE_INTEGER);

const walkPath = (doc: unknown, path: readonly string[]): unknown => {
  let current: unknown = doc;
  for (const part of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};

/** Whether the digits are an integer beyond ±(2^53 − 1). Text that is not an integer is not. */
function beyondSafe(digits: string): boolean {
  try {
    const big = BigInt(digits);
    return big > LIMIT || big < -LIMIT;
  } catch {
    return false;
  }
}

/** The kind of a wrapped value a double cannot hold exactly, or `undefined` for one it can. */
function envelopeKind(value: unknown): InexactChartField['kind'] | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1) return undefined;
  const inner = (value as Record<string, unknown>)[keys[0] as string];
  if (keys[0] === '$numberDecimal') return 'decimal';
  if (keys[0] === '$numberLong' && typeof inner === 'string' && beyondSafe(inner)) return 'long';
  return undefined;
}

/** The significant digits of a number's text: no sign, point, exponent, or outer zeros. */
const significantDigits = (text: string) =>
  text
    .replace(/[eE].*$/, '')
    .replace(/[-.]/g, '')
    .replace(/^0+/, '')
    .replace(/0+$/, '');

/**
 * Whether a double cannot hold a numeric text exactly. An integer text cannot beyond 2^53, as a
 * wrapped Long cannot. Another number text cannot when the double gives back other digits, as for
 * '0.12345678901234567'. Each such text has more than 15 significant digits.
 */
function inexactText(value: unknown): boolean {
  if (typeof value !== 'string' || !CANONICAL_NUMBER.test(value)) return false;
  if (/^-?\d+$/.test(value)) return beyondSafe(value);
  const double = Number(value);
  return (
    Number.isFinite(double) &&
    significantDigits(value) !== significantDigits(double.toExponential())
  );
}

/** A plain number the result's text shows rounded: its mark says so, or the marks are gone. */
function roundedNumber(
  value: unknown,
  doc: unknown,
  index: number,
  path: readonly string[],
  marks: ResultMarks | undefined
): boolean {
  if (typeof value !== 'number' || marks === undefined) return false;
  const mark = marks.markOf(doc, index, path);
  if (mark?.type === 'long' && mark.value !== undefined) return beyondSafe(mark.value);
  return marks.truncated === true && Number.isInteger(value) && !Number.isSafeInteger(value);
}

/**
 * The fields a chart reads as values and as labels. A measured field is aggregated, so a count
 * reads none. A scatter chart draws its X field as a number; the other kinds show it as a label.
 * A histogram reads only its X field, as a measured number: it counts the values in each bin. A
 * heatmap shows its `yCategoryField` as a label. A box plot reads its value field's every value,
 * so a count does not replace it.
 */
function fieldsOf(
  config: ChartExactnessConfig
): { name: string; numeric: boolean; measured: boolean }[] {
  if (config.chartType === 'histogram') {
    return config.xAxisField ? [{ name: config.xAxisField, numeric: true, measured: true }] : [];
  }
  const ys = config.yAxisFields?.length ? config.yAxisFields : [config.yAxisField ?? ''];
  const counted = config.aggregation === 'count' && config.chartType !== 'boxplot';
  const fields = [
    { name: config.xAxisField, numeric: config.chartType === 'scatter', measured: false },
    ...(counted ? [] : ys.map((name) => ({ name, numeric: true, measured: true }))),
    ...(config.chartType === 'heatmap' && config.yCategoryField
      ? [{ name: config.yCategoryField, numeric: false, measured: false }]
      : []),
    ...(config.groupByFields ?? []).map((name) => ({ name, numeric: false, measured: false }))
  ];
  const seen = new Set<string>();
  return fields.filter((f) => {
    if (!f.name || seen.has(f.name)) return false;
    seen.add(f.name);
    return true;
  });
}

/**
 * The fields of a chart that hold a value it cannot draw exactly, each once, with the first kind
 * found, in the order X, the measured fields, the group fields. A field drawn as a number is
 * refused for a wrapped Long beyond 2^53 or any Decimal128; every field is refused for a plain
 * number its mark shows rounded, because a label shows the rounded digits too. `textNumbers`
 * names the fields whose numeric text the chart reads as numbers: such a field drawn as a number
 * is refused for a text that a double cannot hold.
 */
export function inexactChartFields(
  docs: readonly unknown[],
  config: ChartExactnessConfig,
  marks?: ResultMarks,
  textNumbers?: ReadonlySet<string>
): InexactChartField[] {
  const found: InexactChartField[] = [];
  for (const field of fieldsOf(config)) {
    const path = field.name.split('.');
    const text = field.numeric && textNumbers?.has(field.name) === true;
    for (const [index, doc] of docs.entries()) {
      const value = walkPath(doc, path);
      const kind =
        (field.numeric ? envelopeKind(value) : undefined) ??
        (text && inexactText(value) ? 'text' : undefined) ??
        (roundedNumber(value, doc, index, path, marks) ? 'long' : undefined);
      if (kind) {
        found.push({ field: field.name, kind, measured: field.measured });
        break;
      }
    }
  }
  return found;
}

/**
 * The note a chart shows, and `chart_set` answers, for the fields it rounds. A SQL
 * result's note names numeric values.
 */
export function roundedChartNote(
  fields: readonly InexactChartField[],
  language: 'mongodb' | 'sql' = 'mongodb'
): string {
  const names = fields.map((f) => `"${f.field}"`).join(', ');
  const kinds = new Set(fields.map((f) => f.kind));
  const words: Record<InexactChartField['kind'], string> = {
    long: '64-bit integers beyond 2^53',
    decimal: language === 'sql' ? 'numeric values' : 'Decimal128 values',
    text: 'numbers stored as text with more than 15 digits'
  };
  const parts = (['long', 'decimal', 'text'] as const)
    .filter((k) => kinds.has(k))
    .map((k) => words[k]);
  const what =
    parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
  return `The chart rounds ${names}: ${fields.length === 1 ? 'it holds' : 'they hold'} ${what}, which a chart draws as approximate numbers. The table, copy and export keep the exact values.`;
}
