import { TimingPopover } from '@renderer/results/components/header/timingPopover';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('TimingPopover', () => {
  it('shows connection, query, server, and total timing rows', () => {
    render(<TimingPopover executionTimeMs={100} connectionTimeMs={25} serverTimeMs={60} />);

    expect(screen.getByText('Timing breakdown')).toBeInTheDocument();
    expect(screen.getByText('Connect').parentElement).toHaveTextContent('25ms');
    expect(screen.getByText('Query').parentElement).toHaveTextContent('75ms');
    expect(screen.getByText('Server').parentElement).toHaveTextContent('60ms');
    expect(screen.getByText('Total').parentElement).toHaveTextContent('100ms');
  });

  it('omits optional rows when only total execution time is known', () => {
    render(<TimingPopover executionTimeMs={42} />);

    expect(screen.queryByText('Connect')).not.toBeInTheDocument();
    expect(screen.queryByText('Query')).not.toBeInTheDocument();
    expect(screen.queryByText('Server')).not.toBeInTheDocument();
    expect(screen.getByText('Total').parentElement).toHaveTextContent('42ms');
  });

  it('shows what the server read under the times', () => {
    render(<TimingPopover executionTimeMs={45} serverRead="Read 3 rows, 1.2 KB" />);

    expect(screen.getByTestId('result-server-read')).toHaveTextContent(
      'Read 3 rows, 1.2 KB on the server'
    );
  });

  it('treats zero-valued optional timings as present', () => {
    render(<TimingPopover executionTimeMs={0} connectionTimeMs={0} serverTimeMs={0} />);

    expect(screen.getByText('Connect').parentElement).toHaveTextContent('0ms');
    expect(screen.getByText('Query').parentElement).toHaveTextContent('0ms');
    expect(screen.getByText('Server').parentElement).toHaveTextContent('0ms');
  });
});

describe('an Explain run says its time is the round trip', () => {
  it('shows the note in the popover a pointer opens', () => {
    render(
      <TimingPopover
        executionTimeMs={51}
        connectionTimeMs={2}
        note="The query time is the round trip, with the network and the app. The plan's Execution is the server's time."
      />
    );
    expect(screen.getByTestId('timing-note')).toHaveTextContent(
      "The query time is the round trip, with the network and the app. The plan's Execution is the server's time."
    );
  });
});
