/**
 * The marks of a MongoDB draft on the views (`mongoDraftMarks.ts`): the staged paths and the
 * table's columns, a deletion, a conflict, the identity of a mark that did not change, and the
 * three views' paths.
 */
import {
  draftMarksOf,
  fieldStaged,
  markOfDocument,
  NO_DRAFT_MARKS
} from '@renderer/results/values/mongoDraftMarks';
import {
  createMongoDraft,
  stageDeletes,
  stageFieldEdit
} from '@renderer/results/values/mongoEditDraft';
import { describe, expect, it } from 'vitest';

const SOURCE = {
  generation: 'op-1',
  connectionId: 'c',
  dbName: 'd',
  collection: 'users',
  configRevision: 1
};

const A = { _id: 'a', name: 'Alice', meta: { tier: 'gold' }, items: [{ sku: 'x' }] };
const B = { _id: 'b', name: 'Bob' };

function staged() {
  let draft = createMongoDraft(SOURCE);
  const edit = (editPath: string, before: unknown, value: string) => {
    const next = stageFieldEdit(draft, {
      documentId: 'a',
      editPath,
      before: { kind: 'value', value: before },
      after: { value, type: 'string' }
    });
    if (!next.ok) throw new Error(next.reason);
    draft = next.draft;
  };
  edit('meta.tier', 'gold', 'silver');
  edit('items.[0].sku', 'x', 'y');
  const deleted = stageDeletes(draft, [B]);
  if (!deleted.ok) throw new Error(deleted.reason);
  return deleted.draft;
}

describe('draftMarksOf', () => {
  it('no draft, or an empty one, is the one empty map', () => {
    expect(draftMarksOf(null, new Map())).toBe(NO_DRAFT_MARKS);
    expect(draftMarksOf(createMongoDraft(SOURCE), new Map())).toBe(NO_DRAFT_MARKS);
  });

  it('marks the staged paths, their top-level columns and a deletion', () => {
    const marks = draftMarksOf(staged(), new Map());
    const a = markOfDocument(marks, A);
    expect(a?.deleted).toBe(false);
    expect([...(a?.paths ?? [])]).toEqual(['meta.tier', 'items.0.sku']);
    expect([...(a?.columns ?? [])]).toEqual(['meta', 'items']);
    expect(markOfDocument(marks, B)).toMatchObject({ deleted: true, conflict: false });
    // A clone with staged values keeps its `_id`, so it finds the same mark.
    expect(markOfDocument(marks, { ...A, name: 'Ann' })).toBe(a);
    expect(markOfDocument(marks, { _id: 'z' })).toBeUndefined();
  });

  it('a not-applied change with a conflict marks its document', () => {
    const marks = draftMarksOf(staged(), new Map([['"b"', { reason: 'gone', conflict: true }]]));
    expect(markOfDocument(marks, B)?.conflict).toBe(true);
    expect(markOfDocument(marks, A)?.conflict).toBe(false);
  });

  it('a mark that says the same keeps its identity, so a row does not repaint', () => {
    const draft = staged();
    const first = draftMarksOf(draft, new Map());
    const second = draftMarksOf(draft, new Map([['"b"', { reason: 'r', conflict: true }]]), first);
    expect(markOfDocument(second, A)).toBe(markOfDocument(first, A));
    expect(markOfDocument(second, B)).not.toBe(markOfDocument(first, B));
  });
});

describe('fieldStaged', () => {
  const mark = markOfDocument(draftMarksOf(staged(), new Map()), A);

  it("reads the tree's, the nested viewer's and a single document's paths", () => {
    expect(fieldStaged(mark, 'doc[0].meta.tier')).toBe(true);
    expect(fieldStaged(mark, 'doc[0].items[0].sku')).toBe(true);
    expect(fieldStaged(mark, 'items.[0].sku')).toBe(true);
    expect(fieldStaged(mark, '.meta.tier')).toBe(true);
  });

  it('a parent of a staged field holds it; a sibling and a child do not', () => {
    expect(fieldStaged(mark, 'doc[0].meta')).toBe(true);
    expect(fieldStaged(mark, 'items')).toBe(true);
    expect(fieldStaged(mark, 'doc[0].name')).toBe(false);
    expect(fieldStaged(mark, 'meta.tie')).toBe(false);
    expect(fieldStaged(undefined, 'meta.tier')).toBe(false);
  });
});
