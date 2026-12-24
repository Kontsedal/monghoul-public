import { ResultHeader } from '@renderer/results/components/header/resultHeader';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { ExplainStats } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The number as the view renders it: HOST-locale `toLocaleString()`, with the grouping
 * whitespace folded to a plain space the way testing-library's text normalizer folds the
 * DOM's. Hardcoding en-US commas fails on any machine whose ICU locale groups differently.
 */
const grouped = (n: number): string => n.toLocaleString().replace(/[\u00A0\u202F]/g, ' ');

interface MenuItemProbe {
  id: string;
  label: React.ReactNode;
  disabled?: boolean;
  checked?: boolean;
  onClick?: () => void;
  [key: string]: unknown;
}

interface MenuSectionProbe {
  id: string;
  items: MenuItemProbe[];
}

interface MenuProbeProps {
  items?: MenuItemProbe[];
  sections?: MenuSectionProbe[];
  open: boolean;
  onClose: () => void;
  [key: string]: unknown;
}

interface ContextMenuProbe {
  data: ViewType | null;
  position: { x: number; y: number } | null;
  isOpen: boolean;
  open: (event: { preventDefault?: () => void }, data: ViewType) => void;
  close: () => void;
}

interface ToolbarProbeProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
}

const mocks = vi.hoisted(() => ({
  contextMenus: [] as ContextMenuProbe[],
  menus: [] as MenuProbeProps[],
  featureIds: [] as string[],
  exports: [] as Array<Record<string, unknown>>,
  scans: [] as Array<{ stats: ExplainStats; isSmall: boolean }>,
  timings: [] as Array<Record<string, unknown>>,
  popovers: [] as Array<Record<string, unknown>>
}));

vi.mock('@renderer/components/menu', () => ({
  useContextMenu: () => {
    const [state, setState] = React.useState<{
      data: ViewType | null;
      position: { x: number; y: number } | null;
      isOpen: boolean;
    }>({ data: null, position: null, isOpen: false });
    const api: ContextMenuProbe = {
      ...state,
      open: (event, data) => {
        event.preventDefault?.();
        setState({ data, position: { x: 10, y: 20 }, isOpen: true });
      },
      close: () => setState((current) => ({ ...current, isOpen: false }))
    };
    mocks.contextMenus.push(api);
    return api;
  },
  Menu: (props: MenuProbeProps) => {
    mocks.menus.push(props);
    if (!props.open) return null;
    const kind = props.items ? 'items' : 'sections';
    const items = props.items ?? props.sections?.flatMap((section) => section.items) ?? [];
    return React.createElement(
      'div',
      { 'data-testid': `${kind}-menu` },
      ...items.map((item) =>
        React.createElement(
          'button',
          { key: item.id, disabled: item.disabled, onClick: item.onClick },
          item.label
        )
      ),
      React.createElement(
        'button',
        { 'aria-label': `Close ${kind} menu`, onClick: props.onClose },
        'close'
      )
    );
  }
}));

vi.mock('@renderer/featureVisibility/featureVisible', () => ({
  FeatureVisible: ({ id, children }: { id: string; children: React.ReactNode }) => {
    mocks.featureIds.push(id);
    return React.createElement(React.Fragment, null, children);
  }
}));

vi.mock('@renderer/components/hoverPopover', () => ({
  HoverPopover: (props: Record<string, unknown> & { children: React.ReactNode }) => {
    mocks.popovers.push(props);
    return React.createElement(
      'div',
      { 'data-testid': 'hover-popover' },
      props.children,
      props['content'] as React.ReactNode
    );
  }
}));

vi.mock('@renderer/components/toolbarButton', async () => {
  const ReactModule = await vi.importActual<typeof import('react')>('react');
  return {
    ToolbarButton: ReactModule.forwardRef<HTMLButtonElement, ToolbarProbeProps>(
      ({ active, children, ...props }, ref) =>
        ReactModule.createElement(
          'button',
          { ...props, ref, 'data-active': String(Boolean(active)) },
          children
        )
    )
  };
});

vi.mock('@renderer/results/components/exportResultDropdown/exportResultDropdown', () => ({
  ExportResultDropdown: (props: Record<string, unknown>) => {
    mocks.exports.push(props);
    return React.createElement('div', { 'data-testid': 'export-dropdown' });
  }
}));

vi.mock('@renderer/results/components/header/scanBadge', () => ({
  ScanBadge: (props: { stats: ExplainStats; isSmall: boolean }) => {
    mocks.scans.push(props);
    return React.createElement('div', { 'data-testid': 'scan-badge' });
  }
}));

vi.mock('@renderer/results/components/header/timingPopover', () => ({
  TimingPopover: (props: Record<string, unknown>) => {
    mocks.timings.push(props);
    return React.createElement('div', { 'data-testid': 'timing-popover' });
  }
}));

vi.mock('react-icons/md', async (importOriginal) => ({
  // The menu converter draws other icons from the real module.
  ...(await importOriginal<typeof import('react-icons/md')>()),
  MdFullscreen: () => React.createElement('span'),
  MdFullscreenExit: () => React.createElement('span'),
  MdUnfoldMore: () => React.createElement('span')
}));

vi.mock('react-icons/ri', () => ({
  RiFullscreenFill: () => React.createElement('span')
}));

type HeaderProps = React.ComponentProps<typeof ResultHeader>;

const makeProps = (overrides: Partial<HeaderProps> = {}): HeaderProps => ({
  documentCount: 1234,
  supportedViews: [ViewType.TABLE, ViewType.TREE, ViewType.RAW, ViewType.CHART],
  currentView: ViewType.TABLE,
  onViewChange: vi.fn(),
  ...overrides
});

const explainStats: ExplainStats = {
  docsExamined: 20,
  keysExamined: 5,
  nReturned: 4,
  executionTimeMs: 80,
  planSummary: 'IXSCAN',
  indexName: 'email_1'
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.contextMenus.length = 0;
  mocks.menus.length = 0;
  mocks.featureIds.length = 0;
  mocks.exports.length = 0;
  mocks.scans.length = 0;
  mocks.timings.length = 0;
  mocks.popovers.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ResultHeader', () => {
  it("a count label takes the count's place, at any width", () => {
    const { rerender } = render(
      <ResultHeader {...makeProps({ countLabel: 'Plan', executionTimeMs: 12 })} />
    );
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^Plan$/);
    rerender(<ResultHeader {...makeProps({ countLabel: 'Plan', isSmall: true })} />);
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^Plan$/);
  });

  it('renders stats, timing details, scan information, and wide view actions', () => {
    const onViewChange = vi.fn();
    const onSetDefaultResultView = vi.fn();
    const props = makeProps({
      executionTimeMs: 150,
      connectionTimeMs: 30,
      explainStats,
      onViewChange,
      onSetDefaultResultView
    });
    const { rerender } = render(<ResultHeader {...props} />);

    expect(screen.getByTestId('result-count')).toHaveTextContent(`${grouped(1234)} results`);
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('120ms');
    expect(mocks.timings.at(-1)).toEqual({
      executionTimeMs: 150,
      connectionTimeMs: 30,
      serverTimeMs: 80,
      note: expect.stringContaining('round trip')
    });
    expect(mocks.popovers.at(-1)?.['minWidth']).toBe(170);
    expect(mocks.scans.at(-1)).toEqual({ stats: explainStats, isSmall: false });
    expect(new Set(mocks.featureIds)).toEqual(
      new Set([
        'resultHeader.stats',
        'resultHeader.viewSwitch',
        'resultHeader.export',
        'resultHeader.fullscreen',
        'resultHeader.loadMore'
      ])
    );

    fireEvent.mouseEnter(screen.getByTestId('result-view-tree'));
    fireEvent.mouseLeave(screen.getByTestId('result-view-tree'));
    fireEvent.click(screen.getByTestId('result-view-tree'));
    fireEvent.click(screen.getByTestId('result-view-chart'));
    expect(onViewChange).toHaveBeenNthCalledWith(1, ViewType.TREE);
    expect(onViewChange).toHaveBeenNthCalledWith(2, ViewType.CHART);

    fireEvent.contextMenu(screen.getByTestId('result-view-table'));
    // With no default set, Reset shows disabled with its reason.
    expect(screen.getByRole('button', { name: 'Reset to auto-detect' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Set Table as default view' }));
    expect(onSetDefaultResultView).toHaveBeenCalledWith(ViewType.TABLE);

    rerender(<ResultHeader {...props} defaultResultView={ViewType.TABLE} />);
    expect(screen.getByRole('button', { name: 'Table is the default view' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reset to auto-detect' }));
    expect(onSetDefaultResultView).toHaveBeenCalledWith(null);

    act(() => {
      mocks.contextMenus.at(-1)?.open({ preventDefault: vi.fn() }, ViewType.RAW);
    });
    expect(
      screen.queryByRole('button', { name: /default view|Reset to auto-detect/ })
    ).not.toBeInTheDocument();

    rerender(<ResultHeader {...makeProps({ executionTimeMs: 40 })} />);
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('40ms');
    expect(screen.queryByTestId('timing-popover')).not.toBeInTheDocument();

    rerender(
      <ResultHeader {...makeProps({ executionTimeMs: 40, connectionTimeMs: null as never })} />
    );
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('40ms');

    rerender(<ResultHeader {...makeProps({ executionTimeMs: undefined })} />);
    expect(screen.queryByTestId('query-execution-time')).not.toBeInTheDocument();

    // What ClickHouse read shows in the time's popover, with no badge of its own.
    rerender(
      <ResultHeader {...makeProps({ executionTimeMs: 40, serverRead: 'Read 3 rows, 1.2 KB' })} />
    );
    expect(screen.getByTestId('timing-popover')).toBeInTheDocument();
    expect(mocks.timings.at(-1)?.['serverRead']).toBe('Read 3 rows, 1.2 KB');
    expect(screen.queryByText('Read 3 rows, 1.2 KB')).not.toBeInTheDocument();
  });

  it("says an Explain run's bar time is the round trip, and shows none for a plan that ran nothing", () => {
    const { rerender } = render(
      <ResultHeader {...makeProps({ executionTimeMs: 50, connectionTimeMs: 10, explainStats })} />
    );
    // Two times on one screen: each says what it is.
    expect(screen.getByTestId('query-execution-time').getAttribute('aria-label')).toMatch(
      /^Round trip, with the network and the app: 40 ms\./
    );
    const neverRan: ExplainStats = { ...explainStats, executionTimeMs: 0, estimate: {} };
    rerender(<ResultHeader {...makeProps({ executionTimeMs: 3, explainStats: neverRan })} />);
    expect(screen.queryByTestId('query-execution-time')).not.toBeInTheDocument();
  });

  it('draws no scan badge and no time of its own while the Explain view shows the plan', () => {
    const { rerender } = render(
      <ResultHeader
        {...makeProps({
          executionTimeMs: 50,
          connectionTimeMs: 10,
          explainStats,
          currentView: ViewType.ADVANCED_EXPLAIN
        })}
      />
    );
    // The access line says the scan and the readout says the time; the round trip stays in the
    // timing popover, on a clock mark.
    expect(screen.queryByTestId('scan-badge')).toBeNull();
    expect(screen.getByTestId('query-execution-time')).not.toHaveTextContent(/ms/);
    expect(screen.getByTestId('query-execution-time').getAttribute('aria-label')).toMatch(
      /^Round trip, with the network and the app: 40 ms\./
    );
    // The Raw view of the same result keeps both.
    rerender(
      <ResultHeader
        {...makeProps({
          executionTimeMs: 50,
          connectionTimeMs: 10,
          explainStats,
          currentView: ViewType.RAW
        })}
      />
    );
    expect(screen.getByTestId('scan-badge')).toBeInTheDocument();
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('40ms');
  });

  /**
   * The compact selector's own behaviour (keys, focus, `aria-checked`) is pinned against the real
   * `Menu` in `compactViewSelect.client.test.tsx`. This case pins the header's half: a small panel gets
   * the selector instead of the tabs, and the selector hands the header's views to a `Menu`.
   */
  it('gives a small panel the compact view selector, on the shared menu', () => {
    const onViewChange = vi.fn();
    render(
      <ResultHeader
        {...makeProps({
          isSmall: true,
          executionTimeMs: 50,
          connectionTimeMs: 10,
          explainStats,
          onViewChange
        })}
      />
    );

    expect(screen.getByTestId('result-count')).toHaveTextContent(grouped(1234));
    expect(screen.getByTestId('result-count')).not.toHaveTextContent('results');
    // The narrow header keeps the timing popover and its number.
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('40ms');
    expect(screen.getByTestId('timing-popover')).toBeInTheDocument();
    expect(mocks.scans.at(-1)?.isSmall).toBe(true);
    expect(screen.queryByTestId('result-view-table')).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: 'Result view: Table' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const menu = mocks.menus.find((props) => props.open && props.items?.length === 4);
    expect(menu?.['focusOnOpen']).toBe(true);
    expect(menu?.items?.map((item) => item['checked'])).toEqual([true, false, false, false]);

    fireEvent.click(screen.getByRole('button', { name: 'Tree' }));
    expect(onViewChange).toHaveBeenCalledWith(ViewType.TREE);

    fireEvent.click(screen.getByRole('button', { name: /Chart/ }));
    expect(onViewChange).toHaveBeenLastCalledWith(ViewType.CHART);

    fireEvent.click(screen.getByRole('button', { name: 'Close items menu' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('items-menu')).not.toBeInTheDocument();
  });

  it('keeps Export in a small panel, as an icon', () => {
    render(
      <ResultHeader
        {...makeProps({
          isSmall: true,
          resultData: [{ _id: 'one' }] as never,
          exportApi: { kind: 'export-api' } as never
        })}
      />
    );

    // Ctrl+K and the result menu's Export Loaded Results open the menu at this button.
    expect(screen.getByTestId('export-dropdown')).toBeInTheDocument();
    expect(mocks.exports.at(-1)).toMatchObject({ compact: true, documentCount: 1234 });
  });

  it('shows caps and delegates filtered load-more choices', () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(
      <ResultHeader {...makeProps({ documentCount: 1, hasMore: true })} />
    );

    expect(screen.getByTestId('result-count')).toHaveTextContent('1+ result');
    expect(screen.getByTestId('result-cap-badge')).toHaveTextContent('capped');

    rerender(
      <ResultHeader
        {...makeProps({ hasMore: true, resultLimit: 6000, onLoadMore, isLoadingMore: false })}
      />
    );
    expect(screen.getByText(`Showing first ${grouped(6000)} results.`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load 5,000' })).not.toBeInTheDocument();
    const loadTenThousand = screen.getByRole('button', { name: 'Load 10,000' });
    const loadAll = screen.getByRole('button', { name: 'Load all' });
    expect(loadAll).toHaveAttribute('title', 'May be slow for large collections');
    fireEvent.mouseEnter(loadTenThousand);
    fireEvent.mouseLeave(loadTenThousand);
    fireEvent.click(loadTenThousand);
    fireEvent.click(loadAll);
    expect(onLoadMore).toHaveBeenNthCalledWith(1, 10000);
    expect(onLoadMore).toHaveBeenNthCalledWith(2, 0);

    rerender(
      <ResultHeader
        {...makeProps({ hasMore: true, resultLimit: 6000, onLoadMore, isLoadingMore: true })}
      />
    );
    expect(screen.getByText('Loading more results...')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load 10,000' })).toBeDisabled();
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Load 10,000' }));
    fireEvent.mouseLeave(screen.getByRole('button', { name: 'Load 10,000' }));

    rerender(
      <ResultHeader
        {...makeProps({
          hasMore: true,
          resultLimit: undefined,
          onLoadMore,
          isSmall: true,
          supportedViews: [ViewType.TABLE]
        })}
      />
    );
    expect(screen.getByRole('button', { name: '5K' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '10K' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();

    rerender(
      <ResultHeader
        {...makeProps({
          hasMore: true,
          onLoadMore,
          isLoadingMore: true,
          isSmall: true,
          supportedViews: [ViewType.TABLE]
        })}
      />
    );
    expect(screen.getByText('Loading more results...')).toHaveClass('text-10');
  });

  it('a SQL result shows the export with its source and no rows', () => {
    const props = makeProps({
      documentCount: 3,
      exportApi: { kind: 'export-api' } as never,
      tabId: 'tab-1',
      resultOperationId: 'op-4',
      sqlExport: { hasCut: true }
    });
    render(<ResultHeader {...props} />);
    expect(screen.getByTestId('export-dropdown')).toBeInTheDocument();
    expect(mocks.exports.at(-1)).toMatchObject({
      data: [],
      tabId: 'tab-1',
      resultOperationId: 'op-4',
      sqlSource: { hasCut: true }
    });
  });

  it('hideCount draws no count and no dot before the time', () => {
    const { container } = render(
      <ResultHeader {...makeProps({ documentCount: 0, executionTimeMs: 12, hideCount: true })} />
    );
    expect(screen.queryByTestId('result-count')).toBeNull();
    expect(container.textContent).not.toContain('•');
  });

  it('wires export metadata and fullscreen entry and exit modes', () => {
    const onFullscreenChange = vi.fn();
    const exportApi = { kind: 'export-api' } as never;
    const resultData = [{ _id: 'one' }] as never;
    const props = makeProps({
      documentCount: 0,
      resultData,
      exportApi,
      onFullscreenChange,
      tabTitle: 'Orders',
      tabId: 'tab-1',
      tabCode: 'db.orders.find()',
      resultOperationId: 'op-4',
      hasMore: true,
      resultIsIterable: false
    });
    const { rerender } = render(<ResultHeader {...props} />);

    expect(screen.getByTestId('export-dropdown')).toBeInTheDocument();
    expect(mocks.exports.at(-1)).toMatchObject({
      api: exportApi,
      data: resultData,
      documentCount: 0,
      disabled: true,
      tabTitle: 'Orders',
      tabId: 'tab-1',
      tabCode: 'db.orders.find()',
      resultOperationId: 'op-4',
      hasMore: true,
      resultIsIterable: false
    });

    const fullscreen = screen.getByTestId('result-fullscreen-btn');
    expect(fullscreen).toHaveAttribute('title', 'Fullscreen');
    expect(fullscreen).toHaveAttribute('data-active', 'false');
    fireEvent.click(fullscreen);
    expect(screen.getByTestId('items-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tab' }));
    fireEvent.click(screen.getByRole('button', { name: 'Window' }));
    expect(onFullscreenChange).toHaveBeenNthCalledWith(1, 'tab');
    expect(onFullscreenChange).toHaveBeenNthCalledWith(2, 'window');
    fireEvent.click(screen.getByRole('button', { name: 'Close items menu' }));
    expect(screen.queryByTestId('items-menu')).not.toBeInTheDocument();

    fireEvent.click(fullscreen);
    fireEvent.click(fullscreen);
    expect(screen.queryByTestId('items-menu')).not.toBeInTheDocument();

    rerender(<ResultHeader {...props} resultFullscreen="window" />);
    const exitWindow = screen.getByTestId('result-fullscreen-btn');
    expect(exitWindow).toHaveAttribute('title', 'Exit fullscreen (Esc)');
    fireEvent.click(exitWindow);
    expect(onFullscreenChange).toHaveBeenCalledWith(null);

    rerender(<ResultHeader {...props} resultFullscreen="tab" />);
    expect(screen.getByTestId('result-fullscreen-btn')).toHaveAttribute('title', 'Exit fullscreen');

    rerender(<ResultHeader {...makeProps({ resultData })} />);
    expect(mocks.exports.at(-1)?.['api']).toBeNull();

    rerender(<ResultHeader {...makeProps({ resultData: undefined })} />);
    expect(screen.queryByTestId('export-dropdown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('result-fullscreen-btn')).not.toBeInTheDocument();
  });

  it('hides wide-only controls in small or single-view layouts', () => {
    const onViewChange = vi.fn();
    const { rerender } = render(
      <ResultHeader
        {...makeProps({
          resultData: [{ ok: 1 }] as never,
          isSmall: true,
          supportedViews: [ViewType.TABLE]
        })}
      />
    );
    // Export stays, as an icon; only the view tabs are wide-only.
    expect(mocks.exports.at(-1)?.['compact']).toBe(true);
    expect(screen.queryByTestId('result-view-table')).not.toBeInTheDocument();

    rerender(<ResultHeader {...makeProps({ onViewChange, currentView: ViewType.TABLE })} />);
    fireEvent.click(screen.getByTestId('result-view-chart'));
    expect(onViewChange).toHaveBeenCalledWith(ViewType.CHART);
  });
});

describe('the timing popover in a narrow header', () => {
  it("keeps the popover, with ClickHouse's server read, when the header is small", () => {
    render(
      <ResultHeader
        {...makeProps({
          executionTimeMs: 150,
          connectionTimeMs: 30,
          serverRead: 'Read 1,200 rows, 9.4 KB',
          isSmall: true
        })}
      />
    );
    expect(mocks.timings.at(-1)).toEqual({
      executionTimeMs: 150,
      connectionTimeMs: 30,
      serverTimeMs: undefined,
      serverRead: 'Read 1,200 rows, 9.4 KB'
    });
    // The same number as the wide header: the time less the connect.
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('120ms');
  });
});

describe('ResultHeader of a PostgreSQL plan', () => {
  it('shows no time for a plan estimate, which ran nothing', () => {
    const before = mocks.timings.length;
    render(
      <ResultHeader
        {...makeProps({
          executionTimeMs: 150,
          connectionTimeMs: 30,
          explainStats: { ...explainStats, estimate: { rows: 9, cost: 1.5 } }
        })}
      />
    );
    expect(screen.queryByTestId('query-execution-time')).not.toBeInTheDocument();
    expect(mocks.timings.length).toBe(before);
  });

  it('a plan of EXPLAIN ANALYZE gives the timing its execution time', () => {
    render(
      <ResultHeader
        {...makeProps({
          executionTimeMs: 150,
          connectionTimeMs: 30,
          explainStats: {
            ...explainStats,
            executionTimeMs: 10,
            estimate: { rows: 9, cost: 1.5 },
            actual: { rows: 9, timeMs: 10.39 }
          }
        })}
      />
    );
    expect(mocks.timings.at(-1)).toEqual({
      executionTimeMs: 150,
      connectionTimeMs: 30,
      serverTimeMs: 10,
      note: expect.stringContaining('round trip')
    });
  });
});
