import { afterEach, describe, expect, it } from 'bun:test';
import { promises as fs, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  HEADER_SAMPLE_SIZE,
  writeCSVFromIterable,
  writeJSONFromIterable,
  writeXLSXFromIterable
} from '@sidecar/dataTransfer/export/exportWriters';
import { rejection } from '@tests/helpers/rejection';

const tempFiles: string[] = [];

function makeTempPath(ext: string): string {
  const file = path.join(tmpdir(), `export-writers-${Date.now()}-${Math.random()}.${ext}`);
  tempFiles.push(file);
  return file;
}

async function* asAsyncIterable<T>(items: T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

afterEach(async () => {
  for (const f of tempFiles.splice(0)) {
    try {
      await fs.unlink(f);
    } catch {}
    try {
      await fs.unlink(`${f}.gz`);
    } catch {}
  }
});

describe('writeJSONFromIterable', () => {
  it('writes JSON array format with relaxed EJSON', async () => {
    const filePath = makeTempPath('json');
    const result = await writeJSONFromIterable(
      asAsyncIterable([
        { _id: 1, name: 'alice' },
        { _id: 2, name: 'bob' }
      ]),
      { filePath, jsonFormat: 'array', ejsonMode: 'relaxed' }
    );
    expect(result.documentCount).toBe(2);
    const content = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(content);
    expect(parsed).toEqual([
      { _id: 1, name: 'alice' },
      { _id: 2, name: 'bob' }
    ]);
  });

  it('writes NDJSON with one document per line', async () => {
    const filePath = makeTempPath('json');
    const result = await writeJSONFromIterable(asAsyncIterable([{ a: 1 }, { a: 2 }, { a: 3 }]), {
      filePath,
      jsonFormat: 'ndjson'
    });
    expect(result.documentCount).toBe(3);
    const lines = readFileSync(filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toEqual({ a: 1 });
    expect(JSON.parse(lines[2]!)).toEqual({ a: 3 });
  });

  it('writes empty array file when iterable is empty', async () => {
    const filePath = makeTempPath('json');
    const result = await writeJSONFromIterable(asAsyncIterable<unknown>([]), {
      filePath,
      jsonFormat: 'array'
    });
    expect(result.documentCount).toBe(0);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([]);
  });

  it('respects pretty-print indentation', async () => {
    const filePath = makeTempPath('json');
    await writeJSONFromIterable(asAsyncIterable([{ a: 1 }]), {
      filePath,
      jsonFormat: 'array',
      prettyPrint: true
    });
    expect(readFileSync(filePath, 'utf8')).toContain('  "a": 1');
  });

  it('writes a gzipped file when compress is true', async () => {
    const filePath = makeTempPath('json.gz');
    await writeJSONFromIterable(asAsyncIterable([{ a: 1 }, { a: 2 }]), {
      filePath,
      jsonFormat: 'ndjson',
      compress: true
    });
    const raw = readFileSync(filePath);
    const decompressed = gunzipSync(raw).toString('utf8').trim().split('\n');
    expect(decompressed).toHaveLength(2);
    expect(JSON.parse(decompressed[0]!)).toEqual({ a: 1 });
  });

  it('reports running document count via onProgress', async () => {
    const filePath = makeTempPath('json');
    const seen: number[] = [];
    await writeJSONFromIterable(asAsyncIterable(Array.from({ length: 25 }, (_, i) => ({ n: i }))), {
      filePath,
      jsonFormat: 'ndjson',
      onProgress: (n) => seen.push(n),
      progressInterval: 10
    });
    expect(seen).toEqual([10, 20, 25]);
  });

  it('aborts mid-stream when signal is aborted', async () => {
    const filePath = makeTempPath('json');
    const controller = new AbortController();
    const slowIter = (async function* () {
      yield { a: 1 };
      controller.abort(new DOMException('stop', 'AbortError'));
      yield { a: 2 };
    })();
    await rejection(
      writeJSONFromIterable(slowIter, {
        filePath,
        jsonFormat: 'ndjson',
        signal: controller.signal
      })
    );
  });
});

describe('writeCSVFromIterable', () => {
  it('writes CSV with header row from first document', async () => {
    const filePath = makeTempPath('csv');
    const result = await writeCSVFromIterable(
      asAsyncIterable([
        { a: 1, b: 2 },
        { a: 3, b: 4 }
      ]),
      { filePath }
    );
    expect(result.documentCount).toBe(2);
    const content = readFileSync(filePath, 'utf8');
    expect(content.trim().split('\n')[0]).toBe('a,b');
    expect(content).toContain('1,2');
    expect(content).toContain('3,4');
  });

  it('respects custom delimiter', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ a: 'x', b: 'y' }]), {
      filePath,
      csvDelimiter: ';'
    });
    expect(readFileSync(filePath, 'utf8')).toContain('a;b');
  });

  it('flattens nested objects with dot notation', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ user: { name: 'a', age: 1 } }]), { filePath });
    const content = readFileSync(filePath, 'utf8');
    expect(content).toContain('user.name');
    expect(content).toContain('user.age');
  });

  it('stringifies arrays by default and expands when csvFlattenArrays is true', async () => {
    const filePath1 = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ tags: ['a', 'b'] }]), { filePath: filePath1 });
    expect(readFileSync(filePath1, 'utf8')).toContain('"[""a"",""b""]"');

    const filePath2 = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ tags: ['a', 'b'] }]), {
      filePath: filePath2,
      csvFlattenArrays: true
    });
    const content = readFileSync(filePath2, 'utf8');
    expect(content).toContain('tags[0]');
    expect(content).toContain('tags[1]');
  });

  it('aborts mid-stream when signal is aborted', async () => {
    const filePath = makeTempPath('csv');
    const controller = new AbortController();
    const iter = (async function* () {
      yield { a: 1 };
      controller.abort(new DOMException('stop', 'AbortError'));
      yield { a: 2 };
    })();
    await rejection(writeCSVFromIterable(iter, { filePath, signal: controller.signal }));
  });

  it('reports progress via onProgress at the configured interval', async () => {
    const filePath = makeTempPath('csv');
    const seen: number[] = [];
    await writeCSVFromIterable(asAsyncIterable(Array.from({ length: 7 }, (_, i) => ({ n: i }))), {
      filePath,
      onProgress: (n) => seen.push(n),
      progressInterval: 3
    });
    expect(seen).toEqual([3, 6, 7]);
  });

  /**
   * The UTF-8 BOM, asserted on bytes rather than on decoded text.
   *
   * `readFileSync(path, 'utf8')` in Bun strips a leading BOM, and `String.prototype.trim()` treats
   * U+FEFF as whitespace. A string-level assertion therefore cannot see the three bytes that decide
   * whether Excel reads the file as UTF-8 or in the system codepage. Every case here reads the
   * buffer.
   */
  describe('the UTF-8 BOM', () => {
    const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

    it('leads the file by default, so Excel reads it as UTF-8', async () => {
      const filePath = makeTempPath('csv');
      await writeCSVFromIterable(asAsyncIterable([{ city: 'Львів', note: '表' }]), { filePath });

      const bytes = readFileSync(filePath);
      expect(bytes.subarray(0, 3)).toEqual(BOM);
      // And the values survive intact — the mark is a prefix, not a transformation.
      expect(bytes.toString('utf8')).toContain('Львів');
    });

    it('is omitted when the caller says so, and then nothing precedes the header', async () => {
      const filePath = makeTempPath('csv');
      await writeCSVFromIterable(asAsyncIterable([{ a: 1 }]), { filePath, csvBom: false });

      const bytes = readFileSync(filePath);
      expect(bytes.subarray(0, 3)).not.toEqual(BOM);
      expect(bytes.toString('utf8').startsWith('a')).toBe(true);
    });

    it('escapes text a spreadsheet would run, only when asked', async () => {
      const rows = [{ a: '=1+1', b: '@x', c: -5, d: '-5', e: 'x=1', '=f': '-x' }];
      const text = async (csvEscapeFormulas?: boolean) => {
        const filePath = makeTempPath('csv');
        await writeCSVFromIterable(asAsyncIterable(rows), {
          filePath,
          csvBom: false,
          ...(csvEscapeFormulas === undefined ? {} : { csvEscapeFormulas })
        });
        return readFileSync(filePath, 'utf8');
      };
      expect(await text()).toBe('a,b,c,d,e,=f\n=1+1,@x,-5,-5,x=1,-x\n');
      expect(await text(true)).toBe("a,b,c,d,e,'=f\n'=1+1,'@x,-5,-5,x=1,'-x\n");
    });

    it('writes a field named __proto__ as a column, in CSV and in Excel', async () => {
      const row = JSON.parse('{"a":1,"__proto__":"kept","n":{"__proto__":2}}');
      const csv = makeTempPath('csv');
      await writeCSVFromIterable(asAsyncIterable([row]), { filePath: csv, csvBom: false });
      expect(readFileSync(csv, 'utf8')).toBe('a,__proto__,n.__proto__\n1,kept,2\n');
      const xlsx = makeTempPath('xlsx');
      await writeXLSXFromIterable(asAsyncIterable([row]), { filePath: xlsx });
      const ExcelJS = (await import('exceljs')).default;
      const book = new ExcelJS.Workbook();
      await book.xlsx.readFile(xlsx);
      expect((book.worksheets[0]!.getRow(2).values as unknown[]).slice(1)).toEqual([1, 'kept', 2]);
    });

    it('goes INSIDE the gzip, not in front of it', async () => {
      // In front of the gzip magic it would corrupt the archive; inside, a reader finds it after
      // inflating, which is where Excel looks when you unzip and open.
      const filePath = makeTempPath('csv.gz');
      await writeCSVFromIterable(asAsyncIterable([{ city: 'Львів' }]), {
        filePath,
        compress: true
      });

      const raw = readFileSync(filePath);
      expect(raw.subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]));
      const inflated = gunzipSync(raw);
      expect(inflated.subarray(0, 3)).toEqual(BOM);
      expect(inflated.toString('utf8')).toContain('Львів');
    });

    it('is the one thing before the header row', async () => {
      // A second BOM, or a BOM after the header, would both show up as a stray column name.
      const filePath = makeTempPath('csv');
      await writeCSVFromIterable(asAsyncIterable([{ a: 1, b: 2 }]), { filePath });

      const text = readFileSync(filePath).toString('utf8');
      expect(text.startsWith('\ufeffa,b')).toBe(true);
      expect(text.split('\ufeff')).toHaveLength(2);
    });
  });
});

describe('writeXLSXFromIterable', () => {
  it('writes an xlsx file with correct row count', async () => {
    const filePath = makeTempPath('xlsx');
    const result = await writeXLSXFromIterable(
      asAsyncIterable([
        { a: 1, b: 'x' },
        { a: 2, b: 'y' }
      ]),
      { filePath }
    );
    expect(result.documentCount).toBe(2);
    const stat = await fs.stat(filePath);
    expect(stat.size).toBeGreaterThan(0);
  });

  it('still writes an empty workbook when iterable is empty', async () => {
    const filePath = makeTempPath('xlsx');
    const result = await writeXLSXFromIterable(asAsyncIterable<unknown>([]), { filePath });
    expect(result.documentCount).toBe(0);
    const stat = await fs.stat(filePath);
    expect(stat.size).toBeGreaterThan(0);
  });
});

/**
 * Mongo collections are schemaless, so documents in one export that do not all have the same
 * fields are the normal case. Taking the columns from the first document would silently drop
 * everything the rest introduce. The header is a union over the first `HEADER_SAMPLE_SIZE`
 * documents, and anything past that window is reported rather than lost quietly.
 */
describe('tabular writers on heterogeneous documents', () => {
  it('keeps a field only a later document has (CSV)', async () => {
    const filePath = makeTempPath('csv');
    const result = await writeCSVFromIterable(
      asAsyncIterable([
        { _id: 1, name: 'alice' },
        { _id: 2, name: 'bob', email: 'bob@example.com' }
      ]),
      { filePath }
    );

    expect(result.documentCount).toBe(2);
    expect(result.droppedKeys).toEqual([]);
    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('_id,name,email');
    expect(lines[1]).toBe('1,alice,');
    expect(lines[2]).toBe('2,bob,bob@example.com');
  });

  it('keeps a field only a later document has (XLSX)', async () => {
    const filePath = makeTempPath('xlsx');
    const result = await writeXLSXFromIterable(
      asAsyncIterable([
        { _id: 1, name: 'alice' },
        { _id: 2, name: 'bob', email: 'bob@example.com' }
      ]),
      { filePath }
    );

    expect(result.droppedKeys).toEqual([]);
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.worksheets[0]!;

    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual(['_id', 'name', 'email']);
    expect((sheet.getRow(3).values as unknown[]).slice(1)).toEqual([2, 'bob', 'bob@example.com']);
  });

  it('keeps the columns in first-seen order, so `_id` stays on the left', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(
      asAsyncIterable([
        { _id: 1, zebra: 'z' },
        { _id: 2, apple: 'a' }
      ]),
      { filePath }
    );

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('_id,zebra,apple');
  });

  it('unions the keys of every document in the sample, not just two', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ a: 1 }, { b: 2 }, { c: 3 }, { d: 4 }]), {
      filePath
    });

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('a,b,c,d');
    expect(lines[1]).toBe('1,,,');
    expect(lines[4]).toBe(',,,4');
  });

  /**
   * The window has to end somewhere, because the streamed path exists so an export never has to fit
   * in memory. What matters is that the writer says what it could not fit rather than dropping it.
   */
  it('reports a field that first appears past the sample window', async () => {
    const filePath = makeTempPath('csv');
    const docs = Array.from({ length: HEADER_SAMPLE_SIZE + 2 }, (_, i) =>
      i <= HEADER_SAMPLE_SIZE ? { _id: i } : { _id: i, latecomer: 'x', alsoLate: 'y' }
    );

    const result = await writeCSVFromIterable(asAsyncIterable(docs), { filePath });

    expect(result.documentCount).toBe(HEADER_SAMPLE_SIZE + 2);
    expect(result.droppedKeys.sort()).toEqual(['alsoLate', 'latecomer']);
    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('_id');
  });

  it('reports nothing dropped when the whole export fits the window', async () => {
    const filePath = makeTempPath('csv');
    const docs = Array.from({ length: HEADER_SAMPLE_SIZE }, (_, i) => ({ _id: i, n: i }));

    const result = await writeCSVFromIterable(asAsyncIterable(docs), { filePath });

    expect(result.documentCount).toBe(HEADER_SAMPLE_SIZE);
    expect(result.droppedKeys).toEqual([]);
  });

  it('writes a header-only file for an empty export', async () => {
    const filePath = makeTempPath('csv');

    const result = await writeCSVFromIterable(asAsyncIterable([]), { filePath });

    expect(result.documentCount).toBe(0);
    expect(result.droppedKeys).toEqual([]);
    expect(readFileSync(filePath, 'utf8').trim()).toBe('');
  });

  it('writes an empty cell — not a shifted row — when a later document is missing a field', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(
      asAsyncIterable([
        { _id: 1, name: 'alice', email: 'alice@example.com' },
        { _id: 2, name: 'bob' }
      ]),
      { filePath }
    );

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('_id,name,email');
    expect(lines[2]).toBe('2,bob,');
  });
});

describe('exportWriters value handling', () => {
  it('renders a BSON value by its toString rather than exploding it into columns', async () => {
    const { ObjectId } = await import('mongodb');
    const filePath = makeTempPath('csv');
    const oid = new ObjectId('507f1f77bcf86cd799439011');

    await writeCSVFromIterable(asAsyncIterable([{ _id: oid, n: 1 }]), { filePath });

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('_id,n');
    expect(lines[1]).toBe('507f1f77bcf86cd799439011,1');
  });

  it('writes a Date as an ISO string', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ at: new Date('2026-08-18T10:00:00.000Z') }]), {
      filePath
    });

    expect(readFileSync(filePath, 'utf8').trim().split(/\r?\n/)[1]).toBe(
      '2026-08-18T10:00:00.000Z'
    );
  });

  it('keeps a null as an empty cell and does not drop the column', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(asAsyncIterable([{ a: null, b: 1 }]), { filePath });

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('a,b');
    expect(lines[1]).toBe(',1');
  });

  it('preserves BSON types through canonical EJSON in the JSON writer', async () => {
    const { Long } = await import('mongodb');
    const filePath = makeTempPath('json');
    await writeJSONFromIterable(asAsyncIterable([{ big: Long.fromString('9007199254740993') }]), {
      filePath,
      ejsonMode: 'canonical'
    });

    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([
      { big: { $numberLong: '9007199254740993' } }
    ]);
  });

  it('writes a gzipped NDJSON stream that decompresses to one document per line', async () => {
    const filePath = makeTempPath('ndjson.gz');
    await writeJSONFromIterable(asAsyncIterable([{ a: 1 }, { a: 2 }]), {
      filePath,
      jsonFormat: 'ndjson',
      compress: true
    });

    const lines = gunzipSync(readFileSync(filePath)).toString('utf8').trim().split('\n');
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('surfaces the abort reason when the signal carries one', async () => {
    const filePath = makeTempPath('json');
    const controller = new AbortController();
    controller.abort(new Error('user pressed stop'));

    const error = await rejection(
      writeJSONFromIterable(asAsyncIterable([{ a: 1 }]), { filePath, signal: controller.signal })
    );
    expect(error.message).toContain('user pressed stop');
  });
});

/**
 * The streaming paths the cases above never reach: backpressure, the tail past the header window,
 * and the two teardown branches.
 *
 * A real export runs through all of them: a collection larger than `HEADER_SAMPLE_SIZE`, with
 * documents big enough to fill a 64 KB write buffer. The cases above all fit in the sample window
 * and in one buffer.
 */
describe('exportWriters streaming paths', () => {
  /** Big enough that the first write overflows a `createWriteStream` 64 KB buffer. */
  const bigText = (n: number) => 'x'.repeat(n);

  it('waits for drain instead of queueing the whole export in memory (JSON)', async () => {
    const filePath = makeTempPath('json');
    const docs = Array.from({ length: 8 }, (_, i) => ({ _id: i, blob: bigText(100_000) }));

    const result = await writeJSONFromIterable(asAsyncIterable(docs), {
      filePath,
      jsonFormat: 'ndjson'
    });

    expect(result.documentCount).toBe(8);
    // The file is whole on return — `awaitFileClosed` waits for the descriptor, not `finish`.
    const lines = readFileSync(filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(8);
    expect(JSON.parse(lines[7]!).blob).toHaveLength(100_000);
  });

  it('waits for drain instead of queueing the whole export in memory (CSV)', async () => {
    const filePath = makeTempPath('csv');
    const docs = Array.from({ length: 3000 }, (_, i) => ({ _id: i, blob: bigText(1000) }));

    const result = await writeCSVFromIterable(asAsyncIterable(docs), { filePath });

    expect(result.documentCount).toBe(3000);
    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines).toHaveLength(3001); // header + 3000 rows
  });

  it('names the export when the signal carries a reason that is not an Error', async () => {
    // `controller.abort('why')` is legal, and `throw 'why'` would surface as an unhelpful
    // string rejection — the writer raises a real AbortError instead.
    const filePath = makeTempPath('json');
    const controller = new AbortController();
    controller.abort('user pressed stop');

    const error = await rejection(
      writeJSONFromIterable(asAsyncIterable([{ a: 1 }]), { filePath, signal: controller.signal })
    );
    expect(error.name).toBe('AbortError');
    expect(error.message).toBe('Export aborted');
  });

  it('destroys the half-written file when a CSV export is cancelled past the header window', async () => {
    const filePath = makeTempPath('csv');
    const controller = new AbortController();
    const iter = (async function* () {
      for (let i = 0; i < HEADER_SAMPLE_SIZE + 50; i++) {
        if (i === HEADER_SAMPLE_SIZE + 10) controller.abort(new Error('stop'));
        yield { _id: i, n: i };
      }
    })();

    const error = await rejection(
      writeCSVFromIterable(iter, { filePath, signal: controller.signal })
    );
    expect(error.message).toBe('stop');
    // Destroying the stringifier discards what it had buffered, so the file is left short of
    // the rows that were read. The contract is that a cancelled export never leaves behind a
    // file that reads as a complete one.
    const content = readFileSync(filePath, 'utf8');
    expect(content).not.toContain(`${HEADER_SAMPLE_SIZE + 10}`);
  });

  it('streams XLSX rows past the header window and reports what did not fit', async () => {
    const filePath = makeTempPath('xlsx');
    const docs = Array.from({ length: HEADER_SAMPLE_SIZE + 3 }, (_, i) =>
      i <= HEADER_SAMPLE_SIZE ? { _id: i } : { _id: i, latecomer: 'x' }
    );

    const result = await writeXLSXFromIterable(asAsyncIterable(docs), { filePath });

    expect(result.documentCount).toBe(HEADER_SAMPLE_SIZE + 3);
    expect(result.droppedKeys).toEqual(['latecomer']);

    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.worksheets[0]!;
    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual(['_id']);
    // Header row + every document, including the ones written from the tail loop.
    expect(sheet.rowCount).toBe(HEADER_SAMPLE_SIZE + 4);
  });

  it('closes the workbook when an XLSX export is cancelled past the header window', async () => {
    const filePath = makeTempPath('xlsx');
    const controller = new AbortController();
    const iter = (async function* () {
      for (let i = 0; i < HEADER_SAMPLE_SIZE + 50; i++) {
        if (i === HEADER_SAMPLE_SIZE + 10) controller.abort(new Error('stop'));
        yield { _id: i };
      }
    })();

    const error = await rejection(
      writeXLSXFromIterable(iter, { filePath, signal: controller.signal })
    );
    expect(error.message).toBe('stop');
  });

  it('expands an array of sub-documents into indexed columns when asked', async () => {
    const filePath = makeTempPath('csv');
    await writeCSVFromIterable(
      asAsyncIterable([{ _id: 1, items: [{ sku: 'a', qty: 2 }, { sku: 'b' }] }]),
      { filePath, csvFlattenArrays: true }
    );

    const lines = readFileSync(filePath, 'utf8').trim().split(/\r?\n/);
    expect(lines[0]).toBe('_id,items[0].sku,items[0].qty,items[1].sku');
    expect(lines[1]).toBe('1,a,2,b');
  });
});
