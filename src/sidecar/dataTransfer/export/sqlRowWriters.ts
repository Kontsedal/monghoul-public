/**
 * The file writers of a SQL table export. Batches come from the engine's read as the server's exact
 * text, each written (with backpressure) before the next read; nothing cuts a value.
 *
 * - CSV: the chosen delimiter, quoting when a field holds it, a line break or a quote; NULL is
 *   empty; a UTF-8 BOM unless turned off.
 * - JSON: an array of objects or NDJSON. Numbers keep their text, booleans and JSON values are
 *   themselves, NaN and infinity are strings, NULL is `null`.
 * - Excel: `excelCell`, so a number Excel cannot hold exactly stays text.
 */
import { isBytesCell, type SqlColumn } from '@shared/providers/sql/sqlResult';
import { delimitedField, excelCell } from '@shared/providers/sql/sqlResultExport';
import type { SqlExportValue } from '../../providers/sql/transfer/sqlTableReader';
import {
  awaitFileClosed,
  awaitStreamClose,
  buildOutputStream,
  CSV_BOM,
  tearDownStreams,
  throwIfAborted,
  writeChunk
} from './exportWriters';

/** One row: each value as the server's text, or `null` for NULL. */
export type SqlTextRow = readonly SqlExportValue[];

export type SqlFileFormat = 'csv' | 'json' | 'xlsx';

export interface SqlFileOptions {
  csvDelimiter?: string;
  /** Defaults to true, as MongoDB's export (`CSV_BOM`). */
  csvBom?: boolean;
  /** Put a `'` before a text a spreadsheet would run as a formula (`escapeFormula`). Off by default. */
  csvEscapeFormulas?: boolean;
  jsonFormat?: 'array' | 'ndjson';
  prettyPrint?: boolean;
  compress?: boolean;
}

/** Where the rows of one table go. */
export interface SqlRowSink {
  /** The columns, once, before the first row. */
  begin(columns: readonly SqlColumn[]): Promise<void>;
  write(rows: readonly SqlTextRow[]): Promise<void>;
  /** Writes the end and waits until the file is closed. */
  end(): Promise<void>;
  /** Closes the file after a failure or a stop; the caller removes it. */
  abort(): Promise<void>;
}

const JSON_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/** A value as JSON text, by its column's category (see the file's note). */
export function jsonValueText(text: string | null, column: SqlColumn | undefined): string {
  if (text === null) return 'null';
  switch (column?.category) {
    case 'boolean':
      if (text === 't' || text === 'true') return 'true';
      if (text === 'f' || text === 'false') return 'false';
      return JSON.stringify(text);
    case 'integer':
    case 'decimal':
    case 'float':
      return JSON_NUMBER.test(text) ? text : JSON.stringify(text);
    case 'json':
      try {
        JSON.parse(text);
        return text;
      } catch {
        return JSON.stringify(text);
      }
    default:
      return JSON.stringify(text);
  }
}

/** One row as a JSON object, its keys the column names in order. */
export function jsonRowText(
  row: SqlTextRow,
  columns: readonly SqlColumn[],
  prettyPrint: boolean
): string {
  const fields = columns.map((column, index) => {
    const cell = row[index] ?? null;
    // Bytes that are not UTF-8 keep their kind, so JSON tells them from text.
    const value = isBytesCell(cell)
      ? JSON.stringify({ kind: 'bytes', hex: cell.hex, originalBytes: cell.originalBytes })
      : jsonValueText(cell, column);
    return `${JSON.stringify(column.name)}:${prettyPrint ? ' ' : ''}${value}`;
  });
  return prettyPrint ? `{\n  ${fields.join(',\n  ')}\n}` : `{${fields.join(',')}}`;
}

/** One delimited line, ended with LF. */
export function delimitedLine(
  cells: readonly SqlExportValue[],
  delimiter: string,
  escapeFormulas = false
): string {
  return `${cells.map((cell) => delimitedField(cell, delimiter, escapeFormulas)).join(delimiter)}\n`;
}

function textSink(
  filePath: string,
  options: SqlFileOptions,
  signal: AbortSignal,
  format: 'csv' | 'json'
): SqlRowSink {
  const { head, finalFlush } = buildOutputStream(filePath, options.compress ?? false);
  // The file opens now, before the read: an open that fails (a folder gone) is kept here and
  // thrown by the next step, never left as an uncaught error.
  const failure = failureRecorder([head, finalFlush]);
  const delimiter = options.csvDelimiter ?? ',';
  const escapeFormulas = options.csvEscapeFormulas ?? false;
  const ndjson = options.jsonFormat === 'ndjson';
  const pretty = options.prettyPrint ?? false;
  let columns: readonly SqlColumn[] = [];
  let written = 0;
  return {
    async begin(names) {
      failure.check();
      columns = names;
      if (format === 'csv') {
        const bom = options.csvBom === false ? '' : CSV_BOM;
        await writeChunk(
          head,
          bom +
            delimitedLine(
              columns.map((c) => c.name),
              delimiter,
              escapeFormulas
            ),
          signal
        );
      } else if (!ndjson) {
        await writeChunk(head, '[', signal);
      }
    },
    async write(rows) {
      throwIfAborted(signal);
      failure.check();
      let chunk = '';
      for (const row of rows) {
        if (format === 'csv') chunk += delimitedLine(row, delimiter, escapeFormulas);
        else if (ndjson) chunk += `${jsonRowText(row, columns, false)}\n`;
        // An array: a comma before each row but the first.
        else chunk += `${written > 0 ? ',' : ''}\n${jsonRowText(row, columns, pretty)}`;
        written++;
      }
      if (chunk !== '') await writeChunk(head, chunk, signal);
    },
    async end() {
      failure.check();
      if (format === 'json' && !ndjson)
        await writeChunk(head, written > 0 ? '\n]\n' : ']\n', signal);
      head.end();
      await awaitFileClosed(finalFlush);
    },
    async abort() {
      tearDownStreams([head, finalFlush]);
      await awaitStreamClose(finalFlush);
    }
  };
}

/** The bytes a sheet's zip entry may hold unread before a write waits. */
const EXCEL_BUFFER_BYTES = 4 * 1024 * 1024;

/** A stream's error kept for the next step: the first one wins. */
function failureRecorder(streams: readonly (NodeJS.EventEmitter | undefined)[]) {
  let failure: Error | null = null;
  const record = (error: Error) => {
    failure ??= error;
  };
  for (const stream of streams) stream?.on('error', record);
  return {
    add: (stream: NodeJS.EventEmitter | undefined) => stream?.on('error', record),
    check: () => {
      if (failure) throw failure;
    }
  };
}

/** A writable side a worksheet streams into: a Node stream, or the zip library's older one. */
interface SheetPipe {
  writableLength?: number;
  _writableState?: { length?: number };
}

/** The writable sides a worksheet streams into (ExcelJS's `StreamBuf.pipes`). */
function sheetPipes(sheet: unknown): SheetPipe[] {
  const stream = (sheet as { stream?: { pipes?: SheetPipe[] } }).stream;
  return stream?.pipes ?? [];
}

/**
 * The bytes a pipe holds unread. The zip entry is a `readable-stream` 2.x PassThrough, which has
 * no `writableLength` getter, so its state's `length` is the count.
 */
export function queuedBytes(pipe: SheetPipe): number {
  return pipe.writableLength ?? pipe._writableState?.length ?? 0;
}

/**
 * Waits while a worksheet's zip entry holds more than `limit` bytes unread, so the rows a write
 * commits never pile up in memory ahead of the file. `check` throws a stop or a stream's error.
 */
export async function waitForSheetQueue(
  sheet: unknown,
  limit: number,
  check: () => void
): Promise<number> {
  let waits = 0;
  for (const pipe of sheetPipes(sheet)) {
    while (queuedBytes(pipe) > limit) {
      check();
      waits++;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return waits;
}

function excelSink(filePath: string, signal: AbortSignal): SqlRowSink {
  let columns: readonly SqlColumn[] = [];
  let workbook: import('exceljs').stream.xlsx.WorkbookWriter | undefined;
  let sheet: import('exceljs').Worksheet | undefined;
  const failure = failureRecorder([]);
  async function drained(): Promise<void> {
    await waitForSheetQueue(sheet, EXCEL_BUFFER_BYTES, () => {
      throwIfAborted(signal);
      failure.check();
    });
  }
  return {
    async begin(names) {
      columns = names;
      const ExcelJS = (await import('exceljs')).default;
      workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: filePath, useStyles: true });
      // The file the workbook opened: its open error is kept for the next step.
      failure.add((workbook as unknown as { stream?: NodeJS.EventEmitter }).stream);
      sheet = workbook.addWorksheet('Sheet1');
      const header = sheet.addRow(columns.map((column) => column.name));
      header.font = { bold: true };
      header.commit();
    },
    async write(rows) {
      throwIfAborted(signal);
      for (const row of rows) {
        const cells = columns.map((column, index) => excelCell(row[index] ?? null, column));
        const added = sheet!.addRow(cells.map((cell) => cell.value));
        cells.forEach((cell, index) => {
          if (cell.numFmt) added.getCell(index + 1).numFmt = cell.numFmt;
        });
        added.commit();
      }
      await drained();
      failure.check();
    },
    async end() {
      if (!workbook) return;
      failure.check();
      await workbook.commit();
      // `commit()` resolves on the archive's `finish`; the file is whole only at `close`.
      const out = (workbook as unknown as { stream?: NodeJS.WritableStream }).stream;
      if (out) await awaitFileClosed(out);
    },
    /** A stop or a failure tears the file down; the caller removes it. */
    async abort() {
      if (!workbook) return;
      const out = (workbook as unknown as { stream?: NodeJS.WritableStream }).stream;
      if (out) {
        tearDownStreams([out]);
        await awaitStreamClose(out);
      }
    }
  };
}

/** The writer of one file in its format. A text file opens at once; Excel opens at `begin`. */
export function createSqlRowSink(
  format: SqlFileFormat,
  filePath: string,
  options: SqlFileOptions,
  signal: AbortSignal
): SqlRowSink {
  return format === 'xlsx'
    ? excelSink(filePath, signal)
    : textSink(filePath, options, signal, format);
}
