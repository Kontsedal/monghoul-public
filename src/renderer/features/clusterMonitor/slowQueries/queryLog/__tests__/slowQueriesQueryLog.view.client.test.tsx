/**
 * ClickHouse's query log mode: the step when the server keeps no log, the rows with a failed query
 * marked, the sort headers, and the expanded row with the error and the query as SQL.
 */

import { clickhouseOperations } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorOperations';
import type { QueryLogRow } from '@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueries.queryLog';
import type { QueryLogState } from '@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueriesQueryLog.bridge';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('simplebar-react', () => ({
  default: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) =>
    React.createElement('div', props, children)
}));

const viewer = vi.hoisted(() => ({ props: null as { value: string; language: string } | null }));
vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: (props: { value: string; language: string }) => {
    viewer.props = props;
    return React.createElement('pre', null, props.value);
  }
}));

import { QueryLogView } from '@renderer/features/clusterMonitor/slowQueries/queryLog/slowQueriesQueryLog';
import { profilerClock } from '@renderer/features/clusterMonitor/slowQueries/slowQueriesRows';

const spec = clickhouseOperations.queryLog;
if (!spec) throw new Error('ClickHouse has the query log mode');

const row = (patch: Partial<QueryLogRow> = {}): QueryLogRow => ({
  key: 'ch-a:q-1:QueryFinish',
  host: 'ch-a',
  queryId: 'q-1',
  type: 'QueryFinish',
  eventTime: '2026-10-29T09:00:00.000Z',
  durationMs: 1_250,
  user: 'app',
  database: 'shop',
  readRows: 12_000,
  readBytes: 96_000,
  resultRows: 10,
  memoryBytes: 4_096,
  exceptionCode: null,
  exception: null,
  query: 'SELECT count()\nFROM orders',
  ...patch
});

function state(patch: Partial<QueryLogState> = {}): QueryLogState {
  return {
    rows: [
      row(),
      row({
        key: 'ch-b:q-2:ExceptionWhileProcessing',
        host: 'ch-b',
        queryId: 'q-2',
        type: 'ExceptionWhileProcessing',
        exceptionCode: 60,
        exception: 'Code: 60. Unknown table'
      })
    ],
    sort: { key: 'duration', dir: 'desc' },
    toggleSort: vi.fn(),
    expanded: null,
    toggleExpand: vi.fn(),
    notice: null,
    unavailable: null,
    isLoading: false,
    error: undefined,
    refetch: vi.fn(),
    ...patch
  };
}

describe('QueryLogView', () => {
  it('no query log: the step, and a check again', () => {
    const s = state({
      rows: [],
      unavailable: {
        section: 'queryLog',
        reason: 'missing',
        hint: 'The server keeps no query log.'
      }
    });
    render(<QueryLogView state={s} spec={spec} filtered={false} />);
    expect(screen.getByTestId('query-log-unavailable').textContent).toContain('No query log');
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(s.refetch).toHaveBeenCalledTimes(1);
  });

  it('the rows: the first line, a failed query marked, the sort headers', () => {
    const s = state();
    render(<QueryLogView state={s} spec={spec} filtered={false} />);
    const table = screen.getByRole('table', { name: 'Query log' });
    expect(table.textContent).toContain('SELECT count()');
    expect(table.textContent).not.toContain('FROM orders');
    expect(screen.getAllByText('Failed')).toHaveLength(1);
    expect(table.textContent).toContain('1.3s');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Memory' }));
    expect(s.toggleSort).toHaveBeenCalledWith('memory');
  });

  it('the expanded row: the replica, the error and the query as SQL', () => {
    render(
      <QueryLogView
        state={state({ expanded: 'ch-b:q-2:ExceptionWhileProcessing' })}
        spec={spec}
        filtered={false}
      />
    );
    expect(screen.getByText('Code: 60. Unknown table')).toBeDefined();
    expect(screen.getByText('ch-b')).toBeDefined();
    expect(viewer.props).toEqual(
      expect.objectContaining({ value: 'SELECT count()\nFROM orders', language: 'sql' })
    );
  });
});

/**
 * Below the table's 360px floor a query is two short lines in ONE cell: Failed, the database and
 * the first line, then the duration and the time it ended.
 */
describe('QueryLogView below the table floor', () => {
  it('draws a stacked row for each query, with no sort header', () => {
    const s = state();
    render(<QueryLogView state={s} spec={spec} filtered={false} stacked />);

    const table = screen.getByRole('table', { name: 'Query log' });
    expect(table.querySelector('thead')).toBeNull();
    const [first, second] = [...table.querySelectorAll('tbody tr')];
    expect(first!.querySelectorAll('td')).toHaveLength(1);
    expect(first).toHaveTextContent('shop');
    expect(first).toHaveTextContent('SELECT count()');
    expect(first).toHaveTextContent(profilerClock('2026-10-29T09:00:00.000Z'));
    // The cut end time keeps its value in a title.
    expect(
      within(first as HTMLElement).getByTitle(profilerClock('2026-10-29T09:00:00.000Z'))
    ).toBeInTheDocument();
    expect(second).toHaveTextContent('Failed');
    expect(screen.queryByRole('button', { name: /Sort by/ })).toBeNull();

    fireEvent.click(first!);
    expect(s.toggleExpand).toHaveBeenCalledWith('ch-a:q-1:QueryFinish');
  });

  it('opens the same detail under a stacked row', () => {
    render(
      <QueryLogView
        state={state({ expanded: 'ch-a:q-1:QueryFinish' })}
        spec={spec}
        filtered={false}
        stacked
      />
    );
    expect(screen.getByText('Rows read:')).toBeInTheDocument();
  });
});

/**
 * A query log spec can carry its own words (`words`, `detail`), and Redis's slow log does.
 * ClickHouse names neither, so its view keeps the default words.
 */
describe('QueryLogView with the ClickHouse spec keeps its words', () => {
  it('names neither words nor detail in the spec', () => {
    expect(spec.words).toBeUndefined();
    expect(spec.detail).toBeUndefined();
  });

  it('says Query log, Query, and no query log or not available', () => {
    const { unmount } = render(<QueryLogView state={state()} spec={spec} filtered={false} />);
    expect(screen.getByRole('table', { name: 'Query log' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^Query$/ })).toBeInTheDocument();
    unmount();
    const missing = (reason: 'missing' | 'denied') =>
      state({
        rows: [],
        unavailable: { section: 'queryLog', reason, hint: 'A hint.' }
      });
    const first = render(<QueryLogView state={missing('missing')} spec={spec} filtered={false} />);
    expect(screen.getByTestId('query-log-unavailable').textContent).toContain('No query log');
    first.unmount();
    render(<QueryLogView state={missing('denied')} spec={spec} filtered={false} />);
    expect(screen.getByTestId('query-log-unavailable').textContent).toContain(
      'Query log not available'
    );
  });

  it('names the expanded row Replica, Query ID, User and Ended', () => {
    render(
      <QueryLogView
        state={state({ expanded: 'ch-a:q-1:QueryFinish' })}
        spec={spec}
        filtered={false}
      />
    );
    for (const label of ['Replica:', 'Query ID:', 'User:', 'Ended:', 'Rows read:']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });
});
