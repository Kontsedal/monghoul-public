import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  JsonValueTooLargeError,
  scanJsonValues
} from '@sidecar/dataTransfer/import/jsonValueStream';
import {
  openSqlImportFile,
  SqlImportFileError,
  type SqlImportFileOptions,
  type SqlImportFileRow
} from '@sidecar/dataTransfer/import/sqlImportFile';
import { rejection } from '@tests/helpers/rejection';
import ExcelJS from 'exceljs';

/**
 * The file of an Import into Table: a CSV row's first line, also after a quoted new line and
 * empty lines; no type casting; NULL for an empty cell or not; a JSON record with numbers above
 * 2^53 kept exact, also inside an object; an Excel sheet's rows; and the files the import cannot
 * read.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sql-import-file-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function read(name: string, content: string, options: SqlImportFileOptions) {
  writeFileSync(join(dir, name), content);
  const file = await openSqlImportFile(join(dir, name), options);
  const rows: SqlImportFileRow[] = [];
  for await (const row of file.rows) rows.push(row);
  file.close();
  return { fields: file.fields, rows };
}

const plain = (row: SqlImportFileRow | undefined) => ({ ...row?.cells });

describe('CSV', () => {
  // A read error of a stream that nobody hears is an uncaught exception, and it ends the sidecar.
  it('fails on a folder with the name of a file', async () => {
    mkdirSync(join(dir, 'old.csv'));
    const uncaught: unknown[] = [];
    const hear = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', hear);
    try {
      const error = await rejection(openSqlImportFile(join(dir, 'old.csv'), { format: 'csv' }));
      expect(error).toMatchObject({ code: 'EISDIR' });
      await Bun.sleep(20);
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', hear);
    }
  });

  it("names each row's first line, after a quoted new line and an empty line", async () => {
    const { fields, rows } = await read('a.csv', 'id,note\n1,"two\nlines"\n\n2,007\n3,\n', {
      format: 'csv'
    });
    expect(fields).toEqual(['id', 'note']);
    expect(rows.map((row) => row.place)).toEqual(['line 2', 'line 5', 'line 6']);
    expect(plain(rows[0])).toEqual({ id: '1', note: 'two\nlines' });
    // No casting: 007 stays text; an empty cell is NULL by default.
    expect(plain(rows[1])).toEqual({ id: '2', note: '007' });
    expect(plain(rows[2])).toEqual({ id: '3', note: null });
  });

  it('keeps an empty cell as empty text with nullEmpty off, reads a BOM and a tab file', async () => {
    const { rows } = await read('b.tsv', '﻿id\tnote\n1\t\n', {
      format: 'csv',
      csvDelimiter: '\t',
      nullEmpty: false
    });
    expect(plain(rows[0])).toEqual({ id: '1', note: '' });
  });

  it('names the fields of a file with no header field1, field2; a repeated name gets #2', async () => {
    const headerless = await read('c.csv', '1,a\n2,b\n', { format: 'csv', csvHasHeader: false });
    expect(headerless.fields).toEqual(['field1', 'field2']);
    expect(headerless.rows.map((row) => row.place)).toEqual(['line 1', 'line 2']);
    expect(plain(headerless.rows[1])).toEqual({ field1: '2', field2: 'b' });
    const repeated = await read('d.csv', 'id,id,\n1,2,3\n', { format: 'csv' });
    expect(repeated.fields).toEqual(['id', 'id #2', 'field3']);
    // A made name never takes a name the header has: no value is lost.
    const taken = await read('e.csv', 'id,id,id #2\n1,2,3\n', { format: 'csv' });
    expect(taken.fields).toEqual(['id', 'id #3', 'id #2']);
    expect(plain(taken.rows[0])).toEqual({ id: '1', 'id #3': '2', 'id #2': '3' });
  });

  it('counts a quoted CRLF as one line', async () => {
    const crlf = await read('f.csv', 'a,b\r\n1,"x\r\ny"\r\n3,4\r\n5,6\r\n', { format: 'csv' });
    expect(crlf.rows.map((row) => row.place)).toEqual(['line 2', 'line 4', 'line 5']);
    const mixed = await read('g.csv', 'a,b\n1,"x\r\ny"\n3,4\n', { format: 'csv' });
    expect(mixed.rows.map((row) => row.place)).toEqual(['line 2', 'line 4']);
    const blank = await read('h.csv', 'a,b\r\n1,"x\r\ny"\r\n\r\n3,4\r\n', { format: 'csv' });
    expect(blank.rows.map((row) => row.place)).toEqual(['line 2', 'line 5']);
  });

  it('skips a line of spaces and tabs as an empty line, and keeps the lines after it', async () => {
    const { rows } = await read('blank.csv', 'id,note\n1,a\n   \n\t \n2,b\n', { format: 'csv' });
    expect(rows.map((row) => row.place)).toEqual(['line 2', 'line 5']);
    expect(plain(rows[1])).toEqual({ id: '2', note: 'b' });
    // A cell of spaces in a row with other cells is a value.
    const kept = await read('kept.csv', 'id,note\n1,  \n', { format: 'csv' });
    expect(plain(kept.rows[0])).toEqual({ id: '1', note: '  ' });
  });

  it('keeps a quoted empty or blank one-cell record as a value', async () => {
    const text = await read('quoted.csv', 'v\n""\n"   "\n  \nkept\n', {
      format: 'csv',
      nullEmpty: false
    });
    expect(text.rows.map((row) => row.cells['v'])).toEqual(['', '   ', 'kept']);
    expect(text.rows.map((row) => row.place)).toEqual(['line 2', 'line 3', 'line 5']);
    // An empty key is NULL, which the import then refuses for a primary key.
    const key = await read('key.csv', 'id\n""\n1\n', { format: 'csv' });
    expect(key.rows.map((row) => row.cells['id'])).toEqual([null, '1']);
    const headless = await read('headless.csv', '""\n1\n', { format: 'csv', csvHasHeader: false });
    expect(headless.rows.map((row) => row.place)).toEqual(['line 1', 'line 2']);
  });

  it('names the first line of the record of an unclosed quote, not the last line of the file', async () => {
    writeFileSync(join(dir, 'quote.csv'), 'id,note\n1,a\n\n2,"b\nc\n3,d\n');
    const error = await rejection(
      (async () => {
        const file = await openSqlImportFile(join(dir, 'quote.csv'), { format: 'csv' });
        for await (const _row of file.rows) {
          // Reading reaches the open quote.
        }
      })()
    );
    expect(error).toBeInstanceOf(SqlImportFileError);
    expect(error.message).toBe('The record that starts on line 4 has a quote that is not closed.');
  });

  it('refuses a record over the batch limit: an unclosed quote fails early', async () => {
    writeFileSync(join(dir, 'open.csv'), `a,b\n1,"${'x'.repeat(5 * 1024 * 1024)}\n`);
    const file = await openSqlImportFile(join(dir, 'open.csv'), { format: 'csv' }).catch(
      (error: unknown) => error
    );
    const error =
      file instanceof Error
        ? file
        : await rejection(
            (async () => {
              for await (const _row of (file as Awaited<ReturnType<typeof openSqlImportFile>>)
                .rows) {
                // Reading reaches the long record.
              }
            })()
          );
    expect((error as { code?: string }).code).toBe('CSV_MAX_RECORD_SIZE');
  });
});

describe('JSON', () => {
  it('keeps a number above 2^53 exact, also inside an object, and names records', async () => {
    const { fields, rows } = await read(
      'a.json',
      '[{"id": 9223372036854775807, "price": 12345678901234567890.123, "ok": true},' +
        ' {"id": 2, "doc": {"big": 9007199254740993, "list": [1.50]}, "note": null}]',
      { format: 'json' }
    );
    expect(fields).toEqual(['id', 'price', 'ok', 'doc', 'note']);
    expect(rows.map((row) => row.place)).toEqual(['record 1', 'record 2']);
    expect(plain(rows[0])).toEqual({
      id: '9223372036854775807',
      price: '12345678901234567890.123',
      ok: 'true'
    });
    expect(plain(rows[1])).toEqual({
      id: '2',
      doc: { json: '{"big":9007199254740993,"list":[1.50]}' },
      note: null
    });
  });

  it('keeps a string a JSON string, apart from a number or a boolean', async () => {
    const { rows } = await read('s.json', '[{"a": "abc", "b": "12", "c": 12, "d": false}]', {
      format: 'json'
    });
    expect(plain(rows[0])).toEqual({
      a: { jsonString: 'abc' },
      b: { jsonString: '12' },
      c: '12',
      d: 'false'
    });
  });

  it('reads one object after another, and refuses a record that is no object', async () => {
    const { rows } = await read('b.ndjson', '{"id": 1}\n{"id": 2}\n', { format: 'json' });
    expect(rows.map((row) => row.place)).toEqual(['record 1', 'record 2']);
    writeFileSync(join(dir, 'c.json'), '[{"id": 1}, [1, 2]]');
    const error = await rejection(
      (async () => {
        const file = await openSqlImportFile(join(dir, 'c.json'), { format: 'json' });
        for await (const _row of file.rows) {
          // Reading the rows reaches the second record.
        }
      })()
    );
    expect(error).toBeInstanceOf(SqlImportFileError);
    expect(error.message).toBe('Record 2 is not a JSON object.');
  });

  it('refuses a record over the bound while it reads it, and names the record', async () => {
    writeFileSync(join(dir, 'big.json'), `[{"id": 1}, {"note": "${'a'.repeat(5 * 1024 * 1024)}`);
    const error = await rejection(
      (async () => {
        const file = await openSqlImportFile(join(dir, 'big.json'), { format: 'json' });
        for await (const _row of file.rows) {
          // Reading the rows reaches the second record.
        }
      })()
    );
    expect(error).toBeInstanceOf(SqlImportFileError);
    expect(error.message).toBe('Record 2 holds more than 4,194,304 characters.');
  });

  it('stops the scan of one value as soon as it passes the bound', async () => {
    let consumed = 0;
    async function* chunks() {
      yield '{"x":"';
      for (let i = 0; i < 12; i++) {
        consumed++;
        yield 'a'.repeat(1024 * 1024);
      }
    }
    const error = await rejection(
      (async () => {
        for await (const _value of scanJsonValues(chunks(), 'sequence', 4 * 1024 * 1024)) {
          // No value closes.
        }
      })()
    );
    expect(error).toBeInstanceOf(JsonValueTooLargeError);
    expect(consumed).toBe(4);
  });

  it('refuses a file that is no array of objects and no sequence of objects', async () => {
    writeFileSync(join(dir, 'd.json'), '[1, 2, 3]');
    const error = await rejection(openSqlImportFile(join(dir, 'd.json'), { format: 'json' }));
    expect(error).toBeInstanceOf(SqlImportFileError);
  });
});

describe('Excel', () => {
  it("reads the first sheet's rows: a date as ISO text, a formula as its result", async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Orders');
    sheet.addRow(['id', 'made', 'total']);
    sheet.addRow([1, new Date('2026-10-25T10:00:00.000Z'), { formula: '1+1', result: 2 }]);
    sheet.addRow([]);
    sheet.addRow([3, null, 'x']);
    await book.xlsx.writeFile(join(dir, 'a.xlsx'));
    const file = await openSqlImportFile(join(dir, 'a.xlsx'), { format: 'excel' });
    const rows: SqlImportFileRow[] = [];
    for await (const row of file.rows) rows.push(row);
    expect(file.fields).toEqual(['id', 'made', 'total']);
    expect(rows.map((row) => row.place)).toEqual(['row 2', 'row 4']);
    expect(plain(rows[0])).toEqual({ id: '1', made: '2026-10-25T10:00:00.000Z', total: '2' });
    expect(plain(rows[1])).toEqual({ id: '3', total: 'x' });
  });

  it('refuses an .xls file with a clear text', async () => {
    writeFileSync(join(dir, 'old.xls'), 'x');
    const error = await rejection(openSqlImportFile(join(dir, 'old.xls'), { format: 'excel' }));
    expect(error.message).toContain('.xlsx');
  });
});
