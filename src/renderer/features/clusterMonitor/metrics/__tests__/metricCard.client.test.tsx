import {
  MetricCard,
  MetricRow,
  ReplicaMember
} from '@renderer/features/clusterMonitor/metrics/metricCard';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sparklines: [] as Array<{ data: number[]; width?: number; height?: number; color?: string }>
}));

vi.mock('@renderer/features/clusterMonitor/metrics/sparkline', () => ({
  Sparkline: (props: { data: number[] }) => {
    mocks.sparklines.push(props);
    return React.createElement('div', { 'data-testid': 'sparkline' });
  }
}));

vi.mock('@renderer/components/infoTip', () => ({
  /*
   * The real `InfoTip` wraps the words it explains, so the double has to render `children` as well
   * as `text`: a double that dropped them would delete every label it was attached to. `text` stays
   * on the node so the assertions below can read the tip's content with `toHaveTextContent`.
   */
  InfoTip: ({ text, children }: { text: string; children?: React.ReactNode }) =>
    React.createElement('span', { 'data-testid': 'info-tip', title: text }, children ?? text)
}));

describe('MetricCard', () => {
  it('renders the heading, icon and children, with the tooltip only when given', () => {
    const { rerender } = render(
      <MetricCard title="memory" icon={<span data-testid="icon" />}>
        <p>body</p>
      </MetricCard>
    );

    expect(screen.getByRole('heading', { name: 'memory' })).toBeInTheDocument();
    expect(screen.getByTestId('icon')).toBeInTheDocument();
    expect(screen.getByText('body')).toBeInTheDocument();
    expect(screen.queryByTestId('info-tip')).toBeNull();

    rerender(
      <MetricCard title="memory" icon={<span />} tooltip="Resident set size" className="col-span-2">
        <p>body</p>
      </MetricCard>
    );
    expect(screen.getByTestId('info-tip')).toHaveAttribute('title', 'Resident set size');
  });
});

describe('MetricRow', () => {
  it('shows the label, value and optional sub-value', () => {
    render(<MetricRow label="Resident" value={412} subValue="MB" />);

    expect(screen.getByText('Resident')).toHaveAttribute('title', 'Resident');
    expect(screen.getByText('412')).toBeInTheDocument();
    expect(screen.getByText('MB')).toBeInTheDocument();
  });

  it('draws a sparkline only once there are two points to join', () => {
    mocks.sparklines.length = 0;
    const { rerender } = render(<MetricRow label="Ops" value={1} sparkData={[5]} />);
    expect(screen.queryByTestId('sparkline')).toBeNull();

    rerender(<MetricRow label="Ops" value={1} />);
    expect(screen.queryByTestId('sparkline')).toBeNull();

    rerender(
      <MetricRow
        label="Ops"
        value={9}
        sparkData={[5, 9]}
        sparkTimestamps={[1, 2]}
        sparkColor="#00ff00"
      />
    );
    expect(screen.getByTestId('sparkline')).toBeInTheDocument();
    expect(mocks.sparklines.at(-1)).toMatchObject({
      data: [5, 9],
      color: '#00ff00',
      // One width for every row: the lead row is taller, not wider.
      width: 72,
      height: 18
    });
  });

  it('draws the value in the foreground and attaches a tooltip when asked', () => {
    const { rerender } = render(<MetricRow label="Ops" value={9} />);
    expect(screen.getByText('9').getAttribute('style')).toContain('var(--color-foreground)');
    expect(screen.queryByTestId('info-tip')).toBeNull();

    // The headline row leads by size and weight, not by colour: it is not painted
    // `--color-primary`.
    rerender(<MetricRow label="Ops" value={9} emphasis tooltip="Operations per second" />);
    expect(screen.getByText('9').getAttribute('style')).toContain('var(--color-foreground)');
    expect(screen.getByText('9').getAttribute('style')).not.toContain('var(--color-primary)');
    expect(screen.getByTestId('info-tip')).toHaveAttribute('title', 'Operations per second');
  });
});

describe('ReplicaMember', () => {
  it('names the member, its state and whether it is this connection', () => {
    render(<ReplicaMember name="mongo-1:27017" stateStr="PRIMARY" health={1} self />);

    expect(screen.getByText('mongo-1:27017')).toBeInTheDocument();
    expect(screen.getByText('PRIMARY').getAttribute('style')).toContain('var(--color-primary)');
    expect(screen.getByText('self')).toBeInTheDocument();
    expect(screen.getByText('Healthy')).toBeInTheDocument();
  });

  it('colours the state badge by role and flags an unhealthy member', () => {
    const { rerender } = render(
      <ReplicaMember name="mongo-2" stateStr="SECONDARY" health={1} self={false} />
    );
    expect(screen.getByText('SECONDARY').getAttribute('style')).toContain('var(--color-success)');
    expect(screen.queryByText('self')).toBeNull();

    rerender(<ReplicaMember name="mongo-3" stateStr="RECOVERING" health={0} self={false} />);
    expect(screen.getByText('RECOVERING').getAttribute('style')).toContain('var(--color-warning)');
    expect(screen.getByText('Unhealthy')).toBeInTheDocument();
  });

  it('grades replication lag and stays quiet below the thresholds', () => {
    const { rerender } = render(
      <ReplicaMember name="m" stateStr="SECONDARY" health={1} self={false} lagSeconds={4} />
    );
    expect(screen.getByText(/lag 4s/).getAttribute('style')).toContain(
      'var(--color-foreground-tertiary)'
    );

    rerender(
      <ReplicaMember name="m" stateStr="SECONDARY" health={1} self={false} lagSeconds={30} />
    );
    // The severity word is screen-reader text and a title, so the line keeps one width.
    const moderate = screen.getByTitle('Moderate replication lag');
    expect(moderate).toHaveTextContent('lag 30s, moderate');
    expect(moderate.getAttribute('style')).toContain('var(--color-warning)');

    rerender(
      <ReplicaMember name="m" stateStr="SECONDARY" health={1} self={false} lagSeconds={120} />
    );
    const high = screen.getByTitle('High replication lag');
    expect(high).toHaveTextContent('lag 120s, high');
    expect(high.getAttribute('style')).toContain('var(--color-error)');
  });

  it('keeps the stats line at a lag of 0, so the tile does not jump between polls', () => {
    // The line must not come and go as lag moves between 0 and 1s.
    const { container, rerender } = render(
      <ReplicaMember
        name="m"
        stateStr="SECONDARY"
        health={1}
        self={false}
        pingMs={0}
        lagSeconds={0}
      />
    );
    expect(screen.getByText('lag 0s')).toBeInTheDocument();
    // MongoDB counts whole milliseconds: a healthy member's 0 is under 1 ms.
    expect(screen.getByText('ping <1ms')).toBeInTheDocument();
    expect(container.querySelector('[class*="min-h-[1lh]"]')).not.toBeNull();

    // A member that did not answer shows no ping; its dot says it is unhealthy.
    rerender(<ReplicaMember name="m" stateStr="SECONDARY" health={0} self={false} pingMs={0} />);
    expect(screen.queryByText(/ping/)).toBeNull();
    expect(screen.getByText('lag 0s')).toBeInTheDocument();

    // The member this connection is on has no ping to itself, and the line still holds its height.
    rerender(<ReplicaMember name="m" stateStr="PRIMARY" health={1} self pingMs={0} />);
    expect(screen.queryByText(/ping|lag/)).toBeNull();
    expect(container.querySelector('[class*="min-h-[1lh]"]')).not.toBeNull();
  });

  it('never reports lag against the primary, which is the lag baseline', () => {
    render(
      <ReplicaMember
        name="m"
        stateStr="PRIMARY"
        health={1}
        self={false}
        pingMs={12}
        lagSeconds={40}
      />
    );

    expect(screen.getByText('ping 12ms')).toBeInTheDocument();
    expect(screen.queryByText(/lag/)).toBeNull();
  });
});
