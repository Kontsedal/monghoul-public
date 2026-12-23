/**
 * An import file as a stream of documents, one reader for each format. A record that does not parse
 * comes as its error, with its place in the file, so one bad record costs one record.
 *
 * Opening a file reads its start (an Excel file and an unusual JSON file are read whole). So a file
 * that cannot be read fails before the import empties the collection.
 */
import type { Document } from 'mongodb';
import type { ImportOptions } from '../workers/workerProtocol';
import { openCSVRowStream } from './csvRowStream';
import { parseImportedEJSON } from './ejsonImport';
import { excelText } from './excelCell';
import { parseCSVRow, parseExcelValue } from './importTypeCoercion';
import { readJsonImportFile } from './jsonImportFile';
import { openJsonValueStream } from './jsonValueStream';

export type ImportFileFormat = 'json' | 'csv' | 'xlsx';

/** A record of the file, counted from 0 after the header row: its document, or why it has none. */
type ImportRecord = { index: number; document: Document } | { index: number; error: string };

export interface DocumentSource {
  records: AsyncIterable<ImportRecord>;
  /** 0..1 of the file consumed. */
  fraction: () => number;
  /**
   * Release the file. Required on every exit, because leaving an async iterator early does not close
   * the stream behind it. Safe to call twice.
   */
  close: () => void;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A driver gives a scalar no `_id`, so a record that is no object is refused here, by name. */
function documentOf(value: unknown): Document {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('It is not a JSON object');
  }
  return value as Document;
}

function parsed(index: number, parse: () => Document): ImportRecord {
  try {
    return { index, document: parse() };
  } catch (error) {
    return { index, error: `Failed to parse document: ${reasonOf(error)}` };
  }
}

/** Records that are already in memory. */
function residentSource<T>(items: readonly T[], parse: (item: T) => Document): DocumentSource {
  let read = 0;
  return {
    records: (async function* () {
      for (const item of items) yield parsed(read++, () => parse(item));
    })(),
    fraction: () => (items.length === 0 ? 1 : read / items.length),
    close: () => {}
  };
}

async function openJson(filePath: string): Promise<DocumentSource> {
  const stream = await openJsonValueStream(filePath);
  if (stream) {
    return {
      records: (async function* () {
        let index = 0;
        for await (const text of stream.values) {
          yield parsed(index++, () => documentOf(parseImportedEJSON(text)));
        }
      })(),
      fraction: stream.fraction,
      close: stream.close
    };
  }
  // A shape the scanner does not guess at, such as a top-level scalar: read whole, under a ceiling.
  const content = await readJsonImportFile(filePath);
  let whole: unknown;
  try {
    whole = parseImportedEJSON(content);
  } catch {
    const lines = content.split('\n').filter((line) => line.trim());
    return residentSource(lines, (line) => documentOf(parseImportedEJSON(line)));
  }
  return residentSource(Array.isArray(whole) ? whole : [whole], documentOf);
}

/**
 * A table's empty `_id` cell means that the row has no ID. As `null` it would be one, and every such
 * row would replace the one before it in an upsert.
 */
function withoutEmptyId(document: Document): Document {
  if (document['_id'] === null || document['_id'] === '') delete document['_id'];
  return document;
}

async function openCsv(filePath: string, options?: ImportOptions): Promise<DocumentSource> {
  const stream = await openCSVRowStream(filePath, options);
  return {
    records: (async function* () {
      let index = 0;
      for await (const row of stream.rows) {
        yield parsed(index++, () => withoutEmptyId(parseCSVRow(row, options)));
      }
    })(),
    fraction: stream.fraction,
    close: stream.close
  };
}

/** Read whole: an `.xlsx` is a zip archive with a ceiling of about a million rows. */
async function openExcel(filePath: string, options?: ImportOptions): Promise<DocumentSource> {
  // On demand: the evaluation of its modules would slow the sidecar's boot.
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error('No worksheets found in Excel file');

  const headers: (string | null)[] = [];
  worksheet.getRow(1).eachCell((cell, column) => {
    headers[column - 1] = excelText(cell.value);
  });
  const rows: { header: string; value: unknown }[][] = [];
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const cells: { header: string; value: unknown }[] = [];
    row.eachCell((cell, column) => {
      const header = headers[column - 1];
      if (header) cells.push({ header, value: cell.value });
    });
    rows.push(cells);
  });
  return residentSource(rows, (cells) =>
    withoutEmptyId(
      Object.fromEntries(
        cells.map(({ header, value }) => [header, parseExcelValue(value, options)])
      )
    )
  );
}

export function openDocumentSource(
  filePath: string,
  format: ImportFileFormat,
  options?: ImportOptions
): Promise<DocumentSource> {
  if (format === 'json') return openJson(filePath);
  if (format === 'csv') return openCsv(filePath, options);
  return openExcel(filePath, options);
}
