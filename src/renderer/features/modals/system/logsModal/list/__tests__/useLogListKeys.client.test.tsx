/**
 * The keyboard both log lists share. Each case guards a gap a per-list listener leaves:
 *
 * - the modal opens with focus in the search box, so a listener that skips every input would make
 *   the arrow keys do nothing until a row was clicked;
 * - the selection must not stop at row 50, so a key turns the page.
 */
import {
  LOG_SEARCH_ATTR,
  type LogListKeyApi,
  type LogListKeyState,
  useKeepSelectedInView,
  useLogListKeys
} from '@renderer/features/modals/system/logsModal/list/useLogListKeys';
import {
  __resetEscapeClaimsForTest,
  claimEscape,
  runEscapeClaims
} from '@renderer/keybindings/escapeClaims';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

function makeApi(overrides: Partial<LogListKeyApi> = {}): LogListKeyApi {
  return {
    navigateSelection: vi.fn(() => true),
    clearSelection: vi.fn(() => false),
    handlePrevPage: vi.fn(),
    handleNextPage: vi.fn(),
    ...overrides
  };
}

function Harness({ api, state }: { api: LogListKeyApi; state: LogListKeyState }) {
  const listRef = useRef<HTMLDivElement>(null);
  useLogListKeys(api, listRef, state);
  return (
    <div role="dialog">
      <input aria-label="search" {...{ [LOG_SEARCH_ATTR]: '' }} />
      <input aria-label="other field" />
      <div ref={listRef} role="listbox" tabIndex={0} aria-label="list" />
    </div>
  );
}

function mount(state: Partial<LogListKeyState> = {}, api = makeApi()) {
  const view = render(
    <Harness api={api} state={{ selectedIndex: 0, page: 0, totalPages: 1, ...state }} />
  );
  return {
    api,
    search: view.getByLabelText('search'),
    other: view.getByLabelText('other field'),
    list: view.getByRole('listbox')
  };
}

describe('useLogListKeys', () => {
  it('moves focus from the search box into the list on ArrowDown', () => {
    const { api, search, list } = mount({ selectedIndex: 0 });
    search.focus();

    fireEvent.keyDown(search, { key: 'ArrowDown' });

    expect(document.activeElement).toBe(list);
    // A row was already selected, so the key only moved focus. The next ArrowDown moves the row.
    expect(api.navigateSelection).not.toHaveBeenCalled();
  });

  it('selects the first row on the way in when nothing is selected', () => {
    const { api, search } = mount({ selectedIndex: -1 });

    fireEvent.keyDown(search, { key: 'ArrowDown' });

    expect(api.navigateSelection).toHaveBeenCalledWith(1);
  });

  it('leaves every other field its own keys', () => {
    const { api, other } = mount();

    fireEvent.keyDown(other, { key: 'ArrowDown' });

    expect(api.navigateSelection).not.toHaveBeenCalled();
  });

  it('goes back to the search box on ArrowUp from the first row', () => {
    const { api, search, list } = mount({ selectedIndex: 0 });
    list.focus();

    fireEvent.keyDown(list, { key: 'ArrowUp' });

    expect(document.activeElement).toBe(search);
    expect(api.navigateSelection).not.toHaveBeenCalled();
  });

  it('moves the selection with the arrows further down the list', () => {
    const { api, list } = mount({ selectedIndex: 3 });
    list.focus();

    fireEvent.keyDown(list, { key: 'ArrowUp' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });

    expect(api.navigateSelection).toHaveBeenNthCalledWith(1, -1);
    expect(api.navigateSelection).toHaveBeenNthCalledWith(2, 1);
  });

  it('turns the page with PageDown and PageUp, inside the page range', () => {
    const { api, list } = mount({ page: 1, totalPages: 3 });
    list.focus();

    fireEvent.keyDown(list, { key: 'PageDown' });
    fireEvent.keyDown(list, { key: 'PageUp' });

    expect(api.handleNextPage).toHaveBeenCalledOnce();
    expect(api.handlePrevPage).toHaveBeenCalledOnce();
  });

  it('does not turn past the last page, or turn at all while the list lacks focus', () => {
    const last = mount({ page: 2, totalPages: 3 });
    last.list.focus();
    fireEvent.keyDown(last.list, { key: 'PageDown' });
    expect(last.api.handleNextPage).not.toHaveBeenCalled();
  });

  it('hands Space and Enter to the row action where there is one', () => {
    const activate = vi.fn();
    const { list } = mount({ activate });
    list.focus();

    fireEvent.keyDown(list, { key: ' ' });
    fireEvent.keyDown(list, { key: 'Enter' });

    expect(activate).toHaveBeenCalledTimes(2);
  });
});

/**
 * Escape is an Escape claim, offered by the global `app.closeDialog`
 * (`keybindings/escapeClaims.ts`), because that command runs first, in the capture phase, and
 * would otherwise close the window on the first press. `runEscapeClaims` is what the command
 * calls, and `escapeClaims.client.test.tsx` drives the command itself.
 */
describe('useLogListKeys — Escape', () => {
  const escapeKey = () => new KeyboardEvent('keydown', { key: 'Escape' });

  afterEach(() => __resetEscapeClaimsForTest());

  /** What the `Modal` around the list claims first. */
  function claimModal() {
    const closeModal = vi.fn(() => true);
    claimEscape(closeModal);
    return closeModal;
  }

  it('clears the selection before the modal closes', () => {
    const closeModal = claimModal();
    const api = makeApi({ clearSelection: vi.fn(() => true) });
    mount({}, api);

    act(() => {
      runEscapeClaims(escapeKey());
    });

    expect(api.clearSelection).toHaveBeenCalledOnce();
    expect(closeModal).not.toHaveBeenCalled();
  });

  it('hands the key to the modal when nothing is selected', () => {
    const closeModal = claimModal();
    const api = makeApi({ clearSelection: vi.fn(() => false) });
    mount({ selectedIndex: -1 }, api);

    act(() => {
      runEscapeClaims(escapeKey());
    });

    expect(closeModal).toHaveBeenCalledOnce();
  });

  it('no longer reads Escape in its own listener, where the modal had already closed', () => {
    const api = makeApi({ clearSelection: vi.fn(() => true) });
    const { list, search } = mount({}, api);

    fireEvent.keyDown(list, { key: 'Escape' });
    fireEvent.keyDown(search, { key: 'Escape' });

    expect(api.clearSelection).not.toHaveBeenCalled();
  });
});

describe('useLogListKeys — Right and Left', () => {
  it('opens and closes through `expand` while the list has focus', () => {
    const expand = vi.fn(() => true);
    const { list } = mount({ expand });
    list.focus();
    const right = fireEvent.keyDown(list, { key: 'ArrowRight' });
    fireEvent.keyDown(list, { key: 'ArrowLeft' });
    expect(expand.mock.calls).toEqual([['open'], ['close']]);
    // Taken: the key does nothing else.
    expect(right).toBe(false);
  });

  it('leaves the key alone when `expand` did nothing, and where there is no `expand`', () => {
    const { list } = mount({ expand: () => false });
    list.focus();
    expect(fireEvent.keyDown(list, { key: 'ArrowRight' })).toBe(true);
  });

  it('does nothing on Right and Left in AI Activity, which passes no `expand`', () => {
    const api = makeApi();
    const { list } = mount({}, api);
    list.focus();
    expect(fireEvent.keyDown(list, { key: 'ArrowRight' })).toBe(true);
    expect(api.navigateSelection).not.toHaveBeenCalled();
  });
});

describe('useKeepSelectedInView: both lists follow the selection', () => {
  it('scrolls to the selected row when it moves, and not with no row selected', () => {
    const virtualizer = { scrollToIndex: vi.fn() };
    const { rerender } = renderHook(({ index }) => useKeepSelectedInView(virtualizer, index), {
      initialProps: { index: -1 }
    });
    expect(virtualizer.scrollToIndex).not.toHaveBeenCalled();
    rerender({ index: 12 });
    expect(virtualizer.scrollToIndex).toHaveBeenLastCalledWith(12, { align: 'auto' });
    rerender({ index: 12 });
    expect(virtualizer.scrollToIndex).toHaveBeenCalledTimes(1);
  });
});
