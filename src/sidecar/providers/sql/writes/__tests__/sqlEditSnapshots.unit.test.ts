import { describe, expect, it } from 'bun:test';
import {
  type SqlEditCapture,
  SqlEditSnapshots
} from '@sidecar/providers/sql/writes/sqlEditSnapshots';

/**
 * The shared edit snapshot store: an engine's capture with its own size, and a refused row's reason
 * on the wire by its token. PostgreSQL's store keeps its own tests
 * (`postgresqlEditSnapshots.unit.test.ts`).
 */

const capture = (rows: number, refused?: Map<number, 'duplicate-key' | 'ambiguous-key'>) =>
  ({
    relation: { schema: 'events', name: 'hits' },
    columns: [],
    insert: { fields: [], refusal: null },
    canDelete: true,
    rows: Array.from({ length: rows }, (_, i) => i),
    ...(refused ? { rowRefusals: refused } : {})
  }) satisfies SqlEditCapture;

const scope = { operationId: 'op1', connectionId: 'c1', revision: 2, database: 'events' };

describe('SqlEditSnapshots', () => {
  it("answers a refused row's reason by its token, and no field when no row is refused", () => {
    const store = new SqlEditSnapshots<SqlEditCapture>({ sizeOf: () => 10 });
    store.put(
      scope,
      capture(
        3,
        new Map([
          [1, 'duplicate-key'],
          [2, 'ambiguous-key']
        ])
      )
    );
    const view = store.view('op1', 2);
    if (!view.editable) throw new Error('not editable');
    expect(view.relation).toEqual({ schema: 'events', name: 'hits' });
    expect(view.rowRefusals).toEqual({
      [view.rowTokens[1] as string]: 'duplicate-key',
      [view.rowTokens[2] as string]: 'ambiguous-key'
    });
    store.put({ ...scope, operationId: 'op2' }, capture(2));
    expect(store.view('op2', 2)).not.toHaveProperty('rowRefusals');
  });

  it('endConnection ends every database of the connection, and no other', () => {
    const store = new SqlEditSnapshots<SqlEditCapture>({ sizeOf: () => 10 });
    store.put(scope, capture(1));
    store.put({ ...scope, operationId: 'op2', database: 'other' }, capture(1));
    store.put({ ...scope, operationId: 'op3', connectionId: 'c2' }, capture(1));
    // A write from a tab on `other` that names `events.hits`.
    store.endDatabase('c1', 'other');
    expect(store.view('op1', 2).editable).toBe(true);
    store.endConnection('c1');
    expect(store.view('op1', 2).editable).toBe(false);
    expect(store.view('op2', 2).editable).toBe(false);
    expect(store.view('op3', 2).editable).toBe(true);
  });

  it("uses the engine's size, so one snapshot over the bound is not kept", () => {
    const store = new SqlEditSnapshots<SqlEditCapture>({ sizeOf: () => 33 * 1024 * 1024 });
    store.put(scope, capture(1));
    expect(store.view('op1', 2)).toEqual({ editable: false, refusal: 'expired' });
  });
});
