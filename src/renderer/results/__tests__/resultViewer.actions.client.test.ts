import type { ResultMenuTarget } from '@renderer/results/resultViewer.actions';
import {
  NO_DOCUMENT_ID,
  RERUN_TO_EDIT,
  SELECTION_WITHOUT_ID
} from '@renderer/results/resultViewer.source';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import type { ActionMenuRow, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { fakeResultActions } from '@tests/helpers/client/fakeResultActions';
import { describe, expect, it } from 'vitest';

/**
 * The result menus' rows and their one dispatch.
 */

const DOC = { _id: { $oid: 'aaa' }, name: 'Alice', meta: { tier: 'gold' } };
const OTHER = { _id: { $oid: 'bbb' }, name: 'Bob', meta: { tier: 'silver' } };
const NO_ID = { name: 'orphan' };

const ids = (sections: ActionMenuSection[]) =>
  sections.map((section) => [section.id, section.items.map((row) => row.id)]);
const allRows = (sections: ActionMenuSection[]): ActionMenuRow[] =>
  sections.flatMap((section) => section.items.flatMap((row) => [row, ...(row.children ?? [])]));
const rowOf = (sections: ActionMenuSection[], id: string): ActionMenuRow => {
  const row = allRows(sections).find((candidate) => candidate.id === id);
  if (!row) throw new Error(`no row ${id}`);
  return row;
};

function setup(options: Parameters<typeof fakeResultActions>[0] = {}) {
  const fake = fakeResultActions({ value: [DOC, OTHER, NO_ID], ...options });
  const { actions } = fake;
  const cell = (
    index: number,
    column: string,
    value: unknown,
    document: Record<string, unknown> = DOC
  ) =>
    actions.target('cell', {
      row: { index, document },
      field: {
        path: column,
        editPath: `doc[${index}].${column}`,
        key: column,
        value,
        complex: typeof value === 'object' && value !== null
      }
    });
  return { ...fake, cell };
}

describe('the rows of each menu', () => {
  it('a cell: edit, copy, the document actions; no Insert', () => {
    const { actions, cell } = setup();
    expect(ids(actions.sections(cell(0, 'name', 'Alice')))).toEqual([
      ['edit', ['edit-value', 'filter-by-value', 'unset-field']],
      ['copy', ['copy-value', 'copy-key', 'copy-document']],
      ['document-actions', ['select-row', 'clone-document', 'edit-document', 'delete-document']]
    ]);
  });

  it('a cell holding an object edits the field in a new tab', () => {
    const { actions, cell } = setup();
    const sections = actions.sections(cell(0, 'meta', DOC.meta));
    expect(ids(sections)[0]).toEqual(['edit', ['edit-field', 'filter-by-value', 'unset-field']]);
    expect(rowOf(sections, 'edit-field')).toMatchObject({
      actionId: 'mongodb.document.editFieldInTab',
      featureId: 'ctx.result.editField'
    });
  });

  it('a table row lists Insert Document once', () => {
    const { actions } = setup();
    const sections = actions.sections(actions.target('row', { row: { index: 0, document: DOC } }));
    expect(ids(sections)).toEqual([
      ['select', ['select-row']],
      ['copy', ['copy-document']],
      ['insert', ['insert-document']],
      ['document-actions', ['clone-document', 'edit-document', 'delete-document']]
    ]);
    expect(allRows(sections).filter((row) => row.id === 'insert-document')).toHaveLength(1);
  });

  it('a tree field and a tree document', () => {
    const { actions } = setup();
    const row = { index: 0, document: DOC };
    const field = actions.target('field', {
      row,
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Alice', complex: false }
    });
    expect(ids(actions.sections(field))).toEqual([
      ['edit', ['edit-value', 'filter-by-value', 'unset-field']],
      ['copy', ['copy-value', 'copy-key', 'copy-path', 'copy-document']],
      [
        'document-actions',
        ['select-document', 'clone-document', 'insert-document', 'edit-document', 'delete-document']
      ]
    ]);
    expect(rowOf(actions.sections(field), 'select-document').label).toBe('Select Document');
    expect(rowOf(actions.sections(field), 'copy-key').label).toBe('Copy Key');
    expect(ids(actions.sections(actions.target('document', { row })))).toEqual([
      ['copy', ['copy-document']],
      [
        'document-actions',
        ['select-document', 'clone-document', 'insert-document', 'edit-document', 'delete-document']
      ]
    ]);
  });

  it("the nested viewer: its document's rows only when it has one", () => {
    const { actions } = setup();
    const field = {
      path: 'meta.tier',
      editPath: 'doc[0].meta.tier',
      key: 'tier',
      value: 'gold',
      complex: false
    };
    expect(ids(actions.sections(actions.target('node', { field })))).toEqual([
      ['copy', ['copy-value', 'copy-key', 'copy-path']]
    ]);
    const withRow = actions.target('node', { row: { index: 0, document: DOC }, field });
    expect(ids(actions.sections(withRow))).toEqual([
      ['edit', ['edit-value', 'filter-by-value', 'unset-field']],
      ['copy', ['copy-value', 'copy-key', 'copy-path', 'copy-document']],
      [
        'document-actions',
        ['clone-document', 'insert-document', 'edit-document', 'delete-document']
      ]
    ]);
    const complex = actions.target('node', {
      row: { index: 0, document: DOC },
      field: { ...field, path: 'meta', value: DOC.meta, complex: true }
    });
    expect(ids(actions.sections(complex))[0]![1]).toContain('edit-field-tab');
  });

  it('a bulk menu names its count, and Show Diff opens the diff', () => {
    const { actions, diffs } = setup();
    const sections = actions.sections(actions.target('bulk', { documents: [DOC, OTHER] }));
    expect(ids(sections)).toEqual([['bulk', ['copy-documents', 'show-diff', 'delete-documents']]]);
    expect(rowOf(sections, 'copy-documents').label).toBe('Copy 2 Documents');
    expect(rowOf(sections, 'delete-documents').label).toBe('Delete 2 Documents');
    rowOf(sections, 'show-diff').onClick?.();
    expect(diffs).toEqual([[DOC, OTHER]]);
  });

  it('every row carries its action ID and keeps its feature ID', () => {
    const { actions, cell } = setup();
    const sections = actions.sections(cell(0, 'name', 'Alice'));
    expect(rowOf(sections, 'filter-by-value')).toMatchObject({
      actionId: 'mongodb.document.filterByValue',
      featureId: 'ctx.result.filterByValue'
    });
    expect(rowOf(sections, 'unset-field').featureId).toBe('ctx.result.unsetField');
    expect(rowOf(sections, 'copy-key').featureId).toBe('ctx.result.copyExtras');
    expect(rowOf(sections, 'clone-document').featureId).toBe('ctx.result.cloneInsert');
    expect(rowOf(sections, 'unset-all')).toMatchObject({
      actionId: 'mongodb.collection.unsetFieldAll',
      danger: true
    });
    expect(rowOf(sections, 'delete-document').danger).toBe(true);
  });
});

describe('absent and disabled rows', () => {
  it('a result that is not stored documents has no write rows', () => {
    const { actions, cell } = setup({ offersWrites: false });
    expect(ids(actions.sections(cell(0, 'name', 'Alice')))).toEqual([
      ['edit', ['filter-by-value']],
      ['copy', ['copy-value', 'copy-key', 'copy-document']],
      ['document-actions', ['select-row']]
    ]);
    expect(ids(actions.sections(actions.target('bulk', { documents: [DOC, OTHER] })))).toEqual([
      ['bulk', ['copy-documents', 'show-diff']]
    ]);
    expect(
      ids(actions.sections(actions.target('row', { row: { index: 0, document: DOC } })))
    ).toEqual([
      ['select', ['select-row']],
      ['copy', ['copy-document']]
    ]);
  });

  it('a result of no collection offers neither writes nor Filter by This Value', () => {
    const { actions, cell } = setup({ offersWrites: false, collectionName: undefined });
    expect(ids(actions.sections(cell(0, 'name', 'Alice')))[0]).toEqual([
      'copy',
      ['copy-value', 'copy-key', 'copy-document']
    ]);
  });

  it('a write that cannot go now is disabled with the reason; a copy is not', () => {
    const { actions, cell, handlers } = setup({
      authority: { ok: false, reason: RERUN_TO_EDIT }
    });
    const sections = actions.sections(cell(0, 'name', 'Alice'));
    for (const id of ['clone-document', 'edit-document', 'delete-document', 'unset-this']) {
      expect(rowOf(sections, id)).toMatchObject({ disabled: true, disabledReason: RERUN_TO_EDIT });
    }
    expect(rowOf(sections, 'copy-value').disabled).toBeUndefined();
    rowOf(sections, 'delete-document').onClick?.();
    expect(handlers.handleDeleteDocument).not.toHaveBeenCalled();
  });

  it('one _id rule: a document with none cannot be edited or deleted, but can be cloned', () => {
    const { actions, cell } = setup();
    const sections = actions.sections(cell(2, 'name', 'orphan', NO_ID));
    expect(rowOf(sections, 'edit-document')).toMatchObject({ disabledReason: NO_DOCUMENT_ID });
    expect(rowOf(sections, 'delete-document')).toMatchObject({ disabledReason: NO_DOCUMENT_ID });
    expect(rowOf(sections, 'unset-this')).toMatchObject({ disabledReason: NO_DOCUMENT_ID });
    expect(rowOf(sections, 'clone-document').disabled).toBeUndefined();
    // An `_id` of any type counts: a string, 0, a Decimal128.
    for (const id of ['plain', 0, { $numberDecimal: '1.5' }]) {
      const document = { _id: id, name: 'x' };
      const any = setup({ value: [document] });
      const rows = any.actions.sections(any.cell(0, 'name', 'x', document));
      expect(rowOf(rows, 'delete-document').disabled).toBeUndefined();
    }
  });

  it('a bulk delete needs every _id: one missing disables it with the reason', () => {
    const { actions } = setup();
    const sections = actions.sections(actions.target('bulk', { documents: [DOC, NO_ID] }));
    expect(rowOf(sections, 'delete-documents')).toMatchObject({
      disabled: true,
      disabledReason: SELECTION_WITHOUT_ID
    });
  });

  it("Edit Value follows the inline editor's rule and shows its reason", () => {
    const { actions, cell, handlers } = setup({
      editRefusal: (path) => (path === 'doc[0].name' ? 'An edit is saving' : undefined)
    });
    const row = rowOf(actions.sections(cell(0, 'name', 'Alice')), 'edit-value');
    expect(row).toMatchObject({ disabled: true, disabledReason: 'An edit is saving' });
    row.onClick?.();
    expect(handlers.handleValueEdit).not.toHaveBeenCalled();
  });
});

describe('the dispatch runs the handler with the captured target', () => {
  it('each row calls its handler', async () => {
    const { actions, cell, handlers, copies, selection } = setup();
    const target = cell(0, 'name', 'Alice');
    const click = (id: string) => rowOf(actions.sections(target), id).onClick?.();

    click('edit-value');
    expect(handlers.handleValueEdit).toHaveBeenCalledWith('doc[0].name', 'Alice');
    click('filter-by-value');
    expect(handlers.handleFilterByValue).toHaveBeenCalledWith('name', 'Alice');
    click('unset-this');
    expect(handlers.handleUnsetField).toHaveBeenCalledWith(DOC, 'name');
    click('unset-all');
    expect(handlers.handleUnsetFieldAll).toHaveBeenCalledWith('name');
    click('clone-document');
    expect(handlers.handleCloneDocument).toHaveBeenCalledWith(0, DOC);
    click('edit-document');
    expect(handlers.handleEditDocument).toHaveBeenCalledWith(0, DOC);
    await click('delete-document');
    expect(handlers.handleDeleteDocument).toHaveBeenCalledWith(0, DOC);
    click('select-row');
    expect(selection.selected.peek().has(0)).toBe(true);

    await click('copy-value');
    await click('copy-key');
    await click('copy-document');
    expect(copies).toEqual([
      { text: 'Alice', success: 'Value copied to clipboard' },
      { text: 'name', success: 'Key copied to clipboard' },
      { text: JSON.stringify(DOC, null, 2), success: 'Document copied to clipboard' }
    ]);
  });

  it('Edit Field in New Tab, Copy Path and Insert take the field and the row', () => {
    const { actions, handlers, copies } = setup();
    const target = actions.target('field', {
      row: { index: 0, document: DOC },
      field: { path: 'meta', editPath: 'doc[0].meta', key: 'meta', value: DOC.meta, complex: true }
    });
    rowOf(actions.sections(target), 'edit-field').onClick?.();
    expect(handlers.handleEditField).toHaveBeenCalledWith(DOC, 'meta', DOC.meta);
    rowOf(actions.sections(target), 'copy-path').onClick?.();
    expect(copies.at(-1)).toEqual({ text: 'meta', success: 'Path copied to clipboard' });
    rowOf(actions.sections(target), 'insert-document').onClick?.();
    expect(handlers.handleInsertDocument).toHaveBeenCalledWith(0, DOC);
  });

  it('the bulk rows copy, diff and delete the captured documents', async () => {
    const { actions, handlers, copies, diffs, selection } = setup();
    selection.replace([0, 1]);
    const sections = actions.sections(actions.target('bulk', { documents: [DOC, OTHER] }));
    await rowOf(sections, 'copy-documents').onClick?.();
    expect(copies.at(-1)).toEqual({
      text: JSON.stringify([DOC, OTHER], null, 2),
      success: 'Copied 2 documents'
    });
    rowOf(sections, 'show-diff').onClick?.();
    expect(diffs).toEqual([[DOC, OTHER]]);
    await rowOf(sections, 'delete-documents').onClick?.();
    expect(handlers.handleDeleteDocuments).toHaveBeenCalledWith([DOC, OTHER]);
    expect(selection.count.peek()).toBe(0);
  });

  it("the bar's delete clears the selection when it deletes", async () => {
    const { actions, selection } = setup();
    selection.replace([0, 1]);
    await actions.deleteSelection([DOC, OTHER]);
    expect(selection.count.peek()).toBe(0);
  });

  it('a refused bulk delete keeps the selection', async () => {
    const { actions, handlers, selection } = setup();
    handlers.handleDeleteDocuments.mockResolvedValue({ deleted: false });
    selection.replace([0, 1]);
    await actions.deleteSelection([DOC, OTHER]);
    expect(selection.count.peek()).toBe(2);
  });
});

describe('a menu binds its result', () => {
  it('a row taken after a new result runs nothing', () => {
    const { actions, cell, handlers, generation } = setup();
    const sections = actions.sections(cell(0, 'name', 'Alice'));
    generation.set('op-2');
    rowOf(sections, 'edit-document').onClick?.();
    expect(handlers.handleEditDocument).not.toHaveBeenCalled();
  });

  it('a row whose position now holds another document runs nothing', () => {
    const { actions, cell, handlers, resultValue } = setup();
    const sections = actions.sections(cell(0, 'name', 'Alice'));
    resultValue.set([OTHER, DOC]);
    rowOf(sections, 'edit-document').onClick?.();
    expect(handlers.handleEditDocument).not.toHaveBeenCalled();
    expect(actions.isLive(cell(0, 'name', 'Alice'))).toBe(false);
  });

  it('a document an edit patched stays the same row: it keeps its _id', () => {
    const { actions, cell, handlers, resultValue } = setup();
    const sections = actions.sections(cell(0, 'name', 'Alice'));
    resultValue.set([{ ...DOC, name: 'Changed' }, OTHER, NO_ID]);
    rowOf(sections, 'edit-document').onClick?.();
    expect(handlers.handleEditDocument).toHaveBeenCalledWith(0, DOC);
  });

  it('a document with no _id is the same object until a patch replaces it', () => {
    const { actions, cell, resultValue } = setup();
    const target = cell(2, 'name', 'orphan', NO_ID);
    expect(actions.isLive(target)).toBe(true);
    resultValue.set([DOC, OTHER, { ...NO_ID }]);
    expect(actions.isLive(target)).toBe(false);
  });

  it('a bulk target needs only its generation', () => {
    const { actions, generation } = setup();
    const target: ResultMenuTarget = actions.target('bulk', { documents: [DOC] });
    expect(actions.isLive(target)).toBe(true);
    generation.set('op-2');
    expect(actions.isLive(target)).toBe(false);
  });

  it('the one document of a findOne result is at position 0', () => {
    const { actions, cell } = setup({ value: DOC });
    expect(actions.isLive(cell(0, 'name', 'Alice'))).toBe(true);
    expect(actions.isLive(cell(1, 'name', 'Alice'))).toBe(false);
  });
});

describe('the right-click rule', () => {
  it('outside a non-empty selection, the clicked row becomes the selection', () => {
    const { actions, selection } = setup();
    selection.replace([1]);
    selection.setAnchor(1);
    actions.selectForMenu(0);
    expect([...selection.selected.peek()]).toEqual([0]);
    expect(selection.anchor.peek()).toBeNull();
  });

  it('inside the selection, and with none, nothing changes', () => {
    const { actions, selection } = setup();
    actions.selectForMenu(0);
    expect(selection.count.peek()).toBe(0);
    selection.replace([0, 1]);
    actions.selectForMenu(1);
    expect([...selection.selected.peek()]).toEqual([0, 1]);
  });
});

describe('Copy Value copies the exact text', () => {
  it('an object copies its Extended JSON with the exact types', async () => {
    const docs = [{ _id: 'e', meta: { n: 2, big: 9007199254740992 } }];
    indexExactTypes(docs, [
      { path: [0, 'meta', 'n'], type: 'double' },
      { path: [0, 'meta', 'big'], type: 'long', value: '9007199254740993' }
    ]);
    const { actions, copies } = setup({ value: docs });
    const target = actions.target('node', {
      row: { index: 0, document: docs[0]! },
      field: {
        path: 'meta',
        editPath: 'doc[0].meta',
        key: 'meta',
        value: docs[0]!.meta,
        complex: true
      }
    });
    await rowOf(actions.sections(target), 'copy-value').onClick?.();
    expect(JSON.parse(copies[0]!.text)).toEqual({
      n: { $numberDouble: '2.0' },
      big: { $numberLong: '9007199254740993' }
    });
  });

  it('a Long copies its digits, a UUID its text', async () => {
    const docs = [
      {
        _id: 'e',
        big: 9007199254740992,
        id: { $binary: { base64: 'AAECAwQFBgcICQoLDA0ODw==', subType: '04' } }
      }
    ];
    indexExactTypes(docs, [{ path: [0, 'big'], type: 'long', value: '9007199254740993' }]);
    const { actions, cell, copies } = setup({ value: docs });
    await rowOf(actions.sections(cell(0, 'big', docs[0]!.big, docs[0])), 'copy-value').onClick?.();
    await rowOf(actions.sections(cell(0, 'id', docs[0]!.id, docs[0])), 'copy-value').onClick?.();
    expect(copies.map((copy) => copy.text)).toEqual([
      '9007199254740993',
      '00010203-0405-0607-0809-0a0b0c0d0e0f'
    ]);
  });
});

describe('the selection bar (one path with the bulk menu)', () => {
  it('copies and diffs through the same rows', () => {
    const { actions, copies, diffs } = setup();
    actions.copySelection([DOC]);
    expect(copies.at(-1)?.success).toBe('Copied 1 document');
    actions.showDiff([DOC, OTHER]);
    expect(diffs).toEqual([[DOC, OTHER]]);
    expect(actions.offersWrites()).toBe(true);
  });
});
