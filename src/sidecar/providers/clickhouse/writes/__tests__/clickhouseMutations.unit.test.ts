import { describe, expect, it } from 'bun:test';
import { PG_PREVIEW_TTL_MS } from '@shared/providers/postgresql/postgresqlEdit';
import { buildClickhouseEditBatch } from '@sidecar/providers/clickhouse/writes/clickhouseEditStatements';
import { placeholderSql } from '@sidecar/providers/clickhouse/writes/clickhouseMutationExecutor';
import {
  changeStatuses,
  holdsValue,
  insertBaselines,
  NOT_SEEN_DETAIL,
  OLDER_ROW_DETAIL,
  type StageState
} from '@sidecar/providers/clickhouse/writes/clickhouseMutationStatus';
import {
  ClickhouseMutations,
  LARGE_TABLE_BYTES,
  readTableFacts
} from '@sidecar/providers/clickhouse/writes/clickhouseMutations';
import { MutationError } from '@sidecar/providers/providerUnavailable';
import {
  CAPTURE,
  del,
  FINGERPRINT,
  factsAnswer,
  insert,
  SNAPSHOT,
  update,
  v
} from '@tests/helpers/app/clickhouseGridBatch';

/**
 * ClickHouse's grid mutations: prepare on the shared claim store, the fingerprint it reads again,
 * the size note, and the claim rules a preview follows: expiry, `MUTATION_CONSUMED`, the digest and
 * the snapshot.
 */

function setup(
  facts: {
    fingerprint?: string;
    bytes?: number | null;
    rowPolicy?: 'none' | 'some' | 'unread';
  } | null = {},
  capturePolicy?: 'unread'
) {
  let now = 1000;
  let live = true;
  const reads: string[] = [];
  const mutations = new ClickhouseMutations({
    snapshots: {
      snapshot: (id) =>
        live && id === 'read1'
          ? capturePolicy
            ? { ...SNAPSHOT, capture: { ...SNAPSHOT.capture, rowPolicy: capturePolicy } }
            : SNAPSHOT
          : undefined
    },
    tableFacts: async (_connection, database, table) => {
      reads.push(`${database}.${table}`);
      return facts === null
        ? null
        : {
            fingerprint: facts.fingerprint ?? FINGERPRINT,
            bytes: facts.bytes ?? 1024,
            ...(facts.rowPolicy ? { rowPolicy: facts.rowPolicy } : {})
          };
    },
    now: () => now
  });
  const request = (changes = [update('t0', { note: v('x') })]) => ({
    tabId: 'tab1',
    operationId: 'read1',
    connectionId: 'ch1',
    revision: 3,
    input: { snapshotId: 'snap', changes }
  });
  return {
    mutations,
    request,
    reads,
    tick: (ms: number) => {
      now += ms;
    },
    end: () => {
      live = false;
    }
  };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    throw error;
  }
  throw new Error('no refusal');
}

const codeNow = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    throw error;
  }
  throw new Error('no refusal');
};

const MIXED = () => [
  del('t1'),
  update('t0', { note: v('secret') }),
  insert('d1', { id: v('9'), qty: v('1'), price: v('1') })
];

describe('prepare', () => {
  it('answers the write stages, the counts and no size note for a small table', async () => {
    const t = setup();
    const answer = await t.mutations.prepare(t.request(MIXED()));
    expect(t.reads).toEqual(['shop.items']);
    expect(answer.relation).toEqual({ schema: 'shop', name: 'items' });
    expect(answer.statements.map((s) => s.kind)).toEqual(['delete', 'update', 'insert']);
    expect(answer.statements.every((s) => s.parameters.length === 0)).toBe(true);
    expect(answer.counts).toEqual({ updates: 1, deletes: 1, inserts: 1 });
    expect(answer.expiresAt).toBe(1000 + PG_PREVIEW_TTL_MS);
    expect(answer.largeTable).toBeUndefined();
    // Each change for the review, in the server's order, with its target and cells.
    expect(answer.changes).toEqual([
      { changeIndex: 0, kind: 'delete', target: { rowToken: 't1' }, cells: [] },
      {
        changeIndex: 1,
        kind: 'update',
        target: { rowToken: 't0' },
        cells: [{ column: 'note', value: v('secret') }]
      },
      {
        changeIndex: 2,
        kind: 'insert',
        target: { draftId: 'd1' },
        cells: expect.arrayContaining([{ column: 'id', value: v('9') }])
      }
    ]);
  });

  it('notes a table over 10 GiB', async () => {
    const t = setup({ bytes: LARGE_TABLE_BYTES + 1 });
    expect((await t.mutations.prepare(t.request())).largeTable).toBe(true);
  });

  it('a row policy made since the read refuses; one that cannot be read adds the note', async () => {
    const made = setup({ rowPolicy: 'some' });
    expect(await codeOf(made.mutations.prepare(made.request()))).toBe('SCHEMA_CHANGED');
    const none = setup({ rowPolicy: 'none' });
    expect((await none.mutations.prepare(none.request())).rowPolicyUnread).toBeUndefined();
    const unread = setup({ rowPolicy: 'unread' });
    expect((await unread.mutations.prepare(unread.request())).rowPolicyUnread).toBe(true);
    // The read could not read them either: the note stays.
    const atRead = setup({ rowPolicy: 'none' }, 'unread');
    expect((await atRead.mutations.prepare(atRead.request())).rowPolicyUnread).toBe(true);
  });

  it('refuses a changed table, a gone table, an ended snapshot and a bad value', async () => {
    expect(await codeOf(setup({ fingerprint: 'other' }).mutations.prepare(setup().request()))).toBe(
      'SCHEMA_CHANGED'
    );
    const gone = setup(null);
    expect(await codeOf(gone.mutations.prepare(gone.request()))).toBe('SCHEMA_CHANGED');
    const ended = setup();
    ended.end();
    expect(await codeOf(ended.mutations.prepare(ended.request()))).toBe('EDIT_SNAPSHOT_EXPIRED');
    const bad = setup();
    expect(await codeOf(bad.mutations.prepare(bad.request([update('t0', { qty: v('x') })])))).toBe(
      'EDIT_INPUT_INVALID'
    );
    // Another revision of the profile: the snapshot is not the read's any more.
    const revised = setup();
    expect(await codeOf(revised.mutations.prepare({ ...revised.request(), revision: 4 }))).toBe(
      'EDIT_SNAPSHOT_EXPIRED'
    );
  });
});

describe('the claim (the shared store)', () => {
  it('claims once, answers a retry, and refuses another operation', async () => {
    const t = setup();
    const { previewId, digest } = await t.mutations.prepare(t.request());
    const taken = t.mutations.claim('tab1', previewId, 'op1', digest);
    expect(taken.kind).toBe('claimed');
    expect(t.mutations.claimed(previewId)?.table).toBe('items');
    expect(t.mutations.claim('tab1', previewId, 'op1', digest).kind).toBe('retry');
    expect(codeNow(() => t.mutations.claim('tab1', previewId, 'op2', digest))).toBe(
      'MUTATION_CONSUMED'
    );
    // While the apply runs, no prepare of the snapshot is taken.
    expect(await codeOf(t.mutations.prepare(t.request()))).toBe('MUTATION_CONSUMED');
    t.mutations.release(previewId);
    expect(t.mutations.claimed(previewId)).toBeUndefined();
  });

  it('refuses another digest, an expired preview and an ended snapshot', async () => {
    const t = setup();
    const { previewId, digest } = await t.mutations.prepare(t.request());
    expect(codeNow(() => t.mutations.claim('tab1', previewId, 'op1', 'f'.repeat(64)))).toBe(
      'EDIT_INPUT_INVALID'
    );
    t.tick(PG_PREVIEW_TTL_MS + 1);
    expect(codeNow(() => t.mutations.claim('tab1', previewId, 'op1', digest))).toBe(
      'PREVIEW_EXPIRED'
    );
    const u = setup();
    const second = await u.mutations.prepare(u.request());
    u.end();
    expect(codeNow(() => u.mutations.claim('tab1', second.previewId, 'op1', second.digest))).toBe(
      'EDIT_SNAPSHOT_EXPIRED'
    );
  });

  it('gives a preview back when its run never started', async () => {
    const t = setup();
    const { previewId, digest } = await t.mutations.prepare(t.request());
    t.mutations.claim('tab1', previewId, 'op1', digest);
    t.mutations.release(previewId, false);
    // The claim is forgotten, so the same ID claims nothing: the preview left the tab.
    expect(codeNow(() => t.mutations.claim('tab1', previewId, 'op1', digest))).toBe(
      'PREVIEW_EXPIRED'
    );
    expect((await t.mutations.prepare(t.request())).previewId).not.toBe(previewId);
  });

  it('keeps the pending count of a tab', () => {
    const t = setup();
    t.mutations.setPending('tab1', 3);
    expect(t.mutations.pendingCount('tab1')).toBe(3);
    t.mutations.setPending('tab1', 0);
    expect(t.mutations.pendingCount('tab1')).toBe(0);
  });
});

describe('the facts read', () => {
  it('reads the fingerprint and the size, and leaves the size out when its read fails', async () => {
    const texts = async (sql: string, failParts: boolean) => {
      if (sql.includes('system.parts')) {
        if (failParts) throw new Error('no grant');
        return [['2048']];
      }
      // A user with no grant on the policies reads them as unread.
      if (sql.includes('system.row_policies')) {
        if (failParts) throw new Error('no grant');
        return [['0']];
      }
      const answer = factsAnswer(sql);
      if (!answer) throw new Error(`unexpected ${sql}`);
      const lines = (await new Response(answer.body).text()).trim().split('\n').slice(2);
      return lines.map((line) =>
        (JSON.parse(line) as unknown[]).map((cell) => (cell === null ? null : String(cell)))
      );
    };
    expect(
      await readTableFacts((sql) => texts(sql, false), 'shop', 'items', Date.now() + 1000)
    ).toEqual({ fingerprint: FINGERPRINT, bytes: 2048, rowPolicy: 'none' });
    expect(
      await readTableFacts((sql) => texts(sql, true), 'shop', 'items', Date.now() + 1000)
    ).toEqual({ fingerprint: FINGERPRINT, bytes: null, rowPolicy: 'unread' });
  });
});

describe('the value checks of the read after the write', () => {
  it('compares a value in the server form of its type', () => {
    expect(holdsValue('Decimal(9, 2)', '9.90', v('9.9'))).toBe(true);
    expect(holdsValue('Decimal(9, 2)', '9.90', v('9.91'))).toBe(false);
    expect(holdsValue('UInt32', '7', v('007'))).toBe(true);
    expect(holdsValue('Float64', '0.5', v('.5'))).toBe(true);
    expect(holdsValue('Bool', 'true', v('1'))).toBe(true);
    expect(holdsValue('String', 'a ', v('a'))).toBe(false);
    expect(holdsValue('Nullable(String)', null, { kind: 'null' })).toBe(true);
    expect(holdsValue('Nullable(String)', 'NULL', { kind: 'null' })).toBe(false);
    expect(holdsValue('Int64', '5', { kind: 'default' })).toBe(true);
  });

  const batchOf = (changes: Parameters<typeof buildClickhouseEditBatch>[1]['changes']) =>
    buildClickhouseEditBatch(
      { snapshotId: 'snap', capture: CAPTURE, rowOf: SNAPSHOT.rowOf },
      { snapshotId: 'snap', changes }
    );
  const states = (kind: 'update' | 'insert', state: StageState) => ({
    delete: 'not-sent' as const,
    update: 'not-sent' as const,
    insert: 'not-sent' as const,
    [kind]: state
  });

  it('an unknown INSERT is not applied from a row that was there before', () => {
    // The user copies row 1 as a new row: same key, same values (a MergeTree takes a doubled key).
    const batch = batchOf([
      insert('d1', { id: v('1'), qty: v('5'), note: v('a'), price: v('1.50') })
    ]);
    const old = ['1', '5', 'a', '1.50'];
    const unknown = states('insert', 'unknown');
    expect(changeStatuses(batch, CAPTURE, unknown, [old])[0]).toMatchObject({
      status: 'unknown',
      detail: OLDER_ROW_DETAIL
    });
    const baselines = insertBaselines(batch, CAPTURE, [old]);
    expect(baselines.get(0)).toBe(1);
    expect(changeStatuses(batch, CAPTURE, unknown, [old], { baselines })[0]?.status).toBe(
      'unknown'
    );
    expect(changeStatuses(batch, CAPTURE, unknown, [old, old], { baselines })[0]?.status).toBe(
      'applied'
    );
    // A done INSERT put its row in: no baseline is needed.
    expect(changeStatuses(batch, CAPTURE, states('insert', 'done'), [old])[0]?.status).toBe(
      'applied'
    );
  });

  it('an UPDATE whose stage is unknown is not seen yet, not "not applied"', () => {
    const batch = batchOf([update('t1', { qty: v('60') })]);
    const old = [['2', '6', null, '2.00']];
    expect(changeStatuses(batch, CAPTURE, states('update', 'unknown'), old)[0]).toMatchObject({
      status: 'unknown',
      detail: NOT_SEEN_DETAIL
    });
    expect(changeStatuses(batch, CAPTURE, states('update', 'done'), old)[0]?.status).toBe(
      'not-applied'
    );
  });

  it("a cell compares with the server's text of the new value", () => {
    const batch = batchOf([update('t1', { note: v('ab') })]);
    const done = states('update', 'done');
    const read = [['2', '6', 'ab\0\0', '2.00']];
    expect(changeStatuses(batch, CAPTURE, done, read)[0]?.status).toBe('unknown');
    expect(changeStatuses(batch, CAPTURE, done, read, { values: ['ab\0\0'] })[0]?.status).toBe(
      'applied'
    );
  });
});

describe('placeholderSql', () => {
  it('names each write stage by its head, with no literal', async () => {
    const t = setup();
    const answer = await t.mutations.prepare(t.request(MIXED()));
    const batch = t.mutations.prepared('tab1', answer.previewId);
    if (!batch) throw new Error('no batch');
    const text = placeholderSql(batch);
    expect(text).toBe(
      'DELETE FROM `shop`.`items` WHERE ...;\nALTER TABLE `shop`.`items` UPDATE ...;\nINSERT INTO `shop`.`items` VALUES ...;'
    );
    expect(text).not.toContain('secret');
  });
});
