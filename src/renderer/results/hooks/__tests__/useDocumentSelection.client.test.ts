import { useValue } from '@kontsedal/olas-react';
import {
  createDocumentSelection,
  type DocumentSelectionHandle,
  type DocumentSelectionState
} from '@renderer/results/documentSelection';
import {
  type UseDocumentSelectionOptions,
  useDocumentSelection
} from '@renderer/results/hooks/useDocumentSelection';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import { act, renderHook } from '@testing-library/react';
import { fakeResultActions, WRITABLE } from '@tests/helpers/client/fakeResultActions';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const DOCS = [{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }, { _id: 'd' }];

const options = (over: Partial<UseDocumentSelectionOptions> = {}): UseDocumentSelectionOptions => ({
  // Identity ordering: visual order === document index (the Tree's case).
  resolveRange: (from, to) => {
    const [low, high] = from <= to ? [from, to] : [to, from];
    const out: number[] = [];
    for (let i = low; i <= high; i++) out.push(i);
    return out;
  },
  // Overridden by `renderSelection` on every call; present so the factory type-checks alone.
  state: undefined as unknown as DocumentSelectionHandle,
  pageDocumentIndices: [0, 1, 2, 3],
  getSelectedDocs: (selected) => DOCS.filter((_, i) => selected.has(i)),
  actions: undefined,
  plainClickSelects: false,
  ...over
});

/**
 * What both bridges do with the controller's selection: unwrap the two signals so a write
 * re-renders, pass the mutators through. The hook does not own the state (that is what makes a
 * moved tab keep its selection), so the test supplies the real composable the way production
 * does.
 */
function useSelectionHandle(state: DocumentSelectionState): DocumentSelectionHandle {
  return {
    ...state,
    selected: useValue(state.selected),
    count: useValue(state.count),
    anchor: useValue(state.anchor)
  };
}

/**
 * One selection instance per render, created OUTSIDE the render callback so it survives one. The
 * bar's commands run real result actions over the same selection.
 */
const renderSelection = (
  over: Partial<UseDocumentSelectionOptions> = {},
  fake: Parameters<typeof fakeResultActions>[0] = {}
) => {
  const state = createDocumentSelection();
  const result = fakeResultActions({ ...fake, selection: state });
  const rendered = renderHook(() =>
    useDocumentSelection(
      options({ actions: result.actions, ...over, state: useSelectionHandle(state) })
    )
  );
  return { ...rendered, state, fake: result };
};

const mouse = (mods: Partial<React.MouseEvent> = {}): React.MouseEvent =>
  ({
    button: 0,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    preventDefault: vi.fn(),
    ...mods
  }) as unknown as React.MouseEvent;

describe('useDocumentSelection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts empty', () => {
    const { result } = renderSelection();
    expect(result.current.count).toBe(0);
    expect(result.current.allOnPageSelected).toBe(false);
  });

  it('ignores an unmodified click when plainClickSelects is false', () => {
    const { result } = renderSelection();
    let consumed = true;
    act(() => {
      consumed = result.current.onRowGesture(mouse(), 1, 1);
    });
    expect(consumed).toBe(false);
    expect(result.current.count).toBe(0);
  });

  it('toggles on an unmodified click when plainClickSelects is true', () => {
    const { result } = renderSelection({ plainClickSelects: true });
    let consumed = false;
    act(() => {
      consumed = result.current.onRowGesture(mouse(), 1, 1);
    });
    expect(consumed).toBe(true);
    expect(result.current.selected).toEqual(new Set([1]));

    act(() => {
      result.current.onRowGesture(mouse(), 1, 1);
    });
    expect(result.current.count).toBe(0);
  });

  it('toggles on Ctrl/Cmd+click regardless of plainClickSelects', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.onRowGesture(mouse({ ctrlKey: true }), 2, 2);
    });
    expect(result.current.selected).toEqual(new Set([2]));

    act(() => {
      result.current.onRowGesture(mouse({ metaKey: true }), 2, 2);
    });
    expect(result.current.count).toBe(0);
  });

  it('extends from the anchor on Shift+click, in either direction', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.onRowGesture(mouse({ ctrlKey: true }), 2, 2);
    });
    act(() => {
      result.current.onRowGesture(mouse({ shiftKey: true }), 0, 0);
    });
    expect(result.current.selected).toEqual(new Set([0, 1, 2]));

    // The anchor stays at 2, so extending downward grows from there.
    act(() => {
      result.current.onRowGesture(mouse({ shiftKey: true }), 3, 3);
    });
    expect(result.current.selected).toEqual(new Set([0, 1, 2, 3]));
  });

  it('extends from the anchor of now when a row calls the gesture of an older draw', () => {
    // The rows' memo compares no callback, so a row that did not draw again keeps this one.
    const { result } = renderSelection();
    const olderDraw = result.current.onRowGesture;
    act(() => {
      result.current.onRowGesture(mouse({ ctrlKey: true }), 0, 0);
    });
    act(() => {
      olderDraw(mouse({ shiftKey: true }), 3, 3);
    });
    expect(result.current.selected).toEqual(new Set([0, 1, 2, 3]));
  });

  it('selects nothing on a right mousedown, so a menu opens on the selection', () => {
    const { result } = renderSelection({ plainClickSelects: true });
    act(() => {
      result.current.onRowGesture(mouse(), 0, 0);
      result.current.onRowGesture(mouse({ ctrlKey: true }), 1, 1);
    });
    let consumed = true;
    act(() => {
      consumed = result.current.onRowGesture(mouse({ button: 2 }), 0, 0);
    });
    expect(consumed).toBe(false);
    expect(result.current.selected).toEqual(new Set([0, 1]));
  });

  it('treats Shift+click with no anchor as a plain click', () => {
    const { result } = renderSelection();
    let consumed = true;
    act(() => {
      consumed = result.current.onRowGesture(mouse({ shiftKey: true }), 1, 1);
    });
    expect(consumed).toBe(false);
    expect(result.current.count).toBe(0);
  });

  it('honours an anchor set without a gesture', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.setAnchor(1);
    });
    act(() => {
      result.current.onRowGesture(mouse({ shiftKey: true }), 3, 3);
    });
    expect(result.current.selected).toEqual(new Set([1, 2, 3]));
  });

  it('reports allOnPageSelected only when the whole page is selected', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.selectAllOnPage(true);
    });
    expect(result.current.selected).toEqual(new Set([0, 1, 2, 3]));
    expect(result.current.allOnPageSelected).toBe(true);

    act(() => {
      result.current.toggle(0);
    });
    expect(result.current.allOnPageSelected).toBe(false);
  });

  it('clears the selection and the anchor', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.onRowGesture(mouse({ ctrlKey: true }), 1, 1);
    });
    act(() => {
      result.current.clear();
    });
    expect(result.current.count).toBe(0);

    // Anchor gone → the next Shift+click is not a range.
    let consumed = true;
    act(() => {
      consumed = result.current.onRowGesture(mouse({ shiftKey: true }), 3, 3);
    });
    expect(consumed).toBe(false);
  });

  it('unchecking select-all clears everything', () => {
    const { result } = renderSelection();
    act(() => {
      result.current.selectAllOnPage(true);
    });
    act(() => {
      result.current.selectAllOnPage(false);
    });
    expect(result.current.count).toBe(0);
  });

  it('copies the selected documents as a JSON array, through the actions', async () => {
    const { result, fake } = renderSelection();
    act(() => {
      result.current.add(0);
    });
    act(() => {
      result.current.add(2);
    });
    await act(async () => {
      result.current.copySelected();
    });

    expect(fake.copies).toEqual([
      { text: JSON.stringify([DOCS[0], DOCS[2]], null, 2), success: 'Copied 2 documents' }
    ]);
  });

  it('copies a lone selected document as a bare object', async () => {
    const { result, fake } = renderSelection();
    act(() => {
      result.current.add(1);
    });
    await act(async () => {
      result.current.copySelected();
    });

    expect(fake.copies).toEqual([
      { text: JSON.stringify(DOCS[1], null, 2), success: 'Copied 1 document' }
    ]);
  });

  it('copies the exact types a result marked', async () => {
    const docs = [{ _id: 'e', n: 2 }];
    indexExactTypes(docs, [{ path: [0, 'n'], type: 'double' }]);

    const { result, fake } = renderSelection({ getSelectedDocs: () => docs });
    act(() => {
      result.current.add(0);
    });
    await act(async () => {
      result.current.copySelected();
    });

    expect(JSON.parse(fake.copies[0]!.text)).toEqual({
      _id: 'e',
      n: { $numberDouble: '2.0' }
    });
  });

  it('clears the selection only when the delete succeeds', async () => {
    const { result, fake } = renderSelection();
    fake.handlers.handleDeleteDocuments.mockResolvedValue({ deleted: false });
    act(() => {
      result.current.add(0);
    });

    await act(async () => {
      await result.current.deleteSelected();
    });
    expect(fake.handlers.handleDeleteDocuments).toHaveBeenCalledWith([DOCS[0]]);
    expect(result.current.count).toBe(1);

    fake.handlers.handleDeleteDocuments.mockResolvedValue({ deleted: true });
    await act(async () => {
      await result.current.deleteSelected();
    });
    expect(result.current.count).toBe(0);
  });

  it('offers Delete only when the result offers document writes', () => {
    expect(renderSelection().result.current.canDelete).toBe(true);
    expect(renderSelection({}, { offersWrites: false }).result.current.canDelete).toBe(false);
    expect(renderSelection({ actions: undefined }).result.current.canDelete).toBe(false);
  });

  // The bar's Delete must be off with the bulk menu's reason, not click into a refusal toast.
  it("turns Delete off with the bulk menu's reason when the selection cannot take a write", () => {
    const { result, fake } = renderSelection(
      {},
      { authority: { ok: false, reason: 'The database is write protected' } }
    );
    expect(result.current.deleteDisabledReason).toBeNull();
    act(() => {
      result.current.add(0);
    });
    expect(result.current.canDelete).toBe(true);
    expect(result.current.deleteDisabledReason).toBe('The database is write protected');

    // A change of the write target redraws the bar.
    act(() => {
      fake.writeAuthority.set(WRITABLE);
    });
    expect(result.current.deleteDisabledReason).toBeNull();
  });

  it('turns Delete off for a selection that holds a document with no _id', () => {
    const { result } = renderSelection({ getSelectedDocs: () => [{ name: 'no id' }] });
    act(() => {
      result.current.add(0);
    });
    expect(result.current.deleteDisabledReason).toEqual(expect.stringContaining('_id'));
  });

  it('opens the diff', () => {
    const { result, fake } = renderSelection();
    act(() => {
      result.current.add(0);
    });
    act(() => {
      result.current.showDiff();
    });
    expect(fake.diffs).toEqual([[DOCS[0]]]);
  });

  /**
   * The regression test for a tab that does not keep its selected rows when it moves to another
   * panel.
   *
   * A panel renders its own tabs, so moving a tab to another panel unmounts its view in the
   * source and mounts a fresh one in the target, and React has no reparenting. The test
   * reproduces that: unmount, then mount a NEW hook over the SAME controller state, which is what
   * the surviving member hands the new component. If the selection lived inside this hook (a
   * `useState`), the second mount would start empty and both assertions below would fail.
   */
  it('a remount over the same controller state keeps the selection and the anchor', () => {
    const state = createDocumentSelection();
    const mount = () =>
      renderHook(() =>
        useDocumentSelection(options({ plainClickSelects: true, state: useSelectionHandle(state) }))
      );

    const first = mount();
    act(() => {
      first.result.current.onRowGesture(mouse(), 1, 1);
      first.result.current.onRowGesture(mouse({ ctrlKey: true }), 3, 3);
    });
    expect(first.result.current.selected).toEqual(new Set([1, 3]));
    first.unmount();

    const second = mount();
    expect(second.result.current.selected).toEqual(new Set([1, 3]));
    expect(second.result.current.count).toBe(2);
    // The Shift anchor survives too: without it the next Shift+click reads as a plain one.
    act(() => {
      second.result.current.onRowGesture(mouse({ shiftKey: true }), 0, 0);
    });
    expect(second.result.current.selected).toEqual(new Set([0, 1, 2, 3]));
  });
});
