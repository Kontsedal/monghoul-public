/**
 * The file of an Import into Table, as one stream of rows of text.
 * Each row has its place for a message: `line N` of a CSV file, `record N` of a JSON file (a
 * stream of JSON values has no lines), `row N` of an Excel sheet.
 *
 * - CSV: `csv-parse` with no type casting, so `007` stays `007`. A quoted value can hold new lines:
 *   a record's line is the line after the record before it, past the empty lines between.
 *   The header gives the fields; a file with no header has `field1`, `field2`, ... An empty cell
 *   is NULL when `nullEmpty` is on, else the empty text. A line of only spaces and tabs is skipped,
 *   as an empty line is, but a quoted empty or blank cell (`""`) is a value. An
 *   unclosed quote names the first line of its record.
 * - JSON: an array of objects or one object after another (`openJsonValueStream`). A number keeps
 *   its exact text (`JSON.rawJSON`), also inside an object or a list, so an int8 or a numeric
 *   above 2^53 loses no digit. An object or a list is its JSON text, which only a json or jsonb
 *   column takes. A string is a `jsonString` cell. The fields are the keys of the first 100
 *   records.
 * - Excel: the first sheet; its first row is the header. A date is its ISO text, a formula its
 *   result. `.xls` is not read: ExcelJS reads `.xlsx` only.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { SQL_IMPORT_BATCH_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlImportCell } from '@shared/providers/sql/sqlTableImport';
import { excelText } from './excelCell';
import { headerlessColumnName } from './importTypeCoercion';
import { JsonValueTooLargeError, openJsonValueStream } from './jsonValueStream';

type SqlImportFormat = 'csv' | 'json' | 'excel';

export interface SqlImportFileOptions {
  format: SqlImportFormat;
  csvDelimiter?: string;
  csvHasHeader?: boolean;
  /** A CSV empty cell is NULL (the default), else the empty text. */
  nullEmpty?: boolean;
}

/** One row of the file: its place, and each field's value. */
export interface SqlImportFileRow {
  /** `line 41`, `record 41` or `row 41`. */
  place: string;
  /** A null-prototype record of the row's fields. */
  cells: Record<string, SqlImportCell>;
}

export interface SqlImportFile {
  fields: string[];
  rows: AsyncIterable<SqlImportFileRow>;
  /** 0..1 of the file read. */
  fraction(): number;
  close(): void;
}

/** A file the import cannot read: its message is for the user. */
export class SqlImportFileError extends Error {}

/** The JSON records the fields come from. */
const FIELD_RECORDS = 100;

const XLS_TEXT = 'Monghoul reads Excel .xlsx files only. Save the sheet as .xlsx first.';
/** ExcelJS reads a whole workbook in the sidecar: a larger one waits for a CSV. */
const EXCEL_MAX_BYTES = 64 * 1024 * 1024;
const EXCEL_SIZE_TEXT = 'An Excel file over 64 MB is too large to import. Save the sheet as CSV.';
const JSON_SHAPE_TEXT =
  'The file must hold a JSON array of objects, or one JSON object after another.';

/**
 * The fields of a header, each name once: a repeated name gets ` #2`, ` #3`, a number no other
 * header name has (`id,id,id #2` gives `id`, `id #3`, `id #2`).
 */
function uniqueFields(names: readonly string[]): string[] {
  const named = names.map((raw, index) => (raw === '' ? headerlessColumnName(index) : raw));
  const all = new Set(named);
  const taken = new Set<string>();
  return named.map((name) => {
    let field = name;
    for (let n = 2; taken.has(field); n++) {
      field = `${name} #${n}`;
      // A number another header name has is no choice.
      if (all.has(field) && field !== name) field = name;
    }
    taken.add(field);
    return field;
  });
}

const record = () => Object.create(null) as Record<string, SqlImportCell>;

/**
 * A CSV line of only spaces and tabs: one cell with no other character, and no quote in the
 * record's text. A quoted empty or blank cell (`""`, `"   "`) is a value.
 */
const isBlankLine = (cells: readonly string[], raw: string) =>
  cells.length === 1 && /^[ \t]*$/.test(cells[0] ?? '') && !raw.includes('"');

async function openCsv(filePath: string, options: SqlImportFileOptions): Promise<SqlImportFile> {
  const { parse } = await import('csv-parse');
  const totalBytes = (await stat(filePath)).size;
  let bytesRead = 0;
  const file = createReadStream(filePath);
  file.on('data', (chunk) => {
    bytesRead += chunk.length;
  });
  const parser = file.pipe(
    parse({
      columns: false,
      skip_empty_lines: true,
      delimiter: options.csvDelimiter || ',',
      relax_column_count: true,
      bom: true,
      info: true,
      // The record's text, which tells a quoted blank cell from a blank line.
      raw: true,
      // One record holds no more than a batch: an unclosed quote fails here.
      max_record_size: SQL_IMPORT_BATCH_BYTES
    })
  );
  // `pipe` does not pass an error on, and an error that nobody hears ends the sidecar.
  file.on('error', (error) => parser.destroy(error));
  const close = () => {
    parser.destroy();
    file.destroy();
  };
  type Parsed = { record: string[]; raw: string; info: { lines: number; empty_lines?: number } };
  const records = (parser as unknown as AsyncIterable<Parsed>)[Symbol.asyncIterator]();
  const nullEmpty = options.nullEmpty !== false;
  let endLine = 0;
  let emptyLines = 0;
  /** The CRLF pairs inside quoted cells so far: `csv-parse` counts each as two lines. */
  let extraLines = 0;
  /**
   * The first line of a record: the line after the one before it, past the empty lines. A quoted
   * CRLF counts once.
   */
  const startOf = (parsed: Parsed) => {
    const empty = parsed.info.empty_lines ?? 0;
    const start = endLine + 1 + (empty - emptyLines);
    for (const cell of parsed.record) extraLines += cell.split('\r\n').length - 1;
    endLine = parsed.info.lines - extraLines;
    emptyLines = empty;
    return start;
  };
  /**
   * The parser's records with each line of only spaces and tabs skipped, as an empty line is.
   * The parser names the file's last line for an unclosed quote; the error names the first line
   * of the record instead.
   */
  const iterator = {
    async next(): Promise<IteratorResult<Parsed>> {
      for (;;) {
        let next: IteratorResult<Parsed>;
        try {
          next = await records.next();
        } catch (error) {
          const fault = (error ?? {}) as { code?: unknown; empty_lines?: unknown };
          if (fault.code !== 'CSV_QUOTE_NOT_CLOSED') throw error;
          const empty = typeof fault.empty_lines === 'number' ? fault.empty_lines : emptyLines;
          const start = endLine + 1 + (empty - emptyLines);
          throw new SqlImportFileError(
            `The record that starts on line ${start} has a quote that is not closed.`
          );
        }
        if (next.done || !isBlankLine(next.value.record, next.value.raw)) return next;
        startOf(next.value);
      }
    }
  };
  let fields: string[];
  let first: Parsed | undefined;
  const head = await iterator.next().catch((error: unknown) => {
    close();
    throw error;
  });
  if (options.csvHasHeader !== false) {
    if (head.done) {
      fields = [];
    } else {
      startOf(head.value);
      fields = uniqueFields(head.value.record);
    }
  } else {
    first = head.done ? undefined : head.value;
    fields = (first?.record ?? []).map((_cell, index) => headerlessColumnName(index));
  }
  const rowOf = (parsed: Parsed): SqlImportFileRow => {
    const cells = record();
    parsed.record.forEach((cell, index) => {
      const field = options.csvHasHeader !== false ? fields[index] : headerlessColumnName(index);
      if (field !== undefined) cells[field] = cell === '' && nullEmpty ? null : cell;
    });
    return { place: `line ${startOf(parsed)}`, cells };
  };
  async function* rows(): AsyncIterable<SqlImportFileRow> {
    if (first) yield rowOf(first);
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      yield rowOf(next.value);
    }
  }
  return {
    fields,
    rows: rows(),
    fraction: () => (totalBytes === 0 ? 1 : Math.min(1, bytesRead / totalBytes)),
    close
  };
}

type RawJson = { rawJSON: string };
const isRawJson = (value: unknown): value is RawJson =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { rawJSON?: unknown }).rawJSON === 'string';

/** One JSON text with every number kept as its exact text (Bun's `JSON.rawJSON`). */
function parseExact(text: string): unknown {
  const json = JSON as unknown as {
    parse(
      text: string,
      reviver: (key: string, value: unknown, context: { source: string }) => unknown
    ): unknown;
    rawJSON(source: string): RawJson;
  };
  return json.parse(text, (_key, value, context) =>
    typeof value === 'number' ? json.rawJSON(context.source) : value
  );
}

/**
 * A JSON value as a cell: text, NULL, the JSON text of an object or a list, or a string. A string
 * stays a string for a json column, so `"abc"` is not sent as the text `abc`.
 */
function jsonCell(value: unknown): SqlImportCell {
  if (value === null || value === undefined) return null;
  if (isRawJson(value)) return value.rawJSON;
  if (typeof value === 'string') return { jsonString: value };
  if (typeof value === 'boolean') return String(value);
  return { json: JSON.stringify(value) };
}

/** A JSON record over the bound; the bound counts characters, as the text holds them. */
const tooLarge = (record: number) =>
  new SqlImportFileError(
    `Record ${record} holds more than ${SQL_IMPORT_BATCH_BYTES.toLocaleString('en-US')} characters.`
  );

async function openJson(filePath: string): Promise<SqlImportFile> {
  // One record is bounded while it is read, not after.
  const stream = await openJsonValueStream(filePath, { maxValueChars: SQL_IMPORT_BATCH_BYTES });
  if (!stream) throw new SqlImportFileError(JSON_SHAPE_TEXT);
  const values = stream.values[Symbol.asyncIterator]();
  const iterator = {
    next: async () => {
      try {
        return await values.next();
      } catch (error) {
        if (error instanceof JsonValueTooLargeError) throw tooLarge(parsedCount + 1);
        throw error;
      }
    }
  };
  const buffered: unknown[] = [];
  const fieldSet = new Set<string>();
  let parsedCount = 0;
  const parseRecord = (text: string): Record<string, unknown> => {
    parsedCount += 1;
    if (text.length > SQL_IMPORT_BATCH_BYTES) throw tooLarge(parsedCount);
    let value: unknown;
    try {
      value = parseExact(text);
    } catch {
      throw new SqlImportFileError(`Record ${parsedCount} is not valid JSON.`);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new SqlImportFileError(`Record ${parsedCount} is not a JSON object.`);
    }
    return value as Record<string, unknown>;
  };
  try {
    while (buffered.length < FIELD_RECORDS) {
      const next = await iterator.next();
      if (next.done) break;
      const value = parseRecord(next.value);
      for (const key of Object.keys(value)) fieldSet.add(key);
      buffered.push(value);
    }
  } catch (error) {
    stream.close();
    throw error;
  }
  let place = 0;
  const rowOf = (value: Record<string, unknown>): SqlImportFileRow => {
    place += 1;
    const cells = record();
    for (const [key, item] of Object.entries(value)) cells[key] = jsonCell(item);
    return { place: `record ${place}`, cells };
  };
  async function* rows(): AsyncIterable<SqlImportFileRow> {
    for (const value of buffered) yield rowOf(value as Record<string, unknown>);
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      yield rowOf(parseRecord(next.value));
    }
  }
  return {
    fields: [...fieldSet],
    rows: rows(),
    fraction: () => stream.fraction(),
    close: () => stream.close()
  };
}

async function openExcel(filePath: string): Promise<SqlImportFile> {
  if (/\.xls$/i.test(filePath)) throw new SqlImportFileError(XLS_TEXT);
  if ((await stat(filePath)).size > EXCEL_MAX_BYTES) throw new SqlImportFileError(EXCEL_SIZE_TEXT);
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  // ExcelJS reads the whole sheet: an Excel file is not streamed, as MongoDB's import.
  await workbook.xlsx.readFile(filePath);
  const first = workbook.worksheets[0];
  if (!first) throw new SqlImportFileError('The Excel file has no sheet.');
  const sheet = first;
  const header: string[] = [];
  sheet.getRow(1).eachCell({ includeEmpty: true }, (cell, column) => {
    header[column - 1] = excelText(cell.value) ?? '';
  });
  const fields = uniqueFields(Array.from(header, (name) => name ?? ''));
  const total = Math.max(1, sheet.rowCount - 1);
  let read = 0;
  async function* rows(): AsyncIterable<SqlImportFileRow> {
    for (let number = 2; number <= sheet.rowCount; number++) {
      const row = sheet.getRow(number);
      if (!row.hasValues) continue;
      const cells = record();
      row.eachCell((cell, column) => {
        const field = fields[column - 1];
        if (field !== undefined) cells[field] = excelText(cell.value);
      });
      read = number - 1;
      yield { place: `row ${number}`, cells };
    }
  }
  return {
    fields,
    rows: rows(),
    fraction: () => Math.min(1, read / total),
    close: () => {}
  };
}

/** Opens the file of an import. Throws `SqlImportFileError` for a file it cannot read. */
export function openSqlImportFile(
  filePath: string,
  options: SqlImportFileOptions
): Promise<SqlImportFile> {
  if (options.format === 'csv') return openCsv(filePath, options);
  if (options.format === 'json') return openJson(filePath);
  return openExcel(filePath);
}
