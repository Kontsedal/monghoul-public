/**
 * The Operations view on a PostgreSQL tab, with the real rows and the real detail: Statements in
 * place of the Profiler segment, the blocked-only switch, the own-sessions notice, the blocked-by
 * link, and the expanded row with the PID, the state and the statement as SQL.
 */
import {
  postgresqlOperations,
  toOperation
} from '@renderer/features/clusterMonitor/postgresql/postgresql.monitorOperations';
import type { Operation } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import type { SlowQueriesController } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.types';
import type { PostgresqlSession } from '@shared/providers/monitor/monitorWire';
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

import { SlowQueriesView } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.view';

function session(pid: number, patch: Partial<PostgresqlSession> = {}): PostgresqlSession {
  return {
    pid,
    database: 'warehouse',
    user: 'app',
    application: 'api',
    client: '10.0.0.7',
    backendStart: '2026-10-28T08:00:00.000Z',
    transactionStart: '2026-10-28T09:00:00.000Z',
    queryStart: '2026-10-28T09:00:01.000Z',
    state: 'active',
    waitEventType: null,
    waitEvent: null,
    durationSeconds: 2,
    transactionSeconds: 3,
    blockedBy: [],
    query: `UPDATE orders SET status = 'paid' WHERE id = ${pid}`,
    ...patch
  };
}

const ROWS: Operation[] = [
  toOperation(
    session(52114, { waitEventType: 'Lock', waitEvent: 'transactionid', blockedBy: [51907] })
  ),
  toOperation(session(51907, { state: 'idle in transaction', durationSeconds: 95 }))
];

function controller(
  patch: {
    filters?: Partial<SlowQueriesController['filters']>;
    liveOps?: Partial<SlowQueriesController['liveOps']>;
    state?: Partial<SlowQueriesController['state']>;
    actions?: Partial<SlowQueriesController['actions']>;
  } = {}
): SlowQueriesController {
  return {
    connectionId: 'pg-1',
    operations: postgresqlOperations,
    state: {
      viewMode: 'live',
      setViewMode: vi.fn(),
      expandedOp: null,
      expandedProfilerIdx: null,
      excludeInternal: true,
      toggleExcludeInternal: vi.fn(),
      ...patch.state
    },
    filters: {
      nsFilter: '',
      setNsFilter: vi.fn(),
      minDurationSecs: 0,
      setMinDurationSecs: vi.fn(),
      profilerMinMillis: 0,
      setProfilerMinMillis: vi.fn(),
      isFiltered: false,
      displayCount: 2,
      blockedOnly: false,
      toggleBlockedOnly: vi.fn(),
      ...patch.filters
    },
    liveOps: {
      filtered: ROWS,
      newOpIds: new Set(),
      maxDuration: 95,
      stats: { total: 2, collScanCount: 0, lockWaitCount: 1, maxDuration: 95 },
      opsSort: { key: 'duration', dir: 'desc' },
      toggleOpsSort: vi.fn(),
      isLoading: false,
      isError: false,
      isForbidden: false,
      error: undefined,
      refetch: vi.fn(),
      notice: null,
      ...patch.liveOps
    },
    history: { historySize: 0 },
    profiler: {
      profilerDb: '',
      setProfilerDb: vi.fn(),
      profilerFiltered: [],
      profilerSort: { key: 'time', dir: 'desc' },
      toggleProfilerSort: vi.fn(),
      profilingOff: false,
      isLoading: false,
      isError: false,
      isForbidden: false,
      error: undefined,
      refetch: vi.fn(),
      databases: [],
      databasesLoading: false,
      databasesError: undefined,
      level: 0,
      slowms: 100,
      statusError: undefined,
      setLevel: vi.fn(),
      setLevelPending: false,
      onExport: vi.fn(),
      exporting: false
    },
    kill: { killingOpId: null, handleKillClick: vi.fn(), isPending: false },
    actions: {
      handleNsClick: vi.fn(),
      handleToggleExpand: vi.fn(),
      handleToggleProfilerExpand: vi.fn(),
      handleShowOperation: vi.fn(),
      ...patch.actions
    }
  };
}

describe('the Operations view on PostgreSQL', () => {
  it('Live, History and Statements, the two switches and the columns', () => {
    render(<SlowQueriesView controller={controller()} />);
    const modes = screen.getByRole('radiogroup', { name: 'Slow query view' });
    expect(within(modes).queryByText('Profiler')).toBeNull();
    expect(within(modes).getByText('Statements')).toBeTruthy();
    expect(within(modes).getByText('Live')).toBeTruthy();
    expect(screen.getByText('Idle in tx')).toBeTruthy();
    // The switch and the summary pill carry the one word.
    expect(screen.getAllByText('Blocked').length).toBeGreaterThanOrEqual(1);
    for (const header of ['Database', 'Duration', 'Wait', 'Blocked by']) {
      expect(screen.getByText(header)).toBeTruthy();
    }
    expect(screen.queryByText('Kill')).toBeNull();
    expect(screen.getByText('Lock: transactionid')).toBeTruthy();
  });

  it('the blocked-only switch and the blocked-by link reach the controller', () => {
    const toggleBlockedOnly = vi.fn();
    const handleShowOperation = vi.fn();
    render(
      <SlowQueriesView
        controller={controller({
          filters: { toggleBlockedOnly },
          actions: { handleShowOperation }
        })}
      />
    );
    fireEvent.click(
      screen.getByRole('switch', { name: 'Toggle to show only the blocked sessions' })
    );
    expect(toggleBlockedOnly).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show the blocking session 51907' }));
    expect(handleShowOperation).toHaveBeenCalledWith(51907);
  });

  it('the own-sessions notice above the table', () => {
    render(
      <SlowQueriesView
        controller={controller({ liveOps: { notice: 'Showing your own sessions only.' } })}
      />
    );
    expect(screen.getByTestId('operations-notice').textContent).toBe(
      'Showing your own sessions only.'
    );
  });

  it('the expanded row: the PID, the state, the user, the statement as SQL', () => {
    // A row opens by its key: a pid can have several rows.
    render(<SlowQueriesView controller={controller({ state: { expandedOp: ROWS[0]!.key! } })} />);
    expect(screen.getByText('PID:')).toBeTruthy();
    expect(screen.getByText('State:')).toBeTruthy();
    expect(screen.getByText('User:')).toBeTruthy();
    expect(viewer.props).toEqual(
      expect.objectContaining({
        value: "UPDATE orders SET status = 'paid' WHERE id = 52114",
        language: 'sql'
      })
    );
  });
});

describe('the Operations view on PostgreSQL, its rows and cells', () => {
  it('a collapsed row shows its statement, short; Sessions and Recorded', () => {
    const { rerender } = render(<SlowQueriesView controller={controller()} />);
    const previews = screen.getAllByTestId('operation-preview');
    expect(previews[0]?.textContent).toBe("UPDATE orders SET status = 'paid' WHERE id = 52114");
    expect(screen.getByText('Sessions')).toBeTruthy();
    expect(screen.queryByText('Active')).toBeNull();
    rerender(<SlowQueriesView controller={controller({ state: { viewMode: 'history' } })} />);
    expect(screen.getByText('Recorded')).toBeTruthy();
  });

  it('a fraction of a second, and a dash for an unknown duration', () => {
    const rows = [
      toOperation(session(1, { durationSeconds: 0.75 })),
      toOperation(session(2, { durationSeconds: null }))
    ];
    render(<SlowQueriesView controller={controller({ liveOps: { filtered: rows } })} />);
    expect(screen.getByText('750ms')).toBeTruthy();
    expect(screen.queryByText('< 1ms')).toBeNull();
  });

  it('an empty Wait is a muted dash', () => {
    render(<SlowQueriesView controller={controller()} />);
    const waits = screen.getAllByTitle('-');
    expect(waits.length).toBeGreaterThan(0);
    for (const dash of waits) expect(dash.className).toContain('text-foreground-tertiary');
  });
});

describe('Cancel and Terminate', () => {
  it('Cancel on a running statement only; Terminate in every live row menu', () => {
    const handleKillClick = vi.fn();
    const handleTerminate = vi.fn();
    const ctrl = controller();
    ctrl.kill = { killingOpId: null, handleKillClick, isPending: false, handleTerminate };
    render(<SlowQueriesView controller={ctrl} />);
    // 52114 runs; 51907 is idle in a transaction: nothing to cancel there.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the query of session 52114' }));
    expect(handleKillClick).toHaveBeenCalledWith(52114, 'warehouse');
    expect(screen.queryByRole('button', { name: 'Cancel the query of session 51907' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for session 51907' }));
    fireEvent.click(screen.getByText('Terminate session'));
    expect(handleTerminate).toHaveBeenCalledWith(51907);
  });

  it('History rows have neither', () => {
    const ctrl = controller({ state: { viewMode: 'history' } });
    ctrl.kill = {
      killingOpId: null,
      handleKillClick: vi.fn(),
      isPending: false,
      handleTerminate: vi.fn()
    };
    render(<SlowQueriesView controller={ctrl} />);
    expect(screen.queryByRole('button', { name: /Cancel the query/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
  });
});
