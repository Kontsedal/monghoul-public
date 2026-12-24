import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  autoConvertValue,
  convertToType,
  csvParseOptions,
  headerlessColumnName,
  parseCSVRow,
  parseExcelValue
} from '@sidecar/dataTransfer/import/importTypeCoercion';
import { parse as csvParse } from 'csv-parse/sync';
import { Decimal128, Long, ObjectId } from 'mongodb';

describe('autoConvertValue', () => {
  it('passes non-strings through untouched', () => {
    const obj = { a: 1 };
    expect(autoConvertValue(42)).toBe(42);
    expect(autoConvertValue(obj)).toBe(obj);
  });

  it('leaves strings untouched when inference is disabled', () => {
    expect(autoConvertValue('123', false)).toBe('123');
    expect(autoConvertValue('true', false)).toBe('true');
  });

  it('maps empty and "null" strings to null', () => {
    expect(autoConvertValue('')).toBeNull();
    expect(autoConvertValue('  ')).toBeNull();
    expect(autoConvertValue('NULL')).toBeNull();
  });

  it('parses booleans case-insensitively', () => {
    expect(autoConvertValue('true')).toBe(true);
    expect(autoConvertValue('FALSE')).toBe(false);
  });

  it('parses integers and decimals', () => {
    expect(autoConvertValue('42')).toBe(42);
    expect(autoConvertValue('-3.14')).toBe(-3.14);
    // Not a plain decimal number -> stays a string
    expect(autoConvertValue('1e5')).toBe('1e5');
  });

  it('parses inline JSON objects and arrays', () => {
    expect(autoConvertValue('{"a":1}')).toEqual({ a: 1 });
    expect(autoConvertValue('[1,2,3]')).toEqual([1, 2, 3]);
  });

  it('keeps malformed JSON as the original string', () => {
    expect(autoConvertValue('{not json}')).toBe('{not json}');
  });

  it('parses ISO-ish date strings into Date objects', () => {
    const result = autoConvertValue('2020-01-15');
    expect(result).toBeInstanceOf(Date);
    expect((result as Date).getUTCFullYear()).toBe(2020);
  });

  it('keeps ordinary text as a string', () => {
    expect(autoConvertValue('hello world')).toBe('hello world');
  });
});

describe('a number text that is a code', () => {
  it.each([
    '00123',
    '-007',
    '+48123456789',
    '1e5',
    '12E4',
    '12345678901234567890',
    '9007199254740993',
    '0.12345678901234567891',
    '1e+999',
    '1e-999',
    '.',
    '-'
  ])('%s stays text', (text) => {
    expect(autoConvertValue(text)).toBe(text);
    expect(parseExcelValue(text)).toBe(text);
  });

  it.each([
    ['0', 0],
    ['0.50', 0.5],
    ['.5', 0.5],
    ['-3.14', -3.14],
    ['9007199254740991', 9007199254740991],
    ['0.30000000000000004', 0.1 + 0.2],
    ['1e-07', 1e-7],
    ['1.5E10', 1.5e10],
    ['1e+20', 1e20]
  ])('%s is a number', (text, value) => {
    expect(autoConvertValue(text)).toBe(value);
  });
});

describe('a column typed as a number', () => {
  it('reads a blank cell and a hex text as null, not as 0 or 16', () => {
    expect(convertToType('', 'number')).toBeNull();
    expect(convertToType('  ', 'number')).toBeNull();
    expect(convertToType('0x10', 'number')).toBeNull();
    expect(convertToType('Infinity', 'number')).toBeNull();
  });

  it('reads what the user typed as a number, also with a zero or an exponent', () => {
    expect(convertToType('00123', 'number')).toBe(123);
    expect(convertToType('+5', 'number')).toBe(5);
    expect(convertToType('1e5', 'number')).toBe(100000);
  });

  it('keeps each digit of a number a double would round', () => {
    expect(convertToType('9007199254740993', 'number')).toEqual(
      Long.fromString('9007199254740993')
    );
    expect(convertToType('12345678901234567890', 'number')).toEqual(
      Decimal128.fromString('12345678901234567890')
    );
  });
});

describe('convertToType', () => {
  it('returns null for null/undefined regardless of type', () => {
    expect(convertToType(null, 'number')).toBeNull();
    expect(convertToType(undefined, 'string')).toBeNull();
  });

  it('stringifies and trims for the string type', () => {
    expect(convertToType('  hi  ', 'string')).toBe('hi');
    expect(convertToType(42, 'string')).toBe('42');
  });

  it('coerces numbers and nulls out NaN', () => {
    expect(convertToType('42', 'number')).toBe(42);
    expect(convertToType('nope', 'number')).toBeNull();
  });

  it('reads the usual words for true and false, and gives null for any other text', () => {
    for (const text of ['TRUE', 't', 'yes', 'Y', 'on', ' 1 ']) {
      expect(convertToType(text, 'boolean')).toBe(true);
    }
    for (const text of ['False', 'f', 'no', 'N', 'off', '0']) {
      expect(convertToType(text, 'boolean')).toBe(false);
    }
    for (const text of ['maybe', '2', '', 'n/a']) {
      expect(convertToType(text, 'boolean')).toBeNull();
    }
  });

  it('treats "true" and "1" as boolean true', () => {
    expect(convertToType('true', 'boolean')).toBe(true);
    expect(convertToType('1', 'boolean')).toBe(true);
    expect(convertToType('0', 'boolean')).toBe(false);
  });

  it('coerces dates and nulls out invalid ones', () => {
    expect(convertToType('2020-01-15', 'date')).toBeInstanceOf(Date);
    expect(convertToType('not-a-date', 'date')).toBeNull();
  });

  it('coerces valid ObjectId strings and nulls out invalid ones', () => {
    const oid = new ObjectId();
    const result = convertToType(oid.toHexString(), 'objectid');
    expect(result).toBeInstanceOf(ObjectId);
    expect((result as ObjectId).toHexString()).toBe(oid.toHexString());
    expect(convertToType('xyz', 'objectid')).toBeNull();
  });
});

describe('parseCSVRow', () => {
  it('auto-converts values by default', () => {
    expect(parseCSVRow({ name: 'alice', age: '30' })).toEqual({ name: 'alice', age: 30 });
  });

  it('renames fields via columnMapping', () => {
    const doc = parseCSVRow({ name: 'alice' }, { columnMapping: { name: 'fullName' } });
    expect(doc).toEqual({ fullName: 'alice' });
  });

  it('forces types via typeMapping (mapping keyed by source column)', () => {
    const doc = parseCSVRow({ age: '30' }, { typeMapping: { age: 'string' } });
    expect(doc).toEqual({ age: '30' });
  });

  /**
   * A headerless file parses to arrays (`columns: false`), and `Object.entries` over an array hands
   * back `'0'`, `'1'`, `'2'`. Without a rule, an import with the header checkbox off would write
   * documents whose field names are the string forms of their column indices.
   */
  describe('a headerless row (an array, not an object)', () => {
    it('names the columns field1, field2, … rather than "0", "1", "2"', () => {
      expect(parseCSVRow(['alice', '30'])).toEqual({ field1: 'alice', field2: 30 });
    });

    it('is keyed by those names for columnMapping and typeMapping', () => {
      const doc = parseCSVRow(['alice', '30'], {
        columnMapping: { field1: 'fullName' },
        typeMapping: { field2: 'string' }
      });
      expect(doc).toEqual({ fullName: 'alice', field2: '30' });
    });

    it('numbers columns from one', () => {
      expect(headerlessColumnName(0)).toBe('field1');
      expect(headerlessColumnName(11)).toBe('field12');
    });
  });
});

describe('parseExcelValue', () => {
  it('returns null for null/undefined', () => {
    expect(parseExcelValue(null)).toBeNull();
    expect(parseExcelValue(undefined)).toBeNull();
  });

  it('unwraps rich text runs and then auto-converts', () => {
    const rich = { richText: [{ text: '4' }, { text: '2' }] };
    expect(parseExcelValue(rich)).toBe(42);
  });

  it('passes Date instances through unchanged', () => {
    const d = new Date('2020-01-15T00:00:00Z');
    expect(parseExcelValue(d)).toBe(d);
  });

  it('delegates plain values to auto-conversion', () => {
    expect(parseExcelValue('true')).toBe(true);
  });
});

describe('parseExcelValue: the rules it deliberately does NOT have', () => {
  /**
   * Any number in [25569, 50000] must not become a date. ExcelJS already hands back a `Date` for
   * every cell Excel considers a date, so such a heuristic would only fire on cells Excel does not:
   * a quantity of 30000 would become a day in 2052.
   */
  it('leaves a bare number that looks like an Excel date serial alone', () => {
    expect(parseExcelValue(30000)).toBe(30000);
    expect(parseExcelValue(45000)).toBe(45000);
  });

  /** The Auto-convert checkbox promises numbers, booleans, nulls, ISO dates and inline JSON. */
  it('does not promote a 24-hex string to an ObjectId', () => {
    const hex = '507f1f77bcf86cd799439011';
    expect(parseExcelValue(hex)).toBe(hex);
    expect(autoConvertValue(hex)).toBe(hex);
  });
});

describe('csvParseOptions', () => {
  it('reads a header row unless told otherwise', () => {
    expect(csvParseOptions().columns).toBe(true);
    expect(csvParseOptions({ csvHasHeader: false }).columns).toBe(false);
  });

  it('leaves every cell as text, so a column typed as text keeps its zeros', () => {
    const [row] = csvParse('zip,id\n00123,1e5\n', csvParseOptions()) as unknown as Record<
      string,
      string
    >[];
    expect(row).toEqual({ zip: '00123', id: '1e5' });
    expect(parseCSVRow(row!, { typeMapping: { zip: 'string' } })).toEqual({
      zip: '00123',
      id: '1e5'
    });
  });

  it('never lets csv-parse guess at dates', () => {
    // V8's `Date.parse` reads `order-1` and `Q1-2024` as years; `autoConvertValue` decides.
    expect(csvParseOptions().cast_date).toBe(false);
    expect(csvParseOptions({ typeInference: true }).cast_date).toBe(false);
  });

  it('tolerates a row whose cell count does not match the header', () => {
    const ragged = `a,b
1,2,3
4
`;
    const rows = csvParse(ragged, csvParseOptions()) as unknown[];
    expect(rows).toHaveLength(2);
  });

  it('defaults the delimiter to a comma and honours an override', () => {
    expect(csvParseOptions().delimiter).toBe(',');
    expect(csvParseOptions({ csvDelimiter: ';' }).delimiter).toBe(';');
  });
});

/**
 * The two import paths, `workers/importCollection.ts` for one collection and `importService.ts`
 * for a whole database, must share one coercion implementation. Two copies drift: the same file
 * would import differently depending on which path ran it, invisibly, in the collection rather
 * than on screen. A second implementation is what re-drifts, so this pins that there is one.
 */
describe('one coercion implementation, not two', () => {
  const WORKER = 'src/sidecar/dataTransfer/workers/importCollection.ts';
  const SERVICE = 'src/sidecar/dataTransfer/import/importService.ts';
  const SOURCE = 'src/sidecar/dataTransfer/import/documentSource.ts';
  const STREAM = 'src/sidecar/dataTransfer/import/csvRowStream.ts';

  /**
   * The source with its comments removed. These files explain the drift they avoid, and one of them
   * names `csv-parse/sync` in a sentence about why it is not used. A textual guard that reads prose
   * would fail on its own documentation, which teaches the next person to delete the comment rather
   * than keep the invariant.
   *
   * It is the same two lines as `src/renderer/workspace/modals/__tests__/modalCatalogWiring.client.test.ts`. They are
   * copied rather than shared because the two tests run on different runners. The `[^:]` guard matters: without it, a `https://` in
   * a string would be cut as a comment. It is still naive about a `//` inside a non-URL string
   * literal, and a guard that needs a parser to state "this module does not open a CSV" would be
   * the wrong guard.
   */
  const codeOnly = (path: string): string =>
    readFileSync(path, 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');

  it.each([WORKER, SERVICE])('%s imports a file only through the shared pipeline', (path) => {
    const source = codeOnly(path);
    expect(source).toContain('importFile(');
    expect(source).not.toContain('insertMany');
    expect(source).not.toContain('bulkWrite');
  });

  it.each([WORKER, SERVICE, SOURCE])('%s declares no coercion of its own', (path) => {
    const source = codeOnly(path);
    for (const name of [
      'autoConvertValue',
      'convertToType',
      'parseCSVRow',
      'parseExcelValue',
      'csvParseOptions'
    ]) {
      expect(source).not.toContain(`function ${name}(`);
      expect(source).not.toContain(`const ${name} =`);
    }
  });

  it.each([WORKER, SERVICE, SOURCE])('%s sets no option of csv-parse', (path) => {
    const source = codeOnly(path);
    // A second read of a CSV is how two paths drift, and how a 500 MB file becomes 500 MB of text.
    expect(source).not.toContain('csv-parse');
    expect(source).not.toContain('cast_date');
    expect(source).not.toContain('skip_empty_lines');
  });

  it('the shared stream is the one place csv-parse is configured', () => {
    const source = codeOnly(STREAM);
    expect(source).toContain('csvParseOptions(');
    // The streaming parser, not the sync one: `csv-parse/sync` would put the whole file back in
    // memory.
    expect(source).toContain("import('csv-parse')");
    expect(source).not.toContain('csv-parse/sync');
    // No second options object beside the shared one.
    expect(source).not.toContain('cast_date');
    expect(source).not.toContain('skip_empty_lines');
  });
});
