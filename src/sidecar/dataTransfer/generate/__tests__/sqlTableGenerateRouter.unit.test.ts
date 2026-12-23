import { describe, expect, it } from 'bun:test';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  GENERATE_READ_ONLY_TEXT,
  GENERATE_TABLE_CHANGED_TEXT,
  generateRequiredText,
  type SqlGenerateField,
  type SqlGenerationFacts
} from '@shared/providers/sql/sqlGenerate';
import { parsePostgresqlType } from '@shared/providers/sql/sqlGenerateTypes';
import type { SqlImportTable } from '@shared/providers/sql/sqlTableImport';
import {
  createSqlTableGenerateRouter,
  GENERATE_TABLE_ONLY_TEXT
} from '@sidecar/dataTransfer/generate/sqlTableGenerateRouter';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import {
  createSqlProviders,
  type SqlProviderAdapter
} from '@sidecar/providers/sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlTableWriter
} from '@sidecar/providers/sql/transfer/sqlTableWriter';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import { ACTION_REVIEW_INVALID_TEXT } from '@sidecar/query/actions/providerActions';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * The routes of Generate Data into a SQL table, in the import router's style, with a fake writer
 * and a fake engine: describe and preview on a read-only profile, each refusal of `start` in order,
 * and the review's token bound to the table and the columns and used once.
 */

const TABLE: BrowseLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'public',
  name: 'orders'
};

const IMPORT_TABLE: SqlImportTable = {
  columns: [
    { name: 'id', type: 'integer', nullable: false, hasDefault: false, inKey: true, refusal: null },
    {
      name: 'note',
      type: 'character varying(20)',
      nullable: true,
      hasDefault: false,
      inKey: false,
      refusal: null
    },
    {
      name: 'made',
      type: 'timestamp with time zone',
      nullable: false,
      hasDefault: true,
      inKey: false,
      refusal: null
    }
  ],
  primaryKey: ['id'],
  fingerprint: 'fp1'
};

const FACTS: SqlGenerationFacts = {
  types: {
    id: parsePostgresqlType('integer'),
    note: parsePostgresqlType('character varying(20)'),
    made: parsePostgresqlType('timestamp with time zone')
  },
  uniqueKeys: [['id']],
  foreignKeys: [],
  checkCount: 1,
  maxima: { id: '41' }
};

function fakeWriter(over: { fingerprint?: string } = {}) {
  const batches: SqlImportBatch[] = [];
  const reads: string[] = [];
  const writer: SqlTableWriter = {
    providerId: 'postgresql',
    describe: async () => {
      reads.push('describe');
      return { table: { ...IMPORT_TABLE, fingerprint: over.fingerprint ?? 'fp1' }, engine: null };
    },
    generationFacts: async (_connectionId, _locator, options) => {
      reads.push(`facts:${options.sampleRows}`);
      return FACTS;
    },
    reviewStatement: (_locator, _described, columns) =>
      `INSERT INTO "public"."orders" (${columns.join(', ')}) VALUES (NULL)`,
    async writeBatch(batch) {
      batches.push(batch);
      return { status: 'committed', rows: batch.rows.length };
    },
    afterImport: () => {}
  };
  return { writer, batches, reads };
}

function setup(writer: SqlTableWriter, over: { accessMode?: 'read-only' | 'read-write' } = {}) {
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
        facts: { statementClass: 'dml', command: 'INSERT', destructive: false }
      }),
      policyOf: () => ({}),
      reasons: () => [],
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
        writeProtection: false
      }),
      run: async () => {
        throw new Error('no run in this test');
      }
    }
  };
  const router = createSqlTableGenerateRouter({
    writers: [writer],
    providerOf: async () => 'postgresql',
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
    } as never
  });
  const caller = createCallerFactory(router)({});
  async function ended(operationId: string) {
    for (let i = 0; i < 500; i++) {
      const row = finished.find((entry) => entry.operationId === operationId);
      if (row) return row.fields;
      await Bun.sleep(10);
    }
    throw new Error(`${operationId} did not end`);
  }
  return { caller, ended, begun };
}

async function fieldsOf(caller: ReturnType<typeof setup>['caller']): Promise<SqlGenerateField[]> {
  return (await caller.describe({ connectionId: 'pg1', locator: TABLE })).fields;
}

describe('sqlGenerate.describe and preview', () => {
  it('answer the table, the default fields and rows on a read-only profile; nothing is written', async () => {
    const { writer, batches, reads } = fakeWriter();
    const { caller } = setup(writer, { accessMode: 'read-only' });
    const description = await caller.describe({ connectionId: 'pg1', locator: TABLE });
    expect(description.table.columns.map((c) => [c.name, c.unique, c.maximum])).toEqual([
      ['id', true, '41'],
      ['note', false, null],
      ['made', false, null]
    ]);
    expect(description.fields.map((f) => [f.column, f.source, f.node.enabled])).toEqual([
      ['id', 'sequence', true],
      ['note', 'value', true],
      ['made', 'value', false]
    ]);
    expect(description.notes).toHaveLength(1);
    expect(description.maxRows).toBe(100_000);
    expect(reads).toEqual(['describe', 'facts:20']);
    const preview = await caller.preview({
      connectionId: 'pg1',
      locator: TABLE,
      fields: description.fields,
      count: 3
    });
    expect(preview.columns).toEqual(['id', 'note']);
    expect(preview.rows.map((row) => row[0])).toEqual(['42', '43', '44']);
    expect(preview.rows.every((row) => (row[1] ?? '').length <= 20)).toBe(true);
    expect(batches).toEqual([]);
  });
});

describe('sqlGenerate.prepare and start', () => {
  const startInput = (fields: SqlGenerateField[], token: string, over = {}) => ({
    connectionId: 'pg1',
    locator: TABLE,
    operationId: 'gen-1',
    fields,
    count: 1203,
    fingerprint: 'fp1',
    writeReviewToken: token,
    ...over
  });

  it('generates with the token of its review, and logs one generate row', async () => {
    const { writer, batches } = fakeWriter();
    const { caller, ended, begun } = setup(writer);
    const fields = await fieldsOf(caller);
    const review = await caller.prepare({
      connectionId: 'pg1',
      locator: TABLE,
      fields,
      count: 1203
    });
    expect(review.text).toBe('INSERT INTO "public"."orders" (id, note) VALUES (NULL)');
    expect(await caller.start(startInput(fields, review.token))).toEqual({ count: 1203 });
    const end = await ended('gen-1');
    expect(end['counts']).toEqual({ affected: '1203' });
    expect(batches.map((b) => b.rows.length)).toEqual([500, 500, 203]);
    expect(begun[0]).toMatchObject({ category: 'transfer', action: 'generate' });
    // The token was used once.
    const again = await rejection(
      caller.start(startInput(fields, review.token, { operationId: 'g2' }))
    );
    expect(again.message).toBe(ACTION_REVIEW_INVALID_TEXT);
  });

  it('refuses in order: a view, a system schema, a build with no write, read-only, a changed table, the fields, the token', async () => {
    const { writer, reads } = fakeWriter();
    const fields = await fieldsOf(setup(writer).caller);
    const base = startInput(fields, crypto.randomUUID());
    const refusal = async (caller: ReturnType<typeof setup>['caller'], input = base) =>
      (await rejection(caller.start(input))).message;
    const { caller } = setup(writer);
    expect(await refusal(caller, { ...base, locator: { ...TABLE, kind: 'view' } })).toBe(
      GENERATE_TABLE_ONLY_TEXT
    );
    expect(await refusal(caller, { ...base, locator: { ...TABLE, schema: 'pg_catalog' } })).toBe(
      'Monghoul does not generate data in a system schema.'
    );
    reads.length = 0;
    expect(await refusal(setup(writer, { accessMode: 'read-only' }).caller)).toBe(
      GENERATE_READ_ONLY_TEXT
    );
    // Read-only is refused before any catalog read for the write.
    expect(reads).toEqual([]);
    expect(await refusal(caller, { ...base, fingerprint: 'old' })).toBe(
      GENERATE_TABLE_CHANGED_TEXT
    );
    const off = fields.map((f) =>
      f.column === 'id' ? { ...f, node: { ...f.node, enabled: false } } : f
    );
    expect(await refusal(caller, { ...base, fields: off })).toBe(generateRequiredText(['id']));
    expect(await refusal(caller)).toBe(ACTION_REVIEW_INVALID_TEXT);
    // prepare refuses read-only the same way.
    const prepared = await rejection(
      setup(writer, { accessMode: 'read-only' }).caller.prepare({
        connectionId: 'pg1',
        locator: TABLE,
        fields,
        count: 10
      })
    );
    expect(prepared.message).toBe(GENERATE_READ_ONLY_TEXT);
  });

  it("refuses a token of other columns, and reads the run's parent sample at start", async () => {
    const { writer, reads } = fakeWriter();
    const { caller } = setup(writer);
    const fields = await fieldsOf(caller);
    const review = await caller.prepare({ connectionId: 'pg1', locator: TABLE, fields, count: 10 });
    const fewer = fields.map((f) =>
      f.column === 'note' ? { ...f, node: { ...f.node, enabled: false } } : f
    );
    const wrong = await rejection(caller.start(startInput(fewer, review.token, { count: 10 })));
    expect(wrong.message).toBe(ACTION_REVIEW_INVALID_TEXT);
    expect(reads.at(-1)).toBe('facts:10000');
  });

  it('prepare refuses a table whose fingerprint changed, before any token', async () => {
    const { writer } = fakeWriter();
    const { caller } = setup(writer);
    const fields = await fieldsOf(caller);
    const input = { connectionId: 'pg1', locator: TABLE, fields, count: 10 };
    const changed = await rejection(caller.prepare({ ...input, fingerprint: 'old' }));
    expect(changed.message).toBe(GENERATE_TABLE_CHANGED_TEXT);
    // The same fingerprint, or none, passes.
    expect((await caller.prepare({ ...input, fingerprint: 'fp1' })).token).toMatch(/-/);
    expect((await caller.prepare(input)).token).toMatch(/-/);
  });

  it('refuses a writer with no generation facts', async () => {
    const { writer } = fakeWriter();
    const { generationFacts: _gone, ...plain } = writer;
    const { caller } = setup(plain as SqlTableWriter);
    expect(
      (await rejection(caller.describe({ connectionId: 'pg1', locator: TABLE }))).message
    ).toBe('Generate Data is not available for this database.');
  });
});
