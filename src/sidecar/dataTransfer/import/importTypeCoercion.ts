import { Decimal128, type Document, Long, ObjectId } from 'mongodb';
import { excelCellValue } from './excelCell';

export type CoercionType = 'string' | 'number' | 'boolean' | 'date' | 'objectid';

export interface CoercionOptions {
  typeInference?: boolean; // Auto-convert strings to Numbers/Booleans/Nulls
  columnMapping?: Record<string, string>; // Map source column names to document fields
  typeMapping?: Record<string, CoercionType>; // Force specific fields to a type
}

/**
 * The field name for the Nth cell of a headerless CSV: `field1`, `field2`, … (one-based, because
 * a spreadsheet's first column is column 1 and `field0` reads as an offset).
 *
 * `csv-parse` with `columns: false` yields arrays, and `Object.entries` over an array hands back
 * `'0'`, `'1'`, `'2'`, which a headerless import would otherwise store as its field names.
 * Exported so `columnMapping` / `typeMapping` can be keyed by the same names the import will
 * write, and so the CSV worker's own copy of this loop cannot drift from it.
 */
export function headerlessColumnName(index: number): string {
  return `field${index + 1}`;
}

/** A parsed CSV row: an object when the file had a header, an array when it did not. */
export type CSVRecord = Record<string, unknown> | unknown[];

/** The subset of the import options that decides how the file is read, before any coercion. */
export interface CSVReadOptions {
  csvDelimiter?: string;
  csvHasHeader?: boolean;
  typeInference?: boolean;
}

/**
 * The `csv-parse` settings of a CSV import. `cast_date` stays off: its
 * `Date.parse` reads `order-1` or `Q1-2024` as a year and would store identifiers as dates.
 * `autoConvertValue` takes a date only behind `/^\d{4}-\d{2}-\d{2}/`.
 */
export function csvParseOptions(options?: CSVReadOptions) {
  return {
    // A header row is what a CSV normally has.
    columns: options?.csvHasHeader !== false,
    skip_empty_lines: true,
    delimiter: options?.csvDelimiter || ',',
    /** A row with more or fewer cells than the header is imported, not fatal to the file. */
    relax_column_count: true,
    /**
     * Strip a leading UTF-8 byte-order mark instead of reading it as part of the first header
     * cell. Off by default in `csv-parse`, and the failure is silent: a BOM'd file imports
     * cleanly, reports every row a success, and names the first column `"<U+FEFF>id"` in every
     * document, a field no query for `id` matches, differing from the right one by a character
     * that renders as nothing. Excel's "CSV UTF-8" export and PowerShell's
     * `Export-Csv`/`Out-File` both write one.
     */
    bom: true,
    /**
     * Every cell arrives as its text. The parser's own cast turns `00123` into 123 before a column
     * typed as text is read, so `autoConvertValue` and `convertToType` decide.
     */
    cast: false,
    cast_date: false
  };
}

/**
 * Build a document from a CSV record: apply column renames, then coerce each
 * value either to its forced type (typeMapping) or by auto-detection.
 */
export function parseCSVRow(record: CSVRecord, options?: CoercionOptions): Document {
  const doc: Document = {};

  const entries: Array<[string, unknown]> = Array.isArray(record)
    ? record.map((value, index) => [headerlessColumnName(index), value])
    : Object.entries(record);

  for (const [key, value] of entries) {
    const fieldName = options?.columnMapping?.[key] || key;
    const targetType = options?.typeMapping?.[key];

    if (targetType) {
      doc[fieldName] = convertToType(value, targetType);
    } else {
      doc[fieldName] = autoConvertValue(value, options?.typeInference);
    }
  }

  return doc;
}

/**
 * Coerce a single spreadsheet cell (`excelCell.ts` unwraps it) and keep its dates.
 *
 * There is deliberately no Excel serial-number heuristic. ExcelJS has already turned every cell
 * Excel considers a date into a `Date` by the time it gets here, so a heuristic that read a bare
 * number between 25569 and 50000 as a date would only fire on cells Excel does not think are
 * dates: a quantity of 30000 would import as a day in 2052. A column that really needs it has the
 * explicit per-column `date` type mapping.
 */
export function parseExcelValue(value: unknown, options?: CoercionOptions): unknown {
  const plain = excelCellValue(value);
  if (plain === null || plain === undefined) return null;
  if (plain instanceof Date) return plain;
  return autoConvertValue(plain, options?.typeInference);
}

const NUMBER_TEXT = /^-?(0|[1-9]\d*)?(\.\d+)?([eE][+-]?\d+)?$/;
const ANY_NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
/** The digits every double keeps. */
const SAFE_DIGITS = 15;

/** The digits of a number's text that carry its value, without the zeros around them. */
const digitsOf = (text: string) =>
  text
    .replace(/[eE].*$/, '')
    .replace(/\D/g, '')
    .replace(/^0+|0+$/g, '');

/** The number a text holds, or undefined when a double cannot keep each of its digits. */
function exactNumber(text: string): number | undefined {
  const value = Number(text);
  if (!Number.isFinite(value)) return undefined;
  const digits = digitsOf(text);
  if (value === 0) return digits === '' ? value : undefined;
  if (digits.length <= SAFE_DIGITS) return value;
  return digitsOf(value.toExponential()) === digits ? value : undefined;
}

/**
 * The number a cell means when no one named its type, or undefined for text. A code stays text: one
 * with a leading zero or a plus, one with more digits than a number keeps, and a bare `1e5`. A
 * program writes an exponent with a sign or a decimal point (`1e-07`, `1.5E10`), so those are
 * numbers.
 */
function inferredNumber(text: string): number | undefined {
  if (!/\d/.test(text) || !NUMBER_TEXT.test(text)) return undefined;
  if (/^-?\d+[eE]\d+$/.test(text)) return undefined;
  return exactNumber(text);
}

/**
 * The value of a cell in a column typed as a number: null for a blank cell or other text. A number a
 * double would round becomes a Long or a Decimal128, which keep each digit.
 */
function typedNumber(text: string): unknown {
  if (!ANY_NUMBER_TEXT.test(text)) return null;
  const exact = exactNumber(text);
  if (exact !== undefined) return exact;
  if (/^[+-]?\d+$/.test(text)) {
    const whole = BigInt(text.replace('+', ''));
    if (BigInt.asIntN(64, whole) === whole) return Long.fromBigInt(whole);
  }
  try {
    return Decimal128.fromString(text);
  } catch {
    return null;
  }
}

/**
 * Best-effort type inference for string values: null, booleans, numbers, inline
 * JSON, and ISO-ish dates. Non-strings (and inference-off) pass through untouched.
 */
export function autoConvertValue(value: unknown, typeInference = true): unknown {
  if (!typeInference || typeof value !== 'string') {
    return value;
  }

  const str = value.trim();

  if (str.toLowerCase() === 'null' || str === '') {
    return null;
  }

  if (str.toLowerCase() === 'true') return true;
  if (str.toLowerCase() === 'false') return false;

  const number = inferredNumber(str);
  if (number !== undefined) return number;

  if ((str.startsWith('{') && str.endsWith('}')) || (str.startsWith('[') && str.endsWith(']'))) {
    try {
      return JSON.parse(str);
    } catch {
      // Not valid JSON, fall through and keep the original string
    }
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    const date = new Date(str);
    if (!Number.isNaN(date.getTime())) return date;
  }

  return value;
}

/** The words a file writes for true and false, which are also those PostgreSQL reads. */
const BOOLEAN_WORDS = new Map<string, boolean>([
  ...['true', 't', 'yes', 'y', 'on', '1'].map((word) => [word, true] as const),
  ...['false', 'f', 'no', 'n', 'off', '0'].map((word) => [word, false] as const)
]);

/** Coerce a value to an explicitly requested type; returns null on failure. */
export function convertToType(value: unknown, type: CoercionType): unknown {
  if (value === null || value === undefined) return null;

  const str = String(value).trim();

  switch (type) {
    case 'string':
      return str;
    case 'number':
      return typedNumber(str);
    case 'boolean':
      return BOOLEAN_WORDS.get(str.toLowerCase()) ?? null;
    case 'date': {
      const date = new Date(str);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    case 'objectid':
      try {
        return new ObjectId(str);
      } catch {
        return null;
      }
    default:
      return value;
  }
}
