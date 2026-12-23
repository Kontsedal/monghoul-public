import { describe, expect, it } from 'bun:test';
import { PG_PREVIEW_TTL_MS } from '@shared/providers/postgresql/postgresqlEdit';
import type { EditCapture } from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';
import type { EditSnapshot } from '@sidecar/providers/postgresql/writes/postgresqlEditSnapshots';
import { PostgresqlMutations } from '@sidecar/providers/postgresql/writes/postgresqlMutations';
import { MutationError } from '@sidecar/providers/providerUnavailable';

/**
 * Prepare: the snapshot it needs, the fingerprint it reads again, one preview a tab, 60 s, and
 * discard.
 */

const CAPTURE: EditCapture = {
  relation: { oid: '16400', schema: 'sales', name: 'orders' },
  fingerprint: 'f1',
  keyAttnums: [1],
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
  ],
  insert: { fields: [], refusal: 'required-column' },
  canDelete: true,
  rows: [{ key: ['1'], tableoid: '16400', xmin: '700', ctid: '(0,1)' }],
  attributes: [
    {
      attnum: 1,
      name: 'id',
      type: 'integer',
      keyType: 'integer',
      typeOid: 23,
      typtype: 'b',
      typcategory: 'N',
      typnamespace: 11
    },
    {
      attnum: 2,
      name: 'note',
      type: 'text',
      keyType: 'text',
      typeOid: 25,
      typtype: 'b',
      typcategory: 'S',
      typnamespace: 11
    }
  ]
};

const SNAPSHOT: EditSnapshot = {
  operationId: 'op1',
  connectionId: 'pg1',
  revision: 3,
  database: 'shop',
  snapshotId: 'snap',
  createdAt: 0,
  capture: CAPTURE,
  tokens: ['t0'],
  rowOf: new Map([['t0', 0]]),
  bytes: 1
};

function setup(fingerprint = 'f1') {
  let now = 1000;
  const reads: string[] = [];
  const mutations = new PostgresqlMutations({
    snapshots: { snapshot: (operationId) => (operationId === 'op1' ? SNAPSHOT : undefined) },
    fingerprint: async (_c, _d, oid) => {
      reads.push(oid);
      return fingerprint;
    },
    now: () => now
  });
  const request = (patch: Partial<Parameters<PostgresqlMutations['prepare']>[0]> = {}) => ({
    tabId: 'tab1',
    operationId: 'op1',
    connectionId: 'pg1',
    revision: 3,
    input: {
      snapshotId: 'snap',
      changes: [
        { kind: 'update' as const, rowToken: 't0', values: { c1: { kind: 'null' as const } } }
      ]
    },
    ...patch
  });
  return { mutations, request, reads, advance: (ms: number) => (now += ms) };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    throw error;
  }
  return 'answered';
};

describe('PostgresqlMutations.prepare', () => {
  it('answers the batch and keeps one preview a tab for 60 s', async () => {
    const { mutations, request, reads, advance } = setup();
    const first = await mutations.prepare(request());
    expect(reads).toEqual(['16400']);
    expect(first.counts).toEqual({ updates: 1, deletes: 0, inserts: 0 });
    expect(first.expiresAt).toBe(1000 + PG_PREVIEW_TTL_MS);
    expect(mutations.prepared('tab1', first.previewId)?.digest).toBe(first.digest);
    // A second prepare of the tab replaces the first.
    const second = await mutations.prepare(request());
    expect(second.previewId).not.toBe(first.previewId);
    expect(mutations.prepared('tab1', first.previewId)).toBeUndefined();
    advance(PG_PREVIEW_TTL_MS + 1);
    expect(mutations.prepared('tab1', second.previewId)).toBeUndefined();
    const third = await mutations.prepare(request());
    mutations.discard('tab1');
    expect(mutations.prepared('tab1', third.previewId)).toBeUndefined();
  });

  it('refuses an expired snapshot, another revision or profile, bad input, and a changed table', async () => {
    const { mutations, request } = setup();
    expect(await codeOf(mutations.prepare(request({ operationId: 'gone' })))).toBe(
      'EDIT_SNAPSHOT_EXPIRED'
    );
    expect(await codeOf(mutations.prepare(request({ revision: 4 })))).toBe('EDIT_SNAPSHOT_EXPIRED');
    expect(await codeOf(mutations.prepare(request({ connectionId: 'pg2' })))).toBe(
      'EDIT_SNAPSHOT_EXPIRED'
    );
    expect(
      await codeOf(
        mutations.prepare(
          request({ input: { snapshotId: 'snap', changes: [{ kind: 'delete', rowToken: 'x' }] } })
        )
      )
    ).toBe('EDIT_INPUT_INVALID');
    const changed = setup('f2');
    expect(await codeOf(changed.mutations.prepare(changed.request()))).toBe('SCHEMA_CHANGED');
    // A refused prepare leaves no preview of the tab behind.
    const ok = await mutations.prepare(request());
    await codeOf(mutations.prepare(request({ revision: 4 })));
    expect(mutations.prepared('tab1', ok.previewId)).toBeUndefined();
  });
});

describe('PostgresqlMutations.claim', () => {
  const sync = (work: () => unknown) => codeOf(Promise.resolve().then(work));

  it('claims a preview once; the same operation retries, another is MUTATION_CONSUMED', async () => {
    const { mutations, request } = setup();
    const prepared = await mutations.prepare(request());
    const claim = mutations.claim('tab1', prepared.previewId, 'apply1', prepared.digest);
    expect(claim.kind).toBe('claimed');
    expect(mutations.claimed(prepared.previewId)?.digest).toBe(prepared.digest);
    // The preview left the tab: a second window finds nothing to review.
    expect(mutations.prepared('tab1', prepared.previewId)).toBeUndefined();
    expect(mutations.claim('tab1', prepared.previewId, 'apply1', prepared.digest)).toMatchObject({
      kind: 'retry',
      claim: { operationId: 'apply1', database: 'shop', snapshotId: 'snap' }
    });
    expect(
      await sync(() => mutations.claim('tab1', prepared.previewId, 'apply2', prepared.digest))
    ).toBe('MUTATION_CONSUMED');
    mutations.release(prepared.previewId);
    expect(mutations.claimed(prepared.previewId)).toBeUndefined();
    expect(mutations.claim('tab1', prepared.previewId, 'apply1', prepared.digest).kind).toBe(
      'retry'
    );
  });

  it('refuses an expired preview and another digest; a claim that never ran gives its preview up', async () => {
    const { mutations, request, advance } = setup();
    const prepared = await mutations.prepare(request());
    expect(await sync(() => mutations.claim('tab1', prepared.previewId, 'a', 'f'.repeat(64)))).toBe(
      'EDIT_INPUT_INVALID'
    );
    expect(await sync(() => mutations.claim('tab1', 'unknown', 'a', prepared.digest))).toBe(
      'PREVIEW_EXPIRED'
    );
    mutations.claim('tab1', prepared.previewId, 'a', prepared.digest);
    mutations.release(prepared.previewId, false);
    expect(
      await sync(() => mutations.claim('tab1', prepared.previewId, 'b', prepared.digest))
    ).toBe('PREVIEW_EXPIRED');
    const late = await mutations.prepare(request());
    advance(PG_PREVIEW_TTL_MS + 1);
    expect(await sync(() => mutations.claim('tab1', late.previewId, 'c', late.digest))).toBe(
      'PREVIEW_EXPIRED'
    );
  });
});
