import { LogsPanel } from '@renderer/results/components/logsPanel';
import type { QueryLogEntry } from '@shared/types';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-icons/md', () => ({
  MdChevronRight: () => React.createElement('span', { 'data-testid': 'collapsed-icon' }),
  MdExpandMore: () => React.createElement('span', { 'data-testid': 'expanded-icon' })
}));

const logEntry = (
  level: QueryLogEntry['level'],
  message = `${level} message`,
  ts = 1
): QueryLogEntry => ({ level, message, ts });

describe('LogsPanel', () => {
  it('stays silent for an empty log buffer', () => {
    const { container } = render(<LogsPanel logs={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('starts ordinary output collapsed and toggles a singular entry', () => {
    render(<LogsPanel logs={[logEntry('log')]} />);

    const toggle = screen.getByRole('button', { name: 'Console output — 1 entry' });
    expect(screen.getByTestId('collapsed-icon')).toBeInTheDocument();
    expect(screen.queryByText('log message')).not.toBeInTheDocument();
    expect(screen.queryByText(/issue/)).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.getByTestId('expanded-icon')).toBeInTheDocument();
    expect(screen.getByText('log message')).toBeInTheDocument();
    // Authored Capitalized, with no `text-transform` and no letter-spacing: a level names the one
    // message beside it, and spaced caps in a `font-mono` block are banned outright by
    // `.wiki/guides/ui-guide.md`.
    const level = screen.getByText('Log');
    expect(level).not.toHaveClass('uppercase');
    expect(level.className).not.toMatch(/tracking-/);

    fireEvent.click(toggle);
    expect(screen.getByTestId('collapsed-icon')).toBeInTheDocument();
    expect(screen.queryByText('log message')).not.toBeInTheDocument();
  });

  it('expands issues by default and renders every log level', () => {
    const logs = [
      logEntry('log', 'plain', 1),
      logEntry('info', 'information', 2),
      logEntry('warn', 'warning', 3),
      logEntry('error', 'failure', 4),
      logEntry('debug', 'details', 5)
    ];
    render(<LogsPanel logs={logs} />);

    const toggle = screen.getByRole('button', { name: 'Console output — 5 entries' });
    expect(screen.getByTestId('expanded-icon')).toBeInTheDocument();
    expect(screen.getByText('information')).toBeInTheDocument();
    expect(screen.getByText('warning')).toBeInTheDocument();
    expect(screen.getByText('failure')).toBeInTheDocument();
    expect(screen.getByText('details')).toBeInTheDocument();
    for (const label of ['Log', 'Info', 'Warn', 'Error', 'Debug']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    fireEvent.click(toggle);
    expect(screen.getByText('2 issues')).toBeInTheDocument();
    expect(screen.queryByText('warning')).not.toBeInTheDocument();
  });

  it('uses a singular issue label for one warning', () => {
    render(<LogsPanel logs={[logEntry('warn')]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Console output — 1 entry' }));
    expect(screen.getByText('1 issue')).toBeInTheDocument();
  });
});
