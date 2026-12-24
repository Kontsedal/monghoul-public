import { clickhouseOperations } from '@renderer/features/clusterMonitor/clickhouse/clickhouse.monitorOperations';
import { mongodbMonitorAdapter } from '@renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter';
import { postgresqlOperations } from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import type {
  HistoryEntry,
  Operation,
  ProfilerEntry
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  LiveOperationActions,
  OperationRow,
  ProfilerRow
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesRows';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

// The expanded detail renders Monaco, which can't run under happy-dom.
vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value }: { value: string }) => <pre data-testid="monaco">{value}</pre>
}));

// Rows are <tr> fragments — render them inside a table for valid DOM.
const inTable = (node: ReactElement) =>
  render(
    <table>
      <tbody>{node}</tbody>
    </table>
  );

const entry: ProfilerEntry = {
  ts: '2026-07-25T10:00:00.000Z',
  millis: 1500,
  op: 'query',
  ns: 'db.orders',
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

describe('ProfilerRow', () => {
  it('renders namespace/op/plan and toggles on click', () => {
    const onToggleExpand = vi.fn();
    const { container } = inTable(
      <ProfilerRow
        entry={entry}
        isExpanded={false}
        pct={50}
        barColor="var(--color-primary)"
        onToggleExpand={onToggleExpand}
      />
    );
    expect(screen.getByText('db.orders')).toBeInTheDocument();
    expect(screen.getByText('query')).toBeInTheDocument();
    expect(screen.getByText('IXSCAN')).toBeInTheDocument();
    expect(screen.getByText('1.5s')).toBeInTheDocument();

    fireEvent.click(container.querySelector('tr[aria-expanded]')!);
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
  });

  it('renders the command detail when expanded', () => {
    inTable(
      <ProfilerRow
        entry={entry}
        isExpanded
        pct={50}
        barColor="var(--color-primary)"
        onToggleExpand={vi.fn()}
      />
    );
    expect(screen.getByTestId('monaco').textContent).toContain('"find": "orders"');
  });
});

const op: Operation = {
  opid: 7,
  type: 'update',
  namespace: 'db.users',
  durationSecs: 5,
  durationMicros: 0,
  planSummary: 'COLLSCAN',
  commandShape: '{"update":"users"}',
  rawCommand: null,
  client: '',
  appName: '',
  description: '',
  waitingForLock: false,
  numYields: 0
};

const baseOperationRowProps = {
  isExpanded: false,
  isNew: false,
  isCompleted: false,
  historyEntry: null,
  maxDuration: 10,
  killingOpId: null,
  killIsPending: false,
  onToggleExpand: vi.fn(),
  onKillClick: vi.fn(),
  onNsClick: vi.fn(),
  operations: mongodbMonitorAdapter.operations
};

/*
 * A table row takes Enter and Space only for itself. On a button inside it they are the button's:
 * the row's handler must not take them first and block the key, or Enter on Kill, the row menu or
 * the namespace link would open the row instead of pressing the control.
 */
describe('a table row and the keys of the controls inside it', () => {
  it('leaves Enter and Space on Kill and on the namespace link to those controls', () => {
    const onToggleExpand = vi.fn();
    inTable(
      <OperationRow
        {...baseOperationRowProps}
        op={op}
        viewMode="live"
        onToggleExpand={onToggleExpand}
      />
    );

    for (const name of ['Kill operation 7', 'Filter by namespace db.users']) {
      const control = screen.getByRole('button', { name });
      // `fireEvent` answers false when a handler blocked the key's default action.
      expect(fireEvent.keyDown(control, { key: 'Enter' })).toBe(true);
      expect(fireEvent.keyDown(control, { key: ' ' })).toBe(true);
    }
    expect(onToggleExpand).not.toHaveBeenCalled();

    const row = screen.getByRole('button', { name: 'Kill operation 7' }).closest('tr')!;
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
  });

  it('still opens a profiler row from the row itself', () => {
    const onToggleExpand = vi.fn();
    const { container } = inTable(
      <ProfilerRow
        entry={entry}
        isExpanded={false}
        pct={50}
        barColor="var(--color-primary)"
        onToggleExpand={onToggleExpand}
      />
    );
    const row = container.querySelector('tr[aria-expanded]')!;
    fireEvent.keyDown(row.querySelector('td')!, { key: 'Enter' });
    expect(onToggleExpand).not.toHaveBeenCalled();
    fireEvent.keyDown(row, { key: ' ' });
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
  });
});

describe('OperationRow', () => {
  it('fires onNsClick (not onToggleExpand) when the namespace is clicked', () => {
    const onNsClick = vi.fn();
    const onToggleExpand = vi.fn();
    inTable(
      <OperationRow
        {...baseOperationRowProps}
        op={op}
        viewMode="live"
        onNsClick={onNsClick}
        onToggleExpand={onToggleExpand}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Filter by namespace db.users' }));
    expect(onNsClick).toHaveBeenCalledWith('db.users');
    expect(onToggleExpand).not.toHaveBeenCalled();
  });

  it('shows a Kill button in live mode and fires onKillClick with the opid and its namespace', () => {
    const onKillClick = vi.fn();
    inTable(
      <OperationRow {...baseOperationRowProps} op={op} viewMode="live" onKillClick={onKillClick} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kill operation 7' }));
    expect(onKillClick).toHaveBeenCalledWith(7, 'db.users');
  });

  it('shows a completed status in history mode', () => {
    const historyEntry: HistoryEntry = {
      ...op,
      seenAt: 0,
      completedAt: Date.now() - 5000
    };
    inTable(
      <OperationRow
        {...baseOperationRowProps}
        op={historyEntry}
        viewMode="history"
        historyEntry={historyEntry}
        isCompleted
      />
    );
    expect(screen.getByText(/Done .* ago/)).toBeInTheDocument();
  });

  it('renders the command detail when expanded', () => {
    inTable(<OperationRow {...baseOperationRowProps} op={op} viewMode="live" isExpanded />);
    expect(screen.getByTestId('monaco').textContent).toContain('"update": "users"');
  });
});

/**
 * The operation-type badge takes no `text-transform`, in either row.
 *
 * An op type comes off the server: `guides/ui-guide.md`'s casing table puts data, identifiers
 * and user input in the no-transform row. `token-lint.ts` cannot see this, because it
 * looks for `uppercase` paired with letter-spacing, so the pin lives here, beside the component,
 * the same way `sectionHeader.client.test.tsx` pins its caps.
 *
 * A class check rather than a text check, because `text-transform` is CSS and happy-dom computes
 * no styles: `textContent` reads "query" whether the rule is there or not.
 */
describe('the operation-type badge is not re-cased', () => {
  const badgeOf = (container: HTMLElement) =>
    container.querySelector('td:nth-of-type(2) span') as HTMLElement;

  it('leaves a profiler row’s op alone', () => {
    const { container } = inTable(
      <ProfilerRow
        entry={entry}
        isExpanded={false}
        pct={50}
        barColor="var(--color-primary)"
        onToggleExpand={vi.fn()}
      />
    );
    expect(badgeOf(container)).toHaveTextContent('query');
    expect(badgeOf(container).className).not.toContain('uppercase');
  });

  it('leaves a live row’s type alone', () => {
    const { container } = inTable(
      <OperationRow {...baseOperationRowProps} op={op} viewMode="live" />
    );
    expect(badgeOf(container)).toHaveTextContent('update');
    expect(badgeOf(container).className).not.toContain('uppercase');
  });
});

/**
 * A monitor spec can carry its own words, and Redis does. The Kill, Cancel and Terminate words
 * of MongoDB, PostgreSQL and ClickHouse stay as they are: the verb, the confirm, the titles and
 * the accessible names, at rest and armed.
 */
describe('LiveOperationActions with the real spec of each engine', () => {
  const live = (patch: Partial<Operation>): Operation => ({
    ...op,
    opid: 7,
    ...patch
  });
  const show = (
    operations: Parameters<typeof LiveOperationActions>[0]['operations'],
    operation: Operation,
    killingOpId: number | null,
    onTerminate?: (opid: string | number) => void
  ) =>
    render(
      <LiveOperationActions
        op={operation}
        operations={operations}
        killingOpId={killingOpId}
        killIsPending={false}
        onKillClick={vi.fn()}
        {...(onTerminate ? { onTerminate } : {})}
      />
    );

  it('MongoDB: Kill, armed as Confirm?, with its two names', () => {
    const first = show(mongodbMonitorAdapter.operations, live({}), null);
    const rest = screen.getByRole('button', { name: 'Kill operation 7' });
    expect(rest).toHaveTextContent('Kill');
    expect(rest).toHaveAttribute('title', expect.stringContaining('Click to kill this operation'));
    first.unmount();
    show(mongodbMonitorAdapter.operations, live({}), 7);
    const armed = screen.getByRole('button', { name: 'Confirm kill operation 7' });
    expect(armed).toHaveTextContent('Confirm?');
    expect(armed).toHaveAttribute('title', 'Click again to confirm kill');
  });

  it('PostgreSQL: Cancel on a running statement, armed as Confirm?, and Terminate session', () => {
    const active = live({ type: 'active' });
    const first = show(postgresqlOperations, active, null, vi.fn());
    const rest = screen.getByRole('button', { name: 'Cancel the query of session 7' });
    expect(rest).toHaveTextContent('Cancel');
    expect(rest).toHaveAttribute(
      'title',
      'Click to cancel the running query (requires second click to confirm)'
    );
    expect(screen.getByRole('button', { name: 'More actions for session 7' })).toBeInTheDocument();
    first.unmount();
    show(postgresqlOperations, active, 7, vi.fn());
    const armed = screen.getByRole('button', { name: 'Confirm the cancel of session 7' });
    expect(armed).toHaveTextContent('Confirm?');
    expect(armed).toHaveAttribute('title', 'Click again to cancel the query');
  });

  it('PostgreSQL: the row menu says Terminate session and sends the row', () => {
    const onTerminate = vi.fn();
    show(postgresqlOperations, live({ type: 'idle in transaction' }), null, onTerminate);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for session 7' }));
    fireEvent.click(screen.getByText('Terminate session'));
    expect(onTerminate).toHaveBeenCalledWith(7);
  });

  it('ClickHouse: Kill on a local query, armed as Confirm?, and no row menu', () => {
    const local = live({ fields: { local: 'yes' } });
    const first = show(clickhouseOperations, local, null, vi.fn());
    const rest = screen.getByRole('button', { name: 'Kill query 7' });
    expect(rest).toHaveTextContent('Kill');
    expect(rest).toHaveAttribute(
      'title',
      'Click to kill the query (requires second click to confirm)'
    );
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
    first.unmount();
    show(clickhouseOperations, local, 7, vi.fn());
    const armed = screen.getByRole('button', { name: 'Confirm the kill of query 7' });
    expect(armed).toHaveTextContent('Confirm?');
    expect(armed).toHaveAttribute('title', 'Click again to kill the query');
  });
});
