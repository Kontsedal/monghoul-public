/**
 * The columns and cells of a ClickHouse read. A column has its name, its ClickHouse type text and
 * the category the grid knows; a cell is the server's exact text of the value, SQL NULL as null. A DateTime column names the zone of its values, so
 * the client draws each as an instant.
 */
import type { SqlCategory, SqlColumn } from '@shared/providers/sql/sqlResult';
import type { ClickhouseToken } from '../client/clickhouseRows';

/** The format of a ClickHouse column's values (`sqlResultCodecs.ts`). */
export const CLICKHOUSE_VALUE_FORMAT = 'clickhouse-json';

/** The type inside `Nullable(...)` and `LowCardinality(...)`. */
function innerType(type: string): string {
  let inner = type.trim();
  for (;;) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(inner);
    if (!match) return inner;
    inner = match[1]!.trim();
  }
}

/** The grid's category of a type, from its name. */
export function categoryOf(type: string): SqlCategory {
  const inner = innerType(type);
  const name = /^[A-Za-z0-9_]+/.exec(inner)?.[0] ?? '';
  if (/^U?Int(8|16|32|64|128|256)$/.test(name)) return 'integer';
  if (/^(Float32|Float64|BFloat16)$/.test(name)) return 'float';
  if (/^Decimal(32|64|128|256)?$/.test(name)) return 'decimal';
  if (name === 'Bool') return 'boolean';
  if (name === 'Date' || name === 'Date32') return 'date';
  if (name === 'DateTime' || name === 'DateTime64') return 'timestamp';
  if (name === 'Time' || name === 'Time64') return 'time';
  if (name.startsWith('Interval')) return 'interval';
  // Nested values are exact JSON, which MongoDB's viewer expands; a geometry is arrays.
  if (
    /^(Array|Map|Tuple|Nested|JSON|Object|Variant|Dynamic|Point|Ring|LineString|MultiLineString|Polygon|MultiPolygon)$/.test(
      name
    )
  ) {
    return 'json';
  }
  if (/^(String|FixedString|Enum8|Enum16|UUID|IPv4|IPv6)$/.test(name)) return 'text';
  return 'other';
}

/**
 * The zone of a DateTime or DateTime64 column: the type's own (`DateTime64(3, 'UTC')`), else the
 * session's, which the server names in `X-ClickHouse-Timezone`. Undefined for any other type.
 */
function timeZoneOf(type: string, sessionZone: string | null): string | undefined {
  const match = /^DateTime(64)?(?:\((.*)\))?$/s.exec(innerType(type));
  if (!match) return undefined;
  // A zone name holds no quote: `Europe/Berlin`, `UTC`.
  const own = /'([^']+)'/.exec(match[2] ?? '')?.[1];
  return own ?? sessionZone ?? undefined;
}

/** The columns of a result's head: `c0`, `c1`, ... in order. */
export function clickhouseColumnsOf(
  names: readonly string[],
  types: readonly string[],
  sessionZone: string | null = null
): SqlColumn[] {
  return names.map((name, ordinal) => {
    const typeName = types[ordinal] ?? '';
    const timeZone = timeZoneOf(typeName, sessionZone);
    return {
      id: `c${ordinal}`,
      ordinal,
      name,
      typeName,
      format: CLICKHOUSE_VALUE_FORMAT,
      category: categoryOf(typeName),
      ...(timeZone === undefined ? {} : { timeZone })
    };
  });
}

const HEX = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));

/**
 * A result cell's value: the text as `clickhouseCellText` gives it, but bytes that are not
 * UTF-8 stay raw bytes, which the collector makes a bytes cell, so they never look like the text
 * `\x...`. In a `json` column they stay JSON text, and the read says the value is lossy.
 */
export function clickhouseCell(
  token: ClickhouseToken,
  category?: SqlCategory
): string | null | Uint8Array {
  if (token.t === 'bytes' && category !== 'json') return token.bytes;
  return clickhouseCellText(token, category);
}

/**
 * A value's text: a number as the server wrote it, bytes that are not UTF-8 as `\x` hex. In a
 * `json` column every value is JSON text, so a Dynamic or Variant string is a JSON string and the
 * client's JSON reader takes it.
 */
export function clickhouseCellText(token: ClickhouseToken, category?: SqlCategory): string | null {
  switch (token.t) {
    case 'null':
      return null;
    case 'bool':
      return token.value ? 'true' : 'false';
    case 'number':
    case 'json':
      return token.text;
    case 'text':
      return category === 'json' ? JSON.stringify(token.text) : token.text;
    case 'bytes': {
      let text = '\\x';
      for (const byte of token.bytes) text += HEX[byte];
      return category === 'json' ? JSON.stringify(text) : text;
    }
  }
}
