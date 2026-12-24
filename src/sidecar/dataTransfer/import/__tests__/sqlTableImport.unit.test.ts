import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  IMPORT_READ_ONLY_TEXT,
  IMPORT_TABLE_CHANGED_TEXT,
  IMPORT_TABLE_ONLY_TEXT,
  type SqlImportTable
} from '@shared/providers/sql/sqlTableImport';
import { IMPORT_EMPTY_CLEAR_TEXT } from '@sidecar/dataTransfer/import/sqlTableImport';
import { createSqlTableImportRouter } from '@sidecar/dataTransfer/import/sqlTableImportRouter';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { subscribe } from '@sidecar/platform/eventBus';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import {
  createSqlProviders,
  type SqlProviderAdapter
} from '@sidecar/providers/sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlImportBatchOutcome,
  SqlTableWriter
} from '@sidecar/providers/sql/transfer/sqlTableWriter';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import { ACTION_REVIEW_INVALID_TEXT } from '@sidecar/query/actions/providerActions';
import { TelemetryEvents } from '@sidecar/telemetry';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';

/**
 * Import into Table's routes and run, with a fake writer and a fake engine: the routes refuse
 * before any file, the review's token binds the strategy, the table and the columns, the run cuts
 * the file into batches and stops at the first refused row with its line, a Stop takes effect
 * between batches, and the log row keeps no value of the file. The live writes are in
 * `tests/integration/providers/postgresql/transfer/postgresqlTableImport.integration.test.ts`.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sql-import-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const TABLE: BrowseLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'public',
  name: 'orders'
};

const COLUMNS: SqlImportTable['columns'] = [
  { name: 'id', type: 'int4', nullable: false, hasDefault: false, inKey: true, refusal: null },
  { name: 'note', type: 'text', nullable: true, hasDefault: false, inKey: false, refusal: null },
  {
    name: 'made',
    type: 'timestamptz',
    nullable: false,
    hasDefault: true,
    inKey: false,
    refusal: null
  },
  {
    name: 'total',
    type: 'int4',
    nullable: true,
    hasDefault: false,
    inKey: false,
    refusal: 'total is a generated column.'
  }
];

function fakeWriter(
  over: {
    fingerprint?: string;
    outcome?: (batch: SqlImportBatch, n: number) => SqlImportBatchOutcome;
    gate?: (n: number) => Promise<void>;
  } = {}
) {
  const batches: SqlImportBatch[] = [];
  const after: string[] = [];
  const writer: SqlTableWriter = {
    providerId: 'postgresql',
    describe: async () => ({
      table: { columns: COLUMNS, primaryKey: ['id'], fingerprint: over.fingerprint ?? 'fp1' },
      engine: null
    }),
    reviewStatement: (_locator, _described, columns, strategy) =>
      strategy === 'drop-insert'
        ? 'TRUNCATE TABLE "public"."orders"'
        : `INSERT INTO "public"."orders" (${columns.join(', ')}) VALUES (NULL)`,
    async writeBatch(batch) {
      batches.push(batch);
      await over.gate?.(batches.length);
      return (
        over.outcome?.(batch, batches.length) ?? { status: 'committed', rows: batch.rows.length }
      );
    },
    afterImport: (_profile, _locator, operationId) => {
      after.push(operationId);
    }
  };
  return { writer, batches, after };
}

function setup(
  writer: SqlTableWriter,
  over: {
    accessMode?: 'read-only' | 'read-write';
    writeProtection?: boolean;
  } = {}
) {
  const operationsModel = new OperationsModel();
  const finished: { operationId: string; fields: Record<string, unknown> }[] = [];
  const begun: Record<string, unknown>[] = [];
  const adapter: SqlProviderAdapter = {
    providerId: 'postgresql',
    displayName: 'PostgreSQL',
    requestSchema: postgresqlRequestSchema,
    run: {
      plan: async (source) => ({
        text: source,
        sourceStartUtf16: 0,
        sourceEndUtf16: source.length,
        prefixUtf16: 0,
        facts: {
          statementClass: source.startsWith('TRUNCATE') ? 'ddl' : 'dml',
          command: source.split(' ')[0] ?? '',
          destructive: source.startsWith('TRUNCATE')
        }
      }),
      policyOf: () => ({}),
      reasons: (plan) =>
        plan.facts.destructive ? [{ code: 'truncate', label: 'Clears the table' }] : [],
      profile: async (connectionId) => ({
        id: connectionId,
        providerId: 'postgresql',
        name: 'Shop',
        target: {
          connectionId,
          revision: 3,
          config: {
            resultCap: 1000,
            queryTimeoutMs: 30_000,
            accessMode: over.accessMode ?? 'read-write'
          }
        },
        writeProtection: over.writeProtection ?? false
      }),
      run: async () => {
        throw new Error('no run in this test');
      }
    }
  };
  const router = createSqlTableImportRouter({
    writers: [writer],
    providerOf: async (id) => (id === 'gone' ? undefined : 'postgresql'),
    profileOf: async () => ({ name: 'Shop', configRevision: 3 }),
    sqlProviders: createSqlProviders([adapter]),
    writeReviews: new WriteReviews(),
    operationsModel,
    operationLogsModel: {
      owner: {
        begin: (row: Record<string, unknown>) => {
          begun.push(row);
        },
        finish: async (operationId: string, fields: Record<string, unknown>) => {
          finished.push({ operationId, fields });
        }
      }
    } as never,
    dialogGrants: { redeem: (grant: string) => join(dir, grant) }
  });
  const caller = createCallerFactory(router)({});
  async function ended(operationId: string) {
    for (let i = 0; i < 300; i++) {
      const row = finished.find((entry) => entry.operationId === operationId);
      if (row) return row.fields;
      await Bun.sleep(10);
    }
    throw new Error(`${operationId} did not end`);
  }
  const info = (operationId: string) =>
    operationsModel.getAll().find((operation) => operation.id === operationId);
  return { caller, ended, begun, info, operationsModel };
}

/** A CSV file of `rows` rows `id,note`, the header on line 1. */
function csvFile(name: string, rows: number, row = (i: number) => `${i},note ${i}`) {
  const lines = ['id,note'];
  for (let i = 1; i <= rows; i++) lines.push(row(i));
  writeFileSync(join(dir, name), `${lines.join('\n')}\n`);
}

const MAPPING = [
  { field: 'id', column: 'id' },
  { field: 'note', column: 'note' }
];

const startInput = (token: string, over: Record<string, unknown> = {}) => ({
  connectionId: 'pg1',
  locator: TABLE,
  grant: 'orders.csv',
  operationId: 'op-1',
  format: 'csv' as const,
  strategy: 'insert' as const,
  mapping: MAPPING,
  fingerprint: 'fp1',
  writeReviewToken: token,
  ...over
});

describe('sqlImport.preview', () => {
  it("answers the file's fields and first rows, the table and the default map; read-only may preview", async () => {
    writeFileSync(join(dir, 'orders.csv'), 'ID,Note,extra\n1,a,x\n2,,y\n');
    const { writer } = fakeWriter();
    const { caller } = setup(writer, { accessMode: 'read-only' });
    const preview = await caller.preview({
      connectionId: 'pg1',
      locator: TABLE,
      grant: 'orders.csv',
      format: 'csv'
    });
    expect(preview.fields).toEqual(['ID', 'Note', 'extra']);
    // An empty CSV cell is NULL by default.
    expect(preview.sample).toEqual([
      ['1', 'a', 'x'],
      ['2', null, 'y']
    ]);
    expect(preview.table.primaryKey).toEqual(['id']);
    expect(preview.suggested).toEqual([
      { field: 'ID', column: 'id' },
      { field: 'Note', column: 'note' }
    ]);
  });

  it('refuses a view and a system schema before any file', async () => {
    const { writer } = fakeWriter();
    const { caller } = setup(writer);
    const base = { connectionId: 'pg1', grant: 'none.csv', format: 'csv' as const };
    expect(
      (await rejection(caller.preview({ ...base, locator: { ...TABLE, kind: 'view' } }))).message
    ).toBe(IMPORT_TABLE_ONLY_TEXT);
    expect(
      (await rejection(caller.preview({ ...base, locator: { ...TABLE, schema: 'pg_catalog' } })))
        .message
    ).toContain('system schema');
  });
});

describe('sqlImport.prepare', () => {
  it('answers a review with a token; Clear table, then insert has the truncate reason', async () => {
    const { writer } = fakeWriter();
    const { caller } = setup(writer);
    const insert = await caller.prepare({
      connectionId: 'pg1',
      locator: TABLE,
      strategy: 'insert',
      mapping: MAPPING
    });
    expect(insert.reasons).toEqual([]);
    expect(insert.text).toBe('INSERT INTO "public"."orders" (id, note) VALUES (NULL)');
    const clear = await caller.prepare({
      connectionId: 'pg1',
      locator: TABLE,
      strategy: 'drop-insert',
      mapping: MAPPING
    });
    expect(clear.reasons).toEqual(['truncate']);
    expect(clear.statementClass).toBe('ddl');
  });

  it('refuses a read-only profile, a build with no write and a map with no required column', async () => {
    const { writer } = fakeWriter();
    const input = {
      connectionId: 'pg1',
      locator: TABLE,
      strategy: 'insert' as const,
      mapping: MAPPING
    };
    expect(
      (await rejection(setup(writer, { accessMode: 'read-only' }).caller.prepare(input))).message
    ).toBe(IMPORT_READ_ONLY_TEXT);
    const noKey = await rejection(
      setup(writer).caller.prepare({ ...input, mapping: [{ field: 'note', column: 'note' }] })
    );
    expect(noKey.message).toContain('Map a field to id');
    const generated = await rejection(
      setup(writer).caller.prepare({
        ...input,
        mapping: [...MAPPING, { field: 'x', column: 'total' }]
      })
    );
    expect(generated.message).toBe('total is a generated column.');
  });
});

describe('sqlImport.start', () => {
  async function tokenOf(
    caller: ReturnType<typeof setup>['caller'],
    strategy: 'insert' | 'upsert' | 'drop-insert' = 'insert',
    mapping = MAPPING
  ) {
    return (await caller.prepare({ connectionId: 'pg1', locator: TABLE, strategy, mapping })).token;
  }

  it('imports the file in batches of 500, one receipt each, and logs the count once', async () => {
    csvFile('orders.csv', 1203);
    const { writer, batches, after } = fakeWriter();
    const { caller, ended, begun } = setup(writer);
    await caller.start(startInput(await tokenOf(caller)));
    const end = await ended('op-1');
    expect(end['state']).toBe('success');
    expect(end['counts']).toEqual({ affected: '1203' });
    expect(batches.map((batch) => batch.rows.length)).toEqual([500, 500, 203]);
    expect(batches.map((batch) => batch.operationId)).toEqual(['op-1-b1', 'op-1-b2', 'op-1-b3']);
    expect(batches.every((batch) => batch.importId === 'op-1' && !batch.clearFirst)).toBe(true);
    expect(batches[0]?.columns).toEqual(['id', 'note']);
    expect(batches[0]?.rows[0]).toEqual(['1', 'note 1']);
    expect(after).toEqual(['op-1']);
    expect(begun[0]).toMatchObject({ category: 'transfer', action: 'import', source: 'sidebar' });
  });

  it("takes the writer's own batch size; an unknown batch names the row the server refused", async () => {
    csvFile('orders.csv', 1203);
    const sized = fakeWriter({
      outcome: (batch, n) =>
        n === 3
          ? { status: 'unknown', rowIndex: 1, message: 'Cannot parse (at row 2)' }
          : { status: 'committed', rows: batch.rows.length }
    });
    const writer: SqlTableWriter = { ...sized.writer, batchRows: 600 };
    const { caller, ended, operationsModel } = setup(writer);
    await caller.start(startInput(await tokenOf(caller)));
    const end = await ended('op-1');
    expect(sized.batches.map((batch) => batch.rows.length)).toEqual([600, 600, 3]);
    expect(end['counts']).toEqual({ affected: '1200' });
    // Batch 3 holds lines 1202 to 1204: its second row is line 1203.
    const toast = (
      operationsModel as unknown as {
        operations: Map<string, { taskInfo: { onError?: { payload: { message: string } }[] } }>;
      }
    ).operations.get('op-1')?.taskInfo.onError?.[0]?.payload.message;
    expect(toast).toContain('The server refused the row at line 1203.');
    // A batch that may be saved still tells the windows.
    expect(sized.after).toEqual(['op-1']);
  });

  it('a batch stopped alone ends the import with its own text', async () => {
    csvFile('orders.csv', 3);
    const stopped = fakeWriter({
      outcome: () => ({
        status: 'cancelled',
        message: 'The table was cleared and no row was written.'
      })
    });
    const { caller, ended, operationsModel } = setup(stopped.writer);
    await caller.start(
      startInput(await tokenOf(caller, 'drop-insert'), { strategy: 'drop-insert' })
    );
    const end = await ended('op-1');
    expect(end['state']).toBe('error');
    const toast = (
      operationsModel as unknown as {
        operations: Map<string, { taskInfo: { onError?: { payload: { message: string } }[] } }>;
      }
    ).operations.get('op-1')?.taskInfo.onError?.[0]?.payload.message;
    expect(toast).toBe(
      'Import into public.orders failed: The batch of line 2 to line 4 of orders.csv was stopped before it was sent. The table was cleared and no row was written. 0 rows were imported before it.'
    );
    expect(toast).not.toContain('cannot be read');
  });

  it('Clear table, then insert clears in the first batch only', async () => {
    csvFile('orders.csv', 600);
    const { writer, batches } = fakeWriter();
    const { caller, ended } = setup(writer);
    await caller.start(
      startInput(await tokenOf(caller, 'drop-insert'), { strategy: 'drop-insert' })
    );
    await ended('op-1');
    expect(batches.map((batch) => batch.clearFirst)).toEqual([true, false]);
  });

  it('stops at the refused row with its line; the log row keeps no value; what was saved stays', async () => {
    csvFile('orders.csv', 700);
    const { writer, after } = fakeWriter({
      outcome: (batch, n) =>
        n === 2
          ? {
              status: 'failed',
              rowIndex: 3,
              code: '22P02',
              message: 'invalid input syntax for type integer: "secret"'
            }
          : { status: 'committed', rows: batch.rows.length }
    });
    const { caller, ended, info, operationsModel } = setup(writer);
    await caller.start(startInput(await tokenOf(caller)));
    const end = await ended('op-1');
    expect(end['state']).toBe('error');
    expect(end['counts']).toEqual({ affected: '500' });
    // Batch 2 holds lines 502 to 701: its fourth row is line 505. The stored texts give the code.
    const stored =
      'Stopped at line 505 of orders.csv: The database refused the row (22P02). 500 rows were ' +
      'imported before it, in 1 batch. The batch that holds line 505 was not saved. The rest of ' +
      'the file was not read.';
    expect(end['error']).toEqual({ code: '22P02', message: stored });
    expect(JSON.stringify(end)).not.toContain('secret');
    // The operations list an assistant reads names no value either.
    expect(info('op-1')?.progressDescription).toBe(`Failed: ${stored}`);
    // The server's text goes to the windows only, as a toast.
    const toast = (
      operationsModel as unknown as {
        operations: Map<string, { taskInfo: { onError?: { payload: { message: string } }[] } }>;
      }
    ).operations.get('op-1')?.taskInfo.onError?.[0]?.payload.message;
    expect(toast).toContain('invalid input syntax for type integer: "secret"');
    expect(after).toEqual(['op-1']);
  });

  it("a failed Clear table keeps the server's text in the stored text", async () => {
    csvFile('orders.csv', 3);
    const message = 'The table was not cleared: Not enough privileges. (ACCESS_DENIED)';
    const { writer } = fakeWriter({
      outcome: () => ({ status: 'failed', code: '497', message, namesNoValue: true })
    });
    const { caller, ended } = setup(writer);
    await caller.start(
      startInput(await tokenOf(caller, 'drop-insert'), { strategy: 'drop-insert' })
    );
    const end = await ended('op-1');
    // The text names no value of the file, so the stored text is not "refused the row (497)".
    expect(end['error']).toEqual({
      code: '497',
      message: `Stopped at line 2 to line 4 of orders.csv: ${message} No row was imported. The rest of the file was not read.`
    });
  });

  it('import:completed and import:failed name the engine, the format and buckets only', async () => {
    const telemetry = spyTelemetry();
    try {
      csvFile('orders.csv', 1203);
      const done = setup(fakeWriter().writer);
      await done.caller.start(startInput(await tokenOf(done.caller)));
      await done.ended('op-1');
      expect(await telemetry.next(TelemetryEvents.IMPORT_COMPLETED)).toEqual({
        provider: 'postgresql',
        format: 'csv',
        doc_count_bucket: '1k-10k',
        duration_bucket: expect.any(String)
      });

      const refused = fakeWriter({
        outcome: () => ({ status: 'failed', code: '22P02', message: 'bad value "secret"' })
      });
      const failed = setup(refused.writer);
      await failed.caller.start(startInput(await tokenOf(failed.caller)));
      await failed.ended('op-1');
      const properties = await telemetry.next(TelemetryEvents.IMPORT_FAILED);
      expect(properties).toEqual({
        provider: 'postgresql',
        format: 'csv',
        error_category: 'other'
      });
    } finally {
      telemetry.restore();
    }
  });

  it('a batch the server refuses as a whole names its lines; a refused value names its line', async () => {
    csvFile('orders.csv', 3);
    const whole = fakeWriter({
      outcome: () => ({ status: 'failed', code: '23514', message: 'check failed' })
    });
    const one = setup(whole.writer);
    await one.caller.start(startInput(await tokenOf(one.caller)));
    await one.ended('op-1');
    // A whole batch is not "the row".
    expect(one.info('op-1')?.progressDescription).toContain(
      'Stopped at line 2 to line 4 of orders.csv: The database refused the batch (23514).'
    );
    expect(whole.after).toEqual([]);
    const refused = fakeWriter({
      outcome: () => ({ status: 'refused', rowIndex: 1, message: 'id needs a whole number.' })
    });
    const two = setup(refused.writer);
    await two.caller.start(startInput(await tokenOf(two.caller)));
    // The writer's own text names no value: it is stored as it is.
    expect((await two.ended('op-1'))['error']).toEqual({
      code: 'VALUE_REFUSED',
      message:
        'Stopped at line 3 of orders.csv: id needs a whole number. No row was imported. The rest ' +
        'of the file was not read.'
    });
  });

  it('a batch of one row the server refuses as a whole names its line once', async () => {
    csvFile('orders.csv', 1);
    const whole = fakeWriter({
      outcome: () => ({ status: 'failed', code: 'P0001', message: 'no inserts' })
    });
    const one = setup(whole.writer);
    await one.caller.start(startInput(await tokenOf(one.caller)));
    await one.ended('op-1');
    expect(one.info('op-1')?.progressDescription).toContain(
      'Stopped at line 2 of orders.csv: The database refused the batch (P0001).'
    );
  });

  it('a file the parser cannot read stores its code and line, never the value', async () => {
    writeFileSync(join(dir, 'orders.csv'), 'id,note\n1,a\n2,b "secret" c\n');
    const { writer } = fakeWriter();
    const { caller, ended, info } = setup(writer);
    await caller.start(startInput(await tokenOf(caller)));
    const end = await ended('op-1');
    expect(end['state']).toBe('error');
    expect(JSON.stringify(end)).not.toContain('secret');
    expect(info('op-1')?.progressDescription).not.toContain('secret');
    expect((end['error'] as { code: string }).code).toBe('INVALID_OPENING_QUOTE');
  });

  it('a Stop takes effect between batches; the batch in flight ends as a whole', async () => {
    csvFile('orders.csv', 1500);
    let release: () => void = () => {};
    let reached: () => void = () => {};
    const atSecond = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const { writer, batches } = fakeWriter({
      gate: async (n) => {
        if (n !== 2) return;
        reached();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
    });
    const { caller, ended, operationsModel } = setup(writer);
    await caller.start(startInput(await tokenOf(caller)));
    await atSecond;
    operationsModel.stop('op-1');
    release();
    const end = await ended('op-1');
    expect(end['state']).toBe('cancelled');
    // Batch 2 was in flight: it ended as a whole; batch 3 was never sent.
    expect(batches).toHaveLength(2);
    expect(end['counts']).toEqual({ affected: '1000' });
  });

  it('a Stop that ends the INSERT after Clear table says the table was cleared', async () => {
    csvFile('orders.csv', 3);
    const toasts: string[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'toast:show') toasts.push((event.payload as { message: string }).message);
    });
    let stop: () => void = () => {};
    const { writer } = fakeWriter({
      gate: async () => stop(),
      outcome: () => ({
        status: 'cancelled',
        message: 'The table was cleared and no row was written.'
      })
    });
    const { caller, ended, operationsModel } = setup(writer);
    stop = () => operationsModel.stop('op-1');
    await caller.start(
      startInput(await tokenOf(caller, 'drop-insert'), { strategy: 'drop-insert' })
    );
    const end = await ended('op-1');
    unsubscribe();
    expect(end['state']).toBe('cancelled');
    expect(toasts).toContain(
      'Import into public.orders stopped: The batch of line 2 to line 4 of orders.csv was stopped before it was sent. The table was cleared and no row was written. 0 rows were imported before it.'
    );
  });

  it("the writer's note follows the count in the success toast, once", async () => {
    csvFile('orders.csv', 700);
    const { writer } = fakeWriter({
      outcome: (batch) => ({
        status: 'committed',
        rows: batch.rows.length,
        note: 'The table has a TTL.'
      })
    });
    const { caller, ended, operationsModel } = setup(writer);
    await caller.start(startInput(await tokenOf(caller)));
    expect((await ended('op-1'))['state']).toBe('success');
    const toast = (
      operationsModel as unknown as {
        operations: Map<string, { taskInfo: { onSuccess?: { payload: { message: string } }[] } }>;
      }
    ).operations.get('op-1')?.taskInfo.onSuccess?.[0]?.payload.message;
    expect(toast).toBe('Imported 700 rows into public.orders. The table has a TTL.');
  });

  it('refuses a token of another strategy, a used token and a table that changed', async () => {
    csvFile('orders.csv', 2);
    const { writer } = fakeWriter();
    const { caller, ended } = setup(writer);
    const insert = await tokenOf(caller);
    const wrong = await rejection(caller.start(startInput(insert, { strategy: 'upsert' })));
    expect(wrong.message).toBe(ACTION_REVIEW_INVALID_TEXT);
    const token = await tokenOf(caller);
    await caller.start(startInput(token, { operationId: 'op-2' }));
    expect(
      (await rejection(caller.start(startInput(token, { operationId: 'op-3' })))).message
    ).toBe(ACTION_REVIEW_INVALID_TEXT);
    // The import of op-2 ends before the folder goes.
    await ended('op-2');
    const changed = await rejection(
      caller.start(startInput(await tokenOf(caller), { fingerprint: 'fp0' }))
    );
    expect(changed.message).toBe(IMPORT_TABLE_CHANGED_TEXT);
  });

  it('Clear table, then insert with an empty file clears nothing', async () => {
    csvFile('orders.csv', 0);
    const { writer, batches } = fakeWriter();
    const { caller, ended, info } = setup(writer);
    await caller.start(
      startInput(await tokenOf(caller, 'drop-insert'), { strategy: 'drop-insert' })
    );
    expect((await ended('op-1'))['state']).toBe('error');
    expect(batches).toEqual([]);
    expect(info('op-1')?.progressDescription).toContain(IMPORT_EMPTY_CLEAR_TEXT);
  });
});
