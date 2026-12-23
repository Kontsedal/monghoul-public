/**
 * The Statements mode's content: the steps panel when the extension is not ready, the rows with
 * their numbers, the sort headers, a statement of another role with no text, and the expanded row
 * with the statement as SQL.
 */

import { postgresqlOperations } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import type { StatementRow } from '@renderer/features/clusterMonitor/slowQueries/statements/slowQueries.statements';
import type { StatementsState } from '@renderer/features/clusterMonitor/slowQueries/statements/slowQueriesStatements.bridge';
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

import { StatementsView } from '@renderer/features/clusterMonitor/slowQueries/statements/slowQueriesStatements';

const spec = postgresqlOperations.statements;
if (!spec) throw new Error('PostgreSQL has the Statements mode');

const row = (patch: Partial<StatementRow> = {}): StatementRow => ({
  key: '101:16384:10:top',
  queryId: '101',
  databaseId: '16384',
  userId: '10',
  toplevel: true,
  database: 'warehouse',
  user: 'app',
  calls: 1234,
  totalTimeMs: 4321.5,
  meanTimeMs: 3.5,
  minTimeMs: 0.25,
  maxTimeMs: 90,
  rows: 1234,
  sharedBlocksHit: 900,
  sharedBlocksRead: 100,
  tempBlocksWritten: 0,
  blockReadTimeMs: 0,
  blockWriteTimeMs: 0,
  query: 'SELECT *\nFROM orders WHERE id = $1',
  ...patch
});

function state(patch: Partial<StatementsState> = {}): StatementsState {
  return {
    rows: [row(), row({ key: 'hidden:1', queryId: null, user: 'other', query: null })],
    sort: { key: 'totalTime', dir: 'desc' },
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

describe('StatementsView', () => {
  it('not ready: the steps the server sent, and a check again', () => {
    const s = state({
      rows: [],
      unavailable: {
        section: 'statements',
        reason: 'missing',
        hint: 'pg_stat_statements is not enabled. Add pg_stat_statements to shared_preload_libraries, restart the server, then run CREATE EXTENSION pg_stat_statements; in this database. Monghoul does not run these steps.'
      }
    });
    render(<StatementsView state={s} spec={spec} filtered={false} />);
    const panel = screen.getByTestId('statements-unavailable');
    expect(panel.textContent).toContain('Enable pg_stat_statements');
    expect(panel.textContent).toContain('CREATE EXTENSION pg_stat_statements;');
    expect(panel.textContent).toContain('Monghoul does not run these steps.');
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(s.refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('the rows: the first line, the database, the numbers, and a hidden text', () => {
    render(<StatementsView state={state()} spec={spec} filtered={false} />);
    const table = screen.getByRole('table', { name: 'Statements' });
    expect(table.textContent).toContain('SELECT *');
    expect(table.textContent).not.toContain('FROM orders');
    expect(table.textContent).toContain('warehouse');
    expect(table.textContent).toContain('4.3s');
    expect(table.textContent).toContain('3.50ms');
    expect(table.textContent).toContain("Text hidden: another role's statement");
  });

  it('a row of the role whose text was not read says so, not "hidden"', () => {
    render(
      <StatementsView
        state={state({ rows: [row({ key: 'k', query: null })] })}
        spec={spec}
        filtered={false}
      />
    );
    const table = screen.getByRole('table', { name: 'Statements' });
    expect(table.textContent).toContain('Text not read');
    expect(screen.getByText('Text not read')).toHaveAttribute('title', 'Text not read');
    expect(table.textContent).not.toContain('Text hidden');
  });

  it('a header click sorts by its column', () => {
    const s = state();
    render(<StatementsView state={s} spec={spec} filtered={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Calls' }));
    expect(s.toggleSort).toHaveBeenCalledWith('calls');
    const total = screen.getByRole('button', { name: 'Sort by Total' }).closest('th');
    expect(total?.getAttribute('aria-sort')).toBe('descending');
  });

  it('the expanded row: its numbers and all its text as SQL', () => {
    render(
      <StatementsView
        state={state({ expanded: '101:16384:10:top' })}
        spec={spec}
        filtered={false}
      />
    );
    expect(viewer.props).toEqual(
      expect.objectContaining({ value: 'SELECT *\nFROM orders WHERE id = $1', language: 'sql' })
    );
    expect(screen.getByText('Query ID:')).toBeDefined();
    expect(screen.getByText('90.0%')).toBeDefined();
  });

  it('the notice and the empty search', () => {
    const { rerender } = render(
      <StatementsView state={state({ notice: 'A notice.' })} spec={spec} filtered={false} />
    );
    expect(screen.getByTestId('statements-notice').textContent).toBe('A notice.');
    rerender(<StatementsView state={state({ rows: [] })} spec={spec} filtered />);
    expect(screen.getByText('No statements match the search')).toBeDefined();
  });
});

/**
 * Below the table's 360px floor a statement is two short lines in ONE cell: the database and the
 * first line, then the total time and the calls. The other columns and the sort go.
 */
describe('StatementsView below the table floor', () => {
  it('draws a stacked row for each statement, with no sort header', () => {
    const s = state();
    render(<StatementsView state={s} spec={spec} filtered={false} stacked />);

    const table = screen.getByRole('table', { name: 'Statements' });
    expect(table.querySelector('thead')).toBeNull();
    const first = table.querySelector('tbody tr')!;
    expect(first.querySelectorAll('td')).toHaveLength(1);
    expect(first).toHaveTextContent('warehouse');
    expect(first).toHaveTextContent('SELECT *');
    // The group separator is the locale's, so the test does not name it.
    expect(first).toHaveTextContent(/1\D?234 calls/);
    // The time says it is the total, not one call's.
    expect(within(first as HTMLElement).getByTitle(/ms in all$/)).toHaveTextContent(/ total$/);
    // A cut span keeps its words in a title.
    expect(within(first as HTMLElement).getByText(/1\D?234 calls/)).toHaveAttribute(
      'title',
      expect.stringMatching(/1\D?234 calls/)
    );
    expect(screen.queryByRole('button', { name: /Sort by/ })).toBeNull();

    fireEvent.click(first);
    expect(s.toggleExpand).toHaveBeenCalledWith('101:16384:10:top');
  });

  it('opens the same detail under a stacked row', () => {
    render(
      <StatementsView
        state={state({ expanded: '101:16384:10:top' })}
        spec={spec}
        filtered={false}
        stacked
      />
    );
    expect(viewer.props?.value).toContain('FROM orders');
  });
});
