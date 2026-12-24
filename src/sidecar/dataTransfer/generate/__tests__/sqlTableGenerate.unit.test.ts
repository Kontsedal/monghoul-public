import { describe, expect, it } from 'bun:test';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  defaultFieldsOf,
  type SqlGenerateColumn,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { parsePostgresqlType } from '@shared/providers/sql/sqlGenerateTypes';
import { startTableGenerate } from '@sidecar/dataTransfer/generate/sqlTableGenerate';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { SqlRunProfile } from '@sidecar/providers/sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlImportBatchOutcome,
  SqlTableWriter
} from '@sidecar/providers/sql/transfer/sqlTableWriter';
import { TelemetryEvents } from '@sidecar/telemetry';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';

/**
 * The run of a Generate Data into a SQL table with a fake writer: committed, refused, failed,
 * cancelled and unknown batches, a Stop between batches, 100,000 rows made one batch at a time, and
 * one `transfer` `generate` log row whose texts name no value.
 */

const TABLE: BrowseLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'public',
  name: 'orders'
};

const column = (over: Partial<SqlGenerateColumn> & { name: string }): SqlGenerateColumn => ({
  type: over.type ?? 'text',
  nullable: true,
  hasDefault: false,
  inKey: false,
  refusal: null,
  value: parsePostgresqlType(over.type ?? 'text'),
  unique: false,
  foreignKey: null,
  maximum: null,
  ...over
});

const GENERATE_TABLE: SqlGenerateTable = {
  engine: 'postgresql',
  columns: [
    column({
      name: 'id',
      type: 'integer',
      nullable: false,
      inKey: true,
      unique: true,
      maximum: '9'
    }),
    column({ name: 'note', type: 'character varying(30)' })
  ],
  primaryKey: ['id'],
  foreignKeys: [],
  checkCount: 0,
  fingerprint: 'fp1'
};

type Gate = (n: number) => Promise<void>;

function fakeWriter(
  outcome?: (batch: SqlImportBatch, n: number) => SqlImportBatchOutcome,
  gate?: Gate
) {
  const batches: SqlImportBatch[] = [];
  const after: string[] = [];
  const writer: SqlTableWriter = {
    providerId: 'postgresql',
    describe: async () => {
      throw new Error('not used');
    },
    reviewStatement: () => '',
    async writeBatch(batch) {
      // Keep the batch's shape only: 100,000 rows stay out of the test's memory too.
      batches.push({ ...batch, rows: batch.rows.slice(0, 2) });
      await gate?.(batches.length);
      return outcome?.(batch, batches.length) ?? { status: 'committed', rows: batch.rows.length };
    },
    afterImport: (_profile, _locator, operationId) => {
      after.push(operationId);
    }
  };
  return { writer, batches, after };
}

function run(writer: SqlTableWriter, count: number, operationId = 'gen-1') {
  const operationsModel = new OperationsModel();
  const begun: Record<string, unknown>[] = [];
  const finished: { operationId: string; fields: Record<string, unknown> }[] = [];
  startTableGenerate(
    {
      operationsModel,
      operationLogsModel: {
        owner: {
          begin: (row: Record<string, unknown>) => {
            begun.push(row);
          },
          finish: async (id: string, fields: Record<string, unknown>) => {
            finished.push({ operationId: id, fields });
          }
        }
      } as never
    },
    writer,
    {
      profile: { id: 'pg1' } as SqlRunProfile,
      profileRef: { id: 'pg1', name: 'Shop', configRevision: 3 } as never,
      locator: TABLE,
      described: { table: { columns: [], primaryKey: ['id'], fingerprint: 'fp1' }, engine: null },
      table: GENERATE_TABLE,
      fields: defaultFieldsOf(GENERATE_TABLE),
      count,
      operationId,
      random: () => 0
    }
  );
  async function ended() {
    for (let i = 0; i < 3000; i++) {
      const row = finished.find((entry) => entry.operationId === operationId);
      if (row) return row.fields;
      await Bun.sleep(10);
    }
    throw new Error(`${operationId} did not end`);
  }
  const taskInfo = () =>
    (
      operationsModel as unknown as {
        operations: Map<
          string,
          {
            taskInfo: {
              onError?: { payload: { message: string } }[];
              onSuccess?: { type: string; payload?: { message: string } }[];
            };
          }
        >;
      }
    ).operations.get(operationId)?.taskInfo;
  const info = () => operationsModel.getAll().find((operation) => operation.id === operationId);
  return { operationsModel, begun, ended, taskInfo, info };
}

describe('startTableGenerate', () => {
  it('writes the rows in batches, counts up past the maximum and logs one generate row', async () => {
    const { writer, batches, after } = fakeWriter();
    const { begun, ended, taskInfo, info } = run(writer, 1203);
    const end = await ended();
    expect(end['state']).toBe('success');
    expect(end['counts']).toEqual({ affected: '1203' });
    expect(batches.map((batch) => batch.operationId)).toEqual(['gen-1-b1', 'gen-1-b2', 'gen-1-b3']);
    expect(batches.every((b) => b.strategy === 'insert' && !b.clearFirst)).toBe(true);
    expect(batches[0]?.columns).toEqual(['id', 'note']);
    expect(batches[0]?.rows[0]?.[0]).toBe('10');
    expect(begun[0]).toMatchObject({ category: 'transfer', action: 'generate', source: 'sidebar' });
    expect(info()?.title).toBe('Generate 1,203 rows in public.orders');
    expect(info()?.kind).toBe('generate');
    expect(taskInfo()?.onSuccess?.[0]?.payload?.message).toBe(
      'Generated 1,203 rows in public.orders'
    );
    expect(taskInfo()?.onSuccess?.[1]?.type).toBe('connectionTree:invalidate');
    expect(after).toEqual(['gen-1']);
  });

  it('a finished generation sends data:generated with the engine as `provider`', async () => {
    const telemetry = spyTelemetry();
    try {
      const { writer } = fakeWriter();
      await run(writer, 1203).ended();
      expect(await telemetry.next(TelemetryEvents.DATA_GENERATED)).toEqual({
        provider: 'postgresql',
        doc_count_bucket: '1k-10k'
      });
    } finally {
      telemetry.restore();
    }
  });

  it('stops at a value the writer refuses, with the row of the run', async () => {
    const { writer, after } = fakeWriter((batch, n) =>
      n === 2
        ? { status: 'refused', rowIndex: 4, message: 'note needs a label.' }
        : { status: 'committed', rows: batch.rows.length }
    );
    const { ended, taskInfo } = run(writer, 2000);
    const end = await ended();
    expect(end['state']).toBe('error');
    expect(end['counts']).toEqual({ affected: '500' });
    expect((end['error'] as { code: string }).code).toBe('VALUE_REFUSED');
    expect(taskInfo()?.onError?.[0]?.payload.message).toBe(
      'Generate Data into public.orders failed: Stopped at row 505 of the run: note needs a label. 500 rows were generated before it, in 1 batch. The batch that holds row 505 was not saved. No more rows were generated.'
    );
    expect(after).toEqual(['gen-1']);
  });

  it("stops at a unique value the server refuses; the log keeps the code, the toast the server's text", async () => {
    const { writer } = fakeWriter((batch, n) =>
      n === 1
        ? {
            status: 'failed',
            rowIndex: 0,
            code: '23505',
            message: 'duplicate key value violates unique constraint "orders_pkey"'
          }
        : { status: 'committed', rows: batch.rows.length }
    );
    const { ended, taskInfo, info } = run(writer, 10);
    const end = await ended();
    const stored =
      'Stopped at row 1 of the run: The database refused the row (23505). No row was generated. No more rows were generated.';
    expect(end['error']).toEqual({ code: '23505', message: stored });
    expect(info()?.progressDescription).toContain('(23505)');
    expect(info()?.progressDescription).not.toContain('orders_pkey');
    expect(taskInfo()?.onError?.[0]?.payload.message).toContain('orders_pkey');
  });

  it('ends a batch stopped alone and an unknown batch with their own texts', async () => {
    const cancelled = fakeWriter(() => ({
      status: 'cancelled',
      message: 'Write protection changed.'
    }));
    const one = run(cancelled.writer, 3);
    expect((await one.ended())['state']).toBe('error');
    expect(one.taskInfo()?.onError?.[0]?.payload.message).toBe(
      'Generate Data into public.orders failed: The batch of row 1 to row 3 of the run was stopped before it was sent. Write protection changed. 0 rows were generated before it.'
    );
    expect(cancelled.after).toEqual([]);

    const unknown = fakeWriter(() => ({ status: 'unknown', message: 'The socket closed.' }));
    const two = run(unknown.writer, 3);
    const end = await two.ended();
    expect((end['error'] as { code: string }).code).toBe('WRITE_OUTCOME_UNKNOWN');
    // A batch that may be saved still tells the windows.
    expect(unknown.after).toEqual(['gen-1']);
  });

  it('a Stop takes effect between batches; the batch in flight ends as a whole', async () => {
    let release: () => void = () => {};
    let reached: () => void = () => {};
    const atSecond = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const { writer, batches } = fakeWriter(undefined, async (n) => {
      if (n !== 2) return;
      reached();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const { operationsModel, ended } = run(writer, 5000);
    await atSecond;
    operationsModel.stop('gen-1');
    release();
    const end = await ended();
    expect(end['state']).toBe('cancelled');
    expect(batches).toHaveLength(2);
    expect(end['counts']).toEqual({ affected: '1000' });
  });

  it('makes 100,000 rows one batch at a time', async () => {
    let peak = 0;
    const { writer, batches } = fakeWriter((batch) => {
      peak = Math.max(peak, batch.rows.length);
      return { status: 'committed', rows: batch.rows.length };
    });
    const { ended } = run(writer, 100_000);
    const end = await ended();
    expect(end['counts']).toEqual({ affected: '100000' });
    expect(batches).toHaveLength(200);
    // No batch held more than its 500 rows: the source is read one batch at a time.
    expect(peak).toBe(500);
  }, 60_000);
});
