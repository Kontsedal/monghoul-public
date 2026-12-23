import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ImportFileFormat } from '@sidecar/dataTransfer/import/documentSource';
import { importFile } from '@sidecar/dataTransfer/import/importFile';
import type { ImportOptions } from '@sidecar/dataTransfer/workers/workerProtocol';
import { rejection } from '@tests/helpers/rejection';
import ExcelJS from 'exceljs';

// Each case hands the import a collection in memory, so it covers the parse, the batches and the
// counts without a database. The fake is passed in: `mock.module` would leak into later files.
let inserted: any[];
let deleteManyCalls: number;
let upserts: any[];
let progress: { percent: number; text: string }[];
let insertManyImpl: ((batch: any[], opts: any) => Promise<any>) | null;

const fakeCollection = {
  deleteMany: async () => {
    deleteManyCalls++;
    return { deletedCount: 0 };
  },
  insertMany: async (batch: any[], opts: any) => {
    if (insertManyImpl) return insertManyImpl(batch, opts);
    inserted.push(...batch);
    return { insertedCount: batch.length };
  },
  bulkWrite: async (operations: any[]) => {
    upserts.push(...operations);
  }
};

const run = (
  format: ImportFileFormat,
  filePath: string,
  options?: ImportOptions,
  signal?: AbortSignal
) =>
  importFile({
    collection: fakeCollection as never,
    filePath,
    format,
    ...(options ? { options } : {}),
    ...(signal ? { signal } : {}),
    onProgress: (percent, text) => {
      progress.push({ percent, text });
    }
  });

/** The driver's error for a batch with refused documents. */
const refusal = (...writeErrors: { index: number; code?: number; errmsg?: string }[]) =>
  Object.assign(new Error('bulk write error'), { name: 'MongoBulkWriteError', writeErrors });

/** The driver's error for a batch that did not run: its `writeErrors` is empty. */
const batchLost = (message: string) =>
  Object.assign(new Error(message), {
    name: 'MongoBulkWriteError',
    writeErrors: [],
    result: { insertedCount: 0 }
  });

const tempPaths: string[] = [];

async function writeTemp(name: string, content: string | Buffer): Promise<string> {
  const file = path.join(tmpdir(), `import-svc-${Date.now()}-${Math.random()}-${name}`);
  await fs.writeFile(file, content);
  tempPaths.push(file);
  return file;
}

beforeEach(() => {
  inserted = [];
  deleteManyCalls = 0;
  upserts = [];
  progress = [];
  insertManyImpl = null;
});

afterEach(async () => {
  for (const f of tempPaths.splice(0)) {
    try {
      await fs.unlink(f);
    } catch {}
  }
});

describe('importFile: JSON', () => {
  it('inserts all documents from a JSON array and reports success', async () => {
    const file = await writeTemp(
      'a.json',
      JSON.stringify([
        { _id: 1, name: 'alice' },
        { _id: 2, name: 'bob' }
      ])
    );
    const result = await run('json', file);

    expect(result.success).toBe(2);
    expect(result.failed).toBe(0);
    expect(inserted).toHaveLength(2);
    // The caller says when the import is complete, so no report here is 100.
    expect(progress).toEqual([
      { percent: 5, text: 'Reading the file...' },
      { percent: 10, text: 'Importing documents...' }
    ]);
  });

  it('parses NDJSON when the file is newline-delimited', async () => {
    const file = await writeTemp('n.json', '{"a":1}\n{"a":2}\n{"a":3}\n');
    const result = await run('json', file);

    expect(result.success).toBe(3);
    expect(inserted.map((d) => d.a)).toEqual([1, 2, 3]);
  });

  it('drops the collection first under the drop-insert strategy', async () => {
    const file = await writeTemp('d.json', JSON.stringify([{ a: 1 }]));
    await run('json', file, {
      writeStrategy: 'drop-insert'
    });
    expect(deleteManyCalls).toBe(1);
  });

  it('replaces each document by its ID under the upsert strategy, an ID of 0 or "" too', async () => {
    const file = await writeTemp(
      'u.json',
      JSON.stringify([{ _id: 0, a: 1 }, { _id: '', a: 2 }, { a: 3 }])
    );
    const result = await run('json', file, {
      writeStrategy: 'upsert'
    });
    const replace = (document: { _id: unknown }) => ({
      replaceOne: { filter: { _id: document._id }, replacement: document, upsert: true }
    });
    expect(upserts).toEqual([
      replace({ _id: 0, a: 1 } as never),
      replace({ _id: '', a: 2 } as never),
      { insertOne: { document: { a: 3 } } }
    ]);
    expect(result.success).toBe(3);
  });

  it('records writeErrors as partial failures without throwing', async () => {
    insertManyImpl = async () => {
      throw refusal({ index: 1, errmsg: 'too long' });
    };
    const file = await writeTemp('w.json', JSON.stringify([{ a: 1 }, { a: 2 }, { a: 3 }]));
    const result = await run('json', file);

    expect(result.failed).toBe(1);
    expect(result.success).toBe(2);
    expect(result.failures).toEqual([{ index: 1, error: 'too long' }]);
  });

  it('throws when stopOnError is set and the batch insert fails', async () => {
    insertManyImpl = async () => {
      throw refusal({ index: 0, errmsg: 'too long' });
    };
    const file = await writeTemp('e.json', JSON.stringify([{ a: 1 }]));
    const error = await rejection(run('json', file, { stopOnError: true }));
    expect(error.message).toBe('Record 1: too long');
  });

  // The driver gives an empty `writeErrors` for a lost connection and for a missing right. A count
  // made from it alone would call the whole batch imported.
  it('ends when the server takes no batch, and counts none of it as imported', async () => {
    let batches = 0;
    insertManyImpl = async (batch) => {
      batches++;
      if (batches === 2) throw batchLost('not authorized on shop to execute command insert');
      inserted.push(...batch);
    };
    const lines = Array.from({ length: 3500 }, (_, n) => JSON.stringify({ n })).join('\n');
    const error = await rejection(run('json', await writeTemp('lost.json', lines)));
    expect(error).toMatchObject({
      message:
        'Stopped after 1,000 imported documents: not authorized on shop to execute command insert',
      writesRefused: true,
      counts: { success: 1000, failed: 0 }
    });
    expect(batches).toBe(2);
  });

  it('skips a duplicate under insert, and counts it as a failure under drop-insert', async () => {
    insertManyImpl = async () => {
      throw refusal({ index: 1, code: 11000, errmsg: 'E11000 duplicate key' });
    };
    const file = await writeTemp('dup.json', '[{"_id":1},{"_id":1}]');
    expect(await run('json', file)).toEqual({ success: 1, failed: 0, duplicates: 1, failures: [] });
    expect(await run('json', file, { writeStrategy: 'drop-insert' })).toEqual({
      success: 1,
      failed: 1,
      duplicates: 0,
      failures: [{ index: 1, error: 'E11000 duplicate key' }]
    });
  });

  it('names a refused document by its place in the file, past the records that did not parse', async () => {
    insertManyImpl = async () => {
      throw refusal({ index: 1, errmsg: 'too long' });
    };
    const result = await run('json', await writeTemp('place.json', '[{"a":,},{"a":1},{"a":2}]'));
    expect(result.failures.map((failure) => failure.index)).toEqual([0, 2]);
  });

  it('refuses a value that is no object, and imports the documents beside it', async () => {
    const result = await run('json', await writeTemp('scalar.json', '[1,{"a":1},null]'));
    expect([result.success, result.failed]).toEqual([1, 2]);
    expect(result.failures[0]).toEqual({
      index: 0,
      error: 'Failed to parse document: It is not a JSON object'
    });
  });

  it('stops at a record that does not parse when asked, after the documents before it', async () => {
    const file = await writeTemp('stop-parse.json', '[{"a":1},{"a":,},{"a":3}]');
    const error = await rejection(run('json', file, { stopOnError: true }));
    expect(error.message).toStartWith('Stopped after 1 imported document: Record 2: Failed to');
    expect(inserted).toEqual([{ a: 1 }]);
  });

  it('reads gzipped JSON files', async () => {
    const { gzipSync } = await import('node:zlib');
    const gz = gzipSync(Buffer.from(JSON.stringify([{ a: 1 }, { a: 2 }])));
    const file = await writeTemp('g.json.gz', gz);
    const result = await run('json', file);
    expect(result.success).toBe(2);
  });

  // Under drop-insert the collection is emptied first. A file that cannot be read must fail
  // before that happens, or the user is left with neither the old data nor the new.
  it('does not drop the collection when the file cannot be read', async () => {
    const missing = path.join(tmpdir(), `import-svc-missing-${Date.now()}.json`);
    const error = await rejection(
      run('json', missing, {
        writeStrategy: 'drop-insert',
        stopOnError: true
      })
    );

    expect(error).toBeInstanceOf(Error);
    expect(deleteManyCalls).toBe(0);
  });

  // A read error of a stream that nobody hears is an uncaught exception, and it ends the sidecar.
  it.each(['old.json', 'old.json.gz', 'old.csv'])(
    'fails on a folder named %s, and keeps the collection',
    async (name) => {
      const dir = await fs.mkdtemp(path.join(tmpdir(), 'import-folder-'));
      const folder = path.join(dir, name);
      await fs.mkdir(folder);
      const uncaught: unknown[] = [];
      const hear = (error: unknown) => uncaught.push(error);
      process.on('uncaughtException', hear);
      try {
        const error = await rejection(
          run(name.endsWith('csv') ? 'csv' : 'json', folder, { writeStrategy: 'drop-insert' })
        );
        expect(error).toMatchObject({ code: 'EISDIR' });
        await Bun.sleep(20);
        expect([uncaught, deleteManyCalls]).toEqual([[], 0]);
      } finally {
        process.off('uncaughtException', hear);
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  );
});

describe('importFile: CSV', () => {
  it('parses a CSV with header row and infers types', async () => {
    const file = await writeTemp('a.csv', 'name,age\nalice,30\nbob,25\n');
    const result = await run('csv', file);

    expect(result.success).toBe(2);
    expect(inserted[0]).toEqual({ name: 'alice', age: 30 });
    expect(inserted[1]).toEqual({ name: 'bob', age: 25 });
  });

  it('reads an empty _id cell as no ID, so an upsert does not replace one row with the next', async () => {
    await run('csv', await writeTemp('ids-empty.csv', '_id,a\n,1\n,2\n'), {
      writeStrategy: 'upsert'
    });
    expect(upserts).toEqual([
      { insertOne: { document: { a: 1 } } },
      { insertOne: { document: { a: 2 } } }
    ]);
  });

  it('applies columnMapping to rename fields', async () => {
    const file = await writeTemp('m.csv', 'name,age\nalice,30\n');
    await run('csv', file, {
      columnMapping: { name: 'fullName' }
    });
    expect(inserted[0]).toHaveProperty('fullName', 'alice');
    expect(inserted[0]).not.toHaveProperty('name');
  });

  it('forces field types via typeMapping', async () => {
    const file = await writeTemp('t.csv', 'age\n30\n');
    await run('csv', file, {
      typeInference: false,
      typeMapping: { age: 'string' }
    });
    expect(inserted[0]).toEqual({ age: '30' });
  });

  it('respects a custom delimiter', async () => {
    const file = await writeTemp('s.csv', 'name;city\nalice;paris\n');
    await run('csv', file, { csvDelimiter: ';' });
    expect(inserted[0]).toEqual({ name: 'alice', city: 'paris' });
  });

  it('keeps an identifier column as text and still reads a real date column', async () => {
    // `csv-parse`'s own date detection ends in V8's lenient `Date.parse`, which reads `order-1`,
    // `sku-2` and `Q1-2024` as years, so an id column would be stored as a Date. `autoConvertValue`
    // does the inference, and it only takes a date behind `/^\d{4}-\d{2}-\d{2}/`.
    const file = await writeTemp(
      'ids.csv',
      'ref,sku,quarter,when\norder-1,sku-2,Q1-2024,2024-03-05\n'
    );
    await run('csv', file);

    expect(inserted[0]?.['ref']).toBe('order-1');
    expect(inserted[0]?.['sku']).toBe('sku-2');
    expect(inserted[0]?.['quarter']).toBe('Q1-2024');
    expect(inserted[0]?.['when']).toBeInstanceOf(Date);
    expect((inserted[0]!['when'] as Date).toISOString()).toStartWith('2024-03-05');
  });
});

describe('importFile: Excel', () => {
  async function writeXlsx(rows: any[][]): Promise<string> {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    for (const row of rows) ws.addRow(row);
    const file = path.join(tmpdir(), `import-svc-${Date.now()}-${Math.random()}.xlsx`);
    await wb.xlsx.writeFile(file);
    tempPaths.push(file);
    return file;
  }

  it('imports rows using the first-row headers', async () => {
    const file = await writeXlsx([
      ['name', 'age'],
      ['alice', 30],
      ['bob', 25]
    ]);
    const result = await run('xlsx', file);

    expect(result.success).toBe(2);
    expect(inserted[0]).toMatchObject({ name: 'alice', age: 30 });
    expect(inserted[1]).toMatchObject({ name: 'bob', age: 25 });
  });

  it('reads the text of a styled header, the result of a formula and the text of a link', async () => {
    const file = await writeXlsx([
      [{ richText: [{ text: 'na' }, { text: 'me' }] }, { formula: '"to"&"tal"', result: 'total' }],
      [
        { text: 'site', hyperlink: 'https://example.com' },
        { formula: '1+1', result: 2 }
      ]
    ]);
    await run('xlsx', file);
    expect(inserted).toEqual([{ name: 'site', total: 2 }]);
  });
});

/**
 * A UTF-8 byte-order mark at the front of an import file.
 *
 * The JSON half fails with a parse error naming a character that renders as nothing, so the file
 * looks, to the person who exported it, identical to one that imports. The mark is not exotic on
 * this platform: PowerShell's `Out-File` and `Set-Content -Encoding utf8`, Notepad, and Excel's
 * "CSV UTF-8" all write one by default.
 *
 * Three seams handle it, and each is exercised here through the real reader rather than a unit
 * call, because the routing matters: the mark would make `sniffShape` answer `unstreamable`,
 * which sends an ordinary dump down the whole-file fallback. Fixing only the fallback would leave
 * the file importing by the slowest path.
 *
 * `BOM` is built from its code point on purpose: a literal one in this file would be invisible to
 * anyone reading the test.
 */
describe('importFile: a UTF-8 byte-order mark', () => {
  const BOM = String.fromCharCode(0xfeff);

  it('imports a JSON array that starts with one', async () => {
    const file = await writeTemp(
      'bom-array.json',
      BOM +
        JSON.stringify([
          { _id: 1, name: 'alice' },
          { _id: 2, name: 'bob' }
        ])
    );

    const result = await run('json', file);

    expect(result.failed).toBe(0);
    expect(result.success).toBe(2);
    expect(inserted.map((d) => d.name)).toEqual(['alice', 'bob']);
  });

  /**
   * Streamed, not read whole. Asserted through the document count rather than the result total,
   * because the fallback would also answer 2 here. The case is about the mark not changing which
   * path an ordinary dump takes. `_id` values prove the documents survived the scanner intact
   * rather than arriving as one blob.
   */
  it('still streams that file rather than falling back to a whole read', async () => {
    const file = await writeTemp(
      'bom-stream.json',
      BOM + JSON.stringify([{ _id: 1 }, { _id: 2 }, { _id: 3 }])
    );

    await run('json', file);

    expect(inserted.map((d) => d._id)).toEqual([1, 2, 3]);
  });

  it('imports NDJSON that starts with one', async () => {
    const file = await writeTemp('bom-nd.json', `${BOM}{"a":1}\n{"a":2}\n{"a":3}\n`);

    const result = await run('json', file);

    expect(result.success).toBe(3);
    expect(inserted.map((d) => d.a)).toEqual([1, 2, 3]);
  });

  /** The `.gz` path inflates first, so the mark arrives at the same decode boundary. */
  it('imports a gzipped JSON file that starts with one', async () => {
    const { gzipSync } = await import('node:zlib');
    const gz = gzipSync(Buffer.from(BOM + JSON.stringify([{ a: 1 }, { a: 2 }])));
    const file = await writeTemp('bom.json.gz', gz);

    expect((await run('json', file)).success).toBe(2);
  });

  /**
   * The CSV half, which is worse than a failure. `csv-parse` reads the mark as part of the first
   * header cell, so the file would import cleanly, report every row a success, and name the first
   * column `<U+FEFF>id`: a field that differs from `id` by a character nobody can see, and that no
   * query for `id` will ever match. The assertion is on the key, because a count-based one passes
   * on the broken behaviour.
   */
  it('names the first CSV column without one', async () => {
    const file = await writeTemp('bom.csv', `${BOM}id,name\n1,Ada\n2,Grace\n`);

    const result = await run('csv', file);

    expect(result.success).toBe(2);
    expect(Object.keys(inserted[0])).toEqual(['id', 'name']);
    expect(inserted[0]).toEqual({ id: 1, name: 'Ada' });
    expect(JSON.stringify(inserted)).not.toContain(BOM);
  });

  /** A mark in the middle of a file is ordinary content, not a prefix — it must survive. */
  it('leaves a U+FEFF inside a value alone', async () => {
    const file = await writeTemp('inner.json', JSON.stringify([{ note: `a${BOM}b` }]));

    await run('json', file);

    expect(inserted[0].note).toBe(`a${BOM}b`);
  });
});

describe('importFile: JSON — a document that will not parse', () => {
  /**
   * One bad document costs one document, not the file. The streamed reader counts and skips an
   * unparseable document, as the CSV path does for a row that will not coerce. Throwing on the
   * first one would lose every good document with it, so a 400 MB dump with one truncated record
   * would import nothing and say only that the JSON was invalid.
   */
  it('counts and skips it, importing the rest of the file', async () => {
    const file = await writeTemp('bad.json', '[{"a":1},{"a":,},{"a":3}]');

    const result = await run('json', file);

    expect(result.success).toBe(2);
    expect(result.failed).toBe(1);
    expect(inserted.map((d) => d.a)).toEqual([1, 3]);
  });

  /** The error names the document's position, or it cannot be found in a file of millions. */
  it('reports the failure with its index and the parser’s reason', async () => {
    const file = await writeTemp('bad2.json', '[{"a":1},{"a":,},{"a":3}]');

    const result = await run('json', file);

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.index).toBe(1);
    expect(result.failures[0]!.error).toContain('Failed to parse document');
  });

  it('survives a file where every document is unparseable', async () => {
    const file = await writeTemp('allbad.json', '[{"a":,},{"b":,}]');

    const result = await run('json', file);

    expect(result.success).toBe(0);
    expect(result.failed).toBe(2);
    expect(inserted).toHaveLength(0);
  });
  describe('importFile: a stop', () => {
    it('ends a file import at the next batch, and inserts nothing after the stop', async () => {
      const lines = Array.from({ length: 5000 }, (_, n) => JSON.stringify({ n })).join('\n');
      const file = await writeTemp('stop.json', lines);
      const controller = new AbortController();
      insertManyImpl = async (batch) => {
        inserted.push(...batch);
        // The stop lands while the first batch writes.
        controller.abort(new Error('Operation cancelled'));
        return { insertedCount: batch.length };
      };
      await run('json', file, undefined, controller.signal).catch(() => {});
      expect(inserted).toHaveLength(1000);
    });
  });
});
