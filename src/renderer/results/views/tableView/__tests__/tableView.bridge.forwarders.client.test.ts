/**
 * `useTableViewBridge`'s **command wrappers**: the fifteen `useCallback`s that exist only to close
 * over the stable `api`, and the one of them that does something.
 *
 * `tableView.bridge.client.test.tsx` owns the reactivity gates: the push seams, the memo deps, the
 * debounce, and that these callbacks keep a *stable identity* across a re-render, since
 * `VirtualRow`'s comparator omits them and would otherwise hold a broken closure. It does not
 * check where each one *goes*, because it drives them through a rendered table where the
 * observable is the table's own behaviour.
 *
 * That gap matters for fifteen adjacent one-line forwarders over a controller whose method names
 * come in confusable pairs: `setSearchInput` beside `setSearchTerm`, `setColumnWidths` beside
 * `setColumnOrder`, `setExpandedRows` beside `setExpandedHeights`. A crossed pair type-checks
 * (both take a `SetStateAction`) and fails as a table that reorders when you resize, or a search
 * box that commits every keystroke instead of debouncing.
 *
 * So this file asserts the invariant: every wrapper on the controller reaches the api member of
 * the same name and nothing else, with the exceptions declared. It is a separate file from the
 * reactivity gates because those need the real controller and the real view, and this needs
 * neither.
 *
 * **`handleSort` is the exception that earns a case of its own.** It is the only wrapper with a
 * body: it drops the call when `wasDraggingRef` is set, which stops a column-header drag from also
 * sorting the column it was released on.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { useTableViewBridge } from '@renderer/results/views/tableView/tableView.bridge';
import { tableViewController } from '@renderer/results/views/tableView/tableView.controller';
import type { TableViewProps } from '@renderer/results/views/tableView/tableView.types';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, type Mock, vi } from 'vitest';

/** The api members this file replaces with spies — the wrappers' targets, and nothing else. */
const SPIED = [
  'handleSort',
  'togglePinColumn',
  'toggleRowExpansion',
  'handleSearchInput',
  'toggleSearch',
  'setSearchInput',
  'setSearchTerm',
  'setShowSearch',
  'setColumnWidths',
  'setColumnOrder',
  'setExpandedRows',
  'setExpandedHeights',
  'findMatchCol',
  'findPageWithMatchCb',
  'getSelectedDocs'
];

/**
 * The REAL controller, with the methods under test replaced by spies.
 *
 * A hand-built fake api is the wrong tool here: the bridge reads `api.selection` as a nested GROUP
 * and several of its signals feed memos that compute over the values, so a proxy handing back
 * placeholders breaks inside the bridge rather than in a case. Spying on a real controller keeps
 * every read genuine and still makes the writes observable.
 *
 * `searchWorker` is a no-op build: the real service needs a `Worker`, which this environment does
 * not have, and nothing here goes near search matching.
 */
function build(props: Partial<TableViewProps> = {}) {
  const root = createTestController(tableViewController, {
    deps: {
      searchWorker: { build: () => () => {} },
      pendingWrites: createPendingWrites()
    } as never,
    props: { data: [], currentPage: 1, pageSize: 50, isSmall: false }
  });
  // Olas 1.x: the spies go on the controller's api, not on the root handle, which is frozen.
  const api = root.api as unknown as Record<string, unknown>;

  // The spies deliberately do NOT call through. This file asks WHICH member a wrapper reached,
  // and letting the real one run would mean every probe argument had to satisfy that member's
  // own type — a `setColumnOrder('probe')` reaches `userOrder.filter` and throws, which says
  // nothing about the wiring under test. The reads stay real; only these fifteen are inert.
  const spies = new Map<string, Mock>();
  for (const name of SPIED) {
    const spy = vi.fn();
    spies.set(name, spy);
    api[name] = spy;
  }

  // Built ONCE, outside the render callback: a fresh object literal per render gives the
  // bridge a new `data` array every time, its layout effect re-pushes, the controller
  // recomputes, and React stops the loop with "Maximum update depth exceeded".
  const stableProps = { data: [], ...props } as TableViewProps;
  const { result } = renderHook(() => useTableViewBridge(api as never, stableProps));
  return { controller: result.current, spies };
}

/** Wrappers whose api member is NOT the same name. There are none — the list is the assertion. */
const EXCEPTIONS: Record<string, string> = {};

/** The controller keys that are command wrappers over an api member of the same name. */
const WRAPPERS = SPIED as readonly string[];

describe('useTableViewBridge — every wrapper reaches its own api member', () => {
  it('exposes all fifteen of them as functions', () => {
    // A guard on the guard: if the contract ever stopped carrying these, the sweep below would
    // pass over an empty list.
    const { controller } = build();
    const bag = controller as unknown as Record<string, unknown>;

    expect(WRAPPERS).toHaveLength(15);
    for (const name of WRAPPERS) {
      expect(typeof bag[name], name).toBe('function');
    }
  });

  it('calls the api member of the same name, and no other', () => {
    // The crossed-pair detector. Asserting only that the right one fired would stay green if a
    // wrapper called both; asserting nothing about the others would miss a wrapper that called
    // only the wrong one, since a different case would be checking that name.
    const { controller, spies } = build();
    const bag = controller as unknown as Record<string, (...args: unknown[]) => unknown>;
    const crossed: string[] = [];

    for (const name of WRAPPERS) {
      for (const spy of spies.values()) spy.mockClear();

      bag[name]!('probe');

      const expected = EXCEPTIONS[name] ?? name;
      const hit = [...spies.entries()]
        .filter(([, spy]) => spy.mock.calls.length > 0)
        .map(([hitName]) => hitName);
      if (hit.length !== 1 || hit[0] !== expected) {
        crossed.push(`${name} → ${hit.join(', ') || 'nothing'} (expected ${expected})`);
      }
    }

    expect(crossed).toEqual([]);
  });

  it('passes its arguments through unchanged', () => {
    // Several of these take a `SetStateAction`, i.e. a FUNCTION. A wrapper that called it, or
    // that spread its arguments, would turn an updater into its return value and lose the
    // previous state the caller was updating from.
    const { controller, spies } = build();
    const updater = (previous: Map<string, number>) => previous;

    controller.setColumnWidths(updater);
    controller.toggleRowExpansion(3, 'address', { city: 'Berlin' });
    controller.findPageWithMatchCb(2, 'prev');

    expect(spies.get('setColumnWidths')).toHaveBeenCalledWith(updater);
    expect(spies.get('toggleRowExpansion')).toHaveBeenCalledWith(3, 'address', {
      city: 'Berlin'
    });
    expect(spies.get('findPageWithMatchCb')).toHaveBeenCalledWith(2, 'prev');
  });

  it('returns what the api member returned', () => {
    // `findMatchCol` and `getSelectedDocs` are queries, not commands — a wrapper that forgot the
    // `return` would hand the view `undefined` and it would render no match and select nothing.
    const { controller, spies } = build();
    spies.get('findMatchCol')!.mockReturnValue('city');
    spies.get('getSelectedDocs')!.mockReturnValue([{ _id: 1 }]);

    expect(controller.findMatchCol(0)).toBe('city');
    expect(controller.getSelectedDocs(new Set([0]))).toEqual([{ _id: 1 }]);
  });
});

describe('useTableViewBridge — the drag-suppression guard', () => {
  it('sorts when the header was clicked, not dragged', () => {
    const { controller, spies } = build();

    controller.handleSort('city');

    expect(spies.get('handleSort')).toHaveBeenCalledWith('city');
  });

  it('drops the sort when the header was being dragged', () => {
    // The one wrapper with a body, and the reason it has one: releasing a dragged column header
    // fires a click on it, so without the guard every column reorder also flips that column's
    // sort — a reorder that silently re-sorts the table under the user.
    const { controller, spies } = build();
    controller.wasDraggingRef.current = true;

    controller.handleSort('city');

    expect(spies.get('handleSort')).not.toHaveBeenCalled();
  });

  it('sorts again once the drag flag is cleared', () => {
    // The flag is the view's to reset; a guard that latched would leave the table permanently
    // unsortable after the first column drag.
    const { controller, spies } = build();
    controller.wasDraggingRef.current = true;
    controller.handleSort('city');

    controller.wasDraggingRef.current = false;
    controller.handleSort('city');

    expect(spies.get('handleSort')).toHaveBeenCalledTimes(1);
  });

  it('hands the same ref out that it guards on', () => {
    // The ref is minted by the bridge and handed to the view, which sets it during a
    // drag. A second ref anywhere in that path makes the guard unreachable — it would read a
    // flag nobody writes.
    const { controller } = build();

    expect(controller.wasDraggingRef).toBeDefined();
    expect(controller.wasDraggingRef.current).toBe(false);
  });
});
