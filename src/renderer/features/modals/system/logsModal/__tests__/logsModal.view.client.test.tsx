import { optionName } from '@renderer/features/modals/system/logsModal/filters/logsModal.filterChips';
import type {
  ActivityDetail,
  ActivityRow,
  LogsModalController
} from '@renderer/features/modals/system/logsModal/logsModal.types';
import { LogsModalView } from '@renderer/features/modals/system/logsModal/logsModal.view';
import {
  clockTime,
  dayWords,
  outcomeSentence
} from '@renderer/features/modals/system/logsModal/logsModal.words';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { readRendererFile } from '@tests/helpers/client/sourceText';
import { type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbe {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
  searchable?: boolean;
  defaultOpen?: boolean;
}

const probes = vi.hoisted(() => ({
  selects: [] as SelectProbe[],
  /** The options of the last `useVirtualizer` call. */
  virtualizer: null as null | { getItemKey?: (index: number) => string | number }
}));

vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ children, title }: { children: React.ReactNode; title: string }) =>
    React.createElement('section', { role: 'dialog', 'aria-label': title }, children)
}));

vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value, language }: { value: string; language: string }) =>
    React.createElement('pre', { 'data-testid': `viewer-${language}` }, value)
}));

vi.mock('@renderer/features/modals/system/logsModal/detail/diffPanel', () => ({
  DiffPanel: ({ isReady }: { isReady: boolean }) =>
    React.createElement(
      'div',
      { 'data-testid': 'diff-panel' },
      isReady ? 'Diff ready' : 'Pick logs'
    )
}));

vi.mock('@renderer/components/infoTip', () => ({
  InfoTip: ({ text }: { text: string }) => React.createElement('span', { title: text }, 'Info')
}));

vi.mock('@renderer/primitives/feedback/alertBox', () => ({
  AlertBox: ({ children, title }: { children: React.ReactNode; title?: string }) =>
    React.createElement('div', { role: 'alert' }, title, children)
}));

vi.mock('@renderer/primitives/form/button', () => ({
  Button: ({
    children,
    loading,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    variant?: string;
    size?: string;
  }) => React.createElement('button', { ...props, 'data-loading': loading }, children)
}));

vi.mock('@renderer/primitives/form/checkbox', () => ({
  Checkbox: ({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) =>
    React.createElement('input', {
      type: 'checkbox',
      checked,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => onChange(event.target.checked)
    })
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbe) => {
    probes.selects.push(props);
    return React.createElement(
      'select',
      {
        value: props.value,
        'aria-label': props.placeholder || `Select ${props.value}`,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; getItemKey?: (index: number) => string | number }) => {
    probes.virtualizer = options;
    const { count } = options;
    return {
      getTotalSize: () => count * 68,
      getVirtualItems: () =>
        Array.from({ length: count }, (_, index) => ({ index, start: index * 68, size: 68 })),
      measureElement: vi.fn(),
      scrollToIndex: vi.fn()
    };
  }
}));

const option = (value: string, label = value) => ({ value, label });

/** A row spec in the words of a list row; `row` builds the canonical record from it. */
interface RowSpec {
  id?: string;
  connectionId?: string | null;
  connectionName?: string;
  dbName?: string;
  collectionName?: string;
  operationType?: string;
  status?: ActivityRow['state'];
  durationMs?: number | null;
  queryCode?: string;
  /** A 2.0 rename's metadata: it becomes `renamedTo`. */
  resultMetadata?: { result?: { newCollectionName?: string; newDbName?: string } } | null;
  error?: string | null;
  origin?: ActivityRow['origin'];
}

const KIND: Record<string, [string, string]> = {
  query: ['query', 'execute'],
  export: ['transfer', 'export'],
  rename: ['administration', 'rename']
};

const row = (overrides: RowSpec = {}): ActivityRow => {
  const spec: RowSpec = {
    id: 'log-1',
    connectionId: 'connection-1',
    connectionName: 'Local',
    dbName: 'shop',
    collectionName: 'orders',
    operationType: 'query',
    status: 'success',
    durationMs: 42,
    queryCode: 'db.orders.find({ active: true })',
    ...overrides
  };
  const [category, action] = KIND[spec.operationType ?? 'query']!;
  const renamed = spec.resultMetadata?.result;
  const startedAt = new Date(Date.UTC(2026, 0, 2)).toISOString();
  const connectionId = spec.connectionId ?? null;
  return {
    version: 1,
    logId: spec.id!,
    operationId: spec.id!,
    parentOperationId: null,
    providerId: 'mongodb',
    category,
    action,
    origin: spec.origin ?? 'user',
    source: 'editor',
    connectionId,
    targetSnapshot: {
      kind: 'saved',
      version: 1,
      profileId: connectionId,
      label: spec.connectionName ?? '',
      native: {
        providerId: 'mongodb',
        ...(spec.dbName ? { database: spec.dbName } : {}),
        ...(spec.collectionName ? { collection: spec.collectionName } : {})
      }
    },
    state: spec.status!,
    startedAt,
    finishedAt: startedAt,
    durationMs: spec.durationMs ?? null,
    summary: `${category}.${action}`,
    ...(spec.error ? { error: { code: 'OPERATION_FAILED', message: spec.error } } : {}),
    capture: { request: spec.queryCode ? 'stored' : 'unavailable', response: 'stored' },
    ...(renamed?.newCollectionName ? { renamedTo: { collection: renamed.newCollectionName } } : {}),
    ...(renamed?.newDbName ? { renamedTo: { database: renamed.newDbName } } : {}),
    ...(spec.queryCode ? { requestPreview: spec.queryCode } : {})
  };
};

/** What `getActivity` answers for a row: its full request, and what the case adds. */
const detailOf = (log: ActivityRow, extra: Partial<ActivityDetail> = {}): ActivityDetail => {
  const { requestPreview, ...activity } = log;
  return {
    activity,
    ...(requestPreview
      ? { request: { version: 1, providerId: 'mongodb', kind: 'javascript', text: requestPreview } }
      : {}),
    ...extra
  };
};

function makeController(
  overrides: {
    /** Gates the Source filter only. Off by default: the modal with no AI history. */
    hasAiActivity?: boolean;
    filters?: Partial<LogsModalController['filters']>;
    list?: Partial<LogsModalController['list']>;
    selectedLog?: Partial<LogsModalController['selectedLog']>;
    multiSelect?: Partial<LogsModalController['multiSelect']>;
    diff?: Partial<LogsModalController['diff']>;
    settings?: Partial<LogsModalController['settings']>;
    actions?: Partial<LogsModalController['actions']>;
    codeBlocks?: Partial<LogsModalController['codeBlocks']>;
    split?: Partial<LogsModalController['split']>;
    layout?: Partial<LogsModalController['layout']>;
  } = {}
): LogsModalController {
  return {
    hasAiActivity: overrides.hasAiActivity ?? false,
    filters: {
      viewId: 'all',
      failed: null,
      minorWork: null,
      showCollectionFilter: true,
      showSourceFilter: overrides.hasAiActivity ?? false,
      parentFilter: null,
      clearParentFilter: vi.fn(),
      operationTypeFilter: 'all',
      statusFilter: 'all',
      connectionFilter: 'all',
      timeRangeFilter: 'all',
      collectionFilter: 'all',
      sourceFilter: 'all',
      handleSourceChange: vi.fn(),
      providerFilter: 'all',
      handleProviderChange: vi.fn(),
      showProviderFilter: false,
      searchInput: '',
      setSearchInput: vi.fn(),
      handleOperationTypeChange: vi.fn(),
      handleStatusChange: vi.fn(),
      handleConnectionChange: vi.fn(),
      handleTimeRangeChange: vi.fn(),
      handleCollectionChange: vi.fn(),
      resetFilters: vi.fn(),
      hasActiveFilters: false,
      activeFilterCount: 0,
      searchHighlight: '',
      ...overrides.filters
    },
    options: {
      connectionOptions: [option('all'), option('connection-1', 'Local')],
      collectionOptions: [option('all'), option('orders')],
      operationTypeOptions: [option('all'), option('query')],
      statusOptions: [option('all'), option('success')],
      timeRangeOptions: [option('all'), option('day')],
      sourceOptions: [option('all', 'All Sources'), option('user', 'User'), option('mcp', 'AI')],
      providerOptions: [
        option('all', 'All Database Types'),
        option('mongodb', 'MongoDB'),
        option('postgresql', 'PostgreSQL')
      ],
      retentionOptions: [option('250'), option('-1', 'Unlimited')],
      responseModeOptions: [option('none'), option('stripped'), option('full')],
      responseMaxSizeOptions: [option('10'), option('100')]
    },
    list: {
      logs: [],
      isLoading: false,
      totalCount: 0,
      totalPages: 1,
      page: 0,
      handlePrevPage: vi.fn(),
      handleNextPage: vi.fn(),
      connectionColorMap: { 'connection-1': '#22c55e' },
      listContainerRef: { current: null },
      loadError: null,
      retry: vi.fn(),
      nested: true,
      newActivity: false,
      showNewActivity: vi.fn(),
      toggleExpanded: vi.fn(),
      showAttemptsOf: vi.fn(),
      ...overrides.list,
      // The flat list the view draws: each row of `logs` at level 1, unless the case sets it.
      entries:
        overrides.list?.entries ??
        (overrides.list?.logs ?? []).map((row) => ({
          kind: 'row' as const,
          key: row.logId,
          row,
          level: 1 as const,
          expandable: false,
          expanded: false
        }))
    },
    selectedLog: {
      log: null,
      logId: null,
      detail: undefined,
      isDetailLoading: false,
      handleSelectLog: vi.fn(),
      timeline: null,
      stepsFailed: false,
      retrySteps: vi.fn(),
      attempts: undefined,
      attemptsFailed: false,
      retryAttempts: vi.fn(),
      actions: { openDraft: false, openSettings: false, copySummary: false, showAttempts: false },
      handleOpenConnectionSettings: vi.fn(),
      handleCopySummary: vi.fn(),
      showConnectionAttempts: vi.fn(),
      ...overrides.selectedLog
    },
    multiSelect: {
      mode: false,
      selectedIds: new Set(),
      handleToggleMultiSelect: vi.fn(),
      toggleSelect: vi.fn(),
      selectAll: vi.fn(),
      deselectAll: vi.fn(),
      exitMultiSelect: vi.fn(),
      handleBulkDelete: vi.fn(),
      isBulkDeleting: false,
      ...overrides.multiSelect
    },
    diff: {
      mode: false,
      logIds: [null, null],
      logA: undefined,
      logB: undefined,
      handleToggleDiffMode: vi.fn(),
      handleDiffSelect: vi.fn(),
      changeSecondSide: vi.fn(),
      exitDiffMode: vi.fn(),
      ...overrides.diff
    },
    settings: {
      showSettings: false,
      handleToggleSettings: vi.fn(),
      retentionLimit: 250,
      handleRetentionChange: vi.fn(),
      responseConfig: { mode: 'stripped', maxSizeKb: 10 },
      handleResponseModeChange: vi.fn(),
      handleResponseMaxSizeChange: vi.fn(),
      storageSize: 0,
      ...overrides.settings
    },
    actions: {
      handleClearLogs: vi.fn(),
      handleDeleteLog: vi.fn(),
      handleCopyCode: vi.fn(),
      handleOpenInTab: vi.fn(),
      handleExport: vi.fn(),
      exportIncludeRequests: false,
      toggleIncludeRequests: vi.fn(),
      isExporting: false,
      handleExportServerLogs: vi.fn(),
      handleOpenReportIssue: vi.fn(),
      handleOpenAiActivity: vi.fn(),
      isClearPending: false,
      isAddTabPending: false,
      ...overrides.actions
    },
    codeBlocks: {
      collapsedBlocks: new Set(),
      toggleCollapsed: vi.fn(),
      ...overrides.codeBlocks
    },
    split: {
      splitPercent: 40,
      setSplitPercent: vi.fn(),
      splitContainerRef: { current: null },
      ...overrides.split
    },
    layout: {
      narrow: false,
      detailOpen: false,
      openDetail: vi.fn(),
      handleBack: vi.fn(),
      containerRef: vi.fn(),
      ...overrides.layout
    },
    helpers: {
      getStatusColor: vi.fn(() => 'green'),
      getActivityTypeLabel: vi.fn((log: Pick<ActivityRow, 'category' | 'action'>) =>
        log.category === 'query' ? 'QUERY' : log.action.toUpperCase()
      )
    }
  };
}

describe('LogsModalView', () => {
  beforeEach(() => {
    probes.selects.length = 0;
  });

  /** The count has no retention denominator at all: the settings panel holds it. */
  it('counts the list in its own scope', () => {
    const counted = makeController({
      list: { totalCount: 250 },
      settings: { retentionLimit: 1000 }
    });
    render(<LogsModalView controller={counted} />);
    expect(screen.getByTestId('logs-count')).toHaveTextContent('250 operations');
    expect(screen.getByTestId('logs-count')).not.toHaveTextContent(/1[^0-9]?000/);
  });

  it('shows no count until the count arrives', () => {
    // A count that is loading or failed reads as undefined, and that is not "0 operations".
    render(<LogsModalView controller={makeController({ list: { totalCount: undefined } })} />);
    expect(screen.queryByTestId('logs-count')).toBeNull();
  });

  it('names connection rows as attempts', () => {
    render(
      <LogsModalView
        controller={makeController({
          list: { totalCount: 1 },
          filters: { viewId: 'connections' },
          settings: { retentionLimit: 1000 }
        })}
      />
    );
    expect(screen.getByTestId('logs-count')).toHaveTextContent('1 connection attempt');
  });

  it('says a connection has no entries yet, rather than that no filter matched', () => {
    const handleConnectionChange = vi.fn();
    const resetFilters = vi.fn();
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [] },
          filters: {
            viewId: 'connections',
            connectionFilter: 'conn-1',
            hasActiveFilters: true,
            activeFilterCount: 1,
            handleConnectionChange,
            resetFilters
          }
        })}
      />
    );
    expect(screen.getByText('No connection attempts for this connection yet')).toBeInTheDocument();
    expect(screen.queryByText('No logs match your filters')).toBeNull();
    expect(screen.getByText(/Connection tests, connects and reconnects/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all connections' }));
    expect(handleConnectionChange).toHaveBeenCalledWith('all');
    expect(resetFilters).not.toHaveBeenCalled();
  });

  it('handles search, Reset all, the More menu and the empty result', () => {
    const controller = makeController({
      filters: {
        searchInput: 'orders',
        searchHighlight: 'orders',
        hasActiveFilters: true,
        activeFilterCount: 3
      },
      list: { totalCount: 1 },
      settings: { retentionLimit: -1, storageSize: 2048 }
    });
    render(<LogsModalView controller={controller} />);

    expect(screen.getByText('No logs match your filters')).toBeInTheDocument();
    expect(screen.getByTestId('logs-count')).toHaveTextContent('1 operation');
    // The size lives in the settings panel, which is closed here.
    expect(screen.queryByText(/2 KB/)).toBeNull();
    const search = screen.getByTestId('logs-search');
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: 'users' } });
    fireEvent.blur(search);
    fireEvent.click(screen.getByRole('button', { name: 'Clear the operation log search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset all' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    // Log settings and Clear are in the More menu with the exports, one open per item.
    for (const item of [
      'Log settings',
      'Export as JSON…',
      'Export as CSV…',
      'Include captured requests',
      'Download server logs',
      'Report an issue…',
      'Clear all logs…'
    ]) {
      fireEvent.click(screen.getByRole('button', { name: 'More log actions' }));
      fireEvent.click(screen.getByText(item));
    }
    // The two modes have names, and there is no red Clear button.
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

    expect(controller.filters.setSearchInput).toHaveBeenCalledWith('users');
    expect(controller.filters.setSearchInput).toHaveBeenCalledWith('');
    expect(controller.filters.resetFilters).toHaveBeenCalledTimes(2);
    expect(controller.actions.handleExport).toHaveBeenCalledWith('json');
    expect(controller.actions.handleExport).toHaveBeenCalledWith('csv');
    expect(controller.actions.toggleIncludeRequests).toHaveBeenCalledOnce();
    expect(controller.actions.handleExportServerLogs).toHaveBeenCalledOnce();
    expect(controller.actions.handleOpenReportIssue).toHaveBeenCalledOnce();
    expect(controller.multiSelect.handleToggleMultiSelect).toHaveBeenCalledOnce();
    expect(controller.diff.handleToggleDiffMode).toHaveBeenCalledOnce();
    expect(controller.settings.handleToggleSettings).toHaveBeenCalledOnce();
    expect(controller.actions.handleClearLogs).toHaveBeenCalledOnce();

    // Time is the one select left in the bar; the other filters are in "+ Filter".
    expect(probes.selects.map((p) => p.placeholder)).toEqual(['All Time']);
    act(() => probes.selects[0]!.onChange('day'));
    expect(controller.filters.handleTimeRangeChange).toHaveBeenCalledWith('day');
  });

  it('offers each filter under + Filter, and a set filter as a chip', () => {
    const controller = makeController({
      filters: { statusFilter: 'success', hasActiveFilters: true, activeFilterCount: 1 }
    });
    render(<LogsModalView controller={controller} />);

    // One set filter: a chip, and no Reset all, since its own ✕ does that.
    const chip = screen.getByTestId('logs-chip-status');
    expect(chip).toHaveTextContent('Status: success');
    expect(screen.queryByTestId('logs-chip-connection')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset all' })).toBeNull();
    fireEvent.click(within(chip).getByRole('button', { name: /Status: success/ }));
    expect(screen.getByRole('menuitemradio', { name: 'success' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'success' }));
    expect(controller.filters.handleStatusChange).toHaveBeenCalledWith('success');
    fireEvent.click(within(chip).getByRole('button', { name: 'Clear the Status filter' }));
    expect(controller.filters.handleStatusChange).toHaveBeenCalledWith('all');

    // "+ Filter": Status and Connection first; Source and Database type only where they show.
    fireEvent.click(screen.getByTestId('logs-add-filter'));
    const names = screen.getAllByRole('menuitem').map((item) => item.getAttribute('aria-label'));
    expect(names).toEqual(['Status', 'Connection', 'Type', 'Collection…']);
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Connection' }).parentElement!);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Local' }));
    expect(controller.filters.handleConnectionChange).toHaveBeenCalledWith('connection-1');
  });

  it('strips the count from an option for the chip', () => {
    expect(optionName('Error (3)')).toBe('Error');
    expect(optionName('Queries (1,204)')).toBe('Queries');
    expect(optionName('Production (eu)')).toBe('Production (eu)');
  });

  it('renders loading and the unfiltered empty state', () => {
    const { rerender } = render(
      <LogsModalView controller={makeController({ list: { isLoading: true, logs: undefined } })} />
    );
    expect(screen.getByText('Loading logs...')).toBeInTheDocument();

    rerender(<LogsModalView controller={makeController()} />);
    expect(screen.getByText('No operation logs yet')).toBeInTheDocument();
    expect(screen.getByText('Select a log to view details')).toBeInTheDocument();
  });

  it('edits retention and response settings and warns about disk usage', () => {
    const controller = makeController({
      settings: {
        showSettings: true,
        storageSize: 60 * 1024 * 1024,
        responseConfig: { mode: 'full', maxSizeKb: 100 }
      }
    });
    const { rerender } = render(<LogsModalView controller={controller} />);

    expect(screen.getByRole('alert')).toHaveTextContent('High storage usage');
    // The bar holds one select, Time; the settings' selects follow it.
    const settingSelects = probes.selects.slice(1);
    expect(screen.getByTestId('logs-storage-size')).toHaveTextContent('Uses 60 MB on disk');
    act(() => settingSelects[0]!.onChange('-1'));
    act(() => settingSelects[1]!.onChange('none'));
    act(() => settingSelects[2]!.onChange('10'));
    expect(controller.settings.handleRetentionChange).toHaveBeenCalledWith('-1');
    expect(controller.settings.handleResponseModeChange).toHaveBeenCalledWith('none');
    expect(controller.settings.handleResponseMaxSizeChange).toHaveBeenCalledWith('10');

    probes.selects.length = 0;
    rerender(
      <LogsModalView
        controller={makeController({
          settings: {
            showSettings: true,
            responseConfig: { mode: 'none', maxSizeKb: 10 }
          }
        })}
      />
    );
    expect(screen.queryByText('Max size')).toBeNull();
  });

  it('says a failed load failed, rather than showing the empty history', () => {
    const controller = makeController({
      list: { logs: undefined, loadError: 'fetch failed: the sidecar did not answer' }
    });
    render(<LogsModalView controller={controller} />);

    expect(screen.queryByText('No operation logs yet')).toBeNull();
    expect(screen.getByText('Could not load operation logs')).toBeInTheDocument();
    expect(screen.getByText('fetch failed: the sidecar did not answer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(controller.list.retry).toHaveBeenCalledOnce();
  });

  it('offers the settings from the storage warning', () => {
    const controller = makeController({ settings: { storageSize: 60 * 1024 * 1024 } });
    render(<LogsModalView controller={controller} />);

    fireEvent.click(screen.getByRole('button', { name: 'Open log settings' }));
    expect(controller.settings.handleToggleSettings).toHaveBeenCalledOnce();
  });

  it('renders row contexts, highlights matches, selects, and paginates', () => {
    const logs = [
      row({ id: 'query', queryCode: 'db.orders.find({ orders: true })' }),
      row({
        id: 'rename-coll',
        operationType: 'rename',
        queryCode: undefined,
        resultMetadata: { result: { newCollectionName: 'archived' } }
      }),
      row({
        id: 'rename-db',
        operationType: 'rename',
        collectionName: undefined,
        queryCode: undefined,
        resultMetadata: { result: { newDbName: 'store' } }
      }),
      row({
        id: 'error',
        status: 'error',
        dbName: 'admin',
        collectionName: undefined,
        queryCode: undefined,
        error: 'Access denied'
      })
    ];
    const controller = makeController({
      filters: { searchHighlight: 'orders' },
      list: { logs, totalCount: 120, totalPages: 3, page: 1 },
      selectedLog: { logId: 'query' }
    });
    render(<LogsModalView controller={controller} />);

    const renameOptions = screen.getAllByRole('treeitem', { name: /RENAME - success/ });
    expect(renameOptions[0]).toHaveTextContent('archived');
    expect(renameOptions[1]).toHaveTextContent('store');
    expect(screen.getByText('Access denied')).toBeInTheDocument();
    expect(screen.getAllByText(/orders/i).length).toBeGreaterThan(1);
    const queryOption = screen.getByRole('treeitem', { name: /QUERY - success/ });
    fireEvent.click(queryOption);
    // No delete on the row: it would appear on hover beside the time and act at once.
    expect(within(queryOption).queryByRole('button')).toBeNull();
    // The pager names the records, not only the page.
    expect(screen.getByTestId('log-pager')).toHaveTextContent('51–100 of 120');
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    expect(controller.selectedLog.handleSelectLog).toHaveBeenCalledWith('query');
    expect(controller.list.handlePrevPage).toHaveBeenCalledOnce();
    expect(controller.list.handleNextPage).toHaveBeenCalledOnce();
  });

  it('is one tab stop that points at the selected row', () => {
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [row({ id: 'a' }), row({ id: 'b' })], totalCount: 2 },
          selectedLog: { logId: 'b' }
        })}
      />
    );
    const listbox = screen.getByRole('tree');
    const options = within(listbox).getAllByRole('treeitem');

    expect(listbox).toHaveAttribute('tabindex', '0');
    expect(listbox.getAttribute('aria-activedescendant')).toBe(options[1]!.id);
    for (const option of options) expect(option).not.toHaveAttribute('tabindex');
  });

  it('draws the status as a shape, and names a failure in words', () => {
    render(
      <LogsModalView
        controller={makeController({
          list: {
            logs: [row({ id: 'ok' }), row({ id: 'bad', status: 'error', error: 'boom' })],
            totalCount: 2
          }
        })}
      />
    );
    const [ok, bad] = within(screen.getByRole('tree')).getAllByRole('treeitem');

    expect(within(ok!).getByTestId('logs-status-success')).toBeInTheDocument();
    expect(within(bad!).getByTestId('logs-status-error')).toBeInTheDocument();
    expect(bad).toHaveTextContent('error');
  });

  it('runs the multi-selection toolbar and routes row and checkbox clicks', () => {
    const controller = makeController({
      list: { logs: [row()], totalCount: 1 },
      multiSelect: { mode: true, selectedIds: new Set(['log-1']) }
    });
    render(<LogsModalView controller={controller} />);

    expect(screen.getByText('1 selected')).toBeInTheDocument();
    // "All" selected the page only, so it says so; "Cancel" cancelled nothing, so it is "Done".
    fireEvent.click(screen.getByRole('button', { name: 'Select page (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 log' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(within(screen.getByRole('tree')).getByRole('treeitem'));

    expect(controller.multiSelect.selectAll).toHaveBeenCalledOnce();
    expect(controller.multiSelect.deselectAll).toHaveBeenCalledOnce();
    expect(controller.multiSelect.handleBulkDelete).toHaveBeenCalledOnce();
    expect(controller.multiSelect.exitMultiSelect).toHaveBeenCalledOnce();
    expect(controller.multiSelect.toggleSelect).toHaveBeenCalledWith('log-1');
  });

  // What a screen reader hears in select mode: `aria-selected` marks the checked rows, not the log
  // shown in the detail pane.
  it('announces the checked rows as selected in select mode', () => {
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [row({ id: 'a' }), row({ id: 'b' })], totalCount: 2 },
          selectedLog: { logId: 'a' },
          multiSelect: { mode: true, selectedIds: new Set(['b']) }
        })}
      />
    );
    const listbox = screen.getByRole('tree');
    const [a, b] = within(listbox).getAllByRole('treeitem');

    expect(listbox).toHaveAttribute('aria-multiselectable', 'true');
    expect(a).toHaveAttribute('aria-selected', 'false');
    expect(b).toHaveAttribute('aria-selected', 'true');
  });

  // The row's tick is an indicator and the row is the control. A real checkbox inside a wrapper
  // whose onClick also toggled would toggle twice per click, net nothing. `toHaveBeenCalledWith`
  // cannot see that; only the call count can.
  it('toggles a log exactly once per click in multi-select mode', () => {
    const controller = makeController({
      list: { logs: [row()], totalCount: 1 },
      multiSelect: { mode: true, selectedIds: new Set<string>() }
    });
    render(<LogsModalView controller={controller} />);

    // The tick is aria-hidden decoration, not a checkbox control: the row states the selection.
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.click(within(screen.getByRole('tree')).getByRole('treeitem'));
    expect(controller.multiSelect.toggleSelect).toHaveBeenCalledTimes(1);
    expect(controller.multiSelect.toggleSelect).toHaveBeenCalledWith('log-1');
  });

  it('renders diff selection states and sends row selection to the comparer', async () => {
    const controller = makeController({
      list: { logs: [row({ id: 'a' }), row({ id: 'b' })], totalCount: 2 },
      diff: { mode: true, logIds: ['a', 'b'] }
    });
    render(<LogsModalView controller={controller} />);

    // Each side is named by type and duration, because two runs of one query share a namespace.
    const strip = screen.getByTestId('logs-compare-strip');
    expect(within(strip).getAllByText(/QUERY · 42ms · /)).toHaveLength(2);
    expect(await screen.findByTestId('diff-panel')).toHaveTextContent('Diff ready');
    const listbox = screen.getByRole('tree');
    expect(within(listbox).getByText('A')).toBeInTheDocument();
    expect(within(listbox).getByText('B')).toBeInTheDocument();
    fireEvent.click(within(listbox).getAllByRole('treeitem')[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Exit comparison' }));
    expect(controller.diff.handleDiffSelect).toHaveBeenCalledWith('b');
    expect(controller.diff.exitDiffMode).toHaveBeenCalledOnce();
  });

  it('does not let a log with no query be picked for a comparison', () => {
    const controller = makeController({
      list: { logs: [row({ id: 'export', queryCode: undefined })], totalCount: 1 },
      diff: { mode: true, logIds: [null, null] }
    });
    render(<LogsModalView controller={controller} />);
    const option = within(screen.getByRole('tree')).getByRole('treeitem');

    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveTextContent('No query to compare');
    fireEvent.click(option);
    expect(controller.diff.handleDiffSelect).not.toHaveBeenCalled();
  });

  it('offers Open in Tab for a row whose connection was deleted', () => {
    const orphan = row({ id: 'orphan', connectionId: null, queryCode: 'db.x.find()' });
    const detail = detailOf(orphan);
    const controller = makeController({
      list: { logs: [orphan], totalCount: 1 },
      selectedLog: { log: orphan, logId: 'orphan', detail }
    });
    render(<LogsModalView controller={controller} />);

    fireEvent.click(screen.getByTestId('logs-open-in-tab-btn'));
    expect(controller.actions.handleOpenInTab).toHaveBeenCalledWith(detail);
  });

  it('offers no Open in Tab and no compare for an administration row or a transfer', () => {
    const admin = row({
      id: 'adm',
      operationType: 'rename',
      queryCode: 'db.a.renameCollection("b")'
    });
    const controller = makeController({
      list: { logs: [admin], totalCount: 1 },
      selectedLog: { log: admin, logId: 'adm', detail: detailOf(admin) }
    });
    const { unmount } = render(<LogsModalView controller={controller} />);
    expect(screen.queryByTestId('logs-open-in-tab-btn')).toBeNull();
    // The legacy code still shows, and copies.
    expect(screen.getByTestId('logs-copy-query-btn')).toBeInTheDocument();
    unmount();

    const transfer = row({ id: 'exp', operationType: 'export', queryCode: 'db.a.find()' });
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [transfer], totalCount: 1 },
          diff: { mode: true, logIds: [null, null] }
        })}
      />
    );
    const option = within(screen.getByRole('tree')).getByRole('treeitem');
    expect(option).toHaveAttribute('aria-disabled', 'true');
  });

  it('draws a running row with no duration, and gives it no Delete and no tick', () => {
    const running = row({ id: 'run', status: 'running', durationMs: null });
    const { unmount } = render(
      <LogsModalView
        controller={makeController({
          list: { logs: [running], totalCount: 1 },
          selectedLog: { log: running, logId: 'run', detail: detailOf(running) }
        })}
      />
    );
    const option = within(screen.getByRole('tree')).getByRole('treeitem');
    expect(within(option).getByTestId('logs-status-running')).toBeInTheDocument();
    expect(option).toHaveTextContent('running');
    expect(option).not.toHaveTextContent('ms');
    expect(screen.queryByTestId('logs-delete-btn')).toBeNull();
    unmount();

    const controller = makeController({
      list: { logs: [running], totalCount: 1 },
      multiSelect: { mode: true, selectedIds: new Set() }
    });
    render(<LogsModalView controller={controller} />);
    const selectOption = within(screen.getByRole('tree')).getByRole('treeitem');
    expect(selectOption).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(selectOption);
    expect(controller.multiSelect.toggleSelect).not.toHaveBeenCalled();
  });

  it('names an interrupted row and an unknown outcome in words, each with its shape', () => {
    render(
      <LogsModalView
        controller={makeController({
          list: {
            logs: [
              row({ id: 'int', status: 'interrupted' }),
              row({ id: 'unk', status: 'unknown' })
            ],
            totalCount: 2
          }
        })}
      />
    );
    const [interrupted, unknown] = within(screen.getByRole('tree')).getAllByRole('treeitem');
    expect(within(interrupted!).getByTestId('logs-status-interrupted')).toBeInTheDocument();
    expect(interrupted).toHaveTextContent('interrupted');
    expect(within(unknown!).getByTestId('logs-status-unknown')).toBeInTheDocument();
    expect(unknown).toHaveTextContent('unknown outcome');
  });

  it('copies the full request, not the preview, and copies a cut preview only once it is whole', () => {
    const full = `db.orders.find({ note: "${'x'.repeat(600)}" })`;
    const selected = {
      ...row({ id: 'long', queryCode: full }),
      requestPreview: full.slice(0, 512)
    };
    // The detail has landed: both copies take the full text.
    const loaded = makeController({
      list: { logs: [selected], totalCount: 1 },
      selectedLog: {
        log: selected,
        logId: 'long',
        detail: detailOf(row({ id: 'long', queryCode: full }))
      }
    });
    const { unmount } = render(<LogsModalView controller={loaded} />);
    fireEvent.click(screen.getByTestId('logs-copy-query-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy Query Code to clipboard' }));
    expect(loaded.actions.handleCopyCode).toHaveBeenNthCalledWith(1, full);
    expect(loaded.actions.handleCopyCode).toHaveBeenNthCalledWith(2, full);
    unmount();
    // The detail is still loading: the block shows the cut preview and copies nothing.
    const loading = makeController({
      list: { logs: [selected], totalCount: 1 },
      selectedLog: { log: selected, logId: 'long', detail: undefined }
    });
    render(<LogsModalView controller={loading} />);
    expect(screen.queryByTestId('logs-copy-query-btn')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Query Code to clipboard' }));
    expect(loading.actions.handleCopyCode).not.toHaveBeenCalled();
  });

  it("shows an administration write's command in its own block, with no Copy Query", () => {
    const selected: ActivityRow = {
      ...row({ id: 'drop', queryCode: '' }),
      category: 'administration',
      action: 'drop',
      command: 'db.orders.drop()'
    };
    const controller = makeController({
      list: { logs: [selected], totalCount: 1 },
      selectedLog: { log: selected, logId: 'drop', detail: detailOf(selected) }
    });
    render(<LogsModalView controller={controller} />);
    expect(screen.getByText('Command')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy Command to clipboard' }));
    expect(controller.actions.handleCopyCode).toHaveBeenCalledWith('db.orders.drop()');
    expect(screen.queryByTestId('logs-copy-query-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('logs-open-in-tab-btn')).not.toBeInTheDocument();
  });

  it('shows full details and supports header and code-block actions', () => {
    const selected = row({ id: 'selected', error: 'A recoverable warning' });
    const detail = detailOf(selected, {
      response: { _truncated: true, docs: [1, 2, 3] },
      legacyMetadata: { scanned: 12 }
    });
    const controller = makeController({
      list: { logs: [selected], totalCount: 1 },
      selectedLog: { log: selected, logId: 'selected', detail },
      codeBlocks: { collapsedBlocks: new Set(['selected:metadata']) }
    });
    render(<LogsModalView controller={controller} />);

    expect(screen.getByText('Response was truncated (exceeded size limit)')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('logs-detail')).getByText('A recoverable warning')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand Result Metadata' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('logs-copy-query-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy Response' }));
    fireEvent.click(screen.getByTestId('logs-open-in-tab-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Query Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Query Response' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy Query Code to clipboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy Query Response to clipboard' }));

    expect(controller.actions.handleCopyCode).toHaveBeenCalledWith(selected.requestPreview);
    expect(controller.actions.handleCopyCode).toHaveBeenCalledWith(
      JSON.stringify(detail.response, null, 2)
    );
    expect(controller.actions.handleOpenInTab).toHaveBeenCalledWith(detail);
    expect(controller.codeBlocks.toggleCollapsed).toHaveBeenCalledWith('selected:query');
    expect(controller.codeBlocks.toggleCollapsed).toHaveBeenCalledWith('selected:response');

    // Delete lives behind the detail's More button, and the controller asks first.
    fireEvent.click(screen.getByTestId('logs-detail-more-btn'));
    fireEvent.click(screen.getByText('Delete this log…'));
    expect(controller.actions.handleDeleteLog).toHaveBeenCalledWith('selected');

    // The error comes FIRST in the body, above the query it belongs to.
    const pane = screen.getByTestId('logs-detail');
    const error = within(pane).getByTestId('logs-detail-error');
    const queryCode = within(pane).getByText('Query Code');
    expect(
      error.compareDocumentPosition(queryCode) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows response-disabled and rename detail context, and never blanks the body', () => {
    const selected = row({ id: 'selected' });
    const { rerender } = render(
      <LogsModalView
        controller={makeController({
          selectedLog: {
            log: selected,
            logId: 'selected',
            detail: detailOf(selected)
          },
          settings: { responseConfig: { mode: 'none', maxSizeKb: 10 } }
        })}
      />
    );
    expect(screen.getByText(/Response not stored/)).toBeInTheDocument();

    /*
     * The detail read must not take the body with it. The error and the start of the request come
     * off the list row, so blanking the pane while `getActivity` is in flight would hide what is
     * already in hand and unmount the Monaco editors on every click.
     */
    rerender(
      <LogsModalView
        controller={makeController({
          selectedLog: { log: selected, logId: 'selected', isDetailLoading: true }
        })}
      />
    );
    expect(screen.queryByText('Loading details...')).toBeNull();
    expect(screen.getByText('Query Code')).toBeInTheDocument();
    // ... and the hint waits for the record rather than flashing on a log that has a response.
    expect(screen.queryByText(/Response not stored/)).toBeNull();

    const renamed = row({
      id: 'rename',
      operationType: 'rename',
      resultMetadata: { result: { newCollectionName: 'orders_v2' } }
    });
    rerender(
      <LogsModalView
        controller={makeController({ selectedLog: { log: renamed, logId: 'rename' } })}
      />
    );
    // The context names the rename from `renamedTo`: `shop.orders → shop.orders_v2`.
    expect(screen.getByText(/shop\.orders → shop\.orders_v2/)).toBeInTheDocument();
  });

  it('clamps splitter dragging to its 25–65 percent range', () => {
    const setSplitPercent = vi.fn();
    render(
      <LogsModalView
        controller={makeController({ split: { splitPercent: 40, setSplitPercent } })}
      />
    );
    const detail = screen.getByTestId('logs-detail');
    const container = detail.parentElement!;
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({ width: 200 } as DOMRect);
    const handle = detail.previousElementSibling as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 300 });
    fireEvent.mouseMove(document, { clientX: -100 });
    fireEvent.mouseUp(document);

    expect(setSplitPercent).toHaveBeenCalledWith(65);
    expect(setSplitPercent).toHaveBeenCalledWith(25);
    expect(document.body.style.cursor).toBe('');
  });

  // The divider is keyboard-operable, not mouse-only. Each of the five keys below is a separate
  // mechanism: break any one of the four branches or the shift multiplier and exactly one
  // expectation here fails.
  it('moves the splitter from the keyboard, over the same clamp as the drag', () => {
    const setSplitPercent = vi.fn();
    render(
      <LogsModalView
        controller={makeController({ split: { splitPercent: 40, setSplitPercent } })}
      />
    );
    const handle = screen.getByRole('separator', { name: 'Resize log list' });

    expect(handle).toHaveAttribute('aria-valuenow', '40');
    expect(handle).toHaveAttribute('aria-valuemin', '25');
    expect(handle).toHaveAttribute('aria-valuemax', '65');

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(setSplitPercent).toHaveBeenLastCalledWith(41);
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(setSplitPercent).toHaveBeenLastCalledWith(39);
    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    expect(setSplitPercent).toHaveBeenLastCalledWith(45);
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(setSplitPercent).toHaveBeenLastCalledWith(25);
    fireEvent.keyDown(handle, { key: 'End' });
    expect(setSplitPercent).toHaveBeenLastCalledWith(65);

    // An unhandled key must not write at all, or holding any key nudges the split.
    setSplitPercent.mockClear();
    fireEvent.keyDown(handle, { key: 'a' });
    expect(setSplitPercent).not.toHaveBeenCalled();
  });
});

describe('LogsModalView — the AI marker', () => {
  it('marks exactly the rows an AI client ran', () => {
    const controller = makeController({
      list: {
        logs: [
          row({ id: 'log-user', origin: 'user' }),
          row({ id: 'log-ai', origin: 'mcp' }),
          // Every row written before 1.10.0 has no origin at all; the repository maps it to
          // `'user'`, and an absent value must never draw the chip either.
          row({ id: 'log-legacy' })
        ],
        totalCount: 3
      }
    });
    render(<LogsModalView controller={controller} />);

    // A glyph, not the letters "AI" — the row already carries three lettered fields and a
    // fourth is one more word to parse. It is the row's only carrier of "an assistant ran
    // this", so it is named for assistive tech rather than hidden from it.
    const marks = screen.getAllByTitle('Run by an AI client over MCP');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent('');
    expect(screen.getByLabelText('Run by an AI client over MCP')).toBe(marks[0]);
  });

  it('names the source in the detail pane, and only for an AI row', () => {
    const aiLog = row({ id: 'log-ai', origin: 'mcp' });
    render(
      <LogsModalView
        controller={makeController({ selectedLog: { log: aiLog, logId: aiLog.logId } })}
      />
    );
    expect(screen.getByTestId('logs-detail-source')).toHaveTextContent('AI assistant');
    // The link to the call that produced it: what was asked, and who approved it.
    // It is the shared Button's link variant (mocked here), not a hand-made class recipe.
    expect(screen.getByTestId('logs-detail-open-ai-activity')).not.toHaveAttribute('class');
    fireEvent.click(screen.getByTestId('logs-detail-open-ai-activity'));

    const userLog = row({ id: 'log-user' });
    render(
      <LogsModalView
        controller={makeController({ selectedLog: { log: userLog, logId: userLog.logId } })}
      />
    );
    expect(screen.getAllByTestId('logs-detail-source')).toHaveLength(1);
  });
});

describe('LogsModalView — a selection the operations page does not hold', () => {
  /**
   * The AI half's "Open operation log" selects by id, and that log is off-page nearly every time:
   * it is `origin: 'mcp'`, so a Source=User view excludes it outright. While the by-id record is in
   * flight the pane must not render the empty state, which reads as a link that did nothing.
   */
  it('shows the detail loading state rather than the empty one', () => {
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [row({ id: 'log-2' })], totalCount: 1 },
          selectedLog: { log: null, logId: 'log-1', isDetailLoading: true }
        })}
      />
    );

    expect(screen.getByTestId('logs-detail-loading')).toBeInTheDocument();
    expect(screen.queryByText('Select a log to view details')).toBeNull();
  });

  it('still prompts when nothing at all is selected', () => {
    render(<LogsModalView controller={makeController({ list: { logs: [row()] } })} />);

    expect(screen.getByText('Select a log to view details')).toBeInTheDocument();
    expect(screen.queryByTestId('logs-detail-loading')).toBeNull();
  });
});

describe('LogsModalView — the database type filter', () => {
  it('offers the filter only when the logs hold more than one database type', () => {
    const { unmount } = render(<LogsModalView controller={makeController()} />);
    fireEvent.click(screen.getByTestId('logs-add-filter'));
    expect(screen.queryByRole('menuitem', { name: 'Database type' })).toBeNull();
    unmount();

    render(
      <LogsModalView controller={makeController({ filters: { showProviderFilter: true } })} />
    );
    fireEvent.click(screen.getByTestId('logs-add-filter'));
    expect(screen.getByRole('menuitem', { name: 'Database type' })).toBeInTheDocument();
  });
});

describe('LogsModalView — a PostgreSQL request reads as SQL', () => {
  it('draws the stored SQL in the SQL language', () => {
    const sql: ActivityRow = {
      ...row({ id: 'pg-1', queryCode: 'SELECT 1' }),
      providerId: 'postgresql'
    };
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [sql], totalCount: 1 },
          selectedLog: { log: sql, logId: 'pg-1' }
        })}
      />
    );
    expect(screen.getByTestId('viewer-sql')).toHaveTextContent('SELECT 1');
  });
});

describe('LogsModalView: a Redis request is titled Commands', () => {
  it('titles the stored commands Commands, and a MongoDB request Query Code', () => {
    const redis: ActivityRow = {
      ...row({ id: 'rd-1', queryCode: 'GET session:7' }),
      providerId: 'redis'
    };
    const { rerender } = render(
      <LogsModalView
        controller={makeController({
          list: { logs: [redis], totalCount: 1 },
          selectedLog: { log: redis, logId: 'rd-1' }
        })}
      />
    );
    expect(screen.getByText('Commands')).toBeInTheDocument();
    expect(screen.queryByText('Query Code')).toBeNull();
    const mongo = row({ id: 'mg-1', queryCode: 'db.a.find()' });
    rerender(
      <LogsModalView
        controller={makeController({
          list: { logs: [mongo], totalCount: 1 },
          selectedLog: { log: mongo, logId: 'mg-1' }
        })}
      />
    );
    expect(screen.getByText('Query Code')).toBeInTheDocument();
  });
});

describe("LogsModalView — a SQL write's row", () => {
  it('shows the command, the count and the outcome as metadata; opens as a draft; has no Retry', () => {
    const write: ActivityRow = {
      ...row({ id: 'pg-w', queryCode: 'DELETE FROM t WHERE id = 1', status: 'unknown' }),
      providerId: 'postgresql',
      command: 'DELETE',
      writeOutcome: 'unknown',
      counts: { returned: '0' }
    };
    const { requestPreview: _r, ...activity } = write;
    const detail: ActivityDetail = {
      activity,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: 'DELETE FROM t WHERE id = 1',
        parameters: []
      }
    } as ActivityDetail;
    const controller = makeController({
      list: { logs: [write], totalCount: 1 },
      selectedLog: { log: write, logId: 'pg-w', detail }
    });
    render(<LogsModalView controller={controller} />);
    // The tag is a fact under Result Metadata, not an administration command block.
    expect(screen.queryByText('Command')).toBeNull();
    const metadata = screen.getByRole('button', { name: 'Copy Result Metadata to clipboard' });
    fireEvent.click(metadata);
    expect(controller.actions.handleCopyCode).toHaveBeenCalledWith(
      expect.stringContaining('"command": "DELETE"')
    );
    expect(controller.actions.handleCopyCode).toHaveBeenCalledWith(
      expect.stringContaining('"writeOutcome": "unknown"')
    );
    // Open as draft opens it and runs nothing (the action is `openSqlDraft`); nothing retries it.
    fireEvent.click(screen.getByTestId('logs-open-in-tab-btn'));
    expect(controller.actions.handleOpenInTab).toHaveBeenCalledWith(detail);
    expect(screen.queryByRole('button', { name: /retry|run again/i })).toBeNull();
  });
});

describe('LogsModalView — the views row and the filters of a view', () => {
  beforeEach(() => {
    probes.selects.length = 0;
  });

  it('draws no view tabs, and offers the failed rows of the list in the count line', () => {
    const show = vi.fn();
    const { rerender } = render(<LogsModalView controller={makeController()} />);
    expect(screen.queryByRole('radiogroup', { name: 'Log views' })).toBeNull();
    expect(screen.queryByTestId('logs-failed')).toBeNull();

    rerender(
      <LogsModalView controller={makeController({ filters: { failed: { count: 4, show } } })} />
    );
    const link = screen.getByTestId('logs-failed');
    expect(link).toHaveTextContent('4 failed');
    fireEvent.click(link);
    expect(show).toHaveBeenCalledOnce();
  });

  it('keeps the Status filter, and hides Collection for connection rows', () => {
    render(
      <LogsModalView
        controller={makeController({
          filters: { viewId: 'failed-connections', showCollectionFilter: false }
        })}
      />
    );
    fireEvent.click(screen.getByTestId('logs-add-filter'));
    expect(screen.getByRole('menuitem', { name: 'Status' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Collection' })).toBeNull();
  });

  it('says what an empty Failed connections view means, with no button', () => {
    render(
      <LogsModalView
        controller={makeController({
          filters: { viewId: 'failed-connections' },
          list: { logs: [] }
        })}
      />
    );
    expect(screen.getByText('No failed connections')).toBeInTheDocument();
    expect(
      screen.getByText('Connection tests and opens that fail show up here.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull();
  });

  it('shows the attempts-of-one-run chip, and its button clears it', () => {
    const clearParentFilter = vi.fn();
    render(
      <LogsModalView
        controller={makeController({
          filters: { parentFilter: { label: 'find on orders' }, clearParentFilter }
        })}
      />
    );
    expect(screen.getByTestId('logs-parent-chip')).toHaveTextContent('Attempts of: find on orders');
    fireEvent.click(screen.getByRole('button', { name: 'Show every connection row' }));
    expect(clearParentFilter).toHaveBeenCalled();
  });
});

describe('LogsModalView — nesting', () => {
  const root = (): ActivityRow => ({
    ...row({ id: 'root', status: 'success', operationType: 'query', durationMs: 20 }),
    children: { total: 3, failed: 1, running: 1 }
  });
  const child = (id: string, over: Partial<ActivityRow> = {}): ActivityRow => ({
    ...row({ id, status: 'error', operationType: 'query', durationMs: 5, queryCode: undefined }),
    category: 'connection',
    action: 'open',
    parentOperationId: 'root',
    ...over
  });

  it('draws a root with its chevron and children words, and its open children one level in', () => {
    const toggleExpanded = vi.fn();
    const r = root();
    const a = child('a-1', {
      error: { code: 'AUTH', phase: 'auth', message: 'password authentication failed' },
      origin: 'system'
    });
    render(
      <LogsModalView
        controller={makeController({
          list: {
            logs: [r],
            toggleExpanded,
            entries: [
              { kind: 'row', key: 'root', row: r, level: 1, expandable: true, expanded: true },
              {
                kind: 'row',
                key: 'a-1',
                row: a,
                level: 2,
                expandable: false,
                expanded: false,
                parent: r
              },
              { kind: 'more', key: 'root:more', parent: r, total: 120 }
            ]
          }
        })}
      />
    );
    const [rootItem, childItem] = within(screen.getByRole('tree')).getAllByRole('treeitem');
    expect(rootItem).toHaveAttribute('aria-level', '1');
    expect(rootItem).toHaveAttribute('aria-expanded', 'true');
    expect(childItem).toHaveAttribute('aria-level', '2');
    expect(childItem).not.toHaveAttribute('aria-expanded');
    expect(within(rootItem!).getByTestId('logs-row-children')).toHaveTextContent(
      '3 attempts, 1 failed, 1 running'
    );
    // The stage goes before the stored message, and Monghoul's own work says so.
    expect(childItem).toHaveTextContent('Failed while signing in: password authentication failed');
    expect(within(childItem!).getByTestId('logs-row-automatic')).toHaveTextContent('Automatic');
    fireEvent.click(within(rootItem!).getByTestId('logs-row-chevron'));
    expect(toggleExpanded).toHaveBeenCalledWith('root');
    expect(screen.getByTestId('logs-group-more')).toHaveTextContent('Show all 120 attempts');
  });

  // happy-dom computes no layout, so the case checks the measure's input: the virtual list keeps
  // each height by the entry's key. Keyed by index, a row would take the height of the row that
  // held its index before a root opened, and rows would overlap.
  it('keys the measured heights by entry, so an open root does not move heights to other rows', () => {
    const r = root();
    const a = child('a-1');
    const below = row({ id: 'below' });
    const entries = [
      {
        kind: 'row' as const,
        key: 'root',
        row: r,
        level: 1 as const,
        expandable: true,
        expanded: true
      },
      {
        kind: 'row' as const,
        key: 'a-1',
        row: a,
        level: 2 as const,
        expandable: false,
        expanded: false,
        parent: r
      },
      { kind: 'more' as const, key: 'root:more', parent: r, total: 120 },
      {
        kind: 'row' as const,
        key: 'below',
        row: below,
        level: 1 as const,
        expandable: false,
        expanded: false
      }
    ];
    render(<LogsModalView controller={makeController({ list: { logs: [r, below], entries } })} />);
    const keyOf = probes.virtualizer?.getItemKey;
    expect(keyOf).toBeDefined();
    expect([0, 1, 2, 3].map((i) => keyOf!(i))).toEqual(['root', 'a-1', 'root:more', 'below']);
  });

  it('says when the children could not be read, with Try again', () => {
    const retry = vi.fn();
    const r = root();
    render(
      <LogsModalView
        controller={makeController({
          list: {
            logs: [r],
            entries: [
              { kind: 'row', key: 'root', row: r, level: 1, expandable: true, expanded: true },
              { kind: 'status', key: 'root:status', parent: r, status: 'error', retry }
            ]
          }
        })}
      />
    );
    const entry = screen.getByTestId('logs-group-error');
    expect(entry).toHaveTextContent('Could not read the attempts.');
    fireEvent.click(within(entry).getByRole('button', { name: /Try again/ }));
    expect(retry).toHaveBeenCalled();
  });

  it('says that a connection row of a flat list was opened for a query', () => {
    const a = child('a-1');
    render(<LogsModalView controller={makeController({ list: { logs: [a], nested: false } })} />);
    expect(screen.getByTestId('logs-row-opened-for-query')).toHaveTextContent('Opened for a query');
  });

  it('does not repeat "Opened for a query" under the chip of one run', () => {
    const a = child('a-1');
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [a], nested: false },
          filters: { parentFilter: { label: 'find on orders' } }
        })}
      />
    );
    expect(screen.queryByTestId('logs-row-opened-for-query')).toBeNull();
    expect(within(screen.getByRole('tree')).getByRole('treeitem')).not.toHaveAccessibleName(
      /Opened for a query/
    );
  });
});

describe('LogsModalView — the detail of a connection row', () => {
  const failedOpen = (): ActivityRow => ({
    ...row({ id: 'c-1', status: 'error', queryCode: undefined }),
    category: 'connection',
    action: 'open',
    origin: 'system',
    reason: 'connection-lost',
    attempt: 3,
    parentOperationId: 'run-1',
    error: { code: 'AUTH', phase: 'auth', message: 'password authentication failed' }
  });

  function renderDetail(
    log: ActivityRow,
    selection: Partial<LogsModalController['selectedLog']> = {}
  ) {
    const handleOpenConnectionSettings = vi.fn();
    const handleCopySummary = vi.fn();
    const showConnectionAttempts = vi.fn();
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [log] },
          selectedLog: {
            log,
            logId: log.logId,
            detail: { activity: log, parent: { logId: 'run-log' } },
            handleOpenConnectionSettings,
            handleCopySummary,
            showConnectionAttempts,
            ...selection
          }
        })}
      />
    );
    return { handleOpenConnectionSettings, handleCopySummary, showConnectionAttempts };
  }

  it('offers the settings, the summary and the attempts, and no Open in Tab, Retry or Replay', () => {
    const calls = renderDetail(failedOpen(), {
      actions: { openDraft: false, openSettings: true, copySummary: true, showAttempts: true }
    });
    const detail = screen.getByTestId('logs-detail');
    fireEvent.click(within(detail).getByTestId('logs-open-settings-btn'));
    fireEvent.click(within(detail).getByTestId('logs-copy-summary-btn'));
    fireEvent.click(within(detail).getByTestId('logs-show-connection-attempts-btn'));
    expect(calls.handleOpenConnectionSettings).toHaveBeenCalled();
    expect(calls.handleCopySummary).toHaveBeenCalled();
    expect(calls.showConnectionAttempts).toHaveBeenCalledWith('connection-1');
    expect(within(detail).queryByTestId('logs-open-in-tab-btn')).toBeNull();
    expect(within(detail).queryByTestId('logs-copy-query-btn')).toBeNull();
    expect(within(detail).queryByRole('button', { name: /Retry|Replay/ })).toBeNull();
  });

  it('offers no settings where the profile is gone or the test was never saved', () => {
    renderDetail(failedOpen(), {
      actions: { openDraft: false, openSettings: false, copySummary: true, showAttempts: false }
    });
    expect(screen.queryByTestId('logs-open-settings-btn')).toBeNull();
    expect(screen.getByTestId('logs-copy-summary-btn')).toBeInTheDocument();
  });

  it('puts the stage above the message, and says why Monghoul reconnected', () => {
    renderDetail(failedOpen());
    expect(screen.getByTestId('logs-detail-stage')).toHaveTextContent('Failed while signing in');
    expect(screen.getByTestId('logs-detail-error')).toHaveTextContent(
      'password authentication failed'
    );
    expect(screen.getByTestId('logs-detail-system')).toHaveTextContent(
      'Started by Monghoul, not by you'
    );
    expect(screen.getByTestId('logs-detail-system')).toHaveTextContent(
      'Connection lost, so Monghoul reconnected'
    );
    expect(screen.getByTestId('logs-detail-system')).toHaveTextContent('attempt 3');
    expect(screen.getByTestId('logs-detail-parent')).toHaveTextContent('Opened for a query');
  });

  it('draws the steps, a cut one with no time, and the truncation line', () => {
    renderDetail(failedOpen(), {
      timeline: {
        truncated: true,
        spanMs: 5010,
        bars: [
          {
            sequence: 1,
            title: 'Opening the SSH tunnel',
            durationMs: 120,
            offsetPct: 0,
            widthPct: 20,
            outcome: 'success',
            cut: false,
            running: false
          },
          {
            sequence: 2,
            title: 'Signing in',
            durationMs: null,
            offsetPct: 20,
            widthPct: 80,
            outcome: null,
            cut: true,
            running: false
          }
        ]
      }
    });
    const steps = screen.getAllByTestId('logs-step');
    expect(steps[0]).toHaveTextContent('Opening the SSH tunnel120ms');
    expect(steps[1]).toHaveTextContent('Signing inno end recorded');
    // The cut step's mark sits on its own step's track, as an outline with no fill.
    const cut = within(steps[1]!).getByTestId('logs-step-cut');
    expect(within(steps[1]!).getByTestId('logs-step-track')).toContainElement(cut);
    expect(cut.style.backgroundColor).toBe('');
    expect(cut.style.left).toBe('20%');
    expect(within(steps[0]!).getByTestId('logs-step-bar').style.backgroundColor).not.toBe('');
    expect(screen.getByText('The first 64 steps are shown.')).toBeInTheDocument();
    // The axis says the scale, so a bar reads as a time and not as progress.
    expect(screen.getByTestId('logs-steps-axis')).toHaveTextContent('0 ms');
  });

  it('says in one line, with no button, when the steps could not be read', () => {
    renderDetail(failedOpen(), { stepsFailed: true });
    expect(screen.getByText('Could not read the steps.')).toBeInTheDocument();
  });

  it('lists a query`s attempts in its Connection attempts block, each with View attempt', () => {
    const query: ActivityRow = {
      ...row({ id: 'q-1' }),
      children: { total: 2, failed: 1, running: 0 }
    };
    const handleSelectLog = vi.fn();
    const attempt = { ...failedOpen(), logId: 'c-9' };
    renderDetail(query, { attempts: [attempt], handleSelectLog });
    const block = screen.getByTestId('logs-detail-attempts');
    expect(within(block).getByTestId('logs-attempt')).toHaveTextContent('Failed while signing in');
    expect(block).toHaveAccessibleName('Connection attempts');
    fireEvent.click(within(block).getByRole('button', { name: 'View attempt' }));
    expect(handleSelectLog).toHaveBeenCalledWith('c-9');
    // Two attempts, one read: the rest are one click away.
    expect(within(block).getByRole('button', { name: 'Show all 2 attempts' })).toBeInTheDocument();
  });
});

describe('LogsModalView — the narrow layout', () => {
  beforeEach(() => {
    probes.selects.length = 0;
  });

  // happy-dom measures every box at 0, so the case passes `narrow` through the bridge's seam.
  it('shows the list full width with no splitter, and a row opens its detail', () => {
    const openDetail = vi.fn();
    const handleSelectLog = vi.fn();
    const log = row({ id: 'n-1' });
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [log] },
          selectedLog: { handleSelectLog },
          layout: { narrow: true, openDetail }
        })}
      />
    );
    expect(screen.queryByRole('separator')).toBeNull();
    expect(screen.queryByTestId('logs-detail')).toBeNull();
    fireEvent.click(within(screen.getByRole('tree')).getByRole('treeitem'));
    expect(openDetail).toHaveBeenCalledWith('n-1');
    expect(handleSelectLog).not.toHaveBeenCalled();
  });

  it('shows the detail in the list`s place with Back, and keeps the list mounted', () => {
    const handleBack = vi.fn();
    const log = row({ id: 'n-1' });
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [log] },
          selectedLog: { log, logId: 'n-1' },
          layout: { narrow: true, detailOpen: true, handleBack }
        })}
      />
    );
    expect(screen.getByTestId('logs-narrow-detail')).toBeInTheDocument();
    expect(screen.getByTestId('logs-detail')).toBeInTheDocument();
    // The list stays in the tree, hidden, so its scroll and its rows come back with Back.
    expect(screen.getByTestId('logs-list')).toBeInTheDocument();
    // The summary below names the type, so the Back row says Back only.
    expect(screen.getByTestId('logs-narrow-back').parentElement).toHaveTextContent(/^Back$/);
    fireEvent.click(screen.getByTestId('logs-narrow-back'));
    expect(handleBack).toHaveBeenCalled();
  });

  it('goes Back from a narrow comparison to pick another B, or exits it', () => {
    const changeSecondSide = vi.fn();
    const exitDiffMode = vi.fn();
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [row({ id: 'a' }), row({ id: 'b' })], totalCount: 2 },
          diff: { mode: true, logIds: ['a', 'b'], changeSecondSide, exitDiffMode },
          layout: { narrow: true }
        })}
      />
    );
    expect(screen.getByTestId('logs-narrow-detail')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('logs-narrow-back'));
    expect(changeSecondSide).toHaveBeenCalledOnce();
    expect(exitDiffMode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Exit comparison' }));
    expect(exitDiffMode).toHaveBeenCalledOnce();
  });
});

describe('LogsModalView — the export tick keeps the More menu open', () => {
  it('ticks Include captured requests above the exports and leaves the menu open', () => {
    const controller = makeController();
    render(<LogsModalView controller={controller} />);
    fireEvent.click(screen.getByRole('button', { name: 'More log actions' }));
    const tick = screen.getByRole('menuitemcheckbox', { name: 'Include captured requests' });
    fireEvent.click(tick);
    expect(controller.actions.toggleIncludeRequests).toHaveBeenCalledOnce();
    // Still open: the exports that read the tick are on screen, and below it.
    const json = screen.getByTestId('menu-item-export-json');
    expect(tick.compareDocumentPosition(json) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The hint is printed once.
    expect(screen.getAllByText(/every row of the filter/i)).toHaveLength(1);
  });

  it('draws the hint under the label so the row can wrap in a narrow window', () => {
    render(<LogsModalView controller={makeController()} />);
    fireEvent.click(screen.getByRole('button', { name: 'More log actions' }));
    const tick = screen.getByRole('menuitemcheckbox', { name: 'Include captured requests' });
    const hint = screen.getByTestId('menu-hint-export-requests');
    // The hint wraps under the label, so it cannot overflow a 280px window.
    expect(hint.className).toContain('whitespace-normal');
    expect(hint.className).not.toContain('flex-shrink-0');
    expect(tick).toHaveAttribute('aria-describedby', hint.id);
    // The other rows keep no hint, or keep their short one beside the label.
    expect(screen.queryByTestId('menu-hint-export-json')).toBeNull();
  });
});

describe('LogsModalView — the narrow layout keeps the keyboard', () => {
  it('focuses Back when the detail opens, and the list again on Back', () => {
    const log = row({ id: 'n-1' });
    const listRef = { current: null as HTMLDivElement | null };
    const base = {
      list: { logs: [log], listContainerRef: listRef },
      selectedLog: { log, logId: 'n-1' }
    };
    const { rerender } = render(
      <LogsModalView controller={makeController({ ...base, layout: { narrow: true } })} />
    );
    // The list is the ref's element: the view gives it the ref.
    listRef.current = screen.getByTestId('logs-list') as HTMLDivElement;
    listRef.current.focus();

    rerender(
      <LogsModalView
        controller={makeController({ ...base, layout: { narrow: true, detailOpen: true } })}
      />
    );
    expect(document.activeElement).toBe(screen.getByTestId('logs-narrow-back'));

    rerender(<LogsModalView controller={makeController({ ...base, layout: { narrow: true } })} />);
    expect(document.activeElement).toBe(screen.getByTestId('logs-list'));
  });
});

describe('LogsModalView — row names, selection counts and first focus', () => {
  it('the steps read that failed has Try again', () => {
    const retrySteps = vi.fn();
    const log = row({ id: 's-1' });
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [log] },
          selectedLog: { log, logId: 's-1', stepsFailed: true, retrySteps }
        })}
      />
    );
    expect(screen.getByText('Could not read the steps.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(retrySteps).toHaveBeenCalled();
  });

  it('a row`s accessible name holds its attempts, its stage and its source', () => {
    const r: ActivityRow = {
      ...row({ id: 'q-1', status: 'success' }),
      children: { total: 3, failed: 2, running: 0 }
    };
    const c: ActivityRow = {
      ...row({ id: 'c-1', status: 'error', queryCode: undefined }),
      category: 'connection',
      action: 'reconnect',
      origin: 'system',
      parentOperationId: 'q-1',
      error: { code: 'AUTH', phase: 'auth', message: 'denied' }
    };
    render(
      <LogsModalView controller={makeController({ list: { logs: [r, c], nested: false } })} />
    );
    const [rootItem, childItem] = within(screen.getByRole('tree')).getAllByRole('treeitem');
    expect(rootItem!.getAttribute('aria-label')).toContain('3 attempts, 2 failed');
    const name = childItem!.getAttribute('aria-label') ?? '';
    expect(name).toContain('Failed while signing in');
    expect(name).toContain('Automatic');
    expect(name).toContain('Opened for a query');
  });

  it('Select page counts the rows it ticks, the open children too', () => {
    const r: ActivityRow = { ...row({ id: 'q-1' }), children: { total: 2, failed: 0, running: 0 } };
    const a = { ...row({ id: 'a-1' }), parentOperationId: 'q-1' };
    const b = { ...row({ id: 'a-2' }), parentOperationId: 'q-1' };
    const busy = { ...row({ id: 'busy', status: 'running' }) };
    render(
      <LogsModalView
        controller={makeController({
          multiSelect: { mode: true },
          list: {
            logs: [r, busy],
            entries: [
              { kind: 'row', key: 'q-1', row: r, level: 1, expandable: true, expanded: true },
              {
                kind: 'row',
                key: 'a-1',
                row: a,
                level: 2,
                expandable: false,
                expanded: false,
                parent: r
              },
              {
                kind: 'row',
                key: 'a-2',
                row: b,
                level: 2,
                expandable: false,
                expanded: false,
                parent: r
              },
              { kind: 'row', key: 'busy', row: busy, level: 1, expandable: false, expanded: false }
            ]
          }
        })}
      />
    );
    // Three rows, as selectAll ticks them; the running row has no tick.
    expect(screen.getByRole('button', { name: /Select page \(3\)/ })).toBeInTheDocument();
  });

  it('the search box takes the first focus, not the first view button', () => {
    render(<LogsModalView controller={makeController()} />);
    expect(document.activeElement).toBe(screen.getByTestId('logs-search'));
  });
});

describe('LogsModalView — a row is plain markup', () => {
  it('holds no hook, no subscription and no listener in a row, so rows cost no controller', () => {
    const costly = (file: SourceFile) =>
      file.calls.filter((name) =>
        /(^|\.)(use[A-Z]\w*|addEventListener|createQuery|defineController)$|^ctx\.on$/.test(name)
      );
    const row = readRendererFile('features/modals/system/logsModal/list/logsModal.row.tsx');
    // The control: the row file makes calls the scan reads.
    expect(row.calls.length).toBeGreaterThan(3);
    expect(costly(row)).toEqual([]);
    const planted = sampleSource(
      'src/renderer/x.tsx',
      '// useState(0)\nconst [a] = useState(0);\nwindow.addEventListener("x", f);\nctx.on(e, f);'
    );
    expect(costly(planted)).toEqual(['useState', 'window.addEventListener', 'ctx.on']);
  });
});

describe('LogsModalView — a storm of 2,000 attempts', () => {
  it('draws the root, its 50 first attempts and Show all 2000 attempts, never 2,000 rows', () => {
    const storm: ActivityRow = {
      ...row({ id: 'storm', status: 'error' }),
      children: { total: 2000, failed: 2000, running: 0 }
    };
    const children = Array.from({ length: 50 }, (_, i) => ({
      ...row({ id: `re-${i}`, status: 'error', queryCode: undefined }),
      category: 'connection',
      action: 'reconnect',
      parentOperationId: 'storm'
    }));
    const showAttemptsOf = vi.fn();
    render(
      <LogsModalView
        controller={makeController({
          list: {
            logs: [storm],
            showAttemptsOf,
            entries: [
              { kind: 'row', key: 'storm', row: storm, level: 1, expandable: true, expanded: true },
              ...children.map((child) => ({
                kind: 'row' as const,
                key: child.logId,
                row: child,
                level: 2 as const,
                expandable: false,
                expanded: false,
                parent: storm
              })),
              { kind: 'more', key: 'storm:more', parent: storm, total: 2000 }
            ]
          }
        })}
      />
    );
    expect(within(screen.getByRole('tree')).getAllByTestId('logs-row')).toHaveLength(51);
    expect(screen.getByTestId('logs-row-children')).toHaveTextContent('2000 attempts, 2000 failed');
    const more = screen.getByTestId('logs-group-more');
    // The count is printed with the locale's thousands mark.
    expect(more).toHaveTextContent(/Show all 2\D?000 attempts/);
    fireEvent.click(within(more).getByRole('button'));
    expect(showAttemptsOf).toHaveBeenCalledWith(storm);
  });
});

describe('LogsModalView — rows and detail of option A', () => {
  beforeEach(() => {
    probes.selects.length = 0;
  });

  it('labels the first row of a day only, and prints the clock time', () => {
    const logs = [row({ id: 'a' }), row({ id: 'b' })];
    render(<LogsModalView controller={makeController({ list: { logs, totalCount: 2 } })} />);
    const labels = screen.getAllByTestId('logs-day-label');
    expect(labels).toHaveLength(1);
    expect(labels[0]).toHaveTextContent(dayWords(logs[0]!.startedAt, Date.now()));
    expect(screen.getAllByText(clockTime(logs[0]!.startedAt))).toHaveLength(2);
    // The day label is not part of the row, and the row's name still holds the date.
    expect(screen.getAllByRole('treeitem')[0]).not.toContainElement(labels[0]!);
  });

  it('puts the error before the query on a failed row, and draws no connection dot', () => {
    const failed = row({ id: 'f', status: 'error', error: 'E11000 duplicate key' });
    const { container } = render(
      <LogsModalView controller={makeController({ list: { logs: [failed], totalCount: 1 } })} />
    );
    const item = screen.getByRole('treeitem');
    expect(within(item).getByText('E11000 duplicate key')).toBeInTheDocument();
    expect(within(item).queryByText('db.orders.find({ active: true })')).toBeNull();
    expect(container.querySelector('.connection-dot')).toBeNull();
  });

  it('leads the detail with the outcome, the swatch and the time', () => {
    const failed = row({ id: 'f', status: 'error', error: 'E11000 duplicate key' });
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [failed], totalCount: 1 },
          selectedLog: { log: failed, logId: 'f', detail: detailOf(failed) }
        })}
      />
    );
    expect(screen.getByTestId('logs-detail-outcome')).toHaveTextContent(outcomeSentence(failed));
    expect(screen.getByTestId('logs-detail-outcome')).toHaveTextContent(/^Query failed after/);
    expect(screen.getByTestId('logs-detail-swatch')).toHaveStyle({ backgroundColor: '#22c55e' });
    // Delete is not a button of its own.
    expect(screen.queryByTestId('logs-delete-btn')).toBeNull();
  });

  it('draws no More button on a log whose work still runs', () => {
    const running = row({ id: 'r', status: 'running', durationMs: null });
    render(
      <LogsModalView
        controller={makeController({
          list: { logs: [running], totalCount: 1 },
          selectedLog: { log: running, logId: 'r', detail: detailOf(running) }
        })}
      />
    );
    expect(screen.getByTestId('logs-detail-outcome')).toHaveTextContent('Query is running');
    expect(screen.queryByTestId('logs-detail-more-btn')).toBeNull();
  });
});

describe('LogsModalView — connections and object loads hidden by default', () => {
  it('offers the hidden rows with their count, and a chip hides them again', () => {
    const setShown = vi.fn();
    const { rerender } = render(
      <LogsModalView
        controller={makeController({
          filters: { minorWork: { shown: false, hiddenCount: 40, setShown } }
        })}
      />
    );
    const link = screen.getByTestId('logs-show-minor');
    expect(link).toHaveTextContent('Show connections and object loads (40)');
    fireEvent.click(link);
    expect(setShown).toHaveBeenCalledWith(true);
    expect(screen.queryByTestId('logs-chip-minor')).toBeNull();

    rerender(
      <LogsModalView
        controller={makeController({
          filters: { minorWork: { shown: true, hiddenCount: 0, setShown } }
        })}
      />
    );
    expect(screen.queryByTestId('logs-show-minor')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide connections and object loads' }));
    expect(setShown).toHaveBeenCalledWith(false);
  });

  it('offers nothing when no row is hidden', () => {
    render(
      <LogsModalView
        controller={makeController({
          filters: { minorWork: { shown: false, hiddenCount: 0, setShown: vi.fn() } }
        })}
      />
    );
    expect(screen.queryByTestId('logs-show-minor')).toBeNull();
  });

  it('says on the empty work list that connections are hidden, only when some are', () => {
    const minorWork = { shown: false, hiddenCount: 3, setShown: vi.fn() };
    const { rerender } = render(
      <LogsModalView
        controller={makeController({ filters: { viewId: 'work', minorWork }, list: { logs: [] } })}
      />
    );
    expect(screen.getByText('No queries or changes yet')).toBeInTheDocument();
    expect(screen.getByText(/Connections and object loads are hidden/)).toBeInTheDocument();

    // An empty log hides nothing, so the hint would name a link that is not there.
    rerender(
      <LogsModalView
        controller={makeController({
          filters: { viewId: 'work', minorWork: { ...minorWork, hiddenCount: 0 } },
          list: { logs: [] }
        })}
      />
    );
    expect(screen.queryByText(/Connections and object loads are hidden/)).toBeNull();
  });

  it('prints a connection name as it is, counts and all', () => {
    const controller = makeController({ filters: { connectionFilter: 'p1' } });
    controller.options.connectionOptions = [
      { value: 'all', label: 'All Connections' },
      { value: 'p1', label: 'Production (1)' }
    ];
    render(<LogsModalView controller={controller} />);
    expect(screen.getByTestId('logs-chip-connection')).toHaveTextContent(
      'Connection: Production (1)'
    );
  });

  it('picks a collection in the searchable select, opened from + Filter', () => {
    const controller = makeController();
    render(<LogsModalView controller={controller} />);
    fireEvent.click(screen.getByTestId('logs-add-filter'));
    probes.selects.length = 0;
    fireEvent.click(screen.getByRole('menuitem', { name: 'Collection…' }));
    const chip = screen.getByTestId('logs-chip-collection');
    expect(chip).toHaveTextContent('Collection:');
    const picker = probes.selects.find((p) => p.placeholder === 'Pick one');
    expect(picker).toMatchObject({ searchable: true, defaultOpen: true });
    act(() => picker!.onChange('orders'));
    expect(controller.filters.handleCollectionChange).toHaveBeenCalledWith('orders');
    fireEvent.click(within(chip).getByRole('button', { name: 'Clear the Collection filter' }));
    expect(controller.filters.handleCollectionChange).toHaveBeenCalledWith('all');
    expect(screen.queryByTestId('logs-chip-collection')).toBeNull();
  });
});
