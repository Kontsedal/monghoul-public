/**
 * The TableView's row selection across a **view remount**.
 *
 * A panel renders its own tabs, so moving a tab to another panel unmounts the tab's view in the
 * source panel and mounts a fresh one in the target while the CONTROLLER member survives
 * (`.wiki/pitfalls/react-state-dies-on-a-panel-move.md`). This file reproduces exactly that: one
 * session owned by the harness, and a `TableView` subtree that is unmounted and mounted again over
 * the same `api`.
 *
 * `tableView.bridge.client.test.tsx` cannot see this: it **stubs `useDocumentSelection`** to an
 * always-empty selection, so it is blind to every selection behaviour, and it owns the session
 * inside the component it unmounts.
 *
 * The virtualizer and `VirtualRow` are stubbed as in the bridge test (the rows are not the subject
 * and the real virtualizer needs layout); everything on the selection path is REAL, including
 * `useDocumentSelection` and the controller's `documentSelection`.
 */
import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type StubRowProps = { index: number; displayIndex: number };

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: opts.count }, (_, i) => ({ index: i, key: i, size: 26, start: i * 26 })),
    getTotalSize: () => opts.count * 26,
    scrollToIndex: () => {},
    measure: () => {}
  })
}));

vi.mock('@renderer/results/views/tableView/virtualRow', () => ({
  VirtualRow: ({ index, displayIndex }: StubRowProps) => (
    <div data-testid="virtual-row" data-index={index} data-display={displayIndex} />
  )
}));

vi.mock('@renderer/components/toast', async (orig) => ({
  ...(await orig<typeof import('@renderer/components/toast')>()),
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() })
}));

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [] as string[], registerCommand: () => () => {} })
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  useModals: () => ({ openModal: vi.fn(), closeModal: vi.fn() })
}));

import type { CtrlApi } from '@kontsedal/olas-core';
import { TableView } from '@renderer/results/views/tableView/index';
import { tableViewController } from '@renderer/results/views/tableView/tableView.controller';
import type { TableViewProps } from '@renderer/results/views/tableView/tableView.types';
import { testHarness } from '@tests/helpers/client/testing';
import { useSession } from '@tests/helpers/client/useSession';

const SIX_DOCS = [0, 1, 2, 3, 4, 5].map((i) => ({
  _id: { $oid: String(i) },
  name: `alpha${i}`
}));

type Api = CtrlApi<typeof tableViewController>;

let captured: Api | null = null;

/**
 * The tab collection, in miniature: **the session is owned here**, above the subtree that gets
 * unmounted. `mounted: false` is a cross-panel move's first half — the view goes, the member
 * stays — and `true` again is its arrival in the new panel.
 */
/**
 * Wrapped in `StrictMode` because the app is, and that is not decoration: React 19's StrictMode
 * double-invokes passive effects by DISCONNECTING and RECONNECTING the tree, so a "clear on a page
 * change" effect runs its mount phase twice. Without this wrapper the cases pass even when the
 * app clears the selection on arrival in the new panel.
 */
function Harness({ mounted, ...props }: TableViewProps & { mounted: boolean }) {
  const api = useSession(tableViewController, {
    data: props.data,
    currentPage: props.currentPage ?? 1,
    pageSize: props.pageSize ?? 50,
    isSmall: false
  });
  captured = api;
  return mounted ? <TableView api={api} {...props} /> : null;
}

/** The harness's own provider tree, inside StrictMode. */
function strictWrapper(Wrapper: React.ComponentType<{ children: React.ReactNode }>) {
  return function StrictWrapper({ children }: { children: React.ReactNode }) {
    return (
      <StrictMode>
        <Wrapper>{children}</Wrapper>
      </StrictMode>
    );
  };
}

function selectionBarText(): string | null {
  return screen.queryByTestId('selection-bar')?.textContent ?? null;
}

beforeEach(() => {
  vi.useFakeTimers();
  captured = null;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('TableView — the row selection survives a view remount', () => {
  it('keeps the selected rows when the view is unmounted and mounted again', async () => {
    const harness = testHarness();
    const view = render(<Harness mounted data={SIX_DOCS} />, {
      wrapper: strictWrapper(harness.wrapper)
    });
    await act(async () => {});
    expect(screen.queryAllByTestId('virtual-row').length).toBeGreaterThan(0);
    // Nothing selected yet, so no bar.
    expect(selectionBarText()).toBeNull();

    // Select two rows through the controller — which is what the view's click handler reaches
    // after `useDocumentSelection` has interpreted the gesture.
    await act(async () => {
      captured!.selection.add(0);
      captured!.selection.add(2);
      captured!.selection.setAnchor(2);
    });
    expect(selectionBarText()).toContain('2 rows selected');

    // The move: the view goes away while the member stays.
    await act(async () => {
      view.rerender(<Harness mounted={false} data={SIX_DOCS} />);
    });
    expect(screen.queryByTestId('selection-bar')).toBeNull();
    expect(captured!.selection.selected.peek().size).toBe(2);

    // …and arrives in the other panel. The bar must not come back empty: the view must not clear
    // the selection on mount.
    await act(async () => {
      view.rerender(<Harness mounted data={SIX_DOCS} />);
    });
    expect(selectionBarText()).toContain('2 rows selected');
    expect([...captured!.selection.selected.peek()]).toEqual([0, 2]);
    expect(captured!.selection.anchor.peek()).toBe(2);
  });

  it('still clears the selection on a real page change', async () => {
    const harness = testHarness();
    const view = render(<Harness mounted data={SIX_DOCS} pageSize={3} currentPage={1} />, {
      wrapper: harness.wrapper
    });
    await act(async () => {});
    await act(async () => {
      captured!.selection.add(0);
    });
    expect(selectionBarText()).toContain('1 row selected');

    // The reason the clear exists at all: the selection is page-scoped, so turning the page must
    // drop it. Skipping the mount run must not have cost this.
    await act(async () => {
      view.rerender(<Harness mounted data={SIX_DOCS} pageSize={3} currentPage={2} />);
    });
    expect(screen.queryByTestId('selection-bar')).toBeNull();
    expect(captured!.selection.selected.peek().size).toBe(0);
  });
});
