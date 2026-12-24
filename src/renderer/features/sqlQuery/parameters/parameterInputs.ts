/**
 * The input of a query parameter's field: the type the strip shows, the
 * input it draws, and whether the value fits the type. Pure.
 *
 * - **The type** is the server's when the describe told it (PostgreSQL), else the text's: a
 *   PostgreSQL cast (`$1::int`) or ClickHouse's `{name:Type}`.
 * - **The input** is the grid editor's for the same type: true and false for a boolean, the
 *   calendar for a date or a time, the labels for an enum, else the text.
 * - **A whole number or a decimal** is checked as the user types. A value that does not fit is
 *   marked, and it still saves: the server's answer is the last word.
 */

import type { DateTextCodec } from '@renderer/results/values/dateText';
import { clickhouseDateCodecOf } from '@shared/providers/clickhouse/clickhouseDateText';
import { clickhouseEnumLabels, editBaseType } from '@shared/providers/clickhouse/clickhouseEnum';
import { sqlDateCodecOf } from '../edit/sqlDateText';
import type { ParameterField } from './providerQuery.parameters';

export type ParameterInputKind = 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'enum';

export interface ParameterInput {
  kind: ParameterInputKind;
  /** The type beside the label: the server's, else the text's; null when neither tells one. */
  typeLabel: string | null;
  /** A date or a time: the calendar's text form. */
  codec?: DateTextCodec;
  /** An enum: its labels in their order. */
  labels?: string[];
  /** A ClickHouse enum also takes the number of a label. */
  numbered?: true;
  /** A whole number: the smallest and the largest value of the type. */
  range?: { min: bigint; max: bigint };
  /** The server could not tell the type: its reason. */
  unknown?: string;
}

/** The type names of a PostgreSQL cast that the date input reads, as `format_type` writes them. */
const POSTGRESQL_DATE_TYPES: Record<string, string> = {
  date: 'date',
  timestamp: 'timestamp without time zone',
  timestamptz: 'timestamp with time zone',
  'timestamp without time zone': 'timestamp without time zone',
  'timestamp with time zone': 'timestamp with time zone'
};

/** PostgreSQL's whole number types, with their size in bits. */
const POSTGRESQL_INTEGER_BITS: Record<string, number> = {
  smallint: 16,
  int2: 16,
  integer: 32,
  int: 32,
  int4: 32,
  bigint: 64,
  int8: 64
};

const POSTGRESQL_DECIMALS = new Set([
  'numeric',
  'decimal',
  'real',
  'float4',
  'double precision',
  'float8',
  'float'
]);

/** ClickHouse's SQL aliases of its whole number types. */
const CLICKHOUSE_INTEGER_ALIASES: Record<string, string> = {
  tinyint: 'Int8',
  smallint: 'Int16',
  int: 'Int32',
  integer: 'Int32',
  bigint: 'Int64'
};

const signedRange = (bits: number) => ({
  min: -(2n ** BigInt(bits - 1)),
  max: 2n ** BigInt(bits - 1) - 1n
});
const unsignedRange = (bits: number) => ({ min: 0n, max: 2n ** BigInt(bits) - 1n });

/** A PostgreSQL type name with no schema, no size and single spaces: `numeric(10, 2)` is `numeric`. */
function postgresqlName(type: string): string {
  return type
    .toLowerCase()
    .replace(/^pg_catalog\./, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function postgresqlInput(field: ParameterField): ParameterInput {
  const described = field.described;
  const typeLabel = described?.type ?? field.type;
  const unknown = described ? undefined : field.unknownType;
  const base = postgresqlName(described?.base ?? field.type ?? '');
  const shown = { typeLabel, ...(unknown ? { unknown } : {}) };
  if (base === 'boolean' || base === 'bool') return { kind: 'boolean', ...shown };
  if (described?.category === 'E' && described.labels) {
    return { kind: 'enum', labels: described.labels, ...shown };
  }
  const bits = POSTGRESQL_INTEGER_BITS[base];
  if (bits !== undefined) return { kind: 'integer', range: signedRange(bits), ...shown };
  if (POSTGRESQL_DECIMALS.has(base)) return { kind: 'decimal', ...shown };
  const codec = sqlDateCodecOf(POSTGRESQL_DATE_TYPES[base] ?? '');
  if (codec) return { kind: 'date', codec, ...shown };
  return { kind: 'text', ...shown };
}

function clickhouseInput(field: ParameterField): ParameterInput {
  const type = field.type ?? '';
  const base = editBaseType(type);
  const typeLabel = field.type;
  if (/^bool(ean)?$/i.test(base)) return { kind: 'boolean', typeLabel };
  const codec = clickhouseDateCodecOf(type);
  if (codec) return { kind: 'date', codec, typeLabel };
  const labels = clickhouseEnumLabels(type);
  if (labels) return { kind: 'enum', labels, numbered: true, typeLabel };
  const integer = /^(U?)Int(8|16|32|64|128|256)$/i.exec(
    CLICKHOUSE_INTEGER_ALIASES[base.toLowerCase()] ?? base
  );
  if (integer) {
    const bits = Number(integer[2]);
    return {
      kind: 'integer',
      range: integer[1] ? unsignedRange(bits) : signedRange(bits),
      typeLabel
    };
  }
  if (/^(Float(32|64)|Double|Float|Decimal(32|64|128|256)?\s*\(.*\))$/is.test(base)) {
    return { kind: 'decimal', typeLabel };
  }
  return { kind: 'text', typeLabel };
}

/** The input of `field`: its type, its kind, and what the kind needs. */
export function parameterInputOf(field: ParameterField): ParameterInput {
  if (field.dialect === 'clickhouse') return clickhouseInput(field);
  // SQLite names no type: a value is text, which binds as a number in its plain form.
  if (field.dialect === 'sqlite') return { kind: 'text', typeLabel: null };
  return postgresqlInput(field);
}

const WHOLE_NUMBER = /^[+-]?\d(?:_?\d)*$/;
const DECIMAL = /^[+-]?(?:\d(?:_?\d)*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const NOT_A_NUMBER = /^[+-]?(?:inf|infinity|nan)$/i;

export const notWholeNumberText = 'Not a whole number.';
export const notNumberText = 'Not a number.';
export const outOfRangeText = (type: string, range: { min: bigint; max: bigint }) =>
  `Out of the range of ${type}: ${range.min} to ${range.max}.`;
export const notLabelText = (type: string) => `Not a label of ${type}.`;

/**
 * Why `value` does not fit `input`'s type, or undefined. NULL, no value and an empty text are not
 * marked: an empty field is where a value starts.
 */
export function invalidValueText(
  input: ParameterInput,
  value: string | null | undefined
): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = value.trim();
  if (text === '') return undefined;
  if (input.kind === 'integer') {
    if (!WHOLE_NUMBER.test(text)) return notWholeNumberText;
    const number = BigInt(text.replace(/_/g, ''));
    const { range } = input;
    if (range && (number < range.min || number > range.max)) {
      return outOfRangeText(input.typeLabel ?? 'the type', range);
    }
    return undefined;
  }
  if (input.kind === 'decimal') {
    return DECIMAL.test(text) || NOT_A_NUMBER.test(text) ? undefined : notNumberText;
  }
  if (input.kind === 'enum' && input.labels && !input.labels.includes(value)) {
    if (input.numbered && /^-?\d+$/.test(text)) return undefined;
    return notLabelText(input.typeLabel ?? 'the type');
  }
  return undefined;
}
