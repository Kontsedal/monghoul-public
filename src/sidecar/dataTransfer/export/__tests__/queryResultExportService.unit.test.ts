import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { once } from 'node:events';
import { existsSync, promises as fs, readFileSync, statSync, WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SerializedMongoValue } from '@shared/types';
import { QueryResultExportService } from '@sidecar/dataTransfer/export/queryResultExportService';
import { rejection } from '@tests/helpers/rejection';
import { Stringifier } from 'csv-stringify';

/**
 * `QueryResultExportService` writes the documents the user already has on screen, the tab's
 * serialized result, straight to disk. Unlike `exportWriters.ts`, which streams from a live
 * cursor, the input here is Extended JSON that has already made the round trip to the renderer.
 * Every BSON value arrives as a `$oid`, `$date` or `$numberLong` wrapper that has to be unwrapped
 * again before it can land in a cell.
 *
 * The tests drive the three public writers and read the bytes back, which is the only way to see
 * what a user actually gets.
 */

const tempFiles: string[] = [];

function makeTempPath(ext: string): string {
  const file = path.join(tmpdir(), `qr-export-${Date.now()}-${Math.random()}.${ext}`);
  tempFiles.push(file);
  return file;
}

afterEach(async () => {
  for (const f of tempFiles.splice(0)) {
    await fs.unlink(f).catch(() => {});
  }
});

/** Round-trip a value through the JSON writer and hand back the parsed file. */
async function exportedJSON(data: SerializedMongoValue, prettyPrint = false): Promise<unknown> {
  const service = new QueryResultExportService();
  const filePath = makeTempPath('json');
  const result = await service.exportToJSON(data, filePath, { prettyPrint });
  expect(result.success).toBe(true);
  expect(result.filePath).toBe(filePath);
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

/** Round-trip through the CSV writer and hand back the file split into lines. */
async function exportedCSV(
  data: SerializedMongoValue,
  options?: { csvDelimiter?: string; csvFlattenArrays?: boolean }
): Promise<string[]> {
  const service = new QueryResultExportService();
  const filePath = makeTempPath('csv');
  await service.exportToCSV(data, filePath, options);
  return readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
}

describe('QueryResultExportService — exportToJSON', () => {
  it('writes an array result as one JSON array', async () => {
    const parsed = await exportedJSON([
      { _id: 1, name: 'alice' },
      { _id: 2, name: 'bob' }
    ] as SerializedMongoValue);

    expect(parsed).toEqual([
      { _id: 1, name: 'alice' },
      { _id: 2, name: 'bob' }
    ]);
  });

  it('wraps a single document in an array', async () => {
    const parsed = await exportedJSON({ name: 'solo' } as SerializedMongoValue);
    expect(parsed).toEqual([{ name: 'solo' }]);
  });

  it('reports the document count it wrote', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('json');
    const result = await service.exportToJSON(
      [{ a: 1 }, { a: 2 }, { a: 3 }] as SerializedMongoValue,
      filePath
    );
    expect(result.documentCount).toBe(3);
  });

  it('writes an empty array for a null result', async () => {
    expect(await exportedJSON(null)).toEqual([]);
  });

  it('writes an empty array for an undefined result', async () => {
    expect(await exportedJSON(undefined)).toEqual([]);
  });

  it('indents when prettyPrint is on and does not when it is off', async () => {
    const service = new QueryResultExportService();
    const pretty = makeTempPath('json');
    const flat = makeTempPath('json');
    await service.exportToJSON([{ a: 1 }] as SerializedMongoValue, pretty, { prettyPrint: true });
    await service.exportToJSON([{ a: 1 }] as SerializedMongoValue, flat, { prettyPrint: false });

    expect(readFileSync(pretty, 'utf8')).toContain('\n  ');
    expect(readFileSync(flat, 'utf8')).toBe('[{"a":1}]');
  });

  it('unwraps $oid to the plain hex string', async () => {
    const parsed = await exportedJSON([
      { _id: { $oid: '507f1f77bcf86cd799439011' } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ _id: '507f1f77bcf86cd799439011' }]);
  });

  it('keeps a relaxed-mode $date as its ISO string', async () => {
    const parsed = await exportedJSON([
      { at: { $date: '2026-08-18T10:00:00.000Z' } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ at: '2026-08-18T10:00:00.000Z' }]);
  });

  it('converts a canonical $date (epoch millis) to an ISO string', async () => {
    const parsed = await exportedJSON([
      { at: { $date: { $numberLong: '1755511200000' } } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ at: new Date(1755511200000).toISOString() }]);
  });

  it('keeps $numberLong and $numberDecimal as strings, so no precision is lost', async () => {
    const parsed = await exportedJSON([
      { big: { $numberLong: '9223372036854775807' }, money: { $numberDecimal: '1.10' } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ big: '9223372036854775807', money: '1.10' }]);
  });

  it('converts $numberInt and $numberDouble to real numbers', async () => {
    const parsed = await exportedJSON([
      { i: { $numberInt: '42' }, d: { $numberDouble: '1.5' } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ i: 42, d: 1.5 }]);
  });

  it('reduces $binary to its base64 payload', async () => {
    const parsed = await exportedJSON([
      { blob: { $binary: { base64: 'aGVsbG8=', subType: '00' } } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ blob: 'aGVsbG8=' }]);
  });

  it('renders $timestamp, $regex, $minKey, $maxKey and $code readably', async () => {
    const parsed = await exportedJSON([
      {
        ts: { $timestamp: { t: 1700000000, i: 1 } },
        re: { $regex: '^a', $options: 'i' },
        lo: { $minKey: 1 },
        hi: { $maxKey: 1 },
        fn: { $code: 'function () {}' }
      }
    ] as SerializedMongoValue);

    expect(parsed).toEqual([
      {
        ts: 'Timestamp(1700000000, 1)',
        re: '/^a/i',
        lo: 'MinKey',
        hi: 'MaxKey',
        fn: 'function () {}'
      }
    ]);
  });

  it('renders a $ref/$id DBRef with the id already unwrapped', async () => {
    const parsed = await exportedJSON([
      { owner: { $ref: 'users', $id: { $oid: '507f1f77bcf86cd799439011' } } }
    ] as SerializedMongoValue);
    expect(parsed).toEqual([{ owner: 'DBRef(users, 507f1f77bcf86cd799439011)' }]);
  });

  it('unwraps Extended JSON nested inside objects and arrays', async () => {
    const parsed = await exportedJSON([
      {
        nested: { inner: { $oid: '507f1f77bcf86cd799439011' } },
        list: [{ $numberInt: '1' }, { $numberInt: '2' }]
      }
    ] as SerializedMongoValue);

    expect(parsed).toEqual([{ nested: { inner: '507f1f77bcf86cd799439011' }, list: [1, 2] }]);
  });

  it('leaves a document field literally named $oid alone when it has siblings', async () => {
    // The single-key guard is what keeps a real document with a `$oid`-ish field from being
    // collapsed into a bare string.
    const parsed = await exportedJSON([{ $oid: 'not-really', other: 1 }] as SerializedMongoValue);
    expect(parsed).toEqual([{ $oid: 'not-really', other: 1 }]);
  });

  it('preserves nulls rather than dropping the key', async () => {
    const parsed = await exportedJSON([{ a: null, b: 1 }] as SerializedMongoValue);
    expect(parsed).toEqual([{ a: null, b: 1 }]);
  });
});

describe('QueryResultExportService — exportToCSV', () => {
  it('writes a header row from the union of every document key, sorted', async () => {
    const lines = await exportedCSV([{ b: 2, a: 1 }, { c: 3 }] as SerializedMongoValue);

    expect(lines[0]).toBe('a,b,c');
    expect(lines[1]).toBe('1,2,');
    expect(lines[2]).toBe(',,3');
  });

  it('flattens nested objects into dotted columns', async () => {
    const lines = await exportedCSV([
      { user: { name: 'alice', address: { city: 'Kyiv' } } }
    ] as SerializedMongoValue);

    expect(lines[0]).toBe('user.address.city,user.name');
    expect(lines[1]).toBe('Kyiv,alice');
  });

  it('flattens array elements into indexed columns when csvFlattenArrays is on', async () => {
    const lines = await exportedCSV([{ tags: ['a', 'b'] }] as SerializedMongoValue, {
      csvFlattenArrays: true
    });

    expect(lines[0]).toBe('tags.0,tags.1');
    expect(lines[1]).toBe('a,b');
  });

  it('keeps an array as one JSON column when csvFlattenArrays is off', async () => {
    const lines = await exportedCSV([{ tags: ['a', 'b'] }] as SerializedMongoValue, {
      csvFlattenArrays: false
    });

    expect(lines[0]).toBe('tags');
    expect(lines[1]).toBe('"[""a"",""b""]"');
  });

  it('honours a custom delimiter', async () => {
    const lines = await exportedCSV([{ a: 1, b: 2 }] as SerializedMongoValue, {
      csvDelimiter: ';'
    });

    expect(lines[0]).toBe('a;b');
    expect(lines[1]).toBe('1;2');
  });

  it('unwraps Extended JSON inside array elements', async () => {
    const lines = await exportedCSV([
      { ids: [{ $oid: '507f1f77bcf86cd799439011' }] }
    ] as SerializedMongoValue);

    expect(lines[0]).toBe('ids.0');
    expect(lines[1]).toBe('507f1f77bcf86cd799439011');
  });

  it('writes a header-only file for an empty result', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('csv');
    const result = await service.exportToCSV([] as SerializedMongoValue, filePath);

    expect(result.documentCount).toBe(0);
    // No documents means no columns, so the header row itself is empty — one bare newline.
    expect(readFileSync(filePath, 'utf8').trim()).toBe('');
  });

  it('quotes a value that contains the delimiter', async () => {
    const lines = await exportedCSV([{ note: 'a,b' }] as SerializedMongoValue);
    expect(lines[1]).toBe('"a,b"');
  });

  /**
   * Asserted on BYTES: `readFileSync(path, 'utf8')` strips a leading BOM and `trim()` treats U+FEFF
   * as whitespace, so every string-level case above is blind to the three bytes that decide whether
   * Excel reads the file as UTF-8 or in the system codepage. A loaded-results export goes to the
   * same spreadsheet as a collection export, so it carries the same default.
   */
  it('leads the file with a UTF-8 BOM, unless told not to', async () => {
    const service = new QueryResultExportService();
    const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

    const withBom = makeTempPath('csv');
    await service.exportToCSV([{ city: 'Львів' }] as SerializedMongoValue, withBom);
    expect(readFileSync(withBom).subarray(0, 3)).toEqual(BOM);

    const without = makeTempPath('csv');
    await service.exportToCSV([{ city: 'Львів' }] as SerializedMongoValue, without, {
      csvBom: false
    });
    expect(readFileSync(without).subarray(0, 3)).not.toEqual(BOM);
  });

  it('escapes formulas when asked, and keeps a field named __proto__', async () => {
    const filePath = makeTempPath('csv');
    const rows = JSON.parse('[{"a":"=1+1","__proto__":"kept"}]') as SerializedMongoValue;
    await new QueryResultExportService().exportToCSV(rows, filePath, {
      csvBom: false,
      csvEscapeFormulas: true
    });
    expect(readFileSync(filePath, 'utf8')).toBe("__proto__,a\nkept,'=1+1\n");
  });
});

describe('QueryResultExportService — exportToExcel', () => {
  it('writes a readable .xlsx with a header row and one row per document', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('xlsx');
    const result = await service.exportToExcel(
      [
        { name: 'alice', age: 30 },
        { name: 'bob', age: 25 }
      ] as SerializedMongoValue,
      filePath
    );

    expect(result.documentCount).toBe(2);

    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.getWorksheet('Query Results');
    expect(sheet).toBeDefined();

    const header = sheet!.getRow(1).values as unknown[];
    // exceljs rows are 1-indexed, so `values[0]` is a hole.
    expect(header.slice(1)).toEqual(['age', 'name']);
    expect((sheet!.getRow(2).values as unknown[]).slice(1)).toEqual([30, 'alice']);
    expect((sheet!.getRow(3).values as unknown[]).slice(1)).toEqual([25, 'bob']);
  });

  it('includes columns that only later documents have', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('xlsx');
    await service.exportToExcel([{ a: 1 }, { a: 2, b: 'late' }] as SerializedMongoValue, filePath);

    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.getWorksheet('Query Results')!;

    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual(['a', 'b']);
    expect((sheet.getRow(3).values as unknown[]).slice(1)).toEqual([2, 'late']);
  });
});

describe('QueryResultExportService — result-shape handling', () => {
  /**
   * A tab result is EJSON-serialized on the sidecar and arrives here as a plain array or a plain
   * object, so this is the branch that matters in practice.
   */
  it('treats a plain object result as a single document', async () => {
    expect(await exportedJSON({ count: 7 } as SerializedMongoValue)).toEqual([{ count: 7 }]);
  });

  /**
   * The `SerializedMongoValue` envelope's discriminator is `__type`. `normalizeToArray` must not
   * sniff for `type` and `value` keys: an ordinary document carrying both fields, such as a metric
   * row, a settings entry or a typed event, would be mistaken for an envelope and exported as its
   * `value` alone.
   */
  it('keeps a document that has both `type` and `value` fields whole', async () => {
    const parsed = await exportedJSON({ type: 'metric', value: 42 } as SerializedMongoValue);
    expect(parsed).toEqual([{ type: 'metric', value: 42 }]);
  });

  it('keeps every field of such a document in a CSV too', async () => {
    const lines = await exportedCSV([
      { _id: 1, type: 'gauge', value: 12, unit: 'ms' }
    ] as SerializedMongoValue);
    expect(lines[0]).toBe('_id,type,unit,value');
    expect(lines[1]).toBe('1,gauge,ms,12');
  });

  /**
   * No part of the sidecar wraps a result in a `__type` envelope, and a document may have a field
   * named `__type`, as some .NET serializers write. Such a document is exported whole.
   */
  it('keeps a document that has `__type` and `value` fields whole', async () => {
    const doc = { __type: 'objectId', value: '507f1f77bcf86cd799439011', name: 'n' };
    expect(await exportedJSON(doc as SerializedMongoValue)).toEqual([doc]);
  });
});

/**
 * A flattened branch that contributes no keys must not take its whole column with it. Otherwise
 * `{a: {}, b: 1}` comes out as a one-column file, and an empty field is indistinguishable from an
 * absent one. `null` was never affected, which is what hides the gap.
 */
describe('QueryResultExportService — empty containers keep their column', () => {
  it('writes `{}` for an empty object', async () => {
    const lines = await exportedCSV([{ a: {}, b: 1 }] as SerializedMongoValue);
    expect(lines[0]).toBe('a,b');
    expect(lines[1]).toBe('{},1');
  });

  it('writes `[]` for an empty array', async () => {
    const lines = await exportedCSV([{ tags: [], b: 1 }] as SerializedMongoValue);
    expect(lines[0]).toBe('b,tags');
    expect(lines[1]).toBe('1,[]');
  });

  it('writes the literal at the depth the empty container sits at', async () => {
    const lines = await exportedCSV([{ outer: { inner: {} } }] as SerializedMongoValue);
    expect(lines[0]).toBe('outer.inner');
    expect(lines[1]).toBe('{}');
  });

  it('gives an empty object inside an array its indexed column', async () => {
    const lines = await exportedCSV([{ items: [{}, { a: 1 }] }] as SerializedMongoValue);
    expect(lines[0]).toBe('items.0,items.1.a');
    expect(lines[1]).toBe('{},1');
  });

  it('still distinguishes an empty container from null', async () => {
    const lines = await exportedCSV([{ a: {}, b: null }] as SerializedMongoValue);
    expect(lines[0]).toBe('a,b');
    // The CSV writer renders a null cell as empty; the `{}` cell says what it is.
    expect(lines[1]).toBe('{},');
  });

  it('carries the empty column into Excel as well', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('xlsx');
    await service.exportToExcel([{ a: {}, b: 1 }] as SerializedMongoValue, filePath);

    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.getWorksheet('Query Results')!;
    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual(['a', 'b']);
    expect((sheet.getRow(2).values as unknown[]).slice(1)).toEqual(['{}', 1]);
  });

  /**
   * A `Date` reaches the flattener with no enumerable keys of its own, so inside an array it must
   * not vanish the way an empty object would. A top-level `Date` field is written as an ISO string,
   * and this matches it.
   */
  it('keeps a Date that sits inside an array', async () => {
    const when = new Date('2024-03-01T10:00:00.000Z');
    const lines = await exportedCSV([{ seen: [when] }] as unknown as SerializedMongoValue);
    expect(lines[0]).toBe('seen.0');
    expect(lines[1]).toBe('2024-03-01T10:00:00.000Z');
  });

  /**
   * `deserializeForExport` must not rebuild a `Date` from its entries: it has none, so it would
   * become `{}` before the flattener saw it, and the flattener's own `instanceof Date` branch would
   * be unreachable. This pins that branch as live.
   */
  it('writes a top-level Date field as its ISO string', async () => {
    const lines = await exportedCSV([
      { _id: 1, when: new Date('2024-03-01T10:00:00.000Z') }
    ] as unknown as SerializedMongoValue);
    expect(lines[0]).toBe('_id,when');
    expect(lines[1]).toBe('1,2024-03-01T10:00:00.000Z');
  });

  /** The non-flattening path already wrote `[]`, and still does. */
  it('agrees with the non-flattening path', async () => {
    const lines = await exportedCSV([{ tags: [] }] as SerializedMongoValue, {
      csvFlattenArrays: false
    });
    expect(lines[1]).toBe('[]');
  });
});

/**
 * The export's outcome: the error it rejected with, `'resolved'`, or `'pending'` when it has not
 * settled after two seconds. An export that hangs fails the case instead of the suite timeout.
 */
async function outcomeOf(run: Promise<unknown>): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise((resolve) => {
    timer = setTimeout(() => resolve('pending'), 2000);
  });
  try {
    return await Promise.race([
      run.then(
        () => 'resolved',
        (error: unknown) => error
      ),
      pending
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Enough rows to fill the file stream's buffer, so the writer cannot end by itself. */
const MANY_ROWS = Array.from({ length: 2000 }, (_, i) => ({
  i,
  text: 'x'.repeat(100)
})) as SerializedMongoValue;

describe('a CSV export that fails', () => {
  /** Each writer an export builds, with the file stream it pipes into. */
  const built: Array<{ writer: Stringifier; file: WriteStream }> = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  const originalPipe = Stringifier.prototype.pipe;

  beforeEach(() => {
    spies.push(
      spyOn(Stringifier.prototype, 'pipe').mockImplementation(function (
        this: Stringifier,
        destination: NodeJS.WritableStream
      ) {
        built.push({ writer: this, file: destination as WriteStream });
        return originalPipe.call(this, destination);
      } as typeof originalPipe)
    );
  });

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    built.splice(0);
  });

  it('rejects when the file cannot open, and destroys the writer', async () => {
    const service = new QueryResultExportService();
    const filePath = path.join(tmpdir(), `qr-export-missing-${Date.now()}`, 'out.csv');
    const outcome = await outcomeOf(service.exportToCSV(MANY_ROWS, filePath));
    expect((outcome as NodeJS.ErrnoException).code).toBe('ENOENT');
    expect(built).toHaveLength(1);
    const { writer } = built[0]!;
    expect(writer.destroyed).toBe(true);
    expect(writer.writable).toBe(false);
  });

  it('rejects when the writer fails, and closes both streams and the file', async () => {
    spies.push(
      spyOn(Stringifier.prototype, '_transform').mockImplementation((_chunk, _encoding, done) =>
        done(new Error('writer failed'))
      )
    );
    const service = new QueryResultExportService();
    const filePath = makeTempPath('csv');
    const outcome = await outcomeOf(service.exportToCSV(MANY_ROWS, filePath));
    expect((outcome as Error).message).toBe('writer failed');
    expect(built).toHaveLength(1);
    const { writer, file } = built[0]!;
    expect(writer.destroyed).toBe(true);
    expect(file.destroyed).toBe(true);
    if (!file.closed) await once(file, 'close');
    expect(file.closed).toBe(true);
    // No handle stays open, so the file can be removed at once, on Windows too.
    await fs.rm(filePath);
    expect(existsSync(filePath)).toBe(false);
  });

  it('an invalid date throws before the export builds a writer or opens the file', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('csv');
    const data = [{ at: new Date('not a date') }] as unknown as SerializedMongoValue;
    const error = await rejection(service.exportToCSV(data, filePath));
    expect(error.name).toBe('RangeError');
    expect(built).toHaveLength(0);
    expect(existsSync(filePath)).toBe(false);
  });
});

/**
 * Under Bun a file stream can emit `finish` before its bytes reach the disk. The export resolves on
 * `close`, so a read at once gets the whole file. A local disk does not show the gap on demand, so
 * each case holds the descriptor close back by 50 ms. An export that resolves on `finish` then
 * resolves with the file stream still open.
 */
describe('a loaded-result export resolves when its file has closed', () => {
  const opened: WriteStream[] = [];
  const spies: Array<{ mockRestore: () => void }> = [];
  const originalDestroy = WriteStream.prototype._destroy;
  const docs = Array.from({ length: 200 }, (_, i) => ({ i, text: 'y'.repeat(50) }));

  beforeEach(() => {
    spies.push(
      spyOn(WriteStream.prototype, '_destroy').mockImplementation(function (
        this: WriteStream,
        error: Error | null,
        callback: (error?: Error | null) => void
      ) {
        opened.push(this);
        setTimeout(() => originalDestroy.call(this, error, callback), 50);
      } as typeof originalDestroy)
    );
  });

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    opened.splice(0);
  });

  it('JSON', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('json');
    await service.exportToJSON(docs as SerializedMongoValue, filePath);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.closed).toBe(true);
    expect(statSync(filePath).size).toBe(Buffer.byteLength(JSON.stringify(docs)));
  });

  it('CSV', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('csv');
    await service.exportToCSV(docs as SerializedMongoValue, filePath);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.closed).toBe(true);
    const expected = `﻿i,text\n${docs.map((doc) => `${doc.i},${doc.text}\n`).join('')}`;
    expect(statSync(filePath).size).toBe(Buffer.byteLength(expected));
  });

  it('Excel', async () => {
    const service = new QueryResultExportService();
    const filePath = makeTempPath('xlsx');
    await service.exportToExcel(docs as SerializedMongoValue, filePath);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.closed).toBe(true);
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    expect(workbook.getWorksheet('Query Results')!.rowCount).toBe(docs.length + 1);
  });

  it('Excel rejects when the file cannot open', async () => {
    const service = new QueryResultExportService();
    const filePath = path.join(tmpdir(), `qr-export-missing-${Date.now()}`, 'out.xlsx');
    const outcome = await outcomeOf(service.exportToExcel(docs as SerializedMongoValue, filePath));
    expect((outcome as NodeJS.ErrnoException).code).toBe('ENOENT');
  });
});
