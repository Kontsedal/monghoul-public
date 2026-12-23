import type {
  ProfilerEntry,
  ProfilerSortKey,
  SortState
} from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import { ProfilerView } from '@renderer/features/clusterMonitor/slowQueries/slowQueriesProfilerView';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// ProfilerView renders ProfilerRow, whose expanded detail pulls in Monaco.
vi.mock('@renderer/editor/lazy', () => ({
  LazyMonacoViewer: ({ value }: { value: string }) => <pre data-testid="monaco">{value}</pre>
}));

const sort: SortState<ProfilerSortKey> = { key: 'duration', dir: 'desc' };

const baseProps = {
  entries: [] as ProfilerEntry[],
  isLoading: false,
  isError: false,
  isForbidden: false,
  error: null,
  hasDb: true,
  isFiltered: false,
  expandedIdx: null,
  onToggleExpand: vi.fn(),
  onRefetch: vi.fn(),
  profilingOff: false,
  onNsClick: vi.fn(),
  sort,
  onSort: vi.fn()
};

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
  command: null,
  commandShape: '{}'
};

describe('ProfilerView', () => {
  it('prompts to pick a database when none is selected', () => {
    render(<ProfilerView {...baseProps} hasDb={false} />);
    expect(screen.getByText('No profiler data found')).toBeInTheDocument();
  });

  it('shows a loader while loading', () => {
    render(<ProfilerView {...baseProps} isLoading />);
    expect(screen.getByText('Loading profiler data...')).toBeInTheDocument();
  });

  it('shows an insufficient-privileges notice when forbidden', () => {
    render(<ProfilerView {...baseProps} isForbidden error={{ message: 'nope' }} />);
    expect(screen.getByText('Insufficient privileges')).toBeInTheDocument();
  });

  it('shows an error with a working retry button', () => {
    const onRefetch = vi.fn();
    render(
      <ProfilerView {...baseProps} isError error={{ message: 'boom' }} onRefetch={onRefetch} />
    );
    expect(screen.getByText('Failed to load profiler data')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRefetch).toHaveBeenCalledTimes(1);
  });

  it('renders the table of entries with headers', () => {
    render(<ProfilerView {...baseProps} entries={[entry]} />);
    expect(screen.getByText('db.orders')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sort by Collection' })).toBeInTheDocument();
  });

  it('shows the profiling-off banner when profiling is disabled', () => {
    render(<ProfilerView {...baseProps} entries={[entry]} profilingOff />);
    expect(screen.getByText(/Profiling is off/)).toBeInTheDocument();
  });
});

/** Below the table's floor each entry is a stacked row, and the column header goes. */
describe('ProfilerView below the table floor', () => {
  it('draws a stacked row for each entry and no sortable header', () => {
    const onToggleExpand = vi.fn();
    render(
      <ProfilerView {...baseProps} entries={[entry]} onToggleExpand={onToggleExpand} stacked />
    );

    expect(screen.getByRole('table', { name: 'Profiled operations' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sort by Duration' })).toBeNull();
    fireEvent.click(screen.getByTestId('profiler-stacked-row'));
    expect(onToggleExpand).toHaveBeenCalledWith(0);
  });
});
