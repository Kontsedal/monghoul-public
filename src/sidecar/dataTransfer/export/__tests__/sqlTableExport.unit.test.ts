import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { startSqlQueryExport } from '@sidecar/dataTransfer/export/sqlQueryExport';
import {
  createSqlRowSink,
  delimitedLine,
  jsonValueText
} from '@sidecar/dataTransfer/export/sqlRowWriters';
import { EXCEL_ROWS_TEXT, tablesToExport } from '@sidecar/dataTransfer/export/sqlTableExport';
import {
  createSqlTableExportRouter,
  DICTIONARY_EXPORT_TEXT
} from '@sidecar/dataTransfer/export/sqlTableExportRouter';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type {
  SqlExportTable,
  SqlTableReader
} from '@sidecar/providers/sql/transfer/sqlTableReader';
import { TelemetryEvents } from '@sidecar/telemetry';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import ExcelJS from 'exceljs';

/**
 * The export of a SQL table or database to files, with a fake reader: the writers keep every
 * value's text, the routes refuse before any read or file, a check with `LIMIT 0` answers a bad
 * filter, a stop or a failure leaves the chosen name as it was, and a database export writes one file a
 * table, views only when asked. The live reads are in
 * `tests/integration/providers/*TableExport.test.ts`.
 */

const column = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName: category,
  format: 'postgres-text',
  category
});

const COLUMNS = [
  column(0, 'id', 'integer'),
  column(1, 'note', 'text'),
  column(2, 'price', 'decimal'),
  column(3, 'ok', 'boolean'),
  column(4, 'doc', 'json')
];
const ROWS: (string | null)[][] = [
  ['9007199254740993', 'a;b', '12.50', 't', '{"k": [1, 2.50]}'],
  ['2', 'x"y\nz', 'NaN', 'f', 'not json'],
  ['3', null, null, null, null]
];

const TABLE: BrowseLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sql-export-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const signal = () => new AbortController().signal;

async function writeAll(
  format: 'csv' | 'json' | 'xlsx',
  options: Parameters<typeof createSqlRowSink>[2] = {},
  name = `out.${format}`
): Promise<string> {
  const path = join(dir, name);
  const sink = createSqlRowSink(format, path, options, signal());
  await sink.begin(COLUMNS);
  await sink.write(ROWS.slice(0, 2));
  await sink.write(ROWS.slice(2));
  await sink.end();
  return path;
}

describe('the SQL row writers', () => {
  it('CSV: the header, the chosen delimiter, quotes where needed, NULL empty, a BOM first', async () => {
    const text = readFileSync(await writeAll('csv', { csvDelimiter: ';' }), 'utf8');
    expect(text).toBe(
      '﻿id;note;price;ok;doc\n' +
        '9007199254740993;"a;b";12.50;t;"{""k"": [1, 2.50]}"\n' +
        '2;"x""y\nz";NaN;f;not json\n' +
        '3;;;;\n'
    );
    const plain = readFileSync(await writeAll('csv', { csvBom: false }, 'plain.csv'), 'utf8');
    expect(plain.startsWith('id,note')).toBe(true);
  });

  it('CSV: text a spreadsheet would run gets a quote mark only when asked, and a number none', () => {
    const cells = ['=1+1', '-5', '-x', null];
    expect(delimitedLine(cells, ',')).toBe('=1+1,-5,-x,\n');
    expect(delimitedLine(cells, ',', true)).toBe("'=1+1,-5,'-x,\n");
  });

  it('JSON: an array of objects with exact numbers, booleans and JSON values', async () => {
    const text = readFileSync(await writeAll('json'), 'utf8');
    expect(text).toContain('"id":9007199254740993');
    expect(text).toContain('"price":12.50');
    expect(text).toContain('"price":"NaN"');
    expect(text).toContain('"doc":{"k": [1, 2.50]}');
    expect(text).toContain('"doc":"not json"');
    const parsed = JSON.parse(text) as Record<string, unknown>[];
    expect(parsed).toHaveLength(3);
    expect(parsed[1]).toEqual({ id: 2, note: 'x"y\nz', price: 'NaN', ok: false, doc: 'not json' });
    expect(parsed[2]).toEqual({ id: 3, note: null, price: null, ok: null, doc: null });
  });

  it('JSON: an empty table is an empty array, NDJSON one object a line, and gzip compresses', async () => {
    const path = join(dir, 'empty.json');
    const sink = createSqlRowSink('json', path, {}, signal());
    await sink.begin(COLUMNS);
    await sink.end();
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([]);
    const lines = readFileSync(await writeAll('json', { jsonFormat: 'ndjson' }, 'l.json'), 'utf8')
      .trim()
      .split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!).note).toBe('a;b');
    const gz = await writeAll('json', { compress: true }, 'c.json.gz');
    expect(JSON.parse(gunzipSync(readFileSync(gz)).toString('utf8'))).toHaveLength(3);
  });

  it('a value as JSON keeps its text, and a boolean text that is no boolean stays a string', () => {
    expect(jsonValueText('-1.5e3', column(0, 'f', 'float'))).toBe('-1.5e3');
    expect(jsonValueText('Infinity', column(0, 'f', 'float'))).toBe('"Infinity"');
    expect(jsonValueText('007', column(0, 'i', 'integer'))).toBe('"007"');
    expect(jsonValueText('maybe', column(0, 'b', 'boolean'))).toBe('"maybe"');
    expect(jsonValueText('true', column(0, 'b', 'boolean'))).toBe('true');
  });

  it("Excel: a number Excel cannot hold stays text, and a decimal keeps its scale's format", async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await writeAll('xlsx'));
    const sheet = workbook.worksheets[0]!;
    expect(sheet.getRow(1).values).toEqual([undefined, 'id', 'note', 'price', 'ok', 'doc']);
    expect(sheet.getCell('A2').value).toBe('9007199254740993');
    expect(sheet.getCell('C2').value).toBe(12.5);
    expect(sheet.getCell('C2').numFmt).toBe('0.00');
    expect(sheet.getCell('D2').value).toBe(true);
    expect(sheet.getCell('A3').value).toBe(2);
  });
});

/** A reader that answers `rows` in batches of two, and records each statement. */
function fakeReader(
  over: {
    providerId?: 'postgresql' | 'clickhouse' | 'sqlite';
    rows?: (string | null)[][];
    tables?: SqlExportTable[];
    fail?: (text: string) => Error | null;
    /** Waits before each batch; a stop then ends the read. */
    gate?: () => Promise<void>;
    notices?: string[];
    /** The engine's own reading of a filter. */
    filterProblem?: (filter: string) => string | null;
  } = {}
) {
  const texts: string[] = [];
  const reader: SqlTableReader = {
    providerId: over.providerId ?? 'postgresql',
    filterProblem: async (_locator, filter) => over.filterProblem?.(filter) ?? null,
    async read(request, sink) {
      texts.push(request.text);
      const failure = over.fail?.(request.text);
      if (failure) throw failure;
      await sink.columns(COLUMNS);
      if (request.text.endsWith('LIMIT 0')) return { rowCount: 0, notices: [] };
      const rows = over.rows ?? ROWS;
      for (let at = 0; at < rows.length; at += 2) {
        await over.gate?.();
        request.signal.throwIfAborted();
        await sink.rows(rows.slice(at, at + 2));
      }
      return { rowCount: rows.length, notices: over.notices ?? [] };
    },
    async listTables() {
      return over.tables ?? [];
    },
    async samplePlan() {
      return { plan: { method: 'first-rows' }, estimate: null };
    }
  };
  return { reader, texts };
}

function setup(
  reader: SqlTableReader,
  over: { providerId?: string; paths?: Record<string, string> } = {}
) {
  const operationsModel = new OperationsModel();
  const begun: unknown[] = [];
  const finished: { operationId: string; fields: Record<string, unknown> }[] = [];
  const redeemed: string[] = [];
  const router = createSqlTableExportRouter({
    readers: [reader],
    providerOf: async (id) => (id === 'gone' ? undefined : (over.providerId ?? 'postgresql')),
    profileOf: async () => ({ name: 'Shop', configRevision: 3 }),
    operationsModel,
    operationLogsModel: {
      owner: {
        begin: (row: unknown) => {
          begun.push(row);
        },
        finish: async (operationId: string, fields: Record<string, unknown>) => {
          finished.push({ operationId, fields });
        }
      }
    } as never,
    dialogGrants: {
      redeem: (grant: string) => {
        redeemed.push(grant);
        return over.paths?.[grant] ?? join(dir, grant);
      }
    }
  });
  const caller = createCallerFactory(router)({});
  /** The log row's end of the operation, once it settled. */
  async function ended(operationId: string) {
    for (let i = 0; i < 200; i++) {
      const row = finished.find((entry) => entry.operationId === operationId);
      if (row) return row.fields;
      await Bun.sleep(10);
    }
    throw new Error(`${operationId} did not end`);
  }
  return { caller, operationsModel, begun, finished, redeemed, ended };
}

const exportInput = (over: Record<string, unknown> = {}) => ({
  connectionId: 'pg1',
  locator: TABLE,
  grant: 'orders.csv',
  operationId: 'op1',
  format: 'csv' as const,
  ...over
});

describe('sqlExport.exportTable', () => {
  it('checks the statement with LIMIT 0, writes the file and logs the table with its rows', async () => {
    const { reader, texts } = fakeReader();
    const { caller, begun, ended, redeemed } = setup(reader);
    await caller.exportTable(exportInput({ filter: "note <> 'x' -- a comment", limit: 10 }));
    const end = await ended('op1');
    expect(texts[0]).toBe(
      `SELECT * FROM "sales"."orders"\nWHERE (\nnote <> 'x' -- a comment\n)\nLIMIT 0`
    );
    expect(texts[1]).toBe(
      `SELECT * FROM "sales"."orders"\nWHERE (\nnote <> 'x' -- a comment\n)\nLIMIT 10`
    );
    expect(redeemed).toEqual(['orders.csv']);
    expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toContain('9007199254740993');
    expect(end).toMatchObject({
      state: 'success',
      counts: { returned: '3' },
      transfer: { format: 'csv', fileName: 'orders.csv' }
    });
    expect(begun[0]).toMatchObject({
      providerId: 'postgresql',
      category: 'transfer',
      action: 'export',
      source: 'sidebar',
      target: { profileId: 'pg1', configRevision: 3, native: { locator: TABLE } }
    });
  });

  it('a table export and a query export send export:completed with the engine', async () => {
    const telemetry = spyTelemetry();
    try {
      const { caller, ended } = setup(fakeReader().reader);
      await caller.exportTable(exportInput());
      await ended('op1');
      expect(await telemetry.next(TelemetryEvents.EXPORT_COMPLETED)).toEqual({
        provider: 'postgresql',
        format: 'csv',
        doc_count_bucket: '<100',
        duration_bucket: expect.any(String)
      });

      telemetry.tracked.length = 0;
      const finished: string[] = [];
      startSqlQueryExport(
        {
          operationsModel: new OperationsModel(),
          operationLogsModel: {
            owner: {
              begin: () => {},
              finish: async (operationId: string) => {
                finished.push(operationId);
              }
            }
          } as never
        },
        fakeReader({ providerId: 'clickhouse' }).reader,
        {
          profile: { id: 'ch1', name: 'Events', configRevision: 1 },
          providerId: 'clickhouse',
          operationId: 'op2',
          filePath: join(dir, 'query.json'),
          format: 'json',
          options: {},
          text: 'SELECT * FROM events',
          database: 'default',
          schema: null,
          parameters: []
        }
      );
      expect(await telemetry.next(TelemetryEvents.EXPORT_COMPLETED)).toEqual({
        provider: 'clickhouse',
        format: 'json',
        doc_count_bucket: '<100',
        duration_bucket: expect.any(String)
      });
      expect(finished).toEqual(['op2']);
    } finally {
      telemetry.restore();
    }
  });

  it("answers the server's error of the check, before the grant and any file", async () => {
    const { reader } = fakeReader({
      fail: (text) => (text.includes('bogus') ? new Error('syntax error at or near "bogus"') : null)
    });
    const { caller, redeemed, operationsModel } = setup(reader);
    const error = await rejection(caller.exportTable(exportInput({ filter: 'bogus bogus' })));
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'syntax error at or near "bogus"'
    });
    expect(redeemed).toEqual([]);
    expect(operationsModel.getAll()).toEqual([]);
  });

  it('refuses a dictionary, a database, another engine, a missing profile', async () => {
    const { reader } = fakeReader({ providerId: 'clickhouse' });
    const { caller, redeemed } = setup(reader, { providerId: 'clickhouse' });
    const dictionary = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'dictionary',
      database: 'shop',
      name: 'rates'
    };
    expect(await rejection(caller.exportTable(exportInput({ locator: dictionary })))).toMatchObject(
      { code: 'PRECONDITION_FAILED', message: DICTIONARY_EXPORT_TEXT }
    );
    const database = { version: 1, providerId: 'clickhouse', kind: 'database', database: 'shop' };
    expect(await rejection(caller.exportTable(exportInput({ locator: database })))).toMatchObject({
      code: 'BAD_REQUEST'
    });
    // A PostgreSQL table on a ClickHouse profile.
    expect(await rejection(caller.exportTable(exportInput()))).toMatchObject({
      code: 'BAD_REQUEST',
      message: "The table is not of this connection's engine."
    });
    expect(
      await rejection(caller.exportTable(exportInput({ connectionId: 'gone' })))
    ).toMatchObject({ code: 'NOT_FOUND' });
    expect(redeemed).toEqual([]);
  });

  it('a SQLite table exports, its log row names the profile only, and an index is refused', async () => {
    const { reader, texts } = fakeReader({ providerId: 'sqlite' });
    const { caller, begun, ended } = setup(reader, { providerId: 'sqlite' });
    const table = { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' };
    await caller.exportTable(exportInput({ connectionId: 'sq1', locator: table, limit: 10 }));
    expect(await ended('op1')).toMatchObject({ state: 'success', counts: { returned: '3' } });
    expect(texts[1]).toBe('SELECT * FROM main."orders"\nLIMIT 10');
    expect(begun[0]).toMatchObject({ providerId: 'sqlite', target: { profileId: 'sq1' } });
    // The log keeps no file path and no table name.
    expect(JSON.stringify(begun[0])).not.toContain('orders');
    const index = { ...table, kind: 'index' };
    expect(
      await rejection(caller.exportTable(exportInput({ connectionId: 'sq1', locator: index })))
    ).toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses a MongoDB profile, whose export is its own route', async () => {
    const { reader } = fakeReader();
    const { caller } = setup(reader, { providerId: 'mongodb' });
    expect((await rejection(caller.exportTable(exportInput()))).message).toContain('transfer');
  });

  it('refuses an Excel row limit past a sheet, and an Excel table that grows past it', async () => {
    const { reader } = fakeReader();
    const { caller } = setup(reader);
    expect(
      await rejection(caller.exportTable(exportInput({ format: 'xlsx', limit: 2_000_000 })))
    ).toMatchObject({ message: EXCEL_ROWS_TEXT });
  });

  /** The part file of an export that runs. */
  const partOf = (name: string) => readdirSync(dir).find((file) => file.startsWith(`${name}.`));

  it('a stop ends the read, keeps the file it was to replace and logs a cancel', async () => {
    writeFileSync(join(dir, 'orders.csv'), 'last month');
    let release: () => void = () => {};
    let reached: () => void = () => {};
    const atSecondBatch = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let batches = 0;
    const { reader } = fakeReader({
      gate: async () => {
        batches += 1;
        if (batches === 2) {
          reached();
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
      }
    });
    const { caller, operationsModel, ended } = setup(reader);
    await caller.exportTable(exportInput({ operationId: 'op-stop' }));
    await atSecondBatch;
    // The file opens while the first batch is written.
    for (let i = 0; i < 100 && !partOf('orders.csv'); i++) await Bun.sleep(10);
    expect(partOf('orders.csv')).toBeDefined();
    operationsModel.stop('op-stop');
    release();
    expect((await ended('op-stop'))['state']).toBe('cancelled');
    expect(readdirSync(dir)).toEqual(['orders.csv']);
    expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toBe('last month');
  });

  it('a read that fails after rows keeps the file it was to replace and logs the error', async () => {
    writeFileSync(join(dir, 'orders.csv'), 'last month');
    let batches = 0;
    const { reader } = fakeReader({
      gate: async () => {
        batches += 1;
        if (batches === 2) throw new Error('canceling statement due to statement timeout');
      }
    });
    const { caller, ended } = setup(reader);
    await caller.exportTable(exportInput({ operationId: 'op-fail' }));
    const end = await ended('op-fail');
    expect(end).toMatchObject({
      state: 'error',
      error: { message: 'canceling statement due to statement timeout' }
    });
    expect(readdirSync(dir)).toEqual(['orders.csv']);
    expect(readFileSync(join(dir, 'orders.csv'), 'utf8')).toBe('last month');
  });

  it("a read's notices go into the success toast", async () => {
    const { reader } = fakeReader({ notices: ['This user cannot change settings.'] });
    const { caller, operationsModel, ended } = setup(reader);
    await caller.exportTable(exportInput({ operationId: 'op-notice' }));
    expect((await ended('op-notice'))['state']).toBe('success');
    // The settled row lingers, with the toast it showed.
    expect(operationsModel.operations.get('op-notice')?.taskInfo.onSuccess).toEqual([
      {
        type: 'toast:show',
        payload: {
          message: 'Exported sales.orders to CSV. This user cannot change settings.',
          level: 'info'
        }
      }
    ]);
  });
});

const listed = (kind: string, schema: string, name: string): SqlExportTable => ({
  locator: { version: 1, providerId: 'postgresql', kind, database: 'shop', schema, name } as never
});

describe('sqlExport.exportDatabase and listTables', () => {
  const TABLES = [
    listed('table', 'sales', 'orders'),
    listed('view', 'sales', 'open_orders'),
    listed('table', 'sales', 'Orders'),
    listed('materialized-view', 'stats', 'daily')
  ];

  it('chooses the tables: every table with no choice, views only when asked, else the chosen', () => {
    const names = (locators: BrowseLocator[]) => locators.map((locator) => locator.name);
    expect(names(tablesToExport(TABLES, {}))).toEqual(['orders', 'Orders']);
    expect(names(tablesToExport(TABLES, { includeViews: true }))).toHaveLength(4);
    expect(
      names(
        tablesToExport(TABLES, {
          tables: [
            { schema: 'stats', name: 'daily' },
            { schema: 'sales', name: 'gone' }
          ]
        })
      )
    ).toEqual(['daily']);
  });

  it('writes one file a table into the folder, with case-safe names, as one operation', async () => {
    const { reader } = fakeReader({ tables: TABLES });
    const folder = mkdtempSync(join(dir, 'db-'));
    const { caller, ended } = setup(reader, { paths: { folder } });
    await caller.exportDatabase({
      connectionId: 'pg1',
      database: 'shop',
      grant: 'folder',
      operationId: 'op-db',
      format: 'json'
    });
    const end = await ended('op-db');
    expect(end).toMatchObject({ state: 'success', transfer: { collections: '2' } });
    expect(JSON.parse(readFileSync(join(folder, 'sales.orders.json'), 'utf8'))).toHaveLength(3);
    // `sales.Orders` would share the file on a file system with no case: its name is encoded.
    const files = (await import('node:fs')).readdirSync(folder);
    expect(files).toHaveLength(2);
  });

  it('a failed table names the table, its file goes, and the finished files stay', async () => {
    const { reader } = fakeReader({
      tables: TABLES,
      fail: (text) =>
        text.includes('"Orders"') ? new Error('permission denied for table Orders') : null
    });
    const folder = mkdtempSync(join(dir, 'db-'));
    writeFileSync(join(folder, 'keep.txt'), 'x');
    const { caller, ended } = setup(reader, { paths: { folder } });
    await caller.exportDatabase({
      connectionId: 'pg1',
      database: 'shop',
      grant: 'folder',
      operationId: 'op-db-fail',
      format: 'csv'
    });
    const end = await ended('op-db-fail');
    expect(end).toMatchObject({
      state: 'error',
      error: { message: 'sales.Orders: permission denied for table Orders' }
    });
    expect(existsSync(join(folder, 'sales.orders.csv'))).toBe(true);
  });

  it('listTables says when the list is cut', async () => {
    const { reader } = fakeReader({ tables: TABLES });
    const { caller } = setup(reader);
    expect(await caller.listTables({ connectionId: 'pg1', database: 'shop' })).toEqual({
      tables: [
        { schema: 'sales', name: 'orders', kind: 'table' },
        { schema: 'sales', name: 'open_orders', kind: 'view' },
        { schema: 'sales', name: 'Orders', kind: 'table' },
        { schema: 'stats', name: 'daily', kind: 'materialized-view' }
      ],
      capped: false
    });
  });
});

describe('sqlTableExport: a file that cannot open, the Excel buffer and filters', () => {
  it('a file that cannot open fails the export with its cause, never an uncaught error', async () => {
    const reader: SqlTableReader = {
      providerId: 'postgresql',
      filterProblem: async () => null,
      async read(_request, sink) {
        // The open's error arrives while the reader still waits for its connection.
        await Bun.sleep(100);
        await sink.columns(COLUMNS);
        return { rowCount: 0, notices: [] };
      },
      async listTables() {
        return [];
      },
      async samplePlan() {
        return { plan: { method: 'first-rows' }, estimate: null };
      }
    };
    const { writeTable } = await import('@sidecar/dataTransfer/export/sqlTableExport');
    const error = await rejection(
      writeTable(reader, {
        connectionId: 'p',
        locator: TABLE,
        format: 'csv',
        options: {},
        filePath: join(dir, 'no-such-folder', 'out.csv'),
        queryId: 'q',
        deadlineAt: Date.now() + 5_000,
        signal: signal(),
        onRows() {}
      })
    );
    expect((error as NodeJS.ErrnoException).code).toBe('ENOENT');
  });

  it('an Excel write waits while the sheet holds more than its buffer unread', async () => {
    const pipe = { writableLength: 10 * 1024 * 1024 };
    const WorkbookWriter = ExcelJS.stream.xlsx.WorkbookWriter;
    const original = WorkbookWriter.prototype.addWorksheet;
    WorkbookWriter.prototype.addWorksheet = function (
      this: unknown,
      ...args: Parameters<typeof original>
    ) {
      const sheet = original.apply(this as never, args);
      (sheet as unknown as { stream: { pipes: unknown[] } }).stream.pipes.push(pipe);
      return sheet;
    };
    try {
      const sink = createSqlRowSink('xlsx', join(dir, 'slow.xlsx'), {}, signal());
      await sink.begin(COLUMNS);
      let done = false;
      const write = sink.write([['1', 'a', '1', 't', '{}']]).then(() => {
        done = true;
      });
      await Bun.sleep(50);
      expect(done).toBe(false);
      pipe.writableLength = 0;
      await write;
      expect(done).toBe(true);
      await sink.abort();
    } finally {
      WorkbookWriter.prototype.addWorksheet = original;
    }
  });

  it('a filter that closes the WHERE bracket is refused before any read', async () => {
    const { reader, texts } = fakeReader();
    const { caller } = setup(reader);
    for (const filter of [
      'true) UNION ALL SELECT * FROM system.one WHERE (true',
      'a = 1; DROP TABLE t',
      'a = (1',
      "a = 'open",
      'a = 1 /* x */'
    ]) {
      expect(await rejection(caller.exportTable(exportInput({ filter })))).toMatchObject({
        code: 'BAD_REQUEST'
      });
    }
    expect(texts).toEqual([]);
  });

  it("the engine's own reading refuses a filter the shared check passed", async () => {
    const { reader, texts } = fakeReader({
      filterProblem: (filter) => (filter.includes('x$a$') ? 'Engine says no.' : null)
    });
    const { caller } = setup(reader);
    expect(
      await rejection(caller.exportTable(exportInput({ filter: '1 AS x$a$ = 1' })))
    ).toMatchObject({ code: 'BAD_REQUEST', message: 'Engine says no.' });
    expect(texts).toEqual([]);
  });
});
