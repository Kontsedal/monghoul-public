import type { ProfilerEntry } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  EmptyState,
  NamespaceSummary,
  SummaryBar
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesSummary';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('EmptyState', () => {
  it('shows the unfiltered live message', () => {
    render(<EmptyState filtered={false} viewMode="live" />);
    expect(screen.getByText('No active operations')).toBeInTheDocument();
  });

  it('shows the filtered message regardless of view mode', () => {
    render(<EmptyState filtered viewMode="history" />);
    expect(screen.getByText('No operations match the current filters')).toBeInTheDocument();
  });

  it('shows the history message when unfiltered', () => {
    render(<EmptyState filtered={false} viewMode="history" />);
    expect(screen.getByText('No slow queries recorded yet')).toBeInTheDocument();
  });
});

describe('SummaryBar', () => {
  it('names the lock wait pill with the engine word, or Lock wait by default', () => {
    const { rerender } = render(
      <SummaryBar total={5} collScanCount={0} lockWaitCount={2} maxDuration={0} />
    );
    expect(screen.getByText('Lock wait')).toBeInTheDocument();
    rerender(
      <SummaryBar
        total={5}
        collScanCount={0}
        lockWaitCount={2}
        maxDuration={0}
        lockWaitLabel="Blocked"
      />
    );
    expect(screen.getByText('Blocked')).toBeInTheDocument();
    expect(screen.queryByText('Lock wait')).not.toBeInTheDocument();
  });

  it('renders nothing when there are no operations', () => {
    const { container } = render(
      <SummaryBar total={0} collScanCount={0} lockWaitCount={0} maxDuration={0} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders the active count and conditional pills', () => {
    render(<SummaryBar total={5} collScanCount={2} lockWaitCount={0} maxDuration={0} />);
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('COLLSCAN')).toBeInTheDocument();
    expect(screen.queryByText('Lock wait')).not.toBeInTheDocument();
  });
});

const makeEntry = (over: Partial<ProfilerEntry>): ProfilerEntry => ({
  ts: '2026-07-25T10:00:00.000Z',
  millis: 100,
  op: 'query',
  ns: 'db.users',
  planSummary: 'IXSCAN',
  keysExamined: 1,
  docsExamined: 1,
  nreturned: 1,
  responseLength: 0,
  client: '',
  appName: '',
  user: '',
  command: null,
  commandShape: '{}',
  ...over
});

describe('NamespaceSummary', () => {
  it('renders nothing with fewer than two namespaces', () => {
    const { container } = render(
      <NamespaceSummary entries={[makeEntry({ ns: 'db.users' })]} onNsClick={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
  });

  it('expands and fires onNsClick for a chosen namespace', () => {
    const onNsClick = vi.fn();
    const entries = [
      makeEntry({ ns: 'db.users', millis: 500 }),
      makeEntry({ ns: 'db.users', millis: 300 }),
      makeEntry({ ns: 'db.orders', millis: 100 })
    ];
    render(<NamespaceSummary entries={entries} onNsClick={onNsClick} />);

    // Header shows the count; rows are collapsed by default.
    expect(screen.getByText('Slowest collections (2)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filter by db.users' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Expand slowest collections' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filter by db.orders' }));
    expect(onNsClick).toHaveBeenCalledWith('db.orders');
  });
});
