/**
 * The rules of a MongoDB result's edit draft (`mongoEditDraft.ts`): each intent answers a new
 * draft or a refusal, and the draft keys every change by the document's `_id`.
 */

import { NO_DOCUMENT_ID, SELECTION_WITHOUT_ID } from '@renderer/results/resultViewer.source';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import {
  BATCH_TOO_LARGE_TEXT,
  changeLimitText,
  createMongoDraft,
  DELETED_DOCUMENT_TEXT,
  discardDraft,
  type FieldChange,
  ID_CHANGE_TEXT,
  MONGO_EDIT_LIMITS,
  type MongoEditDraft,
  type MongoStaged,
  NO_DOCUMENT_SELECTED_TEXT,
  NO_FIELD_TEXT,
  orderedChanges,
  pathOverlapText,
  pendingCount,
  type ReadValue,
  readValueAt,
  revertFieldChange,
  sameAsRead,
  stageDeletes,
  stageFieldEdit,
  undoDeletion,
  VALUE_TOO_LARGE_TEXT
} from '@renderer/results/values/mongoEditDraft';
import { describe, expect, it } from 'vitest';

const SOURCE = {
  generation: 'op-1',
  connectionId: 'c1',
  dbName: 'shop',
  collection: 'orders',
  configRevision: 3
};
const OID_A = { $oid: '507f1f77bcf86cd799439011' };
const OID_B = { $oid: '507f1f77bcf86cd799439012' };
const KEY_A = JSON.stringify(OID_A);
const KEY_B = JSON.stringify(OID_B);

const value = (v: unknown): ReadValue => ({ kind: 'value', value: v });
const staged = (result: MongoStaged): MongoEditDraft => {
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.draft;
};
const refusal = (result: MongoStaged): string => {
  if (result.ok) throw new Error('staged');
  return result.reason;
};
const edit = (
  documentId: unknown,
  editPath: string,
  before: ReadValue,
  after: FieldChange['after']
) => ({ documentId, editPath, before, after });

const EMPTY = createMongoDraft(SOURCE);

describe('stageFieldEdit', () => {
  it('stages a field under the document `_id` key and keeps the path as MongoDB writes it', () => {
    const draft = staged(
      stageFieldEdit(
        EMPTY,
        edit(OID_A, 'items[0].sku', value('A1'), { value: 'B2', type: 'string' })
      )
    );
    const document = draft.updates.get(KEY_A);
    expect(document?.documentId).toEqual(OID_A);
    expect([...document!.fields.keys()]).toEqual(['items.0.sku']);
    expect(document?.fields.get('items.0.sku')).toEqual({
      path: 'items.0.sku',
      editPath: 'items[0].sku',
      before: value('A1'),
      after: { value: 'B2', type: 'string' }
    });
    expect(pendingCount(draft)).toBe(1);
    expect(draft.source).toBe(SOURCE);
  });

  it('a second edit replaces the new value and keeps the first value as read', () => {
    const first = staged(
      stageFieldEdit(EMPTY, edit(OID_A, 'name', value('Ann'), { value: 'Bea', type: 'string' }))
    );
    const second = staged(
      stageFieldEdit(first, edit(OID_A, 'name', value('Bea'), { value: 'Cat', type: 'string' }))
    );
    const change = second.updates.get(KEY_A)?.fields.get('name');
    expect(change?.before).toEqual(value('Ann'));
    expect(change?.after).toEqual({ value: 'Cat', type: 'string' });
  });

  it('an edit back to the value as read removes the change, and the document leaves', () => {
    const first = staged(
      stageFieldEdit(EMPTY, edit(OID_A, 'name', value('Ann'), { value: 'Bea', type: 'string' }))
    );
    const back = staged(
      stageFieldEdit(first, edit(OID_A, 'name', value('Bea'), { value: 'Ann', type: 'string' }))
    );
    expect(back.updates.size).toBe(0);
    expect(pendingCount(back)).toBe(0);
  });

  it('an edit back to the same value of another type stays a change', () => {
    const first = staged(
      stageFieldEdit(EMPTY, edit(OID_A, 'qty', value(5), { value: 6, type: 'int32' }))
    );
    const asDouble = staged(
      stageFieldEdit(first, edit(OID_A, 'qty', value(6), { value: 5, type: 'double' }))
    );
    expect(asDouble.updates.get(KEY_A)?.fields.get('qty')?.after).toEqual({
      value: 5,
      type: 'double'
    });
    const asInt = staged(
      stageFieldEdit(asDouble, edit(OID_A, 'qty', value(5), { value: 5, type: 'int32' }))
    );
    expect(asInt.updates.size).toBe(0);
  });

  it('keeps the other fields of a document when one field reverts', () => {
    let draft = staged(
      stageFieldEdit(EMPTY, edit(OID_A, 'name', value('Ann'), { value: 'Bea', type: 'string' }))
    );
    draft = staged(
      stageFieldEdit(draft, edit(OID_A, 'age', value(30), { value: 31, type: 'int32' }))
    );
    draft = staged(
      stageFieldEdit(draft, edit(OID_A, 'name', value('Bea'), { value: 'Ann', type: 'string' }))
    );
    expect([...draft.updates.get(KEY_A)!.fields.keys()]).toEqual(['age']);
  });

  it('refuses an edit of a document marked for deletion', () => {
    const deleted = staged(stageDeletes(EMPTY, [{ _id: OID_A, name: 'Ann' }]));
    expect(
      refusal(
        stageFieldEdit(deleted, edit(OID_A, 'name', value('Ann'), { value: 'Bea', type: 'string' }))
      )
    ).toBe(DELETED_DOCUMENT_TEXT);
  });

  it('refuses a parent or a child of a staged path, on that document only', () => {
    const draft = staged(
      stageFieldEdit(
        EMPTY,
        edit(OID_A, 'meta.tier', value('gold'), { value: 'silver', type: 'string' })
      )
    );
    expect(
      refusal(stageFieldEdit(draft, edit(OID_A, 'meta', value({}), { value: 'x', type: 'string' })))
    ).toBe(pathOverlapText('meta.tier'));
    expect(
      refusal(
        stageFieldEdit(draft, edit(OID_A, 'meta.tier.code', value(1), { value: 2, type: 'int32' }))
      )
    ).toBe(pathOverlapText('meta.tier'));
    // A sibling whose name starts the same is another path.
    expect(
      stageFieldEdit(draft, edit(OID_A, 'meta.tiers', value(1), { value: 2, type: 'int32' })).ok
    ).toBe(true);
    // The same path on another document is its own change.
    expect(
      stageFieldEdit(draft, edit(OID_B, 'meta', value({}), { value: 'x', type: 'string' })).ok
    ).toBe(true);
  });

  it('keeps an array index in the path and refuses its parent array', () => {
    const draft = staged(
      stageFieldEdit(
        EMPTY,
        edit(OID_A, 'items.[1].sku', value('A1'), { value: 'B2', type: 'string' })
      )
    );
    expect([...draft.updates.get(KEY_A)!.fields.keys()]).toEqual(['items.1.sku']);
    expect(
      refusal(
        stageFieldEdit(draft, edit(OID_A, 'items[1]', value({}), { value: 1, type: 'int32' }))
      )
    ).toBe(pathOverlapText('items.1.sku'));
    expect(
      stageFieldEdit(draft, edit(OID_A, 'items[0].sku', value('Z'), { value: 'Y', type: 'string' }))
        .ok
    ).toBe(true);
  });

  it('refuses a change of `_id`, a document with no `_id` and an edit that names no field', () => {
    expect(
      refusal(
        stageFieldEdit(EMPTY, edit(OID_A, '_id', value(OID_A), { value: 'x', type: 'string' }))
      )
    ).toBe(ID_CHANGE_TEXT);
    expect(
      refusal(stageFieldEdit(EMPTY, edit({ a: 1 }, '_id.a', value(1), { value: 2, type: 'int32' })))
    ).toBe(ID_CHANGE_TEXT);
    expect(
      refusal(
        stageFieldEdit(EMPTY, edit(undefined, 'name', value('a'), { value: 'b', type: 'string' }))
      )
    ).toBe(NO_DOCUMENT_ID);
    expect(
      refusal(stageFieldEdit(EMPTY, edit(null, 'name', value('a'), { value: 'b', type: 'string' })))
    ).toBe(NO_DOCUMENT_ID);
    expect(
      refusal(stageFieldEdit(EMPTY, edit(OID_A, '', value('a'), { value: 'b', type: 'string' })))
    ).toBe(NO_FIELD_TEXT);
    // `_idx` is a field of its own.
    expect(
      stageFieldEdit(EMPTY, edit(OID_A, '_idx', value(1), { value: 2, type: 'int32' })).ok
    ).toBe(true);
  });

  it('takes any `_id` type, a falsy one included', () => {
    for (const id of [0, '', false, 7, 'x', { $numberLong: '9007199254740993' }]) {
      const draft = staged(
        stageFieldEdit(EMPTY, edit(id, 'name', value('a'), { value: 'b', type: 'string' }))
      );
      expect(draft.updates.get(JSON.stringify(id))?.documentId).toEqual(id);
    }
  });
});

describe('the limits', () => {
  const MIB = 1024 * 1024;

  it('refuses a new value or a value as read over 1 MiB', () => {
    expect(
      refusal(
        stageFieldEdit(
          EMPTY,
          edit(OID_A, 'note', value('a'), { value: 'x'.repeat(MIB + 1), type: 'string' })
        )
      )
    ).toBe(VALUE_TOO_LARGE_TEXT);
    expect(
      refusal(
        stageFieldEdit(
          EMPTY,
          edit(OID_A, 'note', value('x'.repeat(MIB + 1)), { value: 'a', type: 'string' })
        )
      )
    ).toBe(VALUE_TOO_LARGE_TEXT);
    // UTF-8 bytes, not characters: 400 000 three-byte characters are over 1 MiB.
    expect(
      refusal(
        stageFieldEdit(
          EMPTY,
          edit(OID_A, 'note', value('a'), { value: '€'.repeat(400_000), type: 'string' })
        )
      )
    ).toBe(VALUE_TOO_LARGE_TEXT);
    expect(
      stageFieldEdit(
        EMPTY,
        edit(OID_A, 'note', value('a'), { value: 'x'.repeat(MIB), type: 'string' })
      ).ok
    ).toBe(true);
  });

  it('refuses the values over 4 MiB together, the old values counted', () => {
    let draft = EMPTY;
    for (let i = 0; i < 4; i++) {
      draft = staged(
        stageFieldEdit(
          draft,
          edit(i, 'note', value('a'), { value: 'x'.repeat(MIB - 10), type: 'string' })
        )
      );
    }
    expect(
      refusal(
        stageFieldEdit(
          draft,
          edit(9, 'note', value('y'.repeat(100)), { value: 'b', type: 'string' })
        )
      )
    ).toBe(BATCH_TOO_LARGE_TEXT);
    expect(pendingCount(draft)).toBe(4);
  });

  it('counts a changed document once, whatever its fields, up to 100 changes', () => {
    let draft = EMPTY;
    for (let i = 0; i < 99; i++) {
      draft = staged(stageFieldEdit(draft, edit(i, 'n', value(0), { value: 1, type: 'int32' })));
    }
    draft = staged(stageDeletes(draft, [{ _id: 99 }]));
    draft = staged(stageFieldEdit(draft, edit(0, 'm', value(0), { value: 1, type: 'int32' })));
    expect(pendingCount(draft)).toBe(MONGO_EDIT_LIMITS.changes);
    expect(
      refusal(stageFieldEdit(draft, edit(100, 'n', value(0), { value: 1, type: 'int32' })))
    ).toBe(changeLimitText(100));
    expect(refusal(stageDeletes(draft, [{ _id: 100 }]))).toBe(changeLimitText(100));
  });

  it('refuses a delete of 101 documents whole: nothing stages', () => {
    const documents = Array.from({ length: 101 }, (_, i) => ({ _id: i }));
    expect(refusal(stageDeletes(EMPTY, documents))).toBe(changeLimitText(100));
    expect(stageDeletes(EMPTY, documents.slice(0, 100)).ok).toBe(true);
  });

  it('lets a delete of a changed document through at the limit: the count stays', () => {
    let draft = EMPTY;
    for (let i = 0; i < 100; i++) {
      draft = staged(stageFieldEdit(draft, edit(i, 'n', value(0), { value: 1, type: 'int32' })));
    }
    const deleted = staged(stageDeletes(draft, [{ _id: 5 }]));
    expect(pendingCount(deleted)).toBe(100);
  });
});

describe('stageDeletes', () => {
  it('drops the field changes of a deleted document and keeps the others', () => {
    let draft = staged(
      stageFieldEdit(EMPTY, edit(OID_A, 'name', value('Ann'), { value: 'Bea', type: 'string' }))
    );
    draft = staged(
      stageFieldEdit(draft, edit(OID_B, 'name', value('Bob'), { value: 'Bo', type: 'string' }))
    );
    const documentA = { _id: OID_A, name: 'Ann' };
    draft = staged(stageDeletes(draft, [documentA]));
    expect([...draft.updates.keys()]).toEqual([KEY_B]);
    expect(draft.deletes.get(KEY_A)).toEqual({ documentId: OID_A, document: documentA });
  });

  it('refuses the whole intent when one document has no `_id`', () => {
    expect(refusal(stageDeletes(EMPTY, [{ _id: 1 }, { name: 'orphan' }]))).toBe(
      SELECTION_WITHOUT_ID
    );
    expect(refusal(stageDeletes(EMPTY, [{ _id: null }]))).toBe(NO_DOCUMENT_ID);
    expect(refusal(stageDeletes(EMPTY, []))).toBe(NO_DOCUMENT_SELECTED_TEXT);
  });

  it('keeps the place of a document marked again', () => {
    let draft = staged(stageDeletes(EMPTY, [{ _id: 1 }, { _id: 2 }]));
    draft = staged(stageDeletes(draft, [{ _id: 3 }, { _id: 1 }]));
    expect([...draft.deletes.keys()]).toEqual(['1', '2', '3']);
  });
});

describe('revert, undo, discard and the ordered changes', () => {
  const twoFields = () => {
    let draft = staged(
      stageFieldEdit(EMPTY, edit(OID_A, 'name', value('Ann'), { value: 'Bea', type: 'string' }))
    );
    draft = staged(
      stageFieldEdit(draft, edit(OID_A, 'age', value(30), { value: 31, type: 'int32' }))
    );
    return draft;
  };

  it('revertFieldChange removes one field, then the document', () => {
    const one = revertFieldChange(twoFields(), KEY_A, 'name');
    expect([...one.updates.get(KEY_A)!.fields.keys()]).toEqual(['age']);
    const none = revertFieldChange(one, KEY_A, 'age');
    expect(none.updates.size).toBe(0);
    expect(revertFieldChange(none, KEY_A, 'age')).toBe(none);
  });

  it('undoDeletion takes back one deletion and leaves the field changes gone', () => {
    const deleted = staged(stageDeletes(twoFields(), [{ _id: OID_A }]));
    const undone = undoDeletion(deleted, KEY_A);
    expect(undone.deletes.size).toBe(0);
    expect(undone.updates.size).toBe(0);
    expect(undoDeletion(undone, KEY_A)).toBe(undone);
  });

  it('discardDraft empties the draft and keeps its read', () => {
    const discarded = discardDraft(staged(stageDeletes(twoFields(), [{ _id: OID_B }])));
    expect(pendingCount(discarded)).toBe(0);
    expect(discarded.source).toBe(SOURCE);
  });

  it('orderedChanges lists the deletes first, then the updates, each in staged order', () => {
    let draft = staged(stageFieldEdit(EMPTY, edit(2, 'b', value(0), { value: 1, type: 'int32' })));
    draft = staged(stageDeletes(draft, [{ _id: 9 }]));
    draft = staged(stageFieldEdit(draft, edit(1, 'a', value(0), { value: 1, type: 'int32' })));
    draft = staged(stageFieldEdit(draft, edit(2, 'c', value(0), { value: 1, type: 'int32' })));
    draft = staged(stageDeletes(draft, [{ _id: 8 }]));
    const changes = orderedChanges(draft);
    expect(changes.map((change) => [change.kind, change.idKey])).toEqual([
      ['delete', '9'],
      ['delete', '8'],
      ['update', '2'],
      ['update', '1']
    ]);
    const second = changes[2];
    expect(second?.kind === 'update' && second.fields.map((field) => field.path)).toEqual([
      'b',
      'c'
    ]);
  });
});

describe('sameAsRead', () => {
  const written = (v: unknown, type: FieldChange['after']['type']) => ({ value: v, type });

  it('reads each value with the type the inline editor opens it with', () => {
    expect(sameAsRead(value('a'), written('a', 'string'))).toBe(true);
    expect(sameAsRead(value(''), written('', 'string'))).toBe(true);
    expect(sameAsRead(value(5), written(5, 'int32'))).toBe(true);
    expect(sameAsRead(value(5.5), written(5.5, 'double'))).toBe(true);
    expect(sameAsRead(value(true), written(true, 'boolean'))).toBe(true);
    expect(sameAsRead(value(null), written(null, 'null'))).toBe(true);
    expect(sameAsRead(value(OID_A), written('507f1f77bcf86cd799439011', 'objectId'))).toBe(true);
    expect(
      sameAsRead(
        value({ $date: '2024-01-01T00:00:00Z' }),
        written('2024-01-01T00:00:00.000Z', 'date')
      )
    ).toBe(true);
    expect(
      sameAsRead(value({ $numberLong: '9007199254740993' }), written('9007199254740993', 'long'))
    ).toBe(true);
    expect(sameAsRead(value({ $numberDecimal: '1.10' }), written('1.10', 'decimal128'))).toBe(true);
    expect(sameAsRead(value({ $numberDecimal: '1.10' }), written('1.1', 'decimal128'))).toBe(false);
  });

  it('reads a number with its exact-type mark', () => {
    const double: ReadValue = { kind: 'value', value: 5, mark: { path: ['x'], type: 'double' } };
    expect(sameAsRead(double, written(5, 'double'))).toBe(true);
    expect(sameAsRead(double, written(5, 'int32'))).toBe(false);
    const long: ReadValue = {
      kind: 'value',
      value: 5,
      mark: { path: ['x'], type: 'long', value: '5' }
    };
    expect(sameAsRead(long, written('5', 'long'))).toBe(true);
    const negZero: ReadValue = { kind: 'value', value: 0, mark: { path: ['x'], type: 'negZero' } };
    expect(sameAsRead(negZero, written(-0, 'double'))).toBe(true);
    expect(sameAsRead(negZero, written(0, 'double'))).toBe(false);
  });

  it('never calls a value the editor has no type for the same', () => {
    expect(sameAsRead({ kind: 'absent' }, written(null, 'null'))).toBe(false);
    const undefinedField: ReadValue = {
      kind: 'value',
      value: null,
      mark: { path: ['x'], type: 'undefined' }
    };
    expect(sameAsRead(undefinedField, written(null, 'null'))).toBe(false);
    expect(
      sameAsRead(
        value({ $binary: { base64: 'AAE=', subType: '00' } }),
        written('[object Object]', 'string')
      )
    ).toBe(false);
    expect(sameAsRead(value({ a: 1 }), written('[object Object]', 'string'))).toBe(false);
  });
});

describe('readValueAt', () => {
  const RESULT = [
    { _id: 1, name: 'Ann', qty: 5, items: [{ sku: 'A1' }], gone: null },
    { _id: 2, nested: { deep: 2 } }
  ];
  indexExactTypes(RESULT, [
    { path: [0, 'qty'], type: 'double' },
    { path: [0, 'gone'], type: 'undefined' }
  ]);

  it('reads a value with its mark, an array element, and an absent field', () => {
    expect(readValueAt(RESULT, 0, 'qty')).toEqual({
      kind: 'value',
      value: 5,
      mark: { path: [0, 'qty'], type: 'double' }
    });
    expect(readValueAt(RESULT, 0, 'name')).toEqual({ kind: 'value', value: 'Ann' });
    expect(readValueAt(RESULT, 0, 'items[0].sku')).toEqual({ kind: 'value', value: 'A1' });
    expect(readValueAt(RESULT, 0, 'gone')).toEqual({
      kind: 'value',
      value: null,
      mark: { path: [0, 'gone'], type: 'undefined' }
    });
    expect(readValueAt(RESULT, 0, 'missing')).toEqual({ kind: 'absent' });
    expect(readValueAt(RESULT, 0, 'items[3].sku')).toEqual({ kind: 'absent' });
    expect(readValueAt(RESULT, 0, 'name.first')).toEqual({ kind: 'absent' });
    expect(readValueAt(RESULT, 1, 'nested.deep')).toEqual({ kind: 'value', value: 2 });
    expect(readValueAt(RESULT, undefined, 'name')).toEqual({ kind: 'absent' });
  });

  it('reads a field the text left out for BSON undefined by its mark', () => {
    const result = [{ _id: 4 }];
    indexExactTypes(result, [{ path: [0, 'u'], type: 'undefined' }]);
    expect(readValueAt(result, 0, 'u')).toEqual({
      kind: 'value',
      value: null,
      mark: { path: [0, 'u'], type: 'undefined' }
    });
  });

  it('reads a field of a result of one document', () => {
    const single = { _id: 3, title: 'one' };
    expect(readValueAt(single, undefined, 'title')).toEqual({ kind: 'value', value: 'one' });
  });
});
