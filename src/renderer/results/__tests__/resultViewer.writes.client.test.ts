/**
 * The pure patch of one field in a cached result (`patchResultField`). The inline edit drives it
 * through `resultViewer.inlineEdit.client.test.ts`; these cases hold its answers on their own, because a
 * write of applied staged changes calls it with no editor open.
 */

import { patchResultField, positionOf, valueAtPath } from '@renderer/results/resultViewer.writes';
import type { QueryTab } from '@shared/types';
import { describe, expect, it } from 'vitest';

const DOC_A = { _id: { $oid: 'aaa' }, meta: { tier: 'gold' }, items: [{ sku: 'A1' }] };
const DOC_B = { _id: 7, name: 'Bob' };
const SOURCE = {
  connectionId: 'c1',
  database: 'db',
  operationId: 'op-1',
  configRevision: 1,
  documents: true
};
const TAB = {
  id: 't1',
  type: 'query',
  result: { value: [DOC_A, DOC_B], collectionName: 'users', source: SOURCE }
} as unknown as QueryTab;
const KEY_A = JSON.stringify(DOC_A._id);

describe('patchResultField', () => {
  it('writes the value at a nested path and an array index, and keeps the old record', () => {
    const patched = patchResultField(
      TAB,
      { generation: 'op-1', idKey: KEY_A, fieldPath: 'items[0].sku' },
      'B2'
    );
    const docs = patched?.tab.result?.value as (typeof DOC_A)[];
    expect(docs[0]!.items[0]!.sku).toBe('B2');
    expect(DOC_A.items[0]!.sku).toBe('A1');
    expect(docs[1]).toBe(DOC_B);
    expect(patched?.idKey).toBe(KEY_A);
  });

  it('answers the key the document has after a write of `_id`', () => {
    const patched = patchResultField(
      TAB,
      { generation: 'op-1', idKey: JSON.stringify(7), fieldPath: '_id' },
      8
    );
    expect(patched?.idKey).toBe('8');
  });

  it('answers null for another result, a missing document and a path through a scalar', () => {
    expect(
      patchResultField(TAB, { generation: 'op-2', idKey: KEY_A, fieldPath: 'name' }, 'x')
    ).toBeNull();
    expect(
      patchResultField(TAB, { generation: 'op-1', idKey: '"none"', fieldPath: 'name' }, 'x')
    ).toBeNull();
    expect(
      patchResultField(TAB, { generation: 'op-1', idKey: '7', fieldPath: 'name.first.x' }, 'x')
    ).toBeNull();
    expect(
      patchResultField(undefined, { generation: 'op-1', idKey: KEY_A, fieldPath: 'name' }, 'x')
    ).toBeNull();
  });
});

describe('positionOf and valueAtPath', () => {
  it('find a document by its `_id` key and read a nested value', () => {
    expect(positionOf([DOC_A, DOC_B], '7')).toBe(1);
    expect(positionOf([DOC_A], '7')).toBeNull();
    expect(positionOf(DOC_B, '7')).toBeUndefined();
    expect(valueAtPath(DOC_A, 'items[0].sku')).toBe('A1');
    expect(valueAtPath(DOC_A, 'meta.none.x')).toBeUndefined();
  });
});
