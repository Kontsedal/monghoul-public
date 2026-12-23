/**
 * Generate Data for a SQL table: the column types the generator reads. A parser turns the
 * engine's type text (PostgreSQL's `format_type`, ClickHouse's `system.columns.type`) into a
 * `SqlValueType`; the default generator, the range clamps and the formatter of a value read it.
 * A type the generator does not write is `unsupported`: such a column stays out of the INSERT.
 */

/** What a generated value of the column is. */
export type SqlValueKind =
  | 'integer'
  | 'decimal'
  | 'float'
  | 'money'
  | 'boolean'
  | 'text'
  | 'date'
  | 'timestamp'
  | 'time'
  | 'interval'
  | 'uuid'
  | 'json'
  | 'bytes'
  | 'inet'
  | 'cidr'
  | 'mac'
  | 'ipv6'
  | 'enum'
  | 'array'
  | 'unsupported';

/** A column's type, as the generator reads it. */
export interface SqlValueType {
  kind: SqlValueKind;
  /** The type text it was read from. */
  text: string;
  /** An integer's bounds, as decimal text: a 64-bit or wider bound does not fit a number. */
  min?: string;
  max?: string;
  /** A decimal's digits and the digits after the point; absent for `numeric` with no limit. */
  precision?: number;
  scale?: number;
  /** The most characters of a text (`varchar(n)`, `char(n)`), or bytes (`FixedString(N)`). */
  length?: number;
  /** `length` counts UTF-8 bytes, not characters (ClickHouse `FixedString`). */
  bytes?: boolean;
  /** A time with its zone: PostgreSQL `timestamptz` and `timetz`. */
  zone?: boolean;
  /** The digits of a second's fraction: `timestamp(p)`, `DateTime64(p)`; `DateTime` has 0. */
  fraction?: number;
  /**
   * The zone a ClickHouse `DateTime` reads its text in: the type's own, else the session's (the
   * writer's facts set it). A generated time is written as that zone's wall clock of a real
   * instant, so it never falls in an hour a clock change skips.
   */
  timeZone?: string;
  /** An enum's labels, in order; absent when the catalog sent none. */
  labels?: string[];
  element?: SqlValueType;
}

/** The hints of the PostgreSQL catalog that the type text does not hold. */
export interface PgTypeHints {
  /** `pg_type.typtype`: `e` an enum, `d` a domain. */
  typtype?: string;
  /** `pg_type.typcategory`: `S` a string type, `N` a numeric type. */
  typcategory?: string;
  /** An enum's labels (the catalog sends up to 500). */
  enumLabels?: string[];
  /** A domain's base type, as `format_type` text. */
  baseType?: string;
  /** An array's element hints (an enum's labels, a domain's base type). */
  element?: PgTypeHints;
}

const unsupported = (text: string): SqlValueType => ({ kind: 'unsupported', text });

const integer = (text: string, min: string, max: string): SqlValueType => ({
  kind: 'integer',
  text,
  min,
  max
});

const PG_INTEGERS: Record<string, [string, string]> = {
  smallint: ['-32768', '32767'],
  integer: ['-2147483648', '2147483647'],
  bigint: ['-9223372036854775808', '9223372036854775807']
};

const PG_SIMPLE: Record<string, SqlValueKind> = {
  real: 'float',
  'double precision': 'float',
  money: 'money',
  boolean: 'boolean',
  text: 'text',
  date: 'date',
  uuid: 'uuid',
  json: 'json',
  jsonb: 'json',
  bytea: 'bytes',
  inet: 'inet',
  cidr: 'cidr',
  macaddr: 'mac',
  macaddr8: 'mac'
};

/** The number in the first `(n)` of a type text, or undefined. */
const modifierOf = (text: string): number | undefined => {
  const found = /\((\d+)\)/.exec(text);
  return found ? Number(found[1]) : undefined;
};

/** A PostgreSQL type from its `format_type` text and the catalog's hints. */
export function parsePostgresqlType(text: string, hints: PgTypeHints = {}): SqlValueType {
  const type = text.trim();
  if (type.endsWith('[]')) {
    // `format_type` keeps no dimensions: `integer[][]` reads `integer[]`.
    const element = parsePostgresqlType(type.replace(/(\[\])+$/, ''), hints.element);
    if (element.kind === 'unsupported' || element.kind === 'array') return unsupported(type);
    return { kind: 'array', text: type, element };
  }
  if (hints.typtype === 'e') {
    return { kind: 'enum', text: type, ...(hints.enumLabels ? { labels: hints.enumLabels } : {}) };
  }
  if (hints.typtype === 'd') {
    if (hints.baseType === undefined) return unsupported(type);
    return { ...parsePostgresqlType(hints.baseType), text: type };
  }
  const bounds = PG_INTEGERS[type];
  if (bounds) return integer(type, bounds[0], bounds[1]);
  const simple = PG_SIMPLE[type];
  if (simple) return { kind: simple, text: type };
  const numeric = /^numeric(?:\((\d+)(?:,(\d+))?\))?$/.exec(type);
  if (numeric) {
    if (numeric[1] === undefined) return { kind: 'decimal', text: type };
    return {
      kind: 'decimal',
      text: type,
      precision: Number(numeric[1]),
      scale: Number(numeric[2] ?? 0)
    };
  }
  if (/^(?:character varying|character)(?:\(\d+\))?$/.test(type)) {
    const length = modifierOf(type) ?? (type === 'character' ? 1 : undefined);
    return { kind: 'text', text: type, ...(length === undefined ? {} : { length }) };
  }
  if (type === '"char"') return { kind: 'text', text: type, length: 1, bytes: true };
  if (type === 'name') return { kind: 'text', text: type, length: 63, bytes: true };
  const time = /^(timestamp|time)(?:\((\d)\))? (with|without) time zone$/.exec(type);
  if (time) {
    return {
      kind: time[1] === 'timestamp' ? 'timestamp' : 'time',
      text: type,
      fraction: time[2] === undefined ? 6 : Number(time[2]),
      ...(time[3] === 'with' ? { zone: true } : {})
    };
  }
  if (/^interval\b/.test(type)) return { kind: 'interval', text: type };
  // An extension's string type (`citext`): any text the server reads.
  if (hints.typcategory === 'S') return { kind: 'text', text: type };
  return unsupported(type);
}

const CH_INTEGER_BITS: Record<string, number> = {
  Int8: 8,
  Int16: 16,
  Int32: 32,
  Int64: 64,
  Int128: 128,
  Int256: 256
};

/** The bounds of a ClickHouse integer of `bits`, signed or not. */
function clickhouseBounds(bits: number, signed: boolean): [string, string] {
  if (!signed) return ['0', (2n ** BigInt(bits) - 1n).toString()];
  const half = 2n ** BigInt(bits - 1);
  return [(-half).toString(), (half - 1n).toString()];
}

const CH_DECIMAL_PRECISION: Record<string, number> = {
  Decimal32: 9,
  Decimal64: 18,
  Decimal128: 38,
  Decimal256: 76
};

/** The inside of `Name(...)`, or undefined when the text is not that wrapper. */
const insideOf = (text: string, name: string): string | undefined =>
  text.startsWith(`${name}(`) && text.endsWith(')')
    ? text.slice(name.length + 1, -1).trim()
    : undefined;

/** The labels of `Enum8('a' = 1, 'it\'s' = 2)`, in order. */
function enumLabelsOf(inside: string): string[] {
  const labels: string[] = [];
  const quoted = /'((?:[^'\\]|\\.)*)'\s*=\s*-?\d+/g;
  for (const found of inside.matchAll(quoted)) {
    labels.push((found[1] ?? '').replace(/\\(.)/g, '$1'));
  }
  return labels;
}

/** A ClickHouse type from its `system.columns` type text. */
export function parseClickhouseType(text: string): SqlValueType {
  const type = text.trim();
  const wrapped = insideOf(type, 'Nullable') ?? insideOf(type, 'LowCardinality');
  if (wrapped !== undefined) return { ...parseClickhouseType(wrapped), text: type };
  const array = insideOf(type, 'Array');
  if (array !== undefined) {
    const element = parseClickhouseType(array);
    if (element.kind === 'unsupported' || element.kind === 'array') return unsupported(type);
    return { kind: 'array', text: type, element };
  }
  const signed = CH_INTEGER_BITS[type];
  if (signed !== undefined) {
    const [min, max] = clickhouseBounds(signed, true);
    return integer(type, min, max);
  }
  const unsigned = type.startsWith('U') ? CH_INTEGER_BITS[type.slice(1)] : undefined;
  if (unsigned !== undefined) {
    const [min, max] = clickhouseBounds(unsigned, false);
    return integer(type, min, max);
  }
  if (type === 'Float32' || type === 'Float64' || type === 'BFloat16') {
    return { kind: 'float', text: type };
  }
  const decimal = /^Decimal\((\d+),\s*(\d+)\)$/.exec(type);
  if (decimal) {
    return {
      kind: 'decimal',
      text: type,
      precision: Number(decimal[1]),
      scale: Number(decimal[2])
    };
  }
  const sized = /^(Decimal32|Decimal64|Decimal128|Decimal256)\((\d+)\)$/.exec(type);
  if (sized) {
    return {
      kind: 'decimal',
      text: type,
      precision: CH_DECIMAL_PRECISION[sized[1] ?? ''] ?? 9,
      scale: Number(sized[2])
    };
  }
  if (type === 'Bool') return { kind: 'boolean', text: type };
  if (type === 'String') return { kind: 'text', text: type };
  const fixed = /^FixedString\((\d+)\)$/.exec(type);
  if (fixed) return { kind: 'text', text: type, length: Number(fixed[1]), bytes: true };
  if (type === 'Date' || type === 'Date32') return { kind: 'date', text: type };
  const zoned = /^DateTime(?:\('([^']*)'\))?$/.exec(type);
  if (zoned) {
    return {
      kind: 'timestamp',
      text: type,
      fraction: 0,
      ...(zoned[1] ? { timeZone: zoned[1] } : {})
    };
  }
  const wide = /^DateTime64\((\d)(?:,\s*'([^']*)')?\)$/.exec(type);
  if (wide) {
    return {
      kind: 'timestamp',
      text: type,
      fraction: Number(wide[1]),
      ...(wide[2] ? { timeZone: wide[2] } : {})
    };
  }
  if (type === 'UUID') return { kind: 'uuid', text: type };
  if (type === 'IPv4') return { kind: 'inet', text: type };
  if (type === 'IPv6') return { kind: 'ipv6', text: type };
  const enumInside = insideOf(type, 'Enum8') ?? insideOf(type, 'Enum16');
  if (enumInside !== undefined)
    return { kind: 'enum', text: type, labels: enumLabelsOf(enumInside) };
  return unsupported(type);
}

/** The kinds whose value is a number: a range, a count up from the column's maximum. */
export const NUMBER_KINDS: ReadonlySet<SqlValueKind> = new Set([
  'integer',
  'decimal',
  'float',
  'money'
]);

/** The largest value a decimal holds, below 10^(precision - scale); undefined for no limit. */
export function decimalLimit(type: SqlValueType): number | undefined {
  if (type.kind !== 'decimal' || type.precision === undefined) return undefined;
  const scale = type.scale ?? 0;
  return 10 ** (type.precision - scale) - 10 ** -scale;
}

/**
 * A number range the type holds: an integer's bounds, a decimal's digits and scale. A range the
 * clamp empties keeps its floor as both ends.
 */
export function clampRange(
  type: SqlValueType,
  range: { min: number; max: number; decimals?: number }
): { min: number; max: number; decimals: number } {
  let { min, max } = range;
  let decimals = range.decimals ?? 0;
  if (type.kind === 'integer') {
    min = Math.max(min, Number(type.min ?? min));
    max = Math.min(max, Number(type.max ?? max));
    decimals = 0;
  } else if (type.kind === 'decimal') {
    const limit = decimalLimit(type);
    if (limit !== undefined) {
      min = Math.max(min, -limit);
      max = Math.min(max, limit);
    }
    decimals = type.scale ?? decimals;
  }
  if (max < min) max = min;
  return { min, max, decimals };
}
