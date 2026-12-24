import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import { postgresqlMonitorAdapter } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorAdapter';
import type {
  HistoryEntry,
  Operation,
  ProfilerEntry
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { profilerClock } from '@renderer/features/clusterMonitor/slowQueries/slowQueriesRows';
import {
  StackedOperationRow,
  StackedProfilerRow
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesStackedRows';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

// The expanded detail renders Monaco, which cannot run under happy-dom.
vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value }: { value: string }) => <pre data-testid="monaco">{value}</pre>
}));

const inTable = (node: ReactElement) =>
  render(
    <table>
      <tbody>{node}</tbody>
    </table>
  );

const op: Operation = {
  opid: 7,
  type: 'update',
  namespace: 'shop.orders',
  durationSecs: 65,
  durationMicros: 0,
  planSummary: 'COLLSCAN',
  commandShape: '{"update":"orders"}',
  rawCommand: null,
  client: '10.0.0.4:51234',
  appName: 'billing',
  description: '',
  waitingForLock: true,
  numYields: 0
};

const entry: ProfilerEntry = {
  ts: '2026-07-25T10:00:00.000Z',
  millis: 1500,
  op: 'query',
  ns: 'shop.orders',
  planSummary: 'IXSCAN',
  keysExamined: 3,
  docsExamined: 3,
  nreturned: 3,
  responseLength: 0,
  client: '',
  appName: '',
  user: '',
  command: { find: 'orders' },
  commandShape: '{"find":"orders"}'
};

const liveProps = {
  isExpanded: false,
  isNew: false,
  isCompleted: false,
  historyEntry: null,
  viewMode: 'live' as const,
  onToggleExpand: vi.fn(),
  operations: mongodbMonitorAdapter.operations,
  killingOpId: null,
  killIsPending: false,
  onKillClick: vi.fn()
};

/**
 * A stacked row is the operation and the namespace on its first line, and the duration and the time
 * on its second, in ONE cell. The plan and every other column go; a live row keeps its Kill.
 */
describe('StackedOperationRow', () => {
  it('draws the operation, the namespace and the duration in one cell', () => {
    const { container } = inTable(<StackedOperationRow {...liveProps} op={op} />);

    const row = screen.getByTestId('operation-stacked-row');
    expect(row.querySelectorAll('td')).toHaveLength(1);
    expect(screen.getByText('update')).toBeInTheDocument();
    expect(screen.getByText('shop.orders')).toHaveAttribute('title', 'shop.orders');
    expect(screen.getByText('lock')).toBeInTheDocument();
    expect(screen.getByText('1m 5s')).toBeInTheDocument();
    // The other columns go, but a collection scan keeps a chip with the plan as its title: it
    // is the fact the summary bar counts.
    expect(screen.getByTestId('stacked-collscan')).toHaveTextContent('COLLSCAN');
    expect(screen.getByTestId('stacked-collscan')).toHaveAttribute('title', 'COLLSCAN');
    expect(container.querySelectorAll('tr')).toHaveLength(1);
  });

  it('draws no COLLSCAN chip for an index scan', () => {
    inTable(<StackedOperationRow {...liveProps} op={{ ...op, planSummary: 'IXSCAN { a: 1 }' }} />);
    expect(screen.queryByTestId('stacked-collscan')).toBeNull();
  });

  it('opens the same detail on a click, and on Enter', () => {
    const onToggleExpand = vi.fn();
    const { rerender } = inTable(
      <StackedOperationRow {...liveProps} op={op} onToggleExpand={onToggleExpand} />
    );
    const row = screen.getByTestId('operation-stacked-row');
    fireEvent.click(row);
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onToggleExpand).toHaveBeenCalledTimes(2);
    expect(row).toHaveAttribute('aria-expanded', 'false');

    rerender(
      <table>
        <tbody>
          <StackedOperationRow {...liveProps} op={op} isExpanded onToggleExpand={onToggleExpand} />
        </tbody>
      </table>
    );
    expect(screen.getByTestId('operation-stacked-row')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('monaco').textContent).toContain('update');
  });

  it('shows a history row its status as the time', () => {
    const historyEntry: HistoryEntry = { ...op, seenAt: 0, completedAt: null };
    inTable(
      <StackedOperationRow
        {...liveProps}
        op={historyEntry}
        historyEntry={historyEntry}
        viewMode="history"
      />
    );
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  it('prints a dash for a duration the server did not report', () => {
    inTable(<StackedOperationRow {...liveProps} op={{ ...op, durationUnknown: true }} />);
    expect(screen.getByText('-')).toBeInTheDocument();
  });
});

describe('StackedProfilerRow', () => {
  it('draws the operation, the namespace, the duration and the clock time', () => {
    const onToggleExpand = vi.fn();
    inTable(
      <StackedProfilerRow entry={entry} isExpanded={false} onToggleExpand={onToggleExpand} />
    );

    expect(screen.getByText('query')).toBeInTheDocument();
    expect(screen.getByText('shop.orders')).toBeInTheDocument();
    expect(screen.getByText('1.5s')).toBeInTheDocument();
    expect(screen.getByText(profilerClock(entry.ts))).toBeInTheDocument();
    expect(screen.queryByText('IXSCAN')).toBeNull();

    fireEvent.click(screen.getByTestId('profiler-stacked-row'));
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
  });

  it('says a collection scan in a chip, not in the row tint alone', () => {
    inTable(
      <StackedProfilerRow
        entry={{ ...entry, planSummary: 'COLLSCAN' }}
        isExpanded={false}
        onToggleExpand={vi.fn()}
      />
    );
    expect(screen.getByTestId('stacked-collscan')).toHaveAttribute('title', 'COLLSCAN');
  });

  it('renders the same command detail when expanded', () => {
    inTable(<StackedProfilerRow entry={entry} isExpanded onToggleExpand={vi.fn()} />);
    expect(screen.getByTestId('monaco').textContent).toContain('"find": "orders"');
  });
});

/**
 * A stacked live row keeps its Kill at the end of its second line, with the table's rules and its
 * two-click confirm. The row's own Enter opens the detail; Enter on a button inside it is that
 * button's, so the row menu stays reachable by keyboard.
 */
describe('StackedOperationRow actions', () => {
  it('keeps the Kill on a live row, and a click on it kills rather than opens the row', () => {
    const onKillClick = vi.fn();
    const onToggleExpand = vi.fn();
    inTable(
      <StackedOperationRow
        {...liveProps}
        op={op}
        onKillClick={onKillClick}
        onToggleExpand={onToggleExpand}
      />
    );

    const killButton = screen.getByRole('button', { name: 'Kill operation 7' });
    expect(screen.getByTestId('operation-stacked-row')).toContainElement(killButton);
    fireEvent.click(killButton);
    expect(onKillClick).toHaveBeenCalledWith(7, 'shop.orders');
    expect(onToggleExpand).not.toHaveBeenCalled();
  });

  it('asks for the second click the table asks for', () => {
    inTable(<StackedOperationRow {...liveProps} op={op} killingOpId={7} />);
    expect(screen.getByRole('button', { name: 'Confirm kill operation 7' })).toHaveTextContent(
      mongodbMonitorAdapter.operations.kill!.confirm
    );
  });

  it('draws no Kill on a history row', () => {
    const historyEntry: HistoryEntry = { ...op, seenAt: 0, completedAt: null };
    inTable(
      <StackedOperationRow
        {...liveProps}
        op={historyEntry}
        historyEntry={historyEntry}
        viewMode="history"
      />
    );
    expect(screen.queryByRole('button', { name: /Kill operation/ })).toBeNull();
  });

  it('keeps PostgreSQL Cancel on a running statement and the row menu, both by keyboard', () => {
    const onTerminate = vi.fn();
    const onToggleExpand = vi.fn();
    inTable(
      <StackedOperationRow
        {...liveProps}
        op={{ ...op, opid: 4242, type: 'active' }}
        operations={postgresqlMonitorAdapter.operations!}
        onTerminate={onTerminate}
        onToggleExpand={onToggleExpand}
      />
    );

    expect(screen.getByRole('button', { name: 'Cancel the query of session 4242' })).toBeEnabled();
    const menuButton = screen.getByRole('button', { name: 'More actions for session 4242' });
    menuButton.focus();
    expect(menuButton).toHaveFocus();
    fireEvent.keyDown(menuButton, { key: 'Enter' });
    expect(onToggleExpand).not.toHaveBeenCalled();
    fireEvent.click(menuButton);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate session' }));
    expect(onTerminate).toHaveBeenCalledWith(4242);
  });

  it('draws no Cancel on an idle PostgreSQL session, as the table does', () => {
    inTable(
      <StackedOperationRow
        {...liveProps}
        op={{ ...op, opid: 4242, type: 'idle' }}
        operations={postgresqlMonitorAdapter.operations!}
        onTerminate={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /Cancel the query/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'More actions for session 4242' })
    ).toBeInTheDocument();
  });
});
