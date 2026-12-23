/**
 * A **bridge** test: the real `TreeView` rendered through the real `useTreeViewBridge`,
 * `createAppRoot` and `useSession`: the only place the bridge's memo-dep seams and input pushes
 * break loudly. The full memo-dep enumeration lives in `treeView.bridge.ts`; this file owns the
 * reactivity gates.
 *
 * The view's virtualizer and its context-bound machinery are stubbed so the file tests the
 * BRIDGE's own seams (which value reaches the view, and when) in isolation. `TreeRow` becomes a
 * prop-echoing stub, `useVirtualizer` renders every row, and `useDocumentSelection` and
 * `useToast` (both provider-bound) are stubbed. `TreeHeader` and `TreeSearchBar` stay REAL: the
 * solo-mover gates assert on their DOM (the pin button, the search input, the key column width).
 * A `ResizeObserver` stub keeps the view's container-resize effect from throwing (the suite has
 * no polyfill, see `.wiki/pitfalls/bridge-seam-testing.md`).
 *
 * Gates:
 * - **Push seam `data`** (layout): an empty to non-empty data push renders rows. Red with the
 *   `setData` layout push deleted.
 * - **Push seam `currentPage`** (layout, PRE-PAINT reset): a page change re-seeds expandedPaths
 *   to the new page's first three docs AND clears search UNCONDITIONALLY. Red with the
 *   `setCurrentPage` layout push deleted.
 * - **Push seam `onTreeConfigChange`** (passive): a resize and a 500ms settle call the pushed
 *   persist command. Red with the `setOnTreeConfigChange` push deleted.
 * - **Solo `searchInput`**: a keystroke echoes into the controlled input alone. Red dropped.
 * - **Solo `showSearch`**: toggling reveals the search bar alone. Red dropped.
 * - **Solo `stickyHeaders`**: the pin button title flips alone. Red dropped.
 * - **Solo `keyColWidth`**: a resize drag moves the header's key column alone. Red dropped.
 * - **Debounce settle and searchIndex integration**: a settled term highlights matching rows via
 *   the synchronous fallback (the worker never replies in the test env). Carried by
 *   `flatRows`/`searchMode`.
 * - **Pass-through**: Ctrl+I reaches the pushed `onTogglePreview`. The chord resolves through the
 *   REAL keymap defaults and the real `chord` module, which is the half the view test cannot
 *   cover: it stubs `chord`, so it would stay green if the default binding stopped resolving to
 *   the key the user presses. This case does NOT prove the view reads the keymap at all: it
 *   passes against a hardcoded `e.key` handler too, since the default IS Ctrl+I. That claim is
 *   pinned by the rebind cases in `treeView.view.client.test.tsx`.
 * - **Push phase (source scan)**: the three render-time pushes are `useLayoutEffect`; the three
 *   handler-only pushes are `useEffect`. RTL cannot observe paint (`act` flushes both phases in
 *   one tick, so a demoted `setCurrentPage` stays green in every render case), so the phase is
 *   pinned by a scan of the source.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type StubRow = { id: string; documentIndex: number; highlighted: boolean; kind: string };

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, i) => ({ index: i, key: i, size: 24, start: i * 24 })),
    getTotalSize: () => opts.count * 24,
    scrollToIndex: () => {}
  })
}));

vi.mock('@renderer/results/views/treeView/treeRow', () => ({
  TreeRow: ({ row }: { row: StubRow }) => (
    <div
      data-testid="tree-row"
      data-id={row.id}
      data-doc={row.documentIndex}
      data-highlighted={row.highlighted ? 'true' : 'false'}
      data-kind={row.kind}
    />
  )
}));

vi.mock('@renderer/results/hooks/useDocumentSelection', () => ({
  useDocumentSelection: () => ({
    selected: new Set<number>(),
    count: 0,
    allOnPageSelected: false,
    clear: () => {},
    add: () => {},
    toggle: () => {},
    selectAllOnPage: () => {},
    setAnchor: () => {},
    onRowGesture: () => false,
    copySelected: () => {},
    deleteSelected: async () => {},
    showDiff: () => {},
    canDelete: false
  })
}));

/**
 * `useKeybindings` throws outside its provider, so it is stubbed like the other provider-bound
 * hooks here, but with the REAL default chords rather than an empty map, so the Ctrl+I case below
 * still resolves through the real `keybindings/chord` module instead of a stubbed comparison.
 */
vi.mock('@renderer/keybindings/useKeybindings', async () => {
  const { COMMAND_MAP } = await import('@renderer/keybindings/commands');
  return {
    useKeybindings: () => ({
      getKeys: (id: string) =>
        COMMAND_MAP[id as keyof typeof COMMAND_MAP]?.defaultKeys ?? ([] as string[]),
      registerCommand: () => () => {}
    })
  };
});

vi.mock('@renderer/components/toast', async (orig) => ({
  ...(await orig<typeof import('@renderer/components/toast')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() })
}));

import { TreeView } from '@renderer/results/views/treeView/index';
import {
  type TreeViewProps,
  treeViewController
} from '@renderer/results/views/treeView/treeView.controller';
import { isMac } from '@renderer/utils/platform';
import { useSession } from '@tests/helpers/client/useSession';

/**
 * The mount point takes its `api` as a prop; in the app `resultViewerController`'s `views`
 * collection owns the member and the hub's view hands it down. This harness stands in for that
 * owner with a session of its own (the `resultViewer.bridge.client.test.tsx` shape), seeding what the
 * collection factory peeks. The gate is the same: a real bridge over a real controller under a
 * real root.
 */
function TreeViewHarness(props: TreeViewProps) {
  const api = useSession(treeViewController, {
    data: props.data,
    currentPage: props.currentPage ?? 1,
    pageSize: props.pageSize ?? 50,
    initialTreeConfig: props.initialTreeConfig
  });
  return <TreeView api={api} {...props} />;
}

import { pushPhaseOf, readRendererFile } from '@tests/helpers/client/sourceText';

const SIX_DOCS = [0, 1, 2, 3, 4, 5].map((i) => ({
  _id: { $oid: String(i) },
  name: `alpha${i}`
}));

function rowIds() {
  return screen.queryAllByTestId('tree-row').map((el) => el.getAttribute('data-id'));
}

function anyRowHighlighted() {
  return screen
    .queryAllByTestId('tree-row')
    .some((r) => r.getAttribute('data-highlighted') === 'true');
}

async function renderTree(props: Partial<Parameters<typeof TreeView>[0]> & { data: unknown }) {
  const harness = testHarness();
  const view = render(<TreeViewHarness {...(props as Parameters<typeof TreeView>[0])} />, {
    wrapper: harness.wrapper
  });
  await act(async () => {}); // build the controller + fire the input pushes
  return { view, harness };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear(); // deps.kv (sticky headers) is the real localStorage in a bridge test
  // The suite has no ResizeObserver; the view's container-resize effect must not throw.
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TreeView bridge — the data push (layout)', () => {
  it('renders rows only once data is pushed', async () => {
    // Red with the `setData` layout push deleted: the controller keeps its empty seed.
    const { view } = await renderTree({ data: [] });
    expect(rowIds()).toHaveLength(0);

    await act(async () => {
      view.rerender(<TreeViewHarness data={SIX_DOCS} />);
    });
    expect(rowIds().length).toBeGreaterThan(0);
    expect(rowIds()).toContain('doc[0]');
  });
});

describe('TreeView bridge — the currentPage push (layout, pre-paint reset)', () => {
  it('re-seeds expandedPaths to the new page and clears search on a user page change', async () => {
    // A rerender is a plain prop change (not driven through findPageWithMatchCb), so this is
    // the USER-page-change direction — the nav flag is unset, so search clears. (The
    // search-nav-preserve direction is pinned controller-side in treeView.controller.client.test.ts.)
    // Page 1 (size 3): docs 0,1,2 seeded expanded. Open + run a search, then page to 2.
    // Red with the `setCurrentPage` layout push deleted: stays on page 1, search intact.
    const { view } = await renderTree({ data: SIX_DOCS, pageSize: 3, currentPage: 1 });
    expect(rowIds()).toContain('doc[0]');

    // Open search and settle a term so we can prove the page change clears it.
    fireEvent.click(screen.getByTestId('result-search-btn'));
    fireEvent.change(screen.getByTestId('result-search-input'), { target: { value: 'alpha' } });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(screen.queryByTestId('result-search-input')).not.toBeNull();

    await act(async () => {
      view.rerender(<TreeViewHarness data={SIX_DOCS} pageSize={3} currentPage={2} />);
    });

    // Page 2's first three docs are seeded expanded; page 1's doc[0] is gone entirely.
    expect(rowIds()).toContain('doc[3]');
    expect(rowIds()).not.toContain('doc[0]');
    // Search cleared — a user page change (flag unset) — so the bar is gone.
    expect(screen.queryByTestId('result-search-input')).toBeNull();
  });
});

describe('TreeView bridge — the onTreeConfigChange push (passive) + keyColWidth solo', () => {
  it('a resize moves the header width alone, then persists after 500ms', async () => {
    // Red (keyColWidth solo) with `keyColWidth` dropped from the memo deps: the header
    // width freezes at 280. Red (config push) with `setOnTreeConfigChange` deleted: the
    // persist never lands.
    const onTreeConfigChange = vi.fn();
    const { view } = await renderTree({ data: SIX_DOCS, onTreeConfigChange });
    void view;

    const handleBefore = document.querySelector('[role="separator"]') as HTMLElement;
    expect(handleBefore.parentElement!.style.width).toBe('280px');

    await act(async () => {
      fireEvent.mouseDown(handleBefore, { clientX: 0 });
      fireEvent.mouseMove(document, { clientX: 50 }); // delta +50 → 330
      fireEvent.mouseUp(document);
    });

    const handleAfter = document.querySelector('[role="separator"]') as HTMLElement;
    expect(handleAfter.parentElement!.style.width).toBe('330px'); // keyColWidth solo moved
    expect(onTreeConfigChange).not.toHaveBeenCalled(); // still debouncing

    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(onTreeConfigChange).toHaveBeenCalledWith({ keyColWidth: 330 });
  });
});

describe('TreeView bridge — the search solos', () => {
  it('showSearch solo: toggling reveals the search bar', async () => {
    // Red with `showSearch` dropped from the memo deps: the bar never appears.
    await renderTree({ data: SIX_DOCS });
    expect(screen.queryByTestId('result-search-input')).toBeNull();

    fireEvent.click(screen.getByTestId('result-search-btn'));
    expect(screen.queryByTestId('result-search-input')).not.toBeNull();
  });

  it('searchInput solo: a keystroke echoes into the controlled input', async () => {
    // Red with `searchInput` dropped: the controlled input freezes at '' (searchTerm and
    // everything else LAG behind the debounce, so nothing else moves on the keystroke).
    await renderTree({ data: SIX_DOCS });
    fireEvent.click(screen.getByTestId('result-search-btn'));

    const input = screen.getByTestId('result-search-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'xyz' } });
    expect(input.value).toBe('xyz');
  });

  it('debounce settle + searchIndex integration: a settled term highlights matching rows', async () => {
    // The worker never replies in the test env → undefined-while-building → the synchronous
    // fallback drives matching. After the 250ms settle, the matching field rows highlight.
    await renderTree({ data: SIX_DOCS });
    fireEvent.click(screen.getByTestId('result-search-btn'));
    fireEvent.change(screen.getByTestId('result-search-input'), { target: { value: 'alpha1' } });

    // Before the settle: nothing highlighted (searchMode still 'none').
    expect(anyRowHighlighted()).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(250);
    });

    // After the settle: at least one field row is highlighted (the 'name' = 'alpha1' field).
    expect(anyRowHighlighted()).toBe(true);
  });
});

describe('TreeView bridge — the stickyHeaders solo', () => {
  it('toggling the pin flips its title with nothing else moving', async () => {
    // Default ON (kv absent → null !== 'false'). Red with `stickyHeaders` dropped from the
    // memo deps: the pin button title freezes at 'Disable sticky headers'.
    await renderTree({ data: SIX_DOCS });
    const pin = screen.getByTitle('Disable sticky headers');

    fireEvent.click(pin);
    expect(screen.getByTitle('Enable sticky headers')).toBeInTheDocument();
  });
});

describe('TreeView bridge — pass-through props', () => {
  it('Ctrl+I reaches the pushed onTogglePreview', async () => {
    // `onTogglePreview` is a bridge pass-through; if the object dropped it, the view's
    // `onTogglePreview?.()` no-ops.
    const onTogglePreview = vi.fn();
    await renderTree({ data: SIX_DOCS, onTogglePreview });

    // `code`, because the real `normalizeKey` reads physical keys off `event.code`
    // — a `key`-only event resolves to 'i' and matches no default. The modifier is
    // taken from the platform for the same reason: the default is `mod+KeyI`.
    fireEvent.keyDown(screen.getByTestId('tree-view-container'), {
      key: 'i',
      code: 'KeyI',
      ...(isMac() ? { metaKey: true } : { ctrlKey: true })
    });
    expect(onTogglePreview).toHaveBeenCalled();
  });
});

/**
 * `data` / `currentPage` / `pageSize` feed the render-time `flatRows` and the pre-paint reset
 * transition: a passive push would paint one frame of stale expansion (the bridge header says so).
 * `totalPages` / `onPageChange` / `onTreeConfigChange` are read only inside handlers, so their
 * phase is a startup detail, not a paint concern.
 *
 * RTL cannot observe paint: `act()` drains layout AND passive in one flush, so demoting
 * `setCurrentPage` to `useEffect` leaves every render case above green. The phase is therefore
 * pinned white-box by a scan of the source. Demoting a layout push to `useEffect` turns the scan
 * red and no render case.
 */
describe('TreeView bridge — what lands before paint', () => {
  it('registers each push in the phase its consumer needs', () => {
    const source = readRendererFile('results/views/treeView/treeView.bridge.ts');
    const phaseOf = (setter: string) => pushPhaseOf(source, `api.${setter}(`);

    // Render-time reads → must land before paint.
    for (const setter of ['setData', 'setCurrentPage', 'setPageSize']) {
      expect(phaseOf(setter), `${setter} must be pushed before paint`).toBe('layout');
    }
    // Handler-only reads → passive is correct (promoting them would be pure startup cost).
    for (const setter of ['setTotalPages', 'setOnPageChange', 'setOnTreeConfigChange']) {
      expect(phaseOf(setter), `${setter} is handler-only, so passive`).toBe('passive');
    }
  });
});
