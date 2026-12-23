import { describe, expect, it } from 'bun:test';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import type { SamplePlan } from '@shared/providers/sql/sqlTableStatements';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { SqlTableReader } from '@sidecar/providers/sql/transfer/sqlTableReader';
import { UnboundedSampleError } from '@sidecar/providers/sql/transfer/sqlTableReader';
import {
  createSqlSchemaRouter,
  DICTIONARY_SCHEMA_TEXT,
  SCHEMA_CANCELLED_TEXT
} from '@sidecar/schema/sqlSchemaRouter';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * Schema Analysis of a SQL table with a fake reader: the sample ceiling, the plan's statement, the
 * byte bound, a stop, and the refusals before any read. The live samples are in
 * `tests/integration/providers/*SchemaSample.test.ts`.
 */

const COLUMNS: SqlColumn[] = [
  {
    id: 'c0',
    ordinal: 0,
    name: 'id',
    typeName: 'int8',
    format: 'postgres-text',
    category: 'integer'
  },
  {
    id: 'c1',
    ordinal: 1,
    name: 'note',
    typeName: 'text',
    format: 'postgres-text',
    category: 'text'
  }
];

const TABLE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
} as const;

function fakeReader(
  over: {
    rows?: (string | null)[][];
    plan?: SamplePlan;
    planError?: Error;
    gate?: (signal: AbortSignal) => Promise<void>;
    columns?: SqlColumn[];
    nullsUnknown?: true;
    notices?: string[];
    /** The first reads that find no row, as a TABLESAMPLE that picked no page. */
    emptyReads?: number;
  } = {}
) {
  const texts: string[] = [];
  const budgets: (number | undefined)[] = [];
  const reader: SqlTableReader = {
    providerId: 'postgresql',
    filterProblem: async () => null,
    async read(request, sink) {
      texts.push(request.text);
      budgets.push(request.maxBytes);
      await sink.columns(over.columns ?? COLUMNS);
      const rows =
        texts.length <= (over.emptyReads ?? 0)
          ? []
          : (over.rows ?? [
              ['1', 'a'],
              ['2', null],
              ['3', 'a']
            ]);
      // As the readers do: stop before the row that passes the byte budget.
      let bytes = 0;
      let kept = rows.length;
      for (const [index, row] of rows.entries()) {
        const size = row.reduce((sum, cell) => sum + (cell?.length ?? 0), 0);
        if (request.maxBytes !== undefined && bytes + size > request.maxBytes) {
          kept = index;
          break;
        }
        bytes += size;
      }
      for (let at = 0; at < kept; at += 2) {
        await over.gate?.(request.signal);
        request.signal.throwIfAborted();
        await sink.rows(rows.slice(at, Math.min(at + 2, kept)));
      }
      return {
        rowCount: kept,
        notices: over.notices ?? [],
        ...(kept < rows.length ? { stoppedAtBytes: true as const } : {}),
        ...(over.nullsUnknown ? { nullsUnknown: true as const } : {})
      };
    },
    async listTables() {
      return [];
    },
    async samplePlan() {
      if (over.planError) throw over.planError;
      return { plan: over.plan ?? { method: 'tablesample', percent: 0.5 }, estimate: 40_000 };
    }
  };
  return { reader, texts, budgets };
}

function setup(reader: SqlTableReader) {
  const operationsModel = new OperationsModel();
  const router = createSqlSchemaRouter({
    readers: [reader],
    providerOf: async (id) => (id === 'mongo' ? 'mongodb' : 'postgresql'),
    profileOf: async () => ({ name: 'Shop', configRevision: 2 }),
    operationsModel
  });
  return { caller: createCallerFactory(router)({}), operationsModel };
}

describe('sqlSchema.analyze', () => {
  it('samples with the plan, describes each column and says how it sampled', async () => {
    const { reader, texts } = fakeReader();
    const { caller } = setup(reader);
    const schema = await caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      sampleSize: 500,
      operationId: 'op1'
    });
    expect(texts).toEqual([
      'SELECT * FROM "sales"."orders" TABLESAMPLE SYSTEM (0.500000) LIMIT 500'
    ]);
    expect(schema).toMatchObject({
      sampleSize: 3,
      version: 2,
      documentCount: 40_000,
      sampling: { method: 'tablesample', percent: 0.5 }
    });
    expect(schema.fields[0]).toMatchObject({ name: 'id', min: '1', max: '3', nulls: 0 });
    expect(schema.fields[1]).toMatchObject({ name: 'note', nulls: 1, distinct: 1 });
  });

  it('an empty TABLESAMPLE reads again with ten times the percent, up to every page', async () => {
    const twice = fakeReader({ emptyReads: 2 });
    const schema = await setup(twice.reader).caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      sampleSize: 500,
      operationId: 'op-empty'
    });
    expect(twice.texts.map((text) => /SYSTEM \(([\d.]+)\)/.exec(text)?.[1])).toEqual([
      '0.500000',
      '5.000000',
      '50.000000'
    ]);
    expect(schema.sampleSize).toBe(3);
    expect(schema.sampling).toEqual({ method: 'tablesample', percent: 50 });
    // A table with no row: the last read takes every page, and the sample is empty.
    const none = fakeReader({ emptyReads: 99 });
    const empty = await setup(none.reader).caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      sampleSize: 500,
      operationId: 'op-none'
    });
    expect(none.texts).toHaveLength(4);
    expect(none.texts[3]).toContain('TABLESAMPLE SYSTEM (100.000000)');
    expect(empty.sampleSize).toBe(0);
    expect(empty.sampling).toEqual({ method: 'tablesample', percent: 100 });
    // The first rows of an empty table are the whole answer: one read.
    const first = fakeReader({ plan: { method: 'first-rows' }, emptyReads: 99 });
    await setup(first.reader).caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      sampleSize: 500,
      operationId: 'op-first'
    });
    expect(first.texts).toHaveLength(1);
  });

  it('takes a ceiling of 100,000 rows', async () => {
    const big = fakeReader({ plan: { method: 'first-rows' } });
    await setup(big.reader).caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      sampleSize: 10_000_000,
      operationId: 'op-big'
    });
    expect(big.texts[0]).toEndWith('LIMIT 100000');
  });

  it('stops at the byte bound and says so', async () => {
    const big = 'x'.repeat(9 * 1024 * 1024);
    const { reader, budgets } = fakeReader({
      plan: { method: 'first-rows' },
      rows: [
        ['1', big],
        ['2', big],
        ['3', big]
      ]
    });
    const schema = await setup(reader).caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      sampleSize: 100,
      operationId: 'op-bytes'
    });
    // The reader gets the 16 MiB budget and keeps no row past it.
    expect(budgets).toEqual([16 * 1024 * 1024]);
    expect(schema.sampleSize).toBe(1);
    expect(schema.sampling).toEqual({ method: 'first-rows', stoppedAtBytes: true });
  });

  it('a read whose NaN came as NULL shows no NULL count for a float, and says why', async () => {
    const { reader } = fakeReader({
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'f',
          typeName: 'Float64',
          format: 'clickhouse-json',
          category: 'float'
        },
        {
          id: 'c1',
          ordinal: 1,
          name: 'n',
          typeName: 'UInt8',
          format: 'clickhouse-json',
          category: 'integer'
        }
      ],
      rows: [
        [null, '1'],
        ['1.5', null]
      ],
      nullsUnknown: true,
      notices: ['NaN and infinity came as NULL.']
    });
    const schema = await setup(reader).caller.analyze({
      connectionId: 'pg1',
      locator: TABLE,
      operationId: 'op-nan'
    });
    expect(schema.fields[0]).toMatchObject({ name: 'f', statsUnknown: true });
    for (const key of ['nulls', 'distinct', 'min', 'max', 'values']) {
      expect(schema.fields[0]).not.toHaveProperty(key);
    }
    expect(schema.fields[0]).not.toHaveProperty('nulls');
    expect(schema.fields[1]).toMatchObject({ name: 'n', nulls: 1 });
    expect(schema.notices).toEqual(['NaN and infinity came as NULL.']);
  });

  it('a stop answers that the analysis was cancelled', async () => {
    let reached: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const { reader } = fakeReader({
      gate: (signal) =>
        new Promise<void>((resolve) => {
          reached();
          signal.addEventListener('abort', () => resolve(), { once: true });
        })
    });
    const { caller, operationsModel } = setup(reader);
    const answer = rejection(
      caller.analyze({
        connectionId: 'pg1',
        locator: TABLE,
        sampleSize: 100,
        operationId: 'op-stop'
      })
    );
    await started;
    operationsModel.stop('op-stop');
    expect(await answer).toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: SCHEMA_CANCELLED_TEXT
    });
  });

  it('refuses a dictionary, a sequence, a MongoDB profile and an unbounded sample', async () => {
    const { reader, texts } = fakeReader({ planError: new UnboundedSampleError('View') });
    const { caller } = setup(reader);
    const dictionary = {
      version: 1,
      providerId: 'clickhouse',
      kind: 'dictionary',
      database: 'd',
      name: 'x'
    };
    expect(
      await rejection(
        caller.analyze({ connectionId: 'pg1', locator: dictionary, operationId: 'a' })
      )
    ).toMatchObject({ code: 'PRECONDITION_FAILED', message: DICTIONARY_SCHEMA_TEXT });
    expect(
      await rejection(
        caller.analyze({
          connectionId: 'pg1',
          locator: { ...TABLE, kind: 'sequence' },
          operationId: 'b'
        })
      )
    ).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Analyze a table, a view or a materialized view.'
    });
    expect(
      (await rejection(caller.analyze({ connectionId: 'mongo', locator: TABLE, operationId: 'c' })))
        .message
    ).toContain('schema');
    const unbounded = await rejection(
      caller.analyze({ connectionId: 'pg1', locator: TABLE, operationId: 'd' })
    );
    expect(unbounded).toMatchObject({ code: 'BAD_REQUEST' });
    expect(unbounded.message).toContain('cannot set a time limit');
    expect(texts).toEqual([]);
  });
});
