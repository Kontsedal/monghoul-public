/**
 * The rows of a SQL Generate Data run. Each turned-on column of the table gets a
 * value from MongoDB's generator (`generateFieldNodeValue` in `dataGenerator.ts`: Faker, Literal,
 * List, Range, a json sub-tree, an array), a count up from the column's maximum, or a parent row of
 * its foreign key. `formatSqlCell` turns the value into the text cell that the import's writer
 * takes; the writer then checks it with the column's type, as for an imported value.
 *
 * The null percent applies to every source. The one exception is a column of a
 * compound foreign key: it takes its parent tuple whole, so its null percent stays 0.
 *
 * Uniqueness comes from the row's number in the run, not from chance: a number counts
 * up from `max + 1`, a text takes `-<tag>-<n>` (the tag is 4 characters a run, so a second run
 * does not repeat the first), a date steps a day a row and a timestamp a millisecond. A text is cut
 * to its column's length when it is made; a unique text keeps its tail.
 *
 * Faker is loaded on demand (`createSqlRowGenerator` imports `dataGenerator.ts`), so this module
 * adds nothing to the sidecar's boot graph.
 */
import type {
  SqlGenerateColumn,
  SqlGenerateField,
  SqlGenerateForeignKey,
  SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { GENERATE_TAG_LENGTH, sequenceStart } from '@shared/providers/sql/sqlGenerate';
import { NUMBER_KINDS, type SqlValueType } from '@shared/providers/sql/sqlGenerateTypes';
import type { SqlImportCell } from '@shared/providers/sql/sqlTableImport';
import type { FieldNode } from '../../../shared/types';
import type { SqlBatchRow } from '../sqlBatchRun';

type Engine = SqlGenerateTable['engine'];

const DAY_MS = 86_400_000;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** A UTF-8 cut: the longest start of `text` within `bytes` bytes, with no split character. */
function cutBytes(text: string, bytes: number): string {
  let out = '';
  let used = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (used + size > bytes) break;
    out += char;
    used += size;
  }
  return out;
}

/** `text` cut to the type's length; `tail` stays whole at the end (a unique text's suffix). */
export function cutText(type: SqlValueType, text: string, tail = ''): string {
  const length = type.length;
  if (length === undefined) return text + tail;
  // A tail longer than the column: the whole text is cut.
  if ((type.bytes ? Buffer.byteLength(tail, 'utf8') : [...tail].length) >= length) {
    return cutText(type, text + tail);
  }
  if (type.bytes) {
    return cutBytes(text, Math.max(0, length - Buffer.byteLength(tail, 'utf8'))) + tail;
  }
  const chars = [...text];
  const room = Math.max(0, length - [...tail].length);
  return chars.slice(0, room).join('') + tail;
}

const asDate = (value: unknown): Date | null => {
  const date = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? null : date;
};

const dateText = (date: Date) =>
  `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/** The time of day in UTC with `fraction` digits of a second (milliseconds, then zeros). */
function timeText(date: Date, fraction: number): string {
  const base = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
  if (fraction <= 0) return base;
  const millis = pad(date.getUTCMilliseconds(), 3);
  return `${base}.${millis.padEnd(fraction, '0').slice(0, fraction)}`;
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

/**
 * The wall clock of `date` in `zone` as `YYYY-MM-DD HH:MM:SS`, or null for a zone this runtime
 * does not know. The wall clock of a real instant never falls in an hour a clock change skips,
 * which the ClickHouse writer refuses.
 */
export function zoneWallText(date: Date, zone: string): string | null {
  let format = zoneFormats.get(zone);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      });
    } catch {
      return null;
    }
    zoneFormats.set(zone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(date).map((p) => [p.type, p.value]));
  const year = pad(Number(parts['year']), 4);
  return `${year}-${parts['month']}-${parts['day']} ${parts['hour']}:${parts['minute']}:${parts['second']}`;
}

/** A number as the type's text: whole for an integer, the scale's decimals for a decimal. */
function numberText(type: SqlValueType, value: unknown): string | null {
  if (typeof value === 'bigint') return value.toString();
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return typeof value === 'string' ? value : null;
  if (type.kind === 'integer') return BigInt(Math.round(n)).toString();
  if (type.kind === 'decimal') return type.scale === undefined ? String(n) : n.toFixed(type.scale);
  if (type.kind === 'money') return n.toFixed(2);
  return String(n);
}

/** A PostgreSQL array element: NULL, or a double-quoted text. */
const pgElement = (cell: string | null) =>
  cell === null ? 'NULL' : `"${cell.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** A ClickHouse array element: NULL, a bare number, or a single-quoted text. */
const chElement = (type: SqlValueType, cell: string | null) => {
  if (cell === null) return 'NULL';
  if (NUMBER_KINDS.has(type.kind) || type.kind === 'boolean') return cell;
  return `'${cell.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
};

/** One generated value as the text cell the writer takes, or NULL. */
export function formatSqlCell(type: SqlValueType, value: unknown, engine: Engine): string | null {
  if (value === null || value === undefined) return null;
  switch (type.kind) {
    case 'integer':
    case 'decimal':
    case 'float':
    case 'money':
      return numberText(type, value);
    case 'boolean':
      return value === true || value === 'true' || value === 1 ? 'true' : 'false';
    case 'date': {
      const date = asDate(value);
      return date ? dateText(date) : null;
    }
    case 'timestamp': {
      const date = asDate(value);
      if (!date) return null;
      // PostgreSQL keeps microseconds; a JavaScript date has milliseconds.
      const fraction =
        engine === 'postgresql' ? Math.min(type.fraction ?? 6, 3) : (type.fraction ?? 0);
      const utc = `${dateText(date)} ${timeText(date, fraction)}`;
      // A ClickHouse time is read in its zone: write that zone's wall clock of the instant.
      const wall = type.timeZone === undefined ? null : zoneWallText(date, type.timeZone);
      if (wall !== null) return wall + utc.slice(19);
      return `${utc}${type.zone ? '+00' : ''}`;
    }
    case 'time': {
      const date = asDate(value);
      if (!date) return null;
      return `${timeText(date, Math.min(type.fraction ?? 6, 3))}${type.zone ? '+00' : ''}`;
    }
    case 'interval':
      return `${Math.max(0, Math.round(Number(value) || 0))} days`;
    case 'json':
      return JSON.stringify(value);
    case 'bytes': {
      const text = String(value);
      return text.startsWith('\\x') ? text : `\\x${Buffer.from(text, 'utf8').toString('hex')}`;
    }
    case 'cidr': {
      const text = String(value);
      return text.includes('/') ? text : `${text}/32`;
    }
    case 'array': {
      const element = type.element;
      if (!element || !Array.isArray(value)) return null;
      const cells = value.map((item) => formatSqlCell(element, item, engine));
      return engine === 'postgresql'
        ? `{${cells.map(pgElement).join(',')}}`
        : `[${cells.map((cell) => chElement(element, cell)).join(',')}]`;
    }
    case 'text': {
      const text =
        value instanceof Date
          ? value.toISOString()
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);
      return cutText(type, text);
    }
    default:
      return value instanceof Date ? value.toISOString() : String(value);
  }
}

/**
 * The smallest step between two values a date or timestamp column keeps, in milliseconds: a day
 * for a date, else the digits of a second the column keeps and the cell writes (3 at most, a
 * JavaScript date's milliseconds).
 */
function stepOf(type: SqlValueType): number {
  if (type.kind === 'date') return DAY_MS;
  return 10 ** (3 - Math.min(Math.max(type.fraction ?? 3, 0), 3));
}

/** The run's tag: 4 characters of a-z and 0-9. */
export function runTag(random: () => number): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let tag = '';
  for (let i = 0; i < GENERATE_TAG_LENGTH; i++) {
    tag += letters[Math.floor(random() * letters.length)] ?? 'a';
  }
  return tag;
}

export interface SqlRowGeneratorInput {
  table: SqlGenerateTable;
  fields: readonly SqlGenerateField[];
  /** The run's own draws: the tag and the parent rows. Faker and the generator's values use theirs. */
  random?: () => number;
}

export interface SqlRowGenerator {
  /** The columns each row writes, in the table's field order: the turned-on fields. */
  columns: string[];
  /** The run's tag in a unique text. */
  tag: string;
  /** The cells of the row at `seq` (0 for the run's first row). */
  row(seq: number): SqlImportCell[];
  /** `count` rows, made one at a time when the loop reads them; the place is `row N`. */
  rows(count: number, from?: number): Generator<SqlBatchRow>;
}

type DataGenerator = typeof import('./dataGenerator');

/** One column's maker: the value of the row at `seq`, given the row's parent picks. */
type ColumnMaker = (seq: number, parents: Map<string, (string | null)[] | null>) => SqlImportCell;

/** Where a column sits in its foreign key: its place in the key's columns, and their count. */
interface KeyPlace {
  place: number;
  size: number;
}

function columnMaker(
  generator: DataGenerator,
  engine: Engine,
  column: SqlGenerateColumn,
  field: SqlGenerateField,
  tag: string,
  key: KeyPlace,
  random: () => number
): ColumnMaker {
  const type = column.value;
  // The null percent of a source that does not call the generator. A rate of 0
  // draws nothing, so a run from the same seeds gives the same rows.
  const rate = field.node.nullProbability;
  const drawsNull = () => rate > 0 && random() * 100 < rate;
  if (field.source === 'parent') {
    // A compound key takes its tuple whole: its null percent stays 0 (`generateProblem`).
    const single = key.size <= 1;
    return (_seq, parents) => {
      if (single && drawsNull()) return null;
      const name = column.foreignKey;
      const tuple = name === null ? null : parents.get(name);
      return tuple?.[key.place] ?? null;
    };
  }
  const start = sequenceStart(column);
  // The generator's own unique rule is replaced by the SQL rules below.
  const node: FieldNode = { ...field.node, unique: false };
  // The column's unique key, or the user's Unique on the field: a unique number
  // counts up, as the sidecar's check counts its capacity.
  const unique = column.unique || field.node.unique === true;
  const counts = field.source === 'sequence' || (unique && NUMBER_KINDS.has(type.kind));
  // A unique date or timestamp steps from one base a run: past the column's maximum, else the
  // first value the generator draws. A random base could repeat a value. The step
  // is the smallest one the column keeps: a timestamp(0) keeps seconds, so a step of a millisecond
  // would write two equal rows.
  const step = stepOf(type);
  const maximum = column.maximum === null ? Number.NaN : Date.parse(column.maximum);
  let base: number | undefined = Number.isNaN(maximum)
    ? undefined
    : (Math.floor(maximum / step) + 1) * step;
  return (seq) => {
    if (counts) return drawsNull() ? null : formatSqlCell(type, start + BigInt(seq), engine);
    const value = generator.generateFieldNodeValue(node, seq);
    if (value === null || value === undefined || !unique) return formatSqlCell(type, value, engine);
    if (type.kind === 'text') {
      const base = value instanceof Date ? value.toISOString() : String(value);
      // makeUnique adds `-<n>`; the tag goes before it.
      return cutText(type, base, String(generator.makeUnique(`-${tag}`, seq + 1, node)));
    }
    if (type.kind === 'timestamp' || type.kind === 'date') {
      base ??= Math.floor((asDate(value)?.getTime() ?? Date.now()) / step) * step;
      return formatSqlCell(type, new Date(base + seq * step), engine);
    }
    return formatSqlCell(type, value, engine);
  };
}

/** The row maker of a generation; loads Faker and MongoDB's generator on the first call. */
export async function createSqlRowGenerator(input: SqlRowGeneratorInput): Promise<SqlRowGenerator> {
  const generator = await import('./dataGenerator');
  const random = input.random ?? Math.random;
  const { table } = input;
  const tag = runTag(random);
  const byName = new Map(table.columns.map((column) => [column.name, column]));
  const keys = new Map<string, SqlGenerateForeignKey>(
    table.foreignKeys.map((key) => [key.name, key])
  );
  const on = input.fields.filter((field) => field.node.enabled);
  const makers: ColumnMaker[] = [];
  const usedKeys = new Set<string>();
  for (const field of on) {
    const column = byName.get(field.column);
    if (!column) throw new Error(`The table has no column ${field.column}.`);
    const keyPlace: KeyPlace = { place: 0, size: 0 };
    if (field.source === 'parent' && column.foreignKey !== null) {
      const key = keys.get(column.foreignKey);
      keyPlace.place = Math.max(0, key?.columns.indexOf(column.name) ?? 0);
      keyPlace.size = key?.columns.length ?? 0;
      usedKeys.add(column.foreignKey);
    }
    makers.push(columnMaker(generator, table.engine, column, field, tag, keyPlace, random));
  }
  const row = (seq: number): SqlImportCell[] => {
    // One parent row a foreign key a row: a compound key takes a whole tuple.
    const parents = new Map<string, (string | null)[] | null>();
    for (const name of usedKeys) {
      const sample = keys.get(name)?.sample ?? [];
      parents.set(
        name,
        sample.length === 0 ? null : (sample[Math.floor(random() * sample.length)] ?? null)
      );
    }
    return makers.map((make) => make(seq, parents));
  };
  return {
    columns: on.map((field) => field.column),
    tag,
    row,
    *rows(count: number, from = 0) {
      for (let seq = from; seq < from + count; seq++) {
        yield { place: `row ${seq + 1}`, cells: row(seq) };
      }
    }
  };
}
