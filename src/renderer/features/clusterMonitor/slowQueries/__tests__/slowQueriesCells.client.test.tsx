import {
  CollScanBadge,
  DetailChip,
  DurationBar,
  PlanBadge,
  ScanRatio,
  SortableHeader
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesCells';
import { fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * `SortableHeader` renders a `<th>`, so it needs a real table around it. Mounted bare, React logs
 * `In HTML, <th> cannot be a child of <div>.` to `console.error` on every run: a complaint about
 * the harness, not the component, which the app always renders inside `<thead><tr>`.
 */
const inTableHead = (ui: React.ReactNode) =>
  render(
    <table>
      <thead>
        <tr>{ui}</tr>
      </thead>
    </table>
  );

describe('SortableHeader', () => {
  it('renders the label and fires onSort when clicked', () => {
    const onSort = vi.fn();
    inTableHead(
      <SortableHeader
        label="Duration"
        sortKey="dur"
        sort={{ key: 'dur', dir: 'asc' }}
        onSort={onSort}
      />
    );
    expect(screen.getByText('Duration')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Duration' }));
    expect(onSort).toHaveBeenCalledWith('dur');
  });
});

describe('DurationBar', () => {
  it('renders the formatted duration', () => {
    render(<DurationBar secs={5} maxSecs={10} />);
    expect(screen.getByText('5.0s')).toBeInTheDocument();
  });
});

describe('CollScanBadge', () => {
  it('renders the COLLSCAN label', () => {
    render(<CollScanBadge />);
    expect(screen.getByText('COLLSCAN')).toBeInTheDocument();
  });
});

describe('PlanBadge', () => {
  it('renders a plan name', () => {
    render(<PlanBadge plan="IXSCAN" />);
    expect(screen.getByText('IXSCAN')).toBeInTheDocument();
  });

  it('renders a dash for an empty plan', () => {
    render(<PlanBadge plan="" />);
    expect(screen.getByText('-')).toBeInTheDocument();
  });
});

describe('DetailChip', () => {
  it('renders the label and value', () => {
    render(<DetailChip label="Op ID" value="42" />);
    expect(screen.getByText('Op ID:')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
  });
});

describe('ScanRatio', () => {
  it('flags an inefficient ratio', () => {
    render(<ScanRatio examined={100} returned={5} />);
    expect(screen.getByText(/100\/5/)).toBeInTheDocument();
    expect(screen.getByText(/\(poor\)/)).toBeInTheDocument();
  });

  it('renders nothing when there is no scan data', () => {
    const { container } = render(<ScanRatio examined={0} returned={0} />);
    expect(container.firstChild).toBeNull();
  });
});
