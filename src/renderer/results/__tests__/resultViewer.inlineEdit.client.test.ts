/**
 * The inline-edit machine driven directly, for the half `resultViewer.controller.client.test.ts`
 * cannot reach.
 *
 * That file drives `handleSaveAndClose` through the controller and asserts on the SPY: its
 * `cache.current` starts `undefined`, so every `updateResultValue` updater takes the
 * `oldTab?.type !== 'query'` early return and the path-walk underneath never executes. The same
 * goes for the rollback capture, which reads `tab.result.value` and walks it segment by segment.
 * Both walks WRITE INTO the document the user is looking at.
 *
 * So this file seeds a real cache and asserts on the patched document. The case it exists for: a
 * nested array. The TreeView addresses an element of an array of arrays as `matrix[0][1]`, and
 * `expandPathSegments` must expand every `[…]` group. If it expanded only the last one, the walk
 * would look up a key called `matrix[0]`, which no document has, while the `$set` (built by
 * `extractFieldPath`) reached Mongo: the toast would say "Saved" and the table would show the old
 * value until the next run.
 */

import { type Ctx, effect, signal } from '@kontsedal/olas-core';
import {
  CARRIAGE_RETURN_TEXT,
  createResultViewerInlineEdit,
  EDIT_SAVING,
  editedCell,
  OPEN_EDIT_CHANGED,
  RESULT_NOT_EDITABLE,
  type ResultViewerInlineEditCollaborators
} from '@renderer/results/resultViewer.inlineEdit';
import {
  NO_COLLECTION,
  NO_DOCUMENT_ID,
  RESULT_CHANGED,
  type WriteAuthority
} from '@renderer/results/resultViewer.source';
import { ResultType } from '@renderer/results/values/resultTypes';
import type { ConnectionData } from '@shared/connectionTypes';
import type { QueryTab } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

type ToastOpts = { detail?: string } | number | undefined;
const detailOf = (o: ToastOpts) => (typeof o === 'object' ? o?.detail : undefined);

const FLAT_DOC = { _id: { $oid: '507f1f77bcf86cd799439011' }, name: 'Alice', age: 30 };
const NESTED_DOC = {
  _id: { $oid: '507f1f77bcf86cd799439012' },
  address: { city: 'Kyiv', zip: '01001' },
  tags: ['a', 'b'],
  matrix: [
    [1, 2],
    [3, 4]
  ],
  rows: [{ items: [10, 20] }]
};
const NO_ID_DOC = { name: 'orphan' };

type Run = (vars: {
  connectionId: string;
  dbName: string;
  configRevision: number;
  code: string;
  confirmed: boolean;
}) => Promise<{ success: boolean; error?: string; result?: unknown }>;

function setup(
  options: {
    docs?: unknown[];
    collectionName?: string | undefined;
    resultType?: ResultType;
    writeProtection?: ConnectionData['writeProtection'];
    confirmAnswer?: boolean;
    /** Runs while the write-protection confirm is open: the user acts behind the dialog. */
    duringConfirm?: () => void;
    run?: Run;
  } = {}
) {
  const docs = options.docs ?? [structuredClone(FLAT_DOC)];
  const tab = {
    id: 'tab1',
    type: 'query',
    title: 'Test',
    connectionId: 'conn1',
    dbName: 'shop',
    order: 0,
    code: 'db.users.find()',
    result: { value: docs, collectionName: 'users', source: { operationId: 'op-1' } }
  } as unknown as QueryTab;

  /** The result cache, seeded — the piece the controller test leaves `undefined`. */
  const cache = { current: tab };
  const patches: unknown[] = [];

  const toasts: { level: string; message: string; detail?: string }[] = [];
  const logs: string[] = [];
  const confirmAsked: { title: string; message: string; protection?: unknown }[] = [];
  const suppressed: boolean[] = [];

  const run = vi.fn(
    options.run ??
      (async () => ({ success: true }) as { success: boolean; error?: string; result?: unknown })
  );

  const ctx = {
    effect: (fn: () => void) => {
      effect(fn);
    },
    deps: {
      log: {
        debug: () => {},
        info: () => {},
        warn: (message: string) => logs.push(message),
        error: () => {}
      },
      toast: {
        success: (message: string, o?: ToastOpts) =>
          toasts.push({ level: 'success', message, detail: detailOf(o) }),
        error: (message: string, o?: ToastOpts) =>
          toasts.push({ level: 'error', message, detail: detailOf(o) }),
        info: (message: string, o?: ToastOpts) =>
          toasts.push({ level: 'info', message, detail: detailOf(o) }),
        warning: (message: string, o?: ToastOpts) =>
          toasts.push({ level: 'warning', message, detail: detailOf(o) })
      },
      confirm: {
        ask: async (opts: { title: string; message: string; protection?: unknown }) => {
          confirmAsked.push({
            title: opts.title,
            message: opts.message,
            protection: opts.protection
          });
          options.duringConfirm?.();
          return options.confirmAnswer ?? true;
        }
      }
    }
  } as unknown as Ctx;

  const collectionName = 'collectionName' in options ? options.collectionName : 'users';
  /** The write target: the result's source. */
  const writeAuthority = signal<WriteAuthority>(
    collectionName
      ? {
          ok: true,
          target: {
            connectionId: 'conn1',
            dbName: 'shop',
            configRevision: 1,
            collectionName,
            connectionName: 'Local',
            writeProtection: options.writeProtection
          }
        }
      : { ok: false, reason: NO_COLLECTION }
  );
  const generation = signal('op-1');
  const resultValue = signal<unknown>(docs);
  const collaborators: ResultViewerInlineEditCollaborators = {
    resultValue,
    resultType: signal(options.resultType ?? ResultType.DOCUMENTS_LIST),
    generation,
    writeAuthority,
    applyResultPatch: (updater) => {
      patches.push(updater);
      cache.current = updater(cache.current as never) as QueryTab;
      resultValue.set((cache.current.result as { value: unknown }).value);
    },
    setSuppressViewReset: (next) => suppressed.push(next),
    executeGeneratedMutation: { run: run as never }
  };

  const edit = createResultViewerInlineEdit(ctx, collaborators);
  /** The documents the cache now holds, after any patches. */
  const cachedDocs = () => (cache.current.result as { value: unknown[] }).value;
  const cached = () => cachedDocs()[0] as Record<string, unknown>;

  return {
    edit,
    cache,
    cached,
    cachedDocs,
    patches,
    toasts,
    logs,
    confirmAsked,
    suppressed,
    run,
    generation,
    writeAuthority,
    resultValue
  };
}

const codeOf = (run: ReturnType<typeof vi.fn>) => (run.mock.calls[0]![0] as { code: string }).code;

describe('inline edit — opening the editor', () => {
  it('refuses a result type that cannot be edited, and says why', () => {
    const { edit, toasts } = setup({ resultType: ResultType.EXPLAIN_RESULT });
    edit.handleValueEdit('doc[0].name', 'Alice');
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts).toEqual([
      { level: 'info', message: 'Editing unavailable', detail: RESULT_NOT_EDITABLE }
    ]);
  });

  it('explains itself when the query spans several collections', () => {
    const { edit, toasts } = setup({ collectionName: undefined });
    edit.handleValueEdit('doc[0].name', 'Alice');
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts).toEqual([
      { level: 'info', message: 'Editing unavailable', detail: NO_COLLECTION }
    ]);
  });

  it('refuses a document with no _id, and says why', () => {
    const { edit, toasts, logs } = setup({ docs: [NO_ID_DOC] });
    edit.handleValueEdit('doc[0].name', 'orphan');
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts).toEqual([
      { level: 'info', message: 'Editing unavailable', detail: NO_DOCUMENT_ID }
    ]);
    expect(logs).toEqual([]);
  });

  it('refuses a position the result does not have', () => {
    const { edit, toasts } = setup();
    edit.handleValueEdit('doc[7].name', 'Alice');
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts.at(-1)?.detail).toBe(NO_DOCUMENT_ID);
  });

  it('detects the type of the clicked value', () => {
    const { edit } = setup();
    edit.handleValueEdit('doc[0].age', 30);
    expect(edit.editingState.peek()).toMatchObject({
      path: 'doc[0].age',
      value: 30,
      originalType: 'int32',
      currentType: 'int32'
    });
  });
});

describe('inline edit — updateEditType', () => {
  const open = () => {
    const h = setup();
    h.edit.handleValueEdit('doc[0].name', 'Alice');
    return h;
  };

  it('is a no-op with no editor open', () => {
    const { edit } = setup();
    edit.updateEditType('string');
    edit.updateEditValue('x');
    expect(edit.editingState.peek()).toBeNull();
  });

  it('coerces text to a boolean by reading "true", and anything else by truthiness', () => {
    const { edit } = open();
    edit.updateEditType('boolean');
    expect(edit.editingState.peek()?.value).toBe(false); // 'Alice' is not 'true'

    edit.updateEditValue('TRUE');
    edit.updateEditType('boolean');
    expect(edit.editingState.peek()?.value).toBe(true);
  });

  it('coerces a NUMBER to a boolean by truthiness', () => {
    const h = setup();
    h.edit.handleValueEdit('doc[0].age', 30);
    h.edit.updateEditType('boolean');
    expect(h.edit.editingState.peek()?.value).toBe(true);

    h.edit.updateEditValue(0);
    h.edit.updateEditType('boolean');
    expect(h.edit.editingState.peek()?.value).toBe(false);
  });

  it('keeps a boolean unchanged when re-picking boolean', () => {
    const { edit } = open();
    edit.updateEditValue(true);
    edit.updateEditType('boolean');
    expect(edit.editingState.peek()?.value).toBe(true);
  });

  it('turns an unparseable value into "now" when switching to date', () => {
    const { edit } = open();
    edit.updateEditType('date');
    const value = edit.editingState.peek()?.value as string;
    // 'Alice' is not a date, so the editor offers the current instant rather than an error.
    expect(Number.isNaN(new Date(value).getTime())).toBe(false);
    expect(edit.editingState.peek()?.error).toBeUndefined();
  });

  it('offers "now" when switching an EMPTY value to date', () => {
    const { edit } = open();
    edit.updateEditValue('');
    edit.updateEditType('date');
    const value = edit.editingState.peek()?.value as string;
    expect(Number.isNaN(new Date(value).getTime())).toBe(false);
  });

  it('normalises a parseable date to ISO 8601', () => {
    const { edit } = open();
    edit.updateEditValue('2026-08-23');
    edit.updateEditType('date');
    expect(edit.editingState.peek()?.value).toBe('2026-08-23T00:00:00.000Z');
  });

  it('lower-cases a valid ObjectId and leaves an invalid one to the validator', () => {
    const { edit } = open();
    edit.updateEditValue('507F1F77BCF86CD799439011');
    edit.updateEditType('objectId');
    expect(edit.editingState.peek()?.value).toBe('507f1f77bcf86cd799439011');
    expect(edit.editingState.peek()?.error).toBeUndefined();

    edit.updateEditValue('nope');
    edit.updateEditType('objectId');
    expect(edit.editingState.peek()?.value).toBe('nope');
    expect(edit.editingState.peek()?.error).toContain('24 hex characters');
  });

  it('empties a value no number can be read from, and keeps one that can', () => {
    const { edit } = open();
    edit.updateEditType('int32');
    expect(edit.editingState.peek()?.value).toBe('');

    edit.updateEditValue('42');
    edit.updateEditType('long');
    expect(edit.editingState.peek()?.value).toBe('42');
  });

  it('stringifies for the text types, and turns null into empty text', () => {
    const { edit } = open();
    edit.updateEditValue(null);
    edit.updateEditType('string');
    expect(edit.editingState.peek()?.value).toBe('');

    edit.updateEditValue(42);
    edit.updateEditType('string');
    expect(edit.editingState.peek()?.value).toBe('42');
  });

  it('nulls the value when switching to null', () => {
    const { edit } = open();
    edit.updateEditType('null');
    expect(edit.editingState.peek()?.value).toBeNull();
  });
});

describe('inline edit — the optimistic patch', () => {
  it('writes a top-level field into the cached document and generates the $set', async () => {
    const { edit, cached, run, toasts, suppressed } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(cached()['name']).toBe('Bob');
    expect(codeOf(run)).toContain('"name"');
    expect(codeOf(run)).toContain('Bob');
    expect(toasts).toEqual([{ level: 'success', message: 'Saved' }]);
    // The patch lands back through the bridge and would otherwise snap the view to page 1.
    expect(suppressed).toEqual([true]);
    expect(edit.editingState.peek()).toBeNull();
  });

  it('writes through a sub-document', async () => {
    const { edit, cached, run } = setup({ docs: [structuredClone(NESTED_DOC)] });
    edit.handleValueEdit('doc[0].address.city', 'Kyiv');
    edit.updateEditValue('Lviv');
    await edit.handleSaveAndClose();

    expect((cached()['address'] as Record<string, unknown>)['city']).toBe('Lviv');
    expect(codeOf(run)).toContain('"address.city"');
  });

  it('writes into an array element', async () => {
    const { edit, cached, run } = setup({ docs: [structuredClone(NESTED_DOC)] });
    edit.handleValueEdit('doc[0].tags[1]', 'b');
    edit.updateEditValue('z');
    await edit.handleSaveAndClose();

    expect(cached()['tags']).toEqual(['a', 'z']);
    expect(codeOf(run)).toContain('"tags.1"');
  });

  it('writes into an element of a NESTED array — the walk that used to miss', async () => {
    const { edit, cached, run } = setup({ docs: [structuredClone(NESTED_DOC)] });
    edit.handleValueEdit('doc[0].matrix[0][1]', 2);
    edit.updateEditValue('9');
    await edit.handleSaveAndClose();

    // The $set was always right; the cached document is what silently went stale.
    expect(codeOf(run)).toContain('"matrix.0.1"');
    expect(cached()['matrix']).toEqual([
      [1, { $numberInt: '9' }],
      [3, 4]
    ]);
  });

  it('writes into an array inside an array of sub-documents', async () => {
    const { edit, cached, run } = setup({ docs: [structuredClone(NESTED_DOC)] });
    edit.handleValueEdit('doc[0].rows[0].items[1]', 20);
    edit.updateEditValue('21');
    await edit.handleSaveAndClose();

    expect(codeOf(run)).toContain('"rows.0.items.1"');
    expect((cached()['rows'] as { items: unknown[] }[])[0]!.items).toEqual([
      10,
      { $numberInt: '21' }
    ]);
  });

  it('stores a typed value in its Extended JSON display form', async () => {
    const { edit, cached } = setup();
    edit.handleValueEdit('doc[0].age', 30);
    edit.updateEditValue('31');
    await edit.handleSaveAndClose();
    expect(cached()['age']).toEqual({ $numberInt: '31' });
  });

  it('leaves the cache alone when the document left the result before the save', async () => {
    const { edit, cachedDocs, run, toasts, resultValue } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    // A delete patched the document out; the generation is the same.
    resultValue.set([]);
    await edit.handleSaveAndClose();
    expect(run).not.toHaveBeenCalled();
    expect(cachedDocs()[0]).toEqual(FLAT_DOC);
    expect(toasts.at(-1)).toEqual({
      level: 'warning',
      message: 'The edit was not saved',
      detail: 'The document is no longer in the result'
    });
  });
});

describe('inline edit — refusals', () => {
  it('keeps the editor open, with its message, when the conversion refuses', async () => {
    const { edit, run, toasts } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditType('date');
    // An empty date passes the live validator and is refused only by the conversion.
    edit.editingState.set({ ...edit.editingState.peek()!, value: '', error: undefined });
    await edit.handleSaveAndClose();

    expect(edit.editingState.peek()?.error).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    expect(toasts).toEqual([]);
  });

  it('keeps the edit and its text when the live validator already set an error', async () => {
    // It closed the edit before, and the typed text was lost; 1.x guarded Enter on the error.
    const { edit, run } = setup();
    edit.handleValueEdit('doc[0].age', 30);
    edit.updateEditValue('not a number');
    expect(edit.editingState.peek()?.error).toBeTruthy();
    await edit.handleSaveAndClose();

    expect(edit.editingState.peek()).toMatchObject({ value: 'not a number' });
    expect(edit.editingState.peek()?.error).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it('does nothing at all with no editor open', async () => {
    const { edit, run, patches } = setup();
    await edit.handleSaveAndClose();
    expect(run).not.toHaveBeenCalled();
    expect(patches).toEqual([]);
  });

  it('cancelEdit drops the editor without saving', async () => {
    const { edit, run } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.cancelEdit();
    expect(edit.editingState.peek()).toBeNull();
    await edit.handleSaveAndClose();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('inline edit — write protection', () => {
  const PROTECTED = { enabled: true, mode: 'all' } as unknown as ConnectionData['writeProtection'];

  it('asks before updating on a protected connection, and passes the bypass through', async () => {
    const { edit, confirmAsked, run } = setup({ writeProtection: PROTECTED });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(confirmAsked).toHaveLength(1);
    // The connection is in the STRUCTURED scope now, not in the sentence — `ConfirmProvider`
    // draws it as a labelled strip. See `ConfirmProtection`.
    expect(confirmAsked[0]!.protection).toMatchObject({ connectionName: 'Local' });
    expect(run.mock.calls[0]?.[0]).toMatchObject({ confirmed: true });
  });

  it('saves nothing when the user declines', async () => {
    const { edit, cached, run, patches } = setup({
      writeProtection: PROTECTED,
      confirmAnswer: false
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(run).not.toHaveBeenCalled();
    expect(patches).toEqual([]);
    expect(cached()['name']).toBe('Alice');
    expect(edit.editingState.peek()).toBeNull();
  });

  it('does not ask on an unprotected connection', async () => {
    const { edit, confirmAsked, run } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(confirmAsked).toEqual([]);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ confirmed: false });
  });
});

describe('inline edit — the anchored editor', () => {
  it('keeps the opening value, and stays open with Save busy until the write answers', async () => {
    let answer: (value: { success: boolean }) => void = () => {};
    const { edit, toasts } = setup({
      run: () => new Promise((resolve) => (answer = resolve))
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    expect(edit.editingState.peek()).toMatchObject({ value: 'Alice', originalValue: 'Alice' });
    edit.updateEditValue('Bob');
    const saving = edit.handleSaveAndClose();
    await Promise.resolve();
    await Promise.resolve();
    expect(edit.isSaving.peek()).toBe(true);
    expect(edit.editingState.peek()).toMatchObject({ value: 'Bob' });
    answer({ success: true });
    await saving;
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts.at(-1)).toMatchObject({ message: 'Saved' });
  });

  it('a second Save while the first write runs sends nothing', async () => {
    // Before the fix each Save sent a write; a first write that failed after the second landed
    // put the old value back in the result while the database held the new one.
    let answer: (value: { success: boolean; error?: string }) => void = () => {};
    const { edit, run, cached } = setup({
      run: () => new Promise((resolve) => (answer = resolve))
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    const first = edit.handleSaveAndClose();
    await Promise.resolve();
    expect(edit.isSaving.peek()).toBe(true);
    await edit.handleSaveAndClose();
    expect(run).toHaveBeenCalledOnce();
    answer({ success: false, error: 'network' });
    await first;
    expect(cached()['name']).toBe('Alice');
    expect(edit.editingState.peek()).toMatchObject({ value: 'Bob', writeError: 'network' });
  });

  it('the value, its type and its box stay as sent while the write runs', async () => {
    // Before the fix typing after Save was taken, and the write's success then closed the edit
    // and threw it away.
    let answer: (value: { success: boolean }) => void = () => {};
    const { edit, run, cached } = setup({
      run: () => new Promise((resolve) => (answer = resolve))
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    const saving = edit.handleSaveAndClose();
    await Promise.resolve();
    expect(edit.isSaving.peek()).toBe(true);
    edit.updateEditValue('Carol');
    edit.updateEditType('int32');
    edit.growEdit();
    expect(edit.editingState.peek()).toMatchObject({ value: 'Bob', currentType: 'string' });
    expect(edit.editingState.peek()?.expanded).toBeUndefined();
    answer({ success: true });
    await saving;
    expect(cached()['name']).toBe('Bob');
    expect(edit.editingState.peek()).toBeNull();
    expect(run).toHaveBeenCalledOnce();
  });

  it('a change made behind the confirm stays open, over the saved value', async () => {
    let edit!: ReturnType<typeof setup>['edit'];
    const h = setup({
      writeProtection: {
        enabled: true,
        mode: 'all'
      } as unknown as ConnectionData['writeProtection'],
      duringConfirm: () => edit.updateEditValue('Carol')
    });
    edit = h.edit;
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();
    expect(h.cached()['name']).toBe('Bob');
    expect(edit.editingState.peek()).toMatchObject({ value: 'Carol', originalValue: 'Bob' });
    expect(h.toasts.at(-1)).toMatchObject({ message: 'Saved' });
  });

  it('Save after a refused write tries again with the same value', async () => {
    // Before the fix the refusal sat in `error`, and the next Save closed the edit with no write.
    let calls = 0;
    const { edit, run, toasts } = setup({
      run: async () =>
        calls++ === 0 ? { success: false, error: 'E11000 duplicate key' } : { success: true }
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();
    expect(edit.editingState.peek()).toMatchObject({
      value: 'Bob',
      writeError: 'E11000 duplicate key'
    });
    await edit.handleSaveAndClose();
    expect(run).toHaveBeenCalledTimes(2);
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts.at(-1)).toMatchObject({ message: 'Saved' });
  });

  it('a typed change clears a refused write', async () => {
    const { edit } = setup({ run: async () => ({ success: false, error: 'not authorized' }) });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();
    expect(edit.editingState.peek()?.writeError).toBe('not authorized');
    edit.updateEditValue('Bobby');
    expect(edit.editingState.peek()?.writeError).toBeUndefined();
  });

  it('a new result during a write says only how the write ended', async () => {
    // Before the fix it said "The edit was not saved" and then "Saved".
    let answer: (value: { success: boolean }) => void = () => {};
    const { edit, toasts, generation } = setup({
      run: () => new Promise((resolve) => (answer = resolve))
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    const saving = edit.handleSaveAndClose();
    await Promise.resolve();
    generation.set('op-2');
    expect(edit.editingState.peek()).toBeNull();
    answer({ success: true });
    await saving;
    expect(toasts.map((t) => `${t.level}:${t.message}`)).toEqual(['success:Saved']);
  });

  it('a new result with no write running still says the edit was not saved', () => {
    const { edit, toasts, generation } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    generation.set('op-2');
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts.map((t) => t.message)).toEqual(['The edit was not saved']);
  });

  it('a new edit does not replace a changed one, and asks for a look', () => {
    // Before the fix the second click opened the new edit and the typed text was lost.
    const { edit, toasts, run } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('unsaved name');
    edit.handleValueEdit('doc[0].age', 30);
    expect(edit.editingState.peek()).toMatchObject({ path: 'doc[0].name', value: 'unsaved name' });
    expect(edit.attention.peek()).toBe(1);
    expect(toasts.at(-1)).toMatchObject({ detail: OPEN_EDIT_CHANGED });
    expect(run).not.toHaveBeenCalled();
    // The same value again keeps its text; an unchanged edit gives way to the new one.
    edit.handleValueEdit('doc[0].name', 'Alice');
    expect(edit.editingState.peek()).toMatchObject({ value: 'unsaved name' });
    edit.updateEditValue('Alice');
    edit.handleValueEdit('doc[0].age', 30);
    expect(edit.editingState.peek()?.path).toBe('doc[0].age');
  });

  it('refuses a String with a carriage return', () => {
    const { edit, toasts } = setup({ docs: [{ ...structuredClone(FLAT_DOC), note: 'a\r\nb' }] });
    edit.handleValueEdit('doc[0].note', 'a\r\nb');
    expect(edit.editingState.peek()).toBeNull();
    expect(toasts.at(-1)).toMatchObject({ detail: CARRIAGE_RETURN_TEXT });
    edit.handleValueEdit('doc[0].name', 'Alice');
    expect(edit.editingState.peek()?.path).toBe('doc[0].name');
  });

  it('a grown String is part of the edit', () => {
    const { edit } = setup();
    edit.handleValueEdit('doc[0].age', 30);
    edit.growEdit();
    expect(edit.editingState.peek()?.expanded).toBeUndefined();
    edit.cancelEdit();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.growEdit();
    expect(edit.editingState.peek()?.expanded).toBe(true);
  });

  it('an unchanged value writes nothing and asks nothing', async () => {
    const { edit, run, confirmAsked, toasts } = setup({
      writeProtection: {
        enabled: true,
        mode: 'all'
      } as unknown as ConnectionData['writeProtection']
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    await edit.handleSaveAndClose();
    expect(edit.editingState.peek()).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(confirmAsked).toHaveLength(0);
    expect(toasts).toHaveLength(0);
  });

  it('a panel dragged to a sliver cancels the open edit, writes nothing and says so', () => {
    const { edit, toasts, run } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    edit.cancelHidden();
    expect(edit.editingState.peek()).toBeNull();
    expect(run).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toMatchObject({ message: 'The edit was cancelled' });
    // With nothing open it says nothing.
    edit.cancelHidden();
    expect(toasts).toHaveLength(1);
  });
});

describe('inline edit — rollback', () => {
  it('puts the original top-level value back when the update fails', async () => {
    const { edit, cached, toasts, suppressed } = setup({
      run: async () => ({ success: false, error: 'not authorized' })
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(cached()['name']).toBe('Alice');
    // The anchored editor S5: the reason shows under the open field, not in a toast.
    expect(toasts).toEqual([]);
    expect(edit.editingState.peek()).toMatchObject({ value: 'Bob', writeError: 'not authorized' });
    // Once for the optimistic write, once for the rollback.
    expect(suppressed).toEqual([true, true]);
    expect(edit.isSaving.peek()).toBe(false);
  });

  it('puts a nested value back', async () => {
    const { edit, cached } = setup({
      docs: [structuredClone(NESTED_DOC)],
      run: async () => {
        throw new Error('socket closed');
      }
    });
    edit.handleValueEdit('doc[0].address.city', 'Kyiv');
    edit.updateEditValue('Lviv');
    await edit.handleSaveAndClose();

    expect((cached()['address'] as Record<string, unknown>)['city']).toBe('Kyiv');
  });

  it('puts a NESTED-ARRAY element back', async () => {
    // `run` fires after the optimistic patch, so it is the only place the mid-flight state can
    // be read — and reading it is what makes this a rollback case rather than a walk that
    // silently did nothing in both directions.
    let midFlight: unknown;
    const h = setup({ docs: [structuredClone(NESTED_DOC)] });
    h.run.mockImplementation(async () => {
      midFlight = structuredClone(h.cached()['matrix']);
      return { success: false };
    });
    h.edit.handleValueEdit('doc[0].matrix[1][0]', 3);
    h.edit.updateEditValue('99');
    await h.edit.handleSaveAndClose();

    expect(midFlight).toEqual([
      [1, 2],
      [{ $numberInt: '99' }, 4]
    ]);
    expect(h.cached()['matrix']).toEqual([
      [1, 2],
      [3, 4]
    ]);
  });

  it('rolls back to undefined when the original path walked into nothing', async () => {
    // `address` exists but `address.missing.deep` does not: the walk hits a primitive/absent
    // segment and gives up, so there is no original value to restore.
    const { edit, cached } = setup({
      docs: [structuredClone(NESTED_DOC)],
      run: async () => ({ success: false, error: 'nope' })
    });
    edit.handleValueEdit('doc[0].address.zip.deep', undefined);
    edit.updateEditValue('x');
    await edit.handleSaveAndClose();

    const address = cached()['address'] as Record<string, unknown>;
    expect(address['zip']).toBe('01001');
  });

  it('gives up on an array segment that is not a number', async () => {
    const { edit, cached } = setup({
      docs: [structuredClone(NESTED_DOC)],
      run: async () => ({ success: false })
    });
    edit.handleValueEdit('doc[0].tags.oops', 'a');
    edit.updateEditValue('x');
    await edit.handleSaveAndClose();

    // Neither the optimistic write nor the rollback can address it, so it stays as it was.
    expect(cached()['tags']).toEqual(['a', 'b']);
  });
});

describe('the editor keeps the document it opened on', () => {
  it('saves to the _id it opened on, not to the document now at the position', async () => {
    const other = { _id: 'other', name: 'Other' };
    const { edit, run, resultValue, cache, cachedDocs } = setup({
      docs: [{ _id: 'mine', name: 'Mine' }, other]
    });
    edit.handleValueEdit('doc[0].name', 'Mine');
    edit.updateEditValue('Changed');
    // A patch moved the document: the save finds it by its `_id`.
    resultValue.set([other, { _id: 'mine', name: 'Mine' }]);
    cache.current = {
      ...cache.current,
      result: { ...cache.current.result, value: [other, { _id: 'mine', name: 'Mine' }] }
    } as never;
    await edit.handleSaveAndClose();

    expect(codeOf(run)).toContain(`updateOne({ _id: "mine" }`);
    // The optimistic patch wrote the document where it is now, not at its old position.
    expect(cachedDocs()).toEqual([other, { _id: 'mine', name: 'Changed' }]);
  });

  it('keeps a string _id of 24 hex digits a string', async () => {
    const hex = '0123456789abcdef01234567';
    const { edit, run } = setup({ docs: [{ _id: hex, name: 'Hex' }] });
    edit.handleValueEdit('doc[0].name', 'Hex');
    edit.updateEditValue('Changed');
    await edit.handleSaveAndClose();

    expect(codeOf(run)).toContain(`{ _id: "${hex}" }`);
    expect(codeOf(run)).not.toContain('ObjectId(');
  });

  it('builds the filter of a Decimal128 or a UUID _id from the value', async () => {
    const { edit, run } = setup({
      docs: [{ _id: { $numberDecimal: '12.5' }, name: 'Dec' }]
    });
    edit.handleValueEdit('doc[0].name', 'Dec');
    edit.updateEditValue('Changed');
    await edit.handleSaveAndClose();

    expect(codeOf(run)).toContain('Decimal128("12.5")');
  });

  it('writes to the result source, at its revision', async () => {
    const { edit, run } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(run.mock.calls[0]?.[0]).toMatchObject({
      connectionId: 'conn1',
      dbName: 'shop',
      configRevision: 1
    });
  });

  it('closes an open editor when the result changes, and says so', () => {
    const { edit, generation, toasts } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    expect(edit.editingState.peek()).not.toBeNull();

    generation.set('op-2');

    expect(edit.editingState.peek()).toBeNull();
    expect(toasts.at(-1)).toEqual({
      level: 'info',
      message: 'The edit was not saved',
      detail: RESULT_CHANGED
    });
  });

  it('a new result does nothing with no editor open', () => {
    const { generation, toasts } = setup();
    generation.set('op-2');
    expect(toasts).toEqual([]);
  });

  it('refuses a save when the write target changed since the editor opened', async () => {
    const { edit, run, toasts, writeAuthority } = setup();
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    writeAuthority.set({
      ok: false,
      reason: 'The connection changed. Run the query again to edit'
    });
    await edit.handleSaveAndClose();

    expect(run).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toEqual({
      level: 'warning',
      message: 'The edit was not saved',
      detail: 'The connection changed. Run the query again to edit'
    });
    expect(edit.editingState.peek()).toBeNull();
  });

  it('refuses a save when a run landed while the protection confirm was open', async () => {
    const PROTECTED = {
      enabled: true,
      mode: 'all'
    } as unknown as ConnectionData['writeProtection'];
    const h = setup({ writeProtection: PROTECTED });
    h.edit.handleValueEdit('doc[0].name', 'Alice');
    h.edit.updateEditValue('Bob');
    const saving = h.edit.handleSaveAndClose();
    // The editor stays bound while the dialog is open; the run lands under it.
    h.generation.set('op-2');
    await saving;

    expect(h.run).not.toHaveBeenCalled();
    expect(h.cached()['name']).toBe('Alice');
  });

  it('reports a save that matched no document and puts the value back', async () => {
    const { edit, cached, toasts } = setup({
      run: async () => ({ success: true, result: { matchedCount: 0, modifiedCount: 0 } })
    });
    edit.handleValueEdit('doc[0].name', 'Alice');
    edit.updateEditValue('Bob');
    await edit.handleSaveAndClose();

    expect(cached()['name']).toBe('Alice');
    // The anchored editor S5: the reason shows under the open field, not in a toast.
    expect(toasts).toEqual([]);
    expect(edit.editingState.peek()?.writeError).toBe('No document matched the _id');
  });

  it('edits the one document of a findOne result, whose paths have no doc prefix', async () => {
    const single = { _id: 'one', name: 'One' };
    const h = setup({ docs: [], resultType: ResultType.SINGLE_DOCUMENT });
    h.cache.current = {
      ...h.cache.current,
      result: { value: single, collectionName: 'users', source: { operationId: 'op-1' } }
    } as unknown as QueryTab;
    h.resultValue.set(single);
    h.edit.handleValueEdit('.name', 'One');
    h.edit.updateEditValue('Changed');
    await h.edit.handleSaveAndClose();

    expect(codeOf(h.run)).toContain(`updateOne({ _id: "one" }`);
    // The path loses its leading dot: the field is `name`.
    expect(codeOf(h.run)).toContain(`{ $set: { "name": "Changed" } }`);
    expect((h.cache.current.result as { value: Record<string, unknown> }).value['name']).toBe(
      'Changed'
    );
  });

  it('refuses a second edit while one saves', async () => {
    let finish: (value: { success: boolean }) => void = () => {};
    const h = setup({
      run: () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    });
    h.edit.handleValueEdit('doc[0].name', 'Alice');
    h.edit.updateEditValue('Bob');
    const saving = h.edit.handleSaveAndClose();
    expect(h.edit.isSaving.peek()).toBe(true);
    expect(h.edit.editRefusal('doc[0].age')).toBe(EDIT_SAVING);
    finish({ success: true });
    await saving;
    expect(h.edit.editRefusal('doc[0].age')).toBeUndefined();
  });

  it('a single document has no position other than 0', () => {
    const single = { _id: 'one', name: 'One' };
    const h = setup({ docs: [], resultType: ResultType.SINGLE_DOCUMENT });
    h.resultValue.set(single);
    expect(h.edit.editRefusal('doc[5].name')).toBe(NO_DOCUMENT_ID);
    expect(h.edit.editRefusal('doc[0].name')).toBeUndefined();
  });

  it('writes nothing when the single document was replaced under the editor', async () => {
    const h = setup({ docs: [], resultType: ResultType.SINGLE_DOCUMENT });
    h.resultValue.set({ _id: 'one', name: 'One' });
    h.edit.handleValueEdit('.name', 'One');
    h.edit.updateEditValue('Changed');
    h.resultValue.set({ _id: 'other', name: 'Other' });
    await h.edit.handleSaveAndClose();
    expect(h.run).not.toHaveBeenCalled();
    expect(h.toasts.at(-1)?.detail).toBe('The document is no longer in the result');
  });

  it('a failed save leaves alone the rows of a run that landed during it', async () => {
    const h = setup({ docs: [structuredClone(FLAT_DOC)] });
    // The new run holds the same document, read again: its row must keep the new read.
    const landed = { ...FLAT_DOC, name: 'Carol' };
    h.run.mockImplementation(async () => {
      h.cache.current = {
        ...h.cache.current,
        result: { value: [landed], collectionName: 'users', source: { operationId: 'op-2' } }
      } as never;
      h.resultValue.set([landed]);
      h.generation.set('op-2');
      return { success: false, error: 'boom' };
    });
    h.edit.handleValueEdit('doc[0].name', 'Alice');
    h.edit.updateEditValue('Bob');
    await h.edit.handleSaveAndClose();
    expect(h.cachedDocs()).toEqual([landed]);
  });

  it('rolls back an edit of the _id itself, whose key the edit changed', async () => {
    const h = setup({ docs: [structuredClone(FLAT_DOC)], run: async () => ({ success: false }) });
    h.edit.handleValueEdit('doc[0]._id', FLAT_DOC._id);
    h.edit.updateEditValue('0123456789abcdef01234567');
    await h.edit.handleSaveAndClose();
    expect(h.cached()['_id']).toEqual(FLAT_DOC._id);
  });
});

describe('editedCell', () => {
  it('names the document and the top-level column an edit path writes to', () => {
    expect(editedCell('doc[3].meta.tier')).toEqual({ index: 3, column: 'meta' });
    expect(editedCell('doc[0].items[2].sku')).toEqual({ index: 0, column: 'items' });
    expect(editedCell('doc[1].name')).toEqual({ index: 1, column: 'name' });
    expect(editedCell('.name')).toEqual({ index: undefined, column: 'name' });
    expect(editedCell(null)).toBeNull();
  });
});
