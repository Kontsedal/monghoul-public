import { describe, expect, it } from 'bun:test';
import type { EditCapture } from '@sidecar/providers/postgresql/writes/postgresqlEditCapture';
import {
  EDIT_SNAPSHOT_MAX,
  EDIT_SNAPSHOT_TTL_MS,
  PostgresqlEditSnapshots
} from '@sidecar/providers/postgresql/writes/postgresqlEditSnapshots';

/**
 * The session-only edit snapshots: opaque tokens, a time limit, a count limit and a byte limit, a
 * refusal kept for the client, and the ends a write, a profile edit and a new revision bring.
 */

const capture = (rows: number, keyText = 'k'): EditCapture => ({
  relation: { oid: '16400', schema: 'sales', name: 'orders' },
  fingerprint: 'f'.repeat(64),
  keyAttnums: [1],
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
    { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
  ],
  insert: { fields: [], refusal: null },
  canDelete: true,
  rows: Array.from({ length: rows }, (_, i) => ({
    key: [`${keyText}${i}`],
    tableoid: '16400',
    xmin: '700',
    ctid: `(0,${i + 1})`
  })),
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
});

const scope = (
  operationId: string,
  patch: Partial<{ connectionId: string; database: string }> = {}
) => ({
  operationId,
  connectionId: patch.connectionId ?? 'pg1',
  revision: 3,
  database: patch.database ?? 'shop'
});

describe('PostgresqlEditSnapshots', () => {
  it('gives the client opaque tokens and the column facts, never a row version', () => {
    const store = new PostgresqlEditSnapshots();
    const snapshot = store.put(scope('op1'), capture(3));
    const view = store.view('op1', 3);
    expect(view).toMatchObject({
      editable: true,
      snapshotId: snapshot.snapshotId,
      relation: { schema: 'sales', name: 'orders' },
      canDelete: true
    });
    if (!view.editable) throw new Error('not editable');
    expect(view.rowTokens).toHaveLength(3);
    expect(new Set(view.rowTokens).size).toBe(3);
    for (const token of view.rowTokens) expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const text = JSON.stringify(view);
    expect(text).not.toContain('xmin');
    expect(text).not.toContain('(0,1)');
    // The key value as a JSON string: a random token can hold the letters `k0`.
    expect(text).not.toContain('"k0"');
    expect(snapshot.rowOf.get(view.rowTokens[1]!)).toBe(1);
  });

  it('a refusal is kept for the client; an unknown read is expired', () => {
    const store = new PostgresqlEditSnapshots();
    store.refuse(scope('op1'), 'no-key');
    expect(store.view('op1', 3)).toEqual({ editable: false, refusal: 'no-key' });
    expect(store.view('nope', 3)).toEqual({ editable: false, refusal: 'expired' });
    expect(store.snapshot('op1')).toBeUndefined();
  });

  it('a new profile revision, 30 minutes, a write and a profile end make it expired', () => {
    let now = 1000;
    const store = new PostgresqlEditSnapshots({ now: () => now });
    store.put(scope('op1'), capture(1));
    expect(store.view('op1', 4)).toEqual({ editable: false, refusal: 'expired' });
    // The limit is 30 minutes.
    expect(EDIT_SNAPSHOT_TTL_MS).toBe(30 * 60 * 1000);
    now += EDIT_SNAPSHOT_TTL_MS + 1;
    expect(store.view('op1', 3)).toEqual({ editable: false, refusal: 'expired' });
    store.put(scope('op2'), capture(1));
    store.put(scope('op3', { database: 'other' }), capture(1));
    store.put(scope('op4', { connectionId: 'pg2' }), capture(1));
    store.endDatabase('pg1', 'shop');
    expect(store.snapshot('op2')).toBeUndefined();
    expect(store.snapshot('op3')).toBeDefined();
    expect(store.snapshot('op4')).toBeDefined();
    store.end('op4');
    expect(store.snapshot('op4')).toBeUndefined();
  });

  it('keeps at most 20 snapshots and 32 MiB, the oldest going first', () => {
    const store = new PostgresqlEditSnapshots();
    for (let i = 0; i < EDIT_SNAPSHOT_MAX + 3; i++) store.put(scope(`op${i}`), capture(1));
    expect(store.snapshot('op0')).toBeUndefined();
    expect(store.snapshot('op2')).toBeUndefined();
    expect(store.snapshot('op3')).toBeDefined();
    expect(store.snapshot(`op${EDIT_SNAPSHOT_MAX + 2}`)).toBeDefined();
    // Two snapshots of about 20 MiB each: the first goes.
    const big = new PostgresqlEditSnapshots();
    big.put(scope('a'), capture(1000, 'x'.repeat(10_000)));
    big.put(scope('b'), capture(1000, 'y'.repeat(10_000)));
    expect(big.snapshot('a')).toBeUndefined();
    expect(big.snapshot('b')).toBeDefined();
  });

  it('a second capture of the same read replaces the first, with new tokens', () => {
    const store = new PostgresqlEditSnapshots();
    const first = store.put(scope('op1'), capture(1));
    const second = store.put(scope('op1'), capture(1));
    expect(second.tokens[0]).not.toBe(first.tokens[0]);
    expect(store.snapshot('op1')).toBe(second);
  });
});
