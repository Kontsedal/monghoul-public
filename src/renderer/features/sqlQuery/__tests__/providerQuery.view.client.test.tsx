import { signal } from '@kontsedal/olas-core';
import { UNDER_REVIEW_RUN_HINT } from '@renderer/features/aiActivity/reviewedTabs';
import { ProviderQueryTab } from '@renderer/features/sqlQuery';
import { EMPTY_DRAFT } from '@renderer/features/sqlQuery/edit/providerMutationDraft';
import type { SqlPager } from '@renderer/features/sqlQuery/grid/providerGrid';
import type {
  ErrorLink,
  ProviderQueryApi,
  RunPhase
} from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  type ResultOutcome,
  resultOutcome,
  type ScriptStepRow,
  type ScriptTab
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import {
  PLAN_RESULT_VIEWS,
  SQL_RESULT_VIEWS
} from '@renderer/features/sqlQuery/resultArea/providerQuery.resultViews';
import {
  LOADED_SORT_QUERY_TITLE,
  LOADED_SORT_TITLE
} from '@renderer/features/sqlQuery/resultArea/providerReadResult';
import { ViewType } from '@renderer/results/values/resultTypes';
import type { ProviderQueryTab as Draft } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A PostgreSQL draft's view: loading and failure, an unavailable draft and a deleted connection as
 * read-only text with Copy query, MongoDB's conflict banner, and the editor's text and changes.
 * The toolbar is MongoDB's, with its own cases (`providerToolbar.client.test.tsx`).
 */

const editor = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
const member = vi.hoisted(() => ({ api: null as unknown }));

vi.mock('@renderer/editor/lazy', () => ({
  LazySqlEditor: (props: Record<string, unknown>) => {
    editor.props.push(props);
    return <div data-testid="sql-editor-stub" />;
  }
}));
vi.mock('@renderer/hooks/useTabMember', () => ({ useTabMember: () => member.api }));
// MongoDB's review banner has its own cases (`reviewBanner.*.test.tsx`); the draft mounts it.
vi.mock('@renderer/features/mongodbQuery/reviewBanner', () => ({
  ReviewBanner: (props: { tabId: string }) => (
    <div data-testid="review-banner-stub" data-tab={props.tabId} />
  )
}));

// The grid has its own cases (`providerResultGrid.view.client.test.tsx`).
vi.mock('@renderer/features/sqlQuery/grid/providerResultGrid', () => ({
  ProviderResultGrid: ({ emptyBlock }: { emptyBlock?: ReactNode }) => (
    <div data-testid="grid-stub">
      table
      {emptyBlock}
    </div>
  )
}));
vi.mock('@renderer/features/sqlQuery/resultArea/providerResultParts', () => ({
  ProviderRawView: () => <div data-testid="grid-stub">raw</div>,
  ProviderPagination: () => <div data-testid="pagination-stub" />
}));

// The export dropdown has its own cases; here, what the draft's header gives it.
const exports = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
vi.mock('@renderer/results/components/exportResultDropdown/exportResultDropdown', () => ({
  ExportResultDropdown: (props: Record<string, unknown>) => {
    exports.props.push(props);
    return <div data-testid="export-stub" />;
  }
}));

vi.mock('@renderer/features/sqlQuery/plan/providerPlan', () => ({
  ProviderPlanView: () => <div data-testid="grid-stub">plan</div>
}));
vi.mock('@renderer/features/sqlQuery/resultArea/providerChart', () => ({
  ProviderChartView: () => <div data-testid="grid-stub">chart</div>
}));

const request = (text: string): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: null,
  text,
  parameters: []
});

const draft = (patch: Partial<Draft> = {}): Draft => ({
  id: 't1',
  type: 'provider-query',
  title: 'orders',
  order: 0,
  active: true,
  connectionId: 'pg1',
  providerId: 'postgresql',
  request: request('SELECT 1'),
  requestRevision: 1,
  resultLimit: 1000,
  view: 'table',
  table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
  ...patch
});

/** The script state the area reads, with no script unless a case gives one. */
function scriptOf(patch: Record<string, unknown> = {}) {
  return {
    isScript: signal(false),
    steps: signal<ScriptStepRow[]>([]),
    counts: signal(''),
    tabs: signal<ScriptTab[]>([]),
    activeTab: signal('statements'),
    shown: signal<SqlResult | null>(null),
    progress: signal<string | null>(null),
    linkable: signal(true),
    onError: signal<'stop' | 'continue'>('stop'),
    selectTab: vi.fn(),
    goToStep: vi.fn(() => true),
    setOnError: vi.fn(),
    run: vi.fn(),
    retry: vi.fn(),
    ...patch
  };
}

function fakeApi(patch: Record<string, unknown> = {}) {
  const api = {
    tabId: 't1',
    record: signal<Draft | undefined>(draft()),
    connectionName: signal<string | null>('Analytics'),
    connectionId: signal<string | undefined>('pg1'),
    connections: signal([
      { value: 'pg1', label: 'Analytics', color: '#123456' },
      { value: 'pg2', label: 'Reporting', color: undefined }
    ]),
    setConnection: vi.fn(),
    connectionGone: signal(false),
    // An assistant's query waiting for review.
    underReview: signal(false),
    initialText: () => 'SELECT 1',
    request: signal<SqlRequest | null>(request('SELECT 1')),
    databases: signal(['shop', 'archive']),
    schemas: signal(['public']),
    state: signal('saved'),
    conflict: signal<unknown>(null),
    isLoading: signal(false),
    isError: signal(false),
    onTextChange: vi.fn(),
    setDatabase: vi.fn(),
    setSchema: vi.fn(),
    reloadSaved: vi.fn(),
    useMine: vi.fn(),
    copyQuery: vi.fn(),
    // The query parameters' strip: none unless a case gives fields.
    parameters: {
      fields: signal<unknown[]>([]),
      focusRequest: signal<unknown>(null),
      setValue: vi.fn(() => true),
      unset: vi.fn(() => true)
    },
    setActive: vi.fn(),
    phase: signal<RunPhase>('idle'),
    outcome: signal<ResultOutcome>({ kind: 'never' }),
    previous: signal(false),
    refreshing: signal(false),
    errorLink: signal<ErrorLink | null>(null),
    hasSelection: signal(false),
    explainVisible: true,
    readViews: signal([...SQL_RESULT_VIEWS]),
    planViews: signal([...PLAN_RESULT_VIEWS]),
    run: vi.fn(),
    explain: vi.fn(),
    stop: vi.fn(),
    goToError: vi.fn(() => true),
    copyError: vi.fn(),
    copySql: vi.fn(),
    inspectDatabase: vi.fn(async () => {}),
    retry: vi.fn(),
    view: signal<'table' | 'raw' | 'chart'>('table'),
    plan: {
      view: signal<'plan' | 'table' | 'raw' | null>(null),
      stats: signal<unknown>(null),
      shownTimeMs: signal<number | undefined>(undefined),
      document: signal<unknown>(null),
      explain: { items: signal([]) },
      source: signal(undefined),
      // A ClickHouse read's run profile: none on this PostgreSQL draft.
      runProfile: {
        available: signal(false),
        open: signal(false),
        profile: signal({ state: 'idle' }),
        toggle: vi.fn(),
        close: vi.fn(),
        load: vi.fn()
      },
      setView: vi.fn()
    },
    isCurrentTab: signal(false),
    // The tab's transaction: closed, so All rows can run.
    session: { open: signal(false) },
    grid: {
      setView: vi.fn(),
      fullscreen: signal<'tab' | 'window' | null>(null),
      pager: signal<SqlPager | null>(null),
      rowsPerFetch: signal(1000),
      rowOffset: signal(0),
      count: signal<{ count: string; countedAt: string } | null>(null),
      counting: signal(false),
      countRows: vi.fn(),
      sort: signal<{ columnId: string; direction: 'asc' | 'desc' } | null>(null),
      rerunAvailable: signal(false),
      setFullscreen: vi.fn(),
      exitWindowFullscreen: vi.fn(),
      nextRows: vi.fn(),
      previousRows: vi.fn(),
      setRowsPerFetch: vi.fn(),
      // The control a window read gets its focus back on, once (keyboard).
      windowFocus: { take: vi.fn((): 'previous' | 'next' | 'rowsPerFetch' | null => null) },
      // The dragged editor height and the preview drawer.
      layout: {
        editorSplitSize: signal<number | undefined>(undefined),
        setEditorSplitSize: vi.fn(),
        previewOpen: signal(false),
        previewWidth: signal(300),
        togglePreview: vi.fn(),
        setPreviewWidth: vi.fn(),
        focusedRow: signal<{ rowIndex: number; rowNumber: number } | null>(null),
        setFocusedRow: vi.fn()
      }
    },
    // No edit facts: the grid edits have their own cases.
    mutation: {
      count: signal(0),
      stale: signal(false),
      expired: signal(false),
      reloadable: signal(false),
      busy: signal(false),
      newRows: signal([]),
      draft: signal(EMPTY_DRAFT),
      facts: signal(null),
      copyDraft: vi.fn(async () => false),
      discard: vi.fn()
    },
    edit: {
      draft: signal(EMPTY_DRAFT),
      facts: signal(null),
      canDelete: signal(false),
      editing: signal(null),
      // The cell under a cell's or a JSON node's edit.
      active: signal(null),
      node: { editing: signal(null) },
      addRowForm: signal(null),
      markOf: () => ({ deleted: false }),
      canEdit: () => false
    },
    // No script: Run script's result has its own cases.
    script: scriptOf(),
    // No links: the lookups have their own cases.
    references: {
      references: signal(new Map()),
      likely: signal(new Map()),
      canAddRelationship: signal(false),
      referencesByCollection: signal(new Map()),
      peeks: signal([]),
      keyValueOf: signal(() => undefined),
      noun: 'row'
    },
    ...patch
  };
  member.api = api;
  return api as typeof api & ProviderQueryApi;
}

beforeEach(() => {
  editor.props.length = 0;
});

describe('the provider-query view', () => {
  it('shows a loader, then a failure', () => {
    fakeApi({ isLoading: signal(true) });
    const { unmount } = render(<ProviderQueryTab tabId="t1" />);
    expect(screen.queryByTestId('provider-query-tab')).toBeNull();
    unmount();
    fakeApi({ isError: signal(true) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByText("Couldn't load this query")).toBeInTheDocument();
  });

  it("a deleted connection keeps the draft and shows MongoDB's bar with a move", () => {
    const api = fakeApi({ connectionGone: signal(true) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('sql-editor-stub')).toBeInTheDocument();
    expect(screen.getByTestId('connection-unavailable-banner')).toHaveTextContent(
      'Connection unavailable. This query cannot run.'
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Select connection' }));
    fireEvent.click(screen.getByRole('option', { name: 'Reporting' }));
    expect(api.setConnection).toHaveBeenCalledWith('pg2');
    fireEvent.click(screen.getByTestId('connection-unavailable-copy'));
    expect(api.copyQuery).toHaveBeenCalled();
  });

  it('an unavailable draft is read-only text with Copy query', () => {
    for (const [patch, note] of [
      [{ record: signal(draft({ unavailable: 'version' })) }, /newer version/],
      [{ record: signal(draft({ unavailable: 'provider' })) }, /database type/],
      [{ record: signal(draft({ unavailable: 'request' })) }, /saved target/]
    ] as const) {
      const api = fakeApi(patch);
      const { unmount } = render(<ProviderQueryTab tabId="t1" />);
      expect(screen.getByText(note)).toBeInTheDocument();
      expect(screen.getByTestId('read-only-draft')).toHaveTextContent('SELECT 1');
      expect(screen.queryByTestId('sql-editor-stub')).toBeNull();
      fireEvent.click(screen.getByText('Copy query'));
      expect(api.copyQuery).toHaveBeenCalled();
      unmount();
    }
  });

  it('the editor takes the text and reports edits; the view draws no toolbar of its own', () => {
    const api = fakeApi({ state: signal('saving') });
    render(<ProviderQueryTab tabId="t1" isActive={true} />);
    expect(api.setActive).toHaveBeenCalledWith(true);
    // The tab panel mounts MongoDB's toolbar above the view, and no save state shows.
    expect(screen.queryByTestId('query-toolbar')).toBeNull();
    expect(screen.queryByTestId('draft-state')).toBeNull();
    const props = editor.props.at(-1) as { code: string; onChange(text: string): void };
    expect(props).toMatchObject({ tabId: 't1', connectionId: 'pg1', code: 'SELECT 1' });
    props.onChange('SELECT 2');
    expect(api.onTextChange).toHaveBeenCalledWith('SELECT 2');
    expect(screen.queryByTestId('code-conflict-banner')).toBeNull();
  });

  it("mounts MongoDB's review banner for the draft, above the editor", () => {
    fakeApi();
    render(<ProviderQueryTab tabId="t1" isActive={true} />);
    expect(screen.getByTestId('review-banner-stub').getAttribute('data-tab')).toBe('t1');
  });

  it('the query parameters strip sits above the editor, only with a parameter', () => {
    fakeApi({
      parameters: {
        fields: signal([
          { name: '1', label: '$1', type: null, otherTypes: [], value: '7', nullable: true }
        ]),
        focusRequest: signal(null),
        setValue: vi.fn(() => true),
        unset: vi.fn(() => true)
      }
    });
    render(<ProviderQueryTab tabId="t1" isActive={true} />);
    const strip = screen.getByTestId('parameter-bar');
    const editor = screen.getByTestId('sql-editor-stub');
    expect(strip.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a conflict shows MongoDB's banner: Use theirs reloads, Use mine saves the local request", () => {
    const api = fakeApi({ conflict: signal({ requestRevision: 2, request: request('x') }) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('code-conflict-banner')).toHaveTextContent(
      'This query was saved from elsewhere while you edited it.'
    );
    fireEvent.click(screen.getByTestId('code-conflict-theirs'));
    expect(api.reloadSaved).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('code-conflict-mine'));
    expect(api.useMine).toHaveBeenCalled();
  });
});

/** A read result as the area gets it. */
const read = (patch: Partial<SqlResult> = {}): SqlResult => ({
  version: 1,
  providerId: 'postgresql',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-21T20:00:00.000Z',
  executionTimeMs: 1234,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  requestRevision: 1,
  ...patch
});

const tabular = (rows: number, reason: 'complete' | 'row-limit' | 'byte-limit' = 'complete') => ({
  kind: 'tabular' as const,
  columns: [
    {
      id: 'c0',
      ordinal: 0,
      name: 'id',
      typeOid: 20,
      typeName: 'int8',
      format: 'postgres-text' as const,
      category: 'integer' as const
    },
    {
      id: 'c1',
      ordinal: 1,
      name: 'id',
      typeOid: 25,
      typeName: 'text',
      format: 'postgres-text' as const,
      category: 'text' as const
    }
  ],
  rows: Array.from({ length: rows }, (_, i) => [String(i), null]),
  completeness: {
    rowsComplete: reason === 'complete',
    valuesComplete: true,
    reason,
    continuation: null,
    rerunRequired: false
  }
});

describe('Run, Stop, Explain and the result area', () => {
  it('before a run the area says so', () => {
    fakeApi();
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-never-run')).toHaveTextContent('Run a query to see results');
  });

  it('a run shows its phase; a Stop on the wire says Stopping', () => {
    const api = fakeApi({
      phase: signal<RunPhase>('running'),
      record: signal(draft({ execution: { operationId: 'op', startedAt: '2026-10-21T20:00:00Z' } }))
    });
    render(<ProviderQueryTab tabId="t1" />);
    // MongoDB's spinner with the elapsed seconds.
    expect(screen.getByTestId('result-running')).toBeInTheDocument();
    expect(screen.queryByTestId('result-never-run')).toBeNull();
    act(() => api.phase.set('stopping'));
    expect(screen.getByTestId('result-running')).toBeInTheDocument();
  });

  it('the read after a commit keeps the grid drawn, with a line and Refreshing', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(3) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    act(() => {
      api.phase.set('running');
      api.previous.set(true);
      api.refreshing.set(true);
    });
    // No Running panel: the grid stays, under a thin line and a Refreshing badge.
    expect(screen.queryByTestId('result-running')).toBeNull();
    expect(screen.getByTestId('grid-stub')).toBeInTheDocument();
    expect(screen.getByTestId('result-refreshing')).toBeInTheDocument();
    expect(screen.getByTestId('result-refreshing-badge')).toHaveTextContent('Refreshing');
    expect(screen.queryByTestId('previous-result')).toBeNull();
    // Any other run shows the Running panel, as before.
    act(() => api.refreshing.set(false));
    expect(screen.getByTestId('result-running')).toBeInTheDocument();
  });

  it('the window bar stays during the read after a commit, with its buttons off', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(1000, 'row-limit') })))
    });
    act(() =>
      api.grid.pager.set({
        rowOffset: 0,
        rows: 1000,
        hasPrevious: false,
        hasNext: true,
        nextOffset: 1000,
        previousOffset: 0,
        previousLimit: 0
      })
    );
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-window-bar')).toBeInTheDocument();
    // The run starts: the grid's own window goes (a previous result has no re-run place).
    act(() => {
      api.phase.set('running');
      api.previous.set(true);
      api.refreshing.set(true);
      api.grid.pager.set(null);
    });
    const bar = screen.getByTestId('result-window-bar');
    expect(within(bar).getByTestId('result-window-next')).toBeDisabled();
    expect(within(bar).getByTestId('result-window-previous')).toBeDisabled();
    expect(screen.queryByTestId('result-cap-badge')).toBeNull();
  });

  it('a read shows its count, the limit, the time and the columns; Previous result when edited', () => {
    const api = fakeApi({
      outcome: signal(
        resultOutcome(
          read({
            payload: tabular(1000, 'row-limit'),
            notices: [{ severity: 'NOTICE', message: 'n' }]
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    // MongoDB's header: the count with `+` and `capped` when no Load more is
    // offered, the time, the badges, the Table and JSON switch.
    // The header counts in the machine's locale, as on a query tab.
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^1.000\+ rows$/);
    expect(screen.getByTestId('result-cap-badge')).toHaveTextContent('capped');
    expect(screen.getByTestId('query-execution-time')).toHaveTextContent('1233ms');
    expect(screen.getByTestId('result-notices')).toHaveTextContent('1 notice');
    expect(screen.getByTestId('result-view-table')).toHaveTextContent('Table');
    expect(screen.getByTestId('result-view-raw')).toHaveTextContent('JSON');
    // No three-dots menu: the result's menu opens on the grid's empty area.
    expect(screen.queryByTestId('result-actions')).toBeNull();
    expect(screen.getByTestId('grid-stub')).toHaveTextContent('table');
    expect(screen.queryByTestId('previous-result')).toBeNull();
    act(() => api.previous.set(true));
    expect(screen.getByTestId('previous-result')).toHaveTextContent('Previous result');
    // Copy, export and the chart read the server's rows, not the grid draft: the
    // draft strip's count says so, and the header has no badge for it.
    expect(screen.queryByTestId('draft-strip')).toBeNull();
    act(() => (api.mutation.count as ReturnType<typeof signal<number>>).set(2));
    expect(screen.getByText('2 pending changes')).toHaveAttribute(
      'title',
      'Not written yet. Copy, export and the chart use the rows as the database returned them.'
    );
    expect(screen.queryByTestId('pending-not-included')).toBeNull();
    act(() => api.outcome.set(resultOutcome(read({ payload: tabular(3, 'byte-limit') }))));
    expect(screen.getByTestId('result-count')).toHaveTextContent('3 rows');
    expect(screen.getByTestId('result-size-limit')).toHaveTextContent('size limit');
    expect(screen.queryByTestId('result-cap-badge')).toBeNull();
  });

  it('a Previous result of a later window says which rows it holds, with no window bar', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(1000, 'row-limit'), rowOffset: 2000 })))
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.queryByTestId('previous-result')).toBeNull();
    act(() => {
      api.previous.set(true);
      api.grid.pager.set(null);
    });
    const badge = screen.getByTestId('previous-result');
    expect(badge).toHaveTextContent('Previous result · rows 2,001 to 3,000');
    expect(badge).toHaveAttribute(
      'title',
      'The query changed since this result; run it again for a current one'
    );
    expect(screen.queryByTestId('result-window-bar')).toBeNull();
    // A whole first window holds all its rows: the badge says no range.
    act(() => api.outcome.set(resultOutcome(read({ payload: tabular(3, 'complete') }))));
    expect(screen.getByTestId('previous-result')).toHaveTextContent(/^Previous result$/);
    // A later window with fewer rows, the last one of the statement.
    act(() =>
      api.outcome.set(resultOutcome(read({ payload: tabular(40, 'complete'), rowOffset: 2000 })))
    );
    expect(screen.getByTestId('previous-result')).toHaveTextContent(
      'Previous result · rows 2,001 to 2,040'
    );
  });

  it('an error shows once with its code, a link to its place, Copy error and Retry', () => {
    const error = {
      code: 'QUERY_SYNTAX',
      message: 'syntax error at or near "SELEC"',
      retryable: false,
      sqlState: '42601',
      position: 6,
      hint: 'Check the spelling.'
    };
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ status: 'error', error }))),
      errorLink: signal<ErrorLink | null>({ kind: 'source', offset: 16 })
    });
    const { unmount } = render(<ProviderQueryTab tabId="t1" />);
    const alert = screen.getByRole('alert');
    // MongoDB's `Query Error` panel, the code and SQLSTATE in its pill.
    expect(alert).toHaveTextContent('Query ErrorQUERY_SYNTAX · 42601');
    expect(alert).toHaveTextContent('Hint: Check the spelling.');
    fireEvent.click(screen.getByTestId('error-go-to'));
    expect(api.goToError).toHaveBeenCalled();
    fireEvent.click(screen.getByText('Copy'));
    expect(api.copyError).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('error-retry'));
    expect(api.retry).toHaveBeenCalled();
    // The error is announced by its alert, once; the status region adds nothing.
    expect(screen.getByTestId('result-announcement')).toHaveTextContent('');
    unmount();

    // An edited draft shows the text that ran, read only, with the place marked.
    fakeApi({
      outcome: signal(resultOutcome(read({ status: 'error', error }))),
      errorLink: signal<ErrorLink | null>({ kind: 'executed', text: 'SELEC 2', position: 6 })
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.queryByTestId('error-go-to')).toBeNull();
    fireEvent.click(screen.getByTestId('error-show-executed'));
    const executed = screen.getByTestId('error-executed-text');
    expect(executed).toHaveTextContent('SELEC 2');
    expect(executed.querySelector('mark')).toHaveTextContent('2');
  });

  it('a timeout, an interrupted read, a cancel and a restored read with no rows each say so', () => {
    const cases: Array<[SqlResult, RegExp]> = [
      [
        read({
          status: 'error',
          error: {
            code: 'QUERY_TIMEOUT',
            message: 'The query passed its time limit of 30000 ms.',
            retryable: true
          }
        }),
        /Query timed out.*30000 ms/
      ],
      [
        read({
          status: 'error',
          error: {
            code: 'QUERY_INTERRUPTED',
            message: 'The app closed while this query ran.',
            retryable: true
          }
        }),
        /Query interrupted/
      ],
      [
        read({ status: 'cancelled', cancellation: { reason: 'user', confirmation: 'confirmed' } }),
        /Query cancelled/
      ],
      // A stop the server did not confirm says so.
      [
        read({
          status: 'cancelled',
          cancellation: { reason: 'user', confirmation: 'client-disconnected' }
        }),
        /Query cancelled\. The server did not confirm the stop\. Monghoul closed the connection\./
      ],
      [
        read({
          status: 'cancelled',
          cancellation: { reason: 'user', confirmation: 'not-dispatched' }
        }),
        /Query cancelled\. The statement was not sent\./
      ],
      [
        read({ payload: tabular(0), rowsWithheld: true }),
        /Results were not saved\. Run the query to load them\./
      ]
    ];
    for (const [result, text] of cases) {
      fakeApi({ outcome: signal(resultOutcome(result)) });
      const { unmount } = render(<ProviderQueryTab tabId="t1" />);
      expect(screen.getByTestId('provider-result-area').textContent).toMatch(text);
      expect(screen.getByTestId('result-announcement')).toHaveAttribute('role', 'status');
      unmount();
    }
  });
});

describe('a write with an unknown outcome', () => {
  it('says the outcome is unknown and offers no Retry', () => {
    fakeApi({
      outcome: signal(
        resultOutcome(
          read({
            statementClass: 'dml',
            status: 'unknown',
            command: 'UPDATE',
            writeOutcome: 'unknown',
            error: {
              code: 'WRITE_OUTCOME_UNKNOWN',
              message:
                'The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
              retryable: false
            }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-error')).toHaveTextContent(
      /Write outcome unknown.*The commit was not confirmed, so the write may be saved. Check the database before you run it again./
    );
    // No code pill repeats the title: the code is the app's, not the database's.
    expect(screen.getByTestId('result-error')).not.toHaveTextContent('WRITE_OUTCOME_UNKNOWN');
    expect(screen.queryByTestId('error-retry')).toBeNull();
  });
});

/** A committed write, as the executor answers it. */
const committed = (patch: Partial<SqlResult> = {}): SqlResult =>
  read({
    statementClass: 'dml',
    command: 'UPDATE',
    payload: { kind: 'command', command: 'UPDATE', affectedRows: '50000' },
    affectedRows: '50000',
    writeOutcome: 'committed',
    commitAcknowledgedAt: '2026-10-22T00:00:00.000Z',
    ...patch
  });

describe('write results in the result area', () => {
  it("a committed command shows MongoDB's write card with the command and the count", () => {
    fakeApi({ outcome: signal(resultOutcome(committed())) });
    render(<ProviderQueryTab tabId="t1" />);
    const card = screen.getByTestId('sql-write-result');
    expect(card).toHaveTextContent('UPDATE Result');
    expect(card).toHaveTextContent('Committed');
    expect(card).toHaveTextContent('Affected Rows50,000');
    expect(card).toHaveTextContent('CommandUPDATE');
    // MongoDB's header with the count; no grid and no menu: nothing to export,
    // chart, copy or load.
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^50.000 rows affected$/);
    expect(screen.queryByTestId('result-actions')).toBeNull();
    expect(screen.queryByTestId('grid-stub')).toBeNull();
  });

  it('a command outside a transaction says Completed, a write Committed', () => {
    fakeApi({
      outcome: signal(
        resultOutcome(
          committed({
            command: 'VACUUM',
            affectedRows: null,
            noTransaction: true,
            payload: { kind: 'command', command: 'VACUUM', affectedRows: null }
          })
        )
      )
    });
    const view = render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('sql-write-result')).toHaveTextContent('Completed');
    expect(screen.getByTestId('sql-write-result')).not.toHaveTextContent('Committed');
    view.unmount();
    fakeApi({
      outcome: signal(
        resultOutcome(
          committed({
            command: 'CREATE INDEX',
            affectedRows: null,
            payload: { kind: 'command', command: 'CREATE INDEX', affectedRows: null }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('sql-write-result')).toHaveTextContent('Committed');
  });

  it('the command header shows Previous result and a count that is not counted', () => {
    const api = fakeApi({
      outcome: signal(
        resultOutcome(
          committed({
            command: 'SELECT',
            affectedRows: null,
            countUnavailable: true,
            payload: { kind: 'command', command: 'SELECT', affectedRows: null }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-count')).toHaveTextContent('1 statement run');
    expect(screen.getByTestId('sql-write-result')).toHaveTextContent('Affected RowsNot counted');
    act(() => api.previous.set(true));
    expect(screen.getByTestId('previous-result')).toHaveTextContent('Previous result');
  });

  it('a RETURNING write with no rows says so, not "No rows matched"', () => {
    const rows = tabular(0);
    fakeApi({ outcome: signal(resultOutcome(committed({ affectedRows: '0', payload: rows }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByText('The write returned no rows.')).toBeInTheDocument();
    expect(screen.queryByText('No rows matched this query.')).toBeNull();
  });

  it('the live region says Committing, and a withheld write does not invite a rerun', () => {
    const api = fakeApi({ phase: signal<RunPhase>('committing') });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-announcement')).toHaveTextContent('Committing');
    act(() => {
      api.phase.set('idle');
      api.outcome.set(resultOutcome(committed({ payload: tabular(0), rowsWithheld: true })));
    });
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(
      'Returned data is unavailable. Running again performs another write.'
    );
  });

  it('a write stopped before COMMIT says its changes were rolled back', () => {
    const { payload: _p, affectedRows: _a, commitAcknowledgedAt: _c, ...base } = committed();
    fakeApi({
      outcome: signal(
        resultOutcome({
          ...base,
          status: 'cancelled',
          writeOutcome: 'rolled-back',
          cancellation: { reason: 'user', confirmation: 'server-confirmed' }
        })
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-cancelled')).toHaveTextContent(
      /Query cancelled\..*Its changes were rolled back\./
    );
  });

  it('DDL with no count says so', () => {
    fakeApi({
      outcome: signal(
        resultOutcome(
          committed({
            statementClass: 'ddl',
            command: 'CREATE TABLE',
            payload: { kind: 'command', command: 'CREATE TABLE', affectedRows: null },
            affectedRows: null
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('sql-write-result')).toHaveTextContent('Affected RowsNot counted');
  });

  it('RETURNING rows show in the table, the header says returned and the badge says affected', () => {
    const rows = tabular(1000, 'row-limit');
    fakeApi({
      outcome: signal(
        resultOutcome(
          committed({
            payload: { ...rows, completeness: { ...rows.completeness, rerunRequired: false } }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^1.000\+ rows returned$/);
    expect(screen.getByTestId('result-affected')).toHaveTextContent('50,000 rows affected');
    expect(screen.getByTestId('grid-stub')).toBeInTheDocument();
  });

  it('a rolled-back write names its end and offers Review and run again', () => {
    const { payload: _p, affectedRows: _a, commitAcknowledgedAt: _c, ...base } = committed();
    const api = fakeApi({
      outcome: signal(
        resultOutcome({
          ...base,
          status: 'error',
          writeOutcome: 'rolled-back',
          error: {
            code: 'DATABASE_ERROR',
            message: 'violates',
            retryable: false,
            sqlState: '23505'
          }
        })
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-error')).toHaveTextContent('Changes rolled back');
    fireEvent.click(screen.getByTestId('error-retry'));
    expect(screen.getByTestId('error-retry')).toHaveTextContent('Review and run again');
    expect(api.retry).toHaveBeenCalled();
  });

  it('an unknown outcome offers Inspect database and Copy SQL, and no Retry', () => {
    const { payload: _p, affectedRows: _a, commitAcknowledgedAt: _c, ...base } = committed();
    const api = fakeApi({
      outcome: signal(
        resultOutcome({
          ...base,
          status: 'unknown',
          writeOutcome: 'unknown',
          error: {
            code: 'WRITE_OUTCOME_UNKNOWN',
            message:
              'The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
            retryable: false
          }
        })
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-error')).toHaveTextContent('Write outcome unknown');
    // A write that may have committed is no failure: the warning icon, as Redis's.
    expect(
      screen.getByTestId('result-error').querySelector('[data-tone="warning"]')
    ).not.toBeNull();
    fireEvent.click(screen.getByTestId('error-inspect-database'));
    fireEvent.click(screen.getByTestId('error-copy-sql'));
    expect(api.inspectDatabase).toHaveBeenCalled();
    expect(api.copySql).toHaveBeenCalled();
    expect(screen.queryByTestId('error-retry')).toBeNull();
  });

  it('a restored write without its rows does not invite a second run', () => {
    const rows = tabular(0);
    fakeApi({
      outcome: signal(resultOutcome(committed({ payload: rows, rowsWithheld: true })))
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-not-saved')).toHaveTextContent(
      'Returned data is unavailable. Running again performs another write.'
    );
  });

  it('a restored write keeps Committed and its count, and offers Inspect database and Copy SQL', () => {
    const api = fakeApi({
      outcome: signal(
        resultOutcome(committed({ affectedRows: '3', payload: tabular(0), rowsWithheld: true }))
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    const card = screen.getByTestId('sql-write-result');
    expect(card).toHaveTextContent('UPDATE Result');
    expect(card).toHaveTextContent('Committed');
    expect(card).toHaveTextContent('Affected Rows3');
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^3 rows affected$/);
    expect(screen.getByTestId('result-not-saved')).toHaveTextContent(
      'Returned data is unavailable. Running again performs another write.'
    );
    fireEvent.click(screen.getByTestId('restored-inspect-database'));
    fireEvent.click(screen.getByTestId('restored-copy-sql'));
    expect(api.inspectDatabase).toHaveBeenCalled();
    expect(api.copySql).toHaveBeenCalled();
    // Nothing runs the write again.
    expect(screen.queryByTestId('error-retry')).toBeNull();
  });

  it('a restored command write has no rows to lose, so its card shows whole', () => {
    fakeApi({ outcome: signal(resultOutcome(committed({ rowsWithheld: true }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('sql-write-result')).toHaveTextContent('Affected Rows50,000');
    expect(screen.queryByTestId('result-not-saved')).toBeNull();
  });
});

describe('the cancelled text in the status region', () => {
  it('says the stop the server did not confirm', () => {
    fakeApi({
      outcome: signal(
        resultOutcome(
          read({
            status: 'cancelled',
            cancellation: { reason: 'user', confirmation: 'client-disconnected' }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(
      'Query cancelled. The server did not confirm the stop. Monghoul closed the connection.'
    );
  });
});

describe('the status region', () => {
  it('says the phase while a run is on, then the outcome, with no elapsed time', () => {
    const api = fakeApi({
      phase: signal<RunPhase>('running'),
      record: signal(draft({ execution: { operationId: 'op', startedAt: '2026-10-21T20:00:00Z' } }))
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(/^Running$/);
    act(() => api.phase.set('stopping'));
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(/^Stopping$/);
    act(() => {
      api.phase.set('idle');
      api.outcome.set(resultOutcome(read({ payload: tabular(2) })));
    });
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(
      /^Returned 2 rows, 1,234 ms$/
    );
  });

  it('says Waiting for a slot, in the region and under the spinner, until the run takes one', () => {
    const api = fakeApi({
      phase: signal<RunPhase>('waiting'),
      record: signal(draft({ execution: { operationId: 'op', startedAt: '2026-10-21T20:00:00Z' } }))
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(/^Waiting for a slot$/);
    expect(screen.getByTestId('result-running-detail')).toHaveTextContent('Waiting for a slot');
    act(() => api.phase.set('running'));
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(/^Running$/);
    expect(screen.queryByTestId('result-running-detail')).toBeNull();
  });
});

describe('the executed text of an edited draft', () => {
  it('marks the whole character at the place, a surrogate pair too', () => {
    fakeApi({
      outcome: signal(
        resultOutcome(
          read({
            status: 'error',
            error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false, position: 8 }
          })
        )
      ),
      errorLink: signal<ErrorLink | null>({ kind: 'executed', text: "SELECT '😀x", position: 8 })
    });
    render(<ProviderQueryTab tabId="t1" />);
    fireEvent.click(screen.getByTestId('error-show-executed'));
    expect(screen.getByTestId('error-executed-text').querySelector('mark')).toHaveTextContent(
      /^😀$/
    );
  });
});

describe("the result area is MongoDB's shell", () => {
  it('a later window that failed keeps the last good grid, with the error above it', () => {
    fakeApi({
      outcome: signal({
        kind: 'success',
        result: read({ payload: tabular(1000, 'row-limit'), rowOffset: 1000 }),
        windowError: {
          code: 'QUERY_TIMEOUT',
          message: 'The query passed its time limit.',
          retryable: true
        },
        failedWindow: { rowOffset: 2000, resultLimit: 1000 }
      } as never)
    });
    render(<ProviderQueryTab tabId="t1" />);
    // The strip names the rows that failed and the rows that stay.
    expect(screen.getByTestId('window-error')).toHaveTextContent(
      'Rows 2,001 to 3,000 did not load. Rows 1,001 to 2,000 stay. The query passed its time limit.'
    );
    expect(screen.getByTestId('grid-stub')).toBeInTheDocument();
  });

  it('the window bar says which rows show, and Next rows and Previous rows reach the grid', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(1000, 'row-limit') })))
    });
    act(() =>
      api.grid.pager.set({
        ...{
          rowOffset: 0,
          rows: 1000,
          hasPrevious: false,
          hasNext: true,
          nextOffset: 1000,
          previousOffset: 0,
          previousLimit: 0
        },
        rowOffset: 1000,
        hasPrevious: true
      })
    );
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-window-text')).toHaveTextContent(
      'Rows 1,001 to 2,000, more available'
    );
    // MongoDB's Load more is not drawn for a SQL read, and no `capped` badge either.
    expect(screen.queryByTestId('result-load-more')).toBeNull();
    expect(screen.queryByTestId('result-cap-badge')).toBeNull();
    fireEvent.click(screen.getByTestId('result-window-next'));
    expect(api.grid.nextRows).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('result-window-previous'));
    expect(api.grid.previousRows).toHaveBeenCalled();
    // Count rows reads outside the tab's open transaction, so it is not offered then.
    expect(screen.getByTestId('result-window-count')).toBeInTheDocument();
    act(() => api.session.open.set(true));
    expect(screen.queryByTestId('result-window-count')).toBeNull();
  });

  it('puts the focus back on the window bar button the read started from (keyboard)', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(1000, 'row-limit') })))
    });
    act(() =>
      api.grid.pager.set({
        rowOffset: 1000,
        rows: 1000,
        hasPrevious: true,
        hasNext: true,
        nextOffset: 2000,
        previousOffset: 0,
        previousLimit: 1000
      })
    );
    api.grid.windowFocus.take.mockReturnValueOnce('next');
    // The page body holds the focus, as after the Running panel took the bar away.
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-window-next')).toHaveFocus();
  });

  it('puts the focus on Retry when the window read failed with no earlier window to keep', () => {
    const error = { code: 'TIMEOUT', message: 'It took too long', retryable: true };
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ status: 'error', error })))
    });
    api.grid.windowFocus.take.mockReturnValueOnce('next');
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('error-retry')).toHaveFocus();
  });

  it('leaves the focus on Retry alone when no window read asked for it', () => {
    const error = { code: 'TIMEOUT', message: 'It took too long', retryable: true };
    fakeApi({ outcome: signal(resultOutcome(read({ status: 'error', error }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('error-retry')).not.toHaveFocus();
  });

  it("a short window after Previous rows keeps the user's Rows per fetch in the bar", () => {
    // Rows 1 to 3,000, read before row 3,001 with 10,000 per fetch.
    const api = fakeApi({
      outcome: signal(
        resultOutcome(read({ resultLimit: 3000, payload: tabular(3000, 'row-limit') }))
      )
    });
    act(() => {
      api.grid.rowsPerFetch.set(10_000);
      api.grid.pager.set({
        rowOffset: 0,
        rows: 3000,
        hasPrevious: false,
        hasNext: true,
        nextOffset: 3000,
        previousOffset: 0,
        previousLimit: 0
      });
    });
    render(<ProviderQueryTab tabId="t1" />);
    const fetch = screen.getByRole('combobox', { name: 'Rows per fetch' });
    expect(fetch).toHaveTextContent('10,000 rows per fetch');
    // 3,000 is the window's size, not a choice: the list offers only the usual sizes.
    fireEvent.click(fetch);
    expect(screen.queryByRole('option', { name: '3,000 rows per fetch' })).toBeNull();
    expect(screen.getByRole('option', { name: '10,000 rows per fetch' })).toBeInTheDocument();
  });

  it('fullscreen: the header asks the grid; window fullscreen covers the window and Escape asks to leave', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    fireEvent.click(screen.getByTestId('result-fullscreen-btn'));
    fireEvent.click(screen.getByText('Tab'));
    expect(api.grid.setFullscreen).toHaveBeenCalledWith('tab');
    act(() => api.grid.fullscreen.set('window'));
    expect(document.body.querySelector('.fixed.inset-0')).toHaveTextContent('2 rows');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(api.grid.exitWindowFullscreen).toHaveBeenCalledWith(false);
  });

  it("ClickHouse's server read reaches the time's popover", async () => {
    fakeApi({
      outcome: signal(
        resultOutcome(
          read({
            providerId: 'clickhouse',
            payload: tabular(2),
            serverStats: { readRows: '1200', readBytes: '9626' }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    fireEvent.mouseEnter(screen.getByTestId('query-execution-time'));
    expect(
      await screen.findByTestId('result-server-read', {}, { timeout: 2000 })
    ).toHaveTextContent('Read 1,200 rows, 9.4 KB on the server');
  });

  it("tab fullscreen fills the draft's own overlay", () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    const { container } = render(<ProviderQueryTab tabId="t1" />);
    act(() => api.grid.fullscreen.set('tab'));
    const overlay = container.querySelector('.absolute.inset-0');
    expect(overlay).toHaveTextContent('2 rows');
    expect(overlay).toContainElement(screen.getByTestId('grid-stub'));
  });

  // The preview drawer sits at the right of the grid in the table view only.
  it('draws the preview drawer beside the grid while it is open, in the table view', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.queryByTestId('row-preview')).toBeNull();
    act(() => {
      api.grid.layout.previewOpen.set(true);
      api.grid.layout.focusedRow.set({ rowIndex: 1, rowNumber: 2 });
    });
    const drawer = screen.getByTestId('row-preview');
    expect(drawer).toHaveTextContent('Row 2');
    expect(drawer.parentElement).toContainElement(screen.getByTestId('grid-stub'));
    act(() => api.view.set('raw'));
    expect(screen.queryByTestId('row-preview')).toBeNull();
  });

  // As on a query tab, the separator is gone while the result fills the tab, and comes back.
  it('tab fullscreen hides the separator between the editor and the result', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    const { container } = render(<ProviderQueryTab tabId="t1" />);
    expect(container.querySelectorAll('[data-separator]')).toHaveLength(1);
    act(() => api.grid.fullscreen.set('tab'));
    expect(container.querySelectorAll('[data-separator]')).toHaveLength(0);
    act(() => api.grid.fullscreen.set(null));
    expect(container.querySelectorAll('[data-separator]')).toHaveLength(1);
  });

  it('a read with no rows shows the header, the column row and the empty block; a command its tag', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(0) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-count')).toHaveTextContent('0 rows');
    // The grid draws the columns above the empty block, and the JSON
    // view is offered.
    expect(screen.getByTestId('grid-stub')).toContainElement(screen.getByTestId('result-empty'));
    expect(screen.getByTestId('result-empty')).toHaveTextContent('No rows matched this query.');
    expect(screen.getByRole('button', { name: /JSON/ })).toBeInTheDocument();
    act(() =>
      api.outcome.set(resultOutcome(read({ payload: undefined, command: 'SHOW 1' } as never)))
    );
    expect(screen.getByTestId('result-status')).toHaveTextContent('SHOW 1 · 1,234 ms');
  });

  it('a window whose first row is over the size limit names the row and keeps the bar', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ rowOffset: 3000, payload: tabular(0, 'byte-limit') })))
    });
    act(() =>
      api.grid.pager.set({
        rowOffset: 3000,
        rows: 0,
        hasPrevious: true,
        hasNext: true,
        nextOffset: 3001,
        previousOffset: 2000,
        previousLimit: 1000
      })
    );
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-empty')).toHaveTextContent(
      'Row 3,001 is over the 8 MiB result size limit, so this window cannot show it.'
    );
    expect(screen.getByTestId('result-empty')).toHaveTextContent(
      'Next rows goes on from row 3,002.'
    );
    expect(screen.getByTestId('result-size-limit')).toBeInTheDocument();
    // The window bar stays, so neither side of the row is out of reach.
    const bar = screen.getByTestId('result-window-bar');
    fireEvent.click(within(bar).getByRole('button', { name: 'Next rows' }));
    expect(api.grid.nextRows).toHaveBeenCalled();
    fireEvent.click(within(bar).getByRole('button', { name: 'Previous rows' }));
    expect(api.grid.previousRows).toHaveBeenCalled();
    // An empty window with no window bar (a kept grid) says how to see the row instead.
    act(() => api.grid.pager.set(null));
    expect(screen.getByTestId('result-empty')).toHaveTextContent(
      'Select fewer or smaller columns to show it.'
    );
  });
});

describe('the sort of the loaded rows', () => {
  it('a grid sort of a capped result says that it sorts the loaded rows only', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(3, 'row-limit') })))
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.queryByTestId('result-loaded-sort')).toBeNull();
    act(() => api.grid.sort.set({ columnId: 'c1', direction: 'asc' }));
    // No place: Sort Query is off, so the title does not name it.
    expect(screen.getByTestId('result-loaded-sort')).toHaveAttribute('title', LOADED_SORT_TITLE);
    act(() => api.grid.rerunAvailable.set(true));
    expect(screen.getByTestId('result-loaded-sort')).toHaveAttribute(
      'title',
      LOADED_SORT_QUERY_TITLE
    );
    // A result cut by its size is cut too.
    act(() => api.outcome.set(resultOutcome(read({ payload: tabular(3, 'byte-limit') }))));
    expect(screen.getByTestId('result-loaded-sort')).toBeInTheDocument();
    // Every row is loaded: the grid's order is the whole result's, so no badge.
    act(() => api.outcome.set(resultOutcome(read({ payload: tabular(3) }))));
    expect(screen.queryByTestId('result-loaded-sort')).toBeNull();
  });
});

describe('the result area: badges, export and the view switch', () => {
  it('a read with cut values says so in a badge', () => {
    const payload = tabular(2);
    payload.completeness.valuesComplete = false;
    fakeApi({ outcome: signal(resultOutcome(read({ payload }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-cut-values')).toHaveTextContent('cut values');
    // The export asks before it writes cut values.
    expect(exports.props.at(-1)).toMatchObject({ sqlSource: { hasCut: true } });
  });

  it('a complete read exports with no question', () => {
    fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(exports.props.at(-1)).toMatchObject({ sqlSource: { hasCut: false } });
  });

  it('the export says This window on every window of a paged read, the first too', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(1000, 'row-limit') })))
    });
    const first = {
      rowOffset: 0,
      rows: 1000,
      hasPrevious: false,
      hasNext: true,
      nextOffset: 1000,
      previousOffset: 0,
      previousLimit: 0
    };
    act(() => api.grid.pager.set(first));
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('result-window-bar')).toBeInTheDocument();
    expect(exports.props.at(-1)).toMatchObject({ sqlSource: { window: true } });
    // All rows fit in one window: no bar, so Loaded keeps its name.
    act(() => api.grid.pager.set({ ...first, rows: 2, hasNext: false, nextOffset: 2 }));
    expect(screen.queryByTestId('result-window-bar')).toBeNull();
    expect(exports.props.at(-1)?.['sqlSource']).not.toHaveProperty('window');
    // A read with no window at all keeps Loaded too.
    act(() => api.grid.pager.set(null));
    expect(exports.props.at(-1)?.['sqlSource']).not.toHaveProperty('window');
  });

  it('the switch shows the saved view, and a click asks the grid for the other', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    act(() => api.view.set('raw'));
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('grid-stub')).toHaveTextContent('raw');
    expect(screen.getByTestId('result-view-raw').className).toContain('text-primary');
    expect(screen.getByTestId('result-view-table').className).not.toContain('text-primary');
    fireEvent.click(screen.getByTestId('result-view-table'));
    expect(api.grid.setView).toHaveBeenLastCalledWith('table');
    act(() => api.view.set('table'));
    fireEvent.click(screen.getByTestId('result-view-raw'));
    expect(api.grid.setView).toHaveBeenLastCalledWith('raw');
  });

  it('2.1.0: a view the Interface settings hide is not offered, and a saved one gives way', () => {
    const api = fakeApi({
      outcome: signal(resultOutcome(read({ payload: tabular(2) }))),
      readViews: signal([ViewType.TABLE, ViewType.CHART])
    });
    act(() => api.view.set('raw'));
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.queryByTestId('result-view-raw')).toBeNull();
    expect(screen.getByTestId('result-view-table').className).toContain('text-primary');
    expect(screen.getByTestId('grid-stub')).toHaveTextContent('table');
  });

  it('Chart is a view of a SQL read; it shows the chart and no pagination', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    fireEvent.click(screen.getByTestId('result-view-chart'));
    expect(api.grid.setView).toHaveBeenLastCalledWith('chart');
    act(() => api.view.set('chart'));
    expect(screen.getByTestId('grid-stub')).toHaveTextContent('chart');
    expect(screen.queryByTestId('pagination-stub')).toBeNull();
    expect(screen.getByTestId('result-view-chart').className).toContain('text-primary');
  });

  it('a plan result opens on the plan with its scan badge; Table asks the plan member', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(1) }))) });
    act(() => {
      api.plan.view.set('plan');
      api.plan.stats.set({
        planSummary: 'Seq Scan',
        docsExamined: 0,
        keysExamined: 0,
        nReturned: 0,
        executionTimeMs: 0,
        estimate: { rows: 9, cost: 1.5 }
      });
    });
    render(<ProviderQueryTab tabId="t1" />);
    expect(screen.getByTestId('grid-stub')).toHaveTextContent('plan');
    expect(screen.getByTestId('result-view-explain').className).toContain('text-primary');
    expect(screen.queryByTestId('result-view-chart')).toBeNull();
    // The Explain view's access line says the scan, so the bar draws no badge.
    expect(screen.queryByTestId('scan-badge')).toBeNull();
    // The plan's one row is the EXPLAIN's answer: the header says Plan, not 1 row.
    expect(screen.getByTestId('result-count')).toHaveTextContent(/^Plan$/);
    expect(screen.queryByTestId('pagination-stub')).toBeNull();
    fireEvent.click(screen.getByTestId('result-view-table'));
    expect(api.plan.setView).toHaveBeenLastCalledWith('table');
    expect(api.grid.setView).not.toHaveBeenCalled();
    act(() => api.plan.view.set('table'));
    expect(screen.getByTestId('grid-stub')).toHaveTextContent('table');
  });
});

describe('the result area: fullscreen and the view switch of a SQL read', () => {
  it('in tab fullscreen every state fills the overlay with an exit; the empty header offers none', () => {
    const api = fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(0) }))) });
    const { container } = render(<ProviderQueryTab tabId="t1" />);
    // MongoDB's empty header has no fullscreen button.
    expect(screen.queryByTestId('result-fullscreen-btn')).toBeNull();
    act(() => api.grid.fullscreen.set('tab'));
    const overlay = () => container.querySelector('.absolute.inset-0');
    expect(overlay()).toContainElement(screen.getByTestId('result-empty'));
    for (const next of [
      { kind: 'never' } as ResultOutcome,
      resultOutcome(
        read({
          status: 'error',
          error: { code: 'QUERY_SYNTAX', message: 'bad', retryable: false }
        })
      )
    ]) {
      act(() => api.outcome.set(next));
      expect(overlay()).toContainElement(screen.getByTestId('result-fullscreen-btn'));
    }
    act(() => api.phase.set('running'));
    expect(overlay()).toContainElement(screen.getByTestId('result-running'));
    fireEvent.click(screen.getByTestId('result-fullscreen-btn'));
    expect(api.grid.setFullscreen).toHaveBeenCalledWith(null);
  });

  it('the view switch of a SQL read has no default-view menu', () => {
    fakeApi({ outcome: signal(resultOutcome(read({ payload: tabular(2) }))) });
    render(<ProviderQueryTab tabId="t1" />);
    fireEvent.contextMenu(screen.getByTestId('result-view-table'));
    expect(screen.queryByText(/as default view/)).toBeNull();
  });
});

/** The script's result view loads lazily: wait for it when a script shows. */
async function scriptView(): Promise<void> {
  await act(async () => {
    await import('@renderer/features/sqlQuery/resultArea/providerScriptResult');
  });
}

describe("a script's result", () => {
  const step = (index: number, patch: Partial<ScriptStepRow> = {}): ScriptStepRow => ({
    index,
    command: 'SELECT',
    status: 'success',
    rows: '2',
    executionTimeMs: 4,
    message: null,
    startUtf16: index * 10,
    endUtf16: index * 10 + 8,
    gridNotKept: false,
    ...patch
  });
  const TABS: ScriptTab[] = [
    { id: 'statements', label: 'Statements', title: 'Statements' },
    { id: 'result:0', label: 'Result 1', title: 'Result 1: statement 1, SELECT', kept: 0 }
  ];
  const summary = (patch: Partial<SqlResult> = {}) =>
    read({ payload: tabular(2), script: { steps: [], results: [] }, ...patch });

  it('shows the tabs, the counts and the Statements table; a tab or a step acts on the script', async () => {
    const script = scriptOf({
      isScript: signal(true),
      tabs: signal(TABS),
      counts: signal('1 of 2 statements succeeded, 1 skipped'),
      steps: signal([
        step(0, { kept: 0 }),
        step(1, { status: 'skipped', rows: null, executionTimeMs: 0 }),
        step(2, { rows: '5', gridNotKept: true })
      ])
    });
    fakeApi({ outcome: signal(resultOutcome(summary())), script });
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByRole('tablist', { name: 'Script results' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Statements' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByTestId('script-counts')).toHaveTextContent(
      '1 of 2 statements succeeded, 1 skipped'
    );
    expect(screen.getByTestId('result-announcement')).toHaveTextContent(
      'Script: 1 of 2 statements succeeded, 1 skipped'
    );
    expect(screen.getByTestId('script-step-1')).toHaveTextContent('Skipped');
    expect(screen.getByTestId('script-step-2')).toHaveTextContent('5(grid not kept)');
    expect(screen.queryByTestId('script-end')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Result 1' }));
    expect(script.selectTab).toHaveBeenCalledWith('result:0');
    fireEvent.click(screen.getByTestId('script-step-open-0'));
    expect(script.selectTab).toHaveBeenLastCalledWith('result:0');
    fireEvent.click(screen.getByTestId('script-step-show-1'));
    expect(script.goToStep).toHaveBeenCalledWith(1);
    // A kept grid is not a Statements table.
    act(() => script.shown.set(read({ operationId: 'op-kept', payload: tabular(2) })));
    expect(screen.queryByTestId('script-steps')).toBeNull();
  });

  it("a kept grid has no Export and no window bar; the tab's own read has them", async () => {
    const kept = read({ operationId: 'op-kept', payload: tabular(2, 'row-limit') });
    const pager = signal<SqlPager | null>({
      rowOffset: 0,
      rows: 1000,
      hasPrevious: false,
      hasNext: true,
      nextOffset: 1000,
      previousOffset: 0,
      previousLimit: 0
    });
    const own = fakeApi({ outcome: signal(resultOutcome(kept)) });
    (own.grid as unknown as { pager: typeof pager }).pager = pager;
    const first = render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByTestId('export-stub')).toBeInTheDocument();
    expect(screen.getByTestId('result-window-bar')).toBeInTheDocument();
    first.unmount();
    const api = fakeApi({
      outcome: signal(resultOutcome(summary())),
      script: scriptOf({ isScript: signal(true), shown: signal(kept) })
    });
    (api.grid as unknown as { pager: typeof pager }).pager = pager;
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByTestId('grid-stub')).toBeInTheDocument();
    expect(screen.queryByTestId('export-stub')).toBeNull();
    expect(screen.queryByTestId('result-window-bar')).toBeNull();
  });

  it('a script that wrote says a run again repeats its writes when its grids were not saved', async () => {
    const wrote = summary({ rowsWithheld: true });
    wrote.script = {
      steps: [
        {
          index: 0,
          sourceStartUtf16: 0,
          sourceEndUtf16: 8,
          command: 'INSERT',
          status: 'success',
          executionTimeMs: 1,
          writeOutcome: 'committed',
          affectedRows: '1'
        }
      ],
      results: []
    };
    fakeApi({
      outcome: signal(resultOutcome(wrote)),
      script: scriptOf({ isScript: signal(true) })
    });
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByTestId('script-end')).toHaveTextContent(
      'Running it again also runs its writes again.'
    );
  });

  it('an interrupted script that could write offers Inspect database, not Retry', async () => {
    const api = fakeApi({
      outcome: signal(
        resultOutcome(
          read({
            status: 'error',
            error: { code: 'SCRIPT_WRITE_UNKNOWN', message: 'The app closed', retryable: false }
          })
        )
      )
    });
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.queryByTestId('error-retry')).toBeNull();
    // A write that may have committed reads as a warning, not a failure.
    expect(
      screen.getByTestId('result-error').querySelector('[data-tone="warning"]')
    ).not.toBeNull();
    fireEvent.click(screen.getByTestId('error-inspect-database'));
    expect(api.inspectDatabase).toHaveBeenCalled();
  });

  it('after an edit no step links to the query', async () => {
    fakeApi({
      outcome: signal(resultOutcome(summary())),
      previous: signal(true),
      script: scriptOf({
        isScript: signal(true),
        linkable: signal(false),
        steps: signal([step(0)])
      })
    });
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.queryByTestId('script-step-show-0')).toBeNull();
    expect(screen.getByTestId('previous-result')).toBeInTheDocument();
  });

  it('a failed script says its first error and runs again; an unknown write offers no run', async () => {
    const failed = summary({
      status: 'error',
      payload: undefined,
      error: {
        code: 'QUERY_FAILED',
        message: 'Statement 2 of the script: no table',
        retryable: false
      }
    });
    const api = fakeApi({
      outcome: signal(resultOutcome(failed)),
      script: scriptOf({ isScript: signal(true) })
    });
    const { unmount } = render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByRole('alert')).toHaveTextContent('Statement 2 of the script: no table');
    fireEvent.click(screen.getByTestId('script-retry'));
    expect(api.retry).toHaveBeenCalled();
    unmount();

    const unknown = fakeApi({
      outcome: signal(
        resultOutcome({
          ...failed,
          error: { code: 'SCRIPT_WRITE_UNKNOWN', message: 'Statement 3: unknown', retryable: false }
        })
      ),
      script: scriptOf({ isScript: signal(true) })
    });
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.queryByTestId('script-retry')).toBeNull();
    fireEvent.click(screen.getByTestId('error-inspect-database'));
    expect(unknown.inspectDatabase).toHaveBeenCalled();
  });

  it('a stopped script says so; a running one says how far it got', async () => {
    fakeApi({
      outcome: signal(resultOutcome(summary({ status: 'cancelled', payload: undefined }))),
      script: scriptOf({ isScript: signal(true) })
    });
    const stopped = render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByTestId('script-end')).toHaveTextContent('The script was stopped.');
    stopped.unmount();
    fakeApi({
      phase: signal<RunPhase>('running'),
      script: scriptOf({ progress: signal('Statement 3 of 12') })
    });
    render(<ProviderQueryTab tabId="t1" />);
    await scriptView();
    expect(screen.getByTestId('result-running-detail')).toHaveTextContent('Statement 3 of 12');
  });
});

/** While a review waits, the margin buttons say to approve it. */
describe('the margin hint of a draft under review', () => {
  it('names Approve & Run instead of the Run key', () => {
    fakeApi({ underReview: signal(true) });
    render(<ProviderQueryTab tabId="t1" />);
    expect(editor.props.at(-1)?.['runHint']).toBe(UNDER_REVIEW_RUN_HINT);
  });
});
