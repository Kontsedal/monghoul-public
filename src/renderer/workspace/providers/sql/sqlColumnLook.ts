/**
 * How a SQL column's cells look beyond their category: the theme token
 * of a type with its own color (`bigint`, `uuid`), and whether a value is an instant that
 * draws in the app's date display format. PostgreSQL picks them by the type OID, ClickHouse
 * by the type text and the column's zone, each through its client adapter.
 */
import { SQL_TIMESTAMPTZ_TEXT } from '@renderer/features/sqlQuery/edit/sqlDateText';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';

/** What a cell draws in place of its text. */
export interface SqlCellDisplay {
  text: string;
  /** The text holds escapes: it draws in the binary colour. */
  binary: boolean;
  /** A cell with no value, such as a hash field with no TTL: it draws dim. */
  dim?: boolean;
}

export interface SqlColumnLook {
  /** The theme token of the column's type, when it is not its category's; null for none. */
  token: string | null;
  /** The instant of a value's text, or null: a column whose values are not instants has none. */
  instant: ((text: string) => Date | null) | null;
  /**
   * What a cell draws, when the engine shows it another way than its text: a Redis value's
   * escapes, a TTL in words. Null draws the cell as every engine does. The copies and the exports
   * keep the exact cell. `rowIndex` is the cell's row in the payload, when the caller knows it.
   */
  display?: (cell: SqlCell, rowIndex?: number) => SqlCellDisplay | null;
  /**
   * The cell's title in the engine's words, or undefined for the title every engine gives
   * (`sqlCellTitle`): a Redis empty cell is not SQL NULL.
   */
  title?: (cell: SqlCell, rowIndex?: number) => string | undefined;
}

export const PLAIN_LOOK: SqlColumnLook = { token: null, instant: null };

/** `timestamp with time zone`: the one PostgreSQL type that holds an instant. */
export const TIMESTAMPTZ_OID = 1184;

const TIMESTAMPTZ_LOOK: SqlColumnLook = {
  token: null,
  instant: (text) => SQL_TIMESTAMPTZ_TEXT.parse(text)
};

/**
 * PostgreSQL's look, by the type OID: `bigint` (20) and `uuid` (2950) with their category only,
 * and `timestamptz` (1184).
 */
export function postgresqlColumnLook(column: SqlColumn): SqlColumnLook {
  if (column.typeOid === 20 && column.category === 'integer')
    return { token: 'long', instant: null };
  if (column.typeOid === 2950 && column.category === 'other')
    return { token: 'uuid', instant: null };
  if (column.typeOid === TIMESTAMPTZ_OID) return TIMESTAMPTZ_LOOK;
  return PLAIN_LOOK;
}

const CLICKHOUSE_TEXT = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/;

/** One formatter for each zone: a column draws many values; null for a bad zone. */
const FORMATTERS = new Map<string, Intl.DateTimeFormat | null>();

function formatterOf(zone: string): Intl.DateTimeFormat | null {
  let formatter = FORMATTERS.get(zone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch {
      formatter = null;
    }
    FORMATTERS.set(zone, formatter);
  }
  return formatter;
}

/** The offset of `zone` at the instant `utcMs`, in milliseconds east of UTC; null for no zone. */
function offsetMs(zone: string, utcMs: number): number | null {
  const formatter = formatterOf(zone);
  if (!formatter) return null;
  const parts = formatter.formatToParts(new Date(utcMs));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second')
  );
  return wall - Math.floor(utcMs / 1000) * 1000;
}

/**
 * How far from the wall clock the two offsets are read. A zone's offset is from UTC-12 to UTC+14,
 * so each candidate instant is within 14 hours of the wall clock, and the samples must be farther
 * away than that: at 12 hours, Auckland's repeated hour is missed.
 */
const SAMPLE_MS = 36 * 60 * 60 * 1000;

/**
 * The instant of a ClickHouse DateTime text (`2026-10-24 08:05:00.123`) in `zone`: the wall clock
 * less the zone's offset at that time. The offsets 36 hours before and after give the candidates;
 * a candidate holds when the zone writes it as the same wall clock. A wall clock that happens two
 * times (the repeated hour of a daylight-saving change) has two, and the text cannot say which,
 * so it is null and the cell keeps the server's text. A wall clock the change skips
 * has none and reads with the offset before it. Milliseconds are the fraction's first three
 * digits, never rounded; null for a text or zone it cannot read.
 */
export function clickhouseInstant(text: string, zone: string): Date | null {
  const match = CLICKHOUSE_TEXT.exec(text);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, fraction] = match;
  const ms = fraction ? Number(fraction.slice(0, 3).padEnd(3, '0')) : 0;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (Number.isNaN(wall)) return null;
  const before = offsetMs(zone, wall - SAMPLE_MS);
  const after = offsetMs(zone, wall + SAMPLE_MS);
  if (before === null || after === null) return null;
  const holds = [...new Set([wall - before, wall - after])].filter(
    (utc) => offsetMs(zone, utc) === wall - utc
  );
  if (holds.length > 1) return null;
  return new Date((holds[0] ?? wall - before) + ms);
}

/** The inner type of `Nullable(...)` and `LowCardinality(...)`. */
function innerType(type: string): string {
  let inner = type.trim();
  for (;;) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(inner);
    if (!match) return inner;
    inner = match[1]!.trim();
  }
}

/** ClickHouse's look, by the type text: 64-bit and wider integers, UUID, DateTime in its zone. */
export function clickhouseColumnLook(column: SqlColumn): SqlColumnLook {
  const inner = innerType(column.typeName);
  const name = /^[A-Za-z0-9_]+/.exec(inner)?.[0] ?? '';
  if (/^U?Int(64|128|256)$/.test(name)) return { token: 'long', instant: null };
  if (name === 'UUID') return { token: 'uuid', instant: null };
  if ((name === 'DateTime' || name === 'DateTime64') && column.timeZone) {
    const zone = column.timeZone;
    return { token: null, instant: (text) => clickhouseInstant(text, zone) };
  }
  return PLAIN_LOOK;
}

/** A column's look, by the column: what the grid takes for every column. */
export type ColumnLookOf = (column: SqlColumn) => SqlColumnLook;

/**
 * The look of a column with no engine type, such as a Redis value's: no token, no
 * instant, so the cell draws by its category.
 */
export const neutralColumnLook: ColumnLookOf = () => PLAIN_LOOK;
