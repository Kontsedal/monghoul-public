/** The four log commands as closed filters. */
import {
  isLogCommand,
  isScopedLogCommand,
  logCommandFilter,
  logCommandScope,
  openLogsCommand
} from '@renderer/platform/logCommands';
import { describe, expect, it, vi } from 'vitest';

describe('logCommands', () => {
  it('opens each command on its view, a scoped one on the connection only', () => {
    expect(logCommandFilter('logs.open', 'c1')).toEqual({ viewId: 'all' });
    expect(logCommandFilter('logs.failedAttempts', 'c1')).toEqual({
      viewId: 'failed-connections'
    });
    expect(logCommandFilter('logs.forConnection', 'c1')).toEqual({
      viewId: 'all',
      connectionId: 'c1'
    });
    expect(logCommandFilter('logs.attemptsForConnection', 'c1')).toEqual({
      viewId: 'connections',
      connectionId: 'c1'
    });
  });

  it('declines a scoped command with no connection, and opens nothing', () => {
    const open = vi.fn();
    expect(openLogsCommand(open, 'logs.attemptsForConnection', null)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(openLogsCommand(open, 'logs.failedAttempts', null)).toBe(true);
    expect(open).toHaveBeenCalledWith({ viewId: 'failed-connections' });
  });

  it('names the scope in words', () => {
    expect(logCommandScope('logs.attemptsForConnection', 'Orders (PostgreSQL)')).toBe(
      'Connection attempts for Orders (PostgreSQL)'
    );
    expect(logCommandScope('logs.failedAttempts', null)).toBe(
      'Failed connection attempts of every connection'
    );
  });

  it('knows its four IDs and which of them need a connection', () => {
    expect(isLogCommand('logs.open')).toBe(true);
    expect(isLogCommand('tab.close')).toBe(false);
    expect(isScopedLogCommand('logs.forConnection')).toBe(true);
    expect(isScopedLogCommand('logs.failedAttempts')).toBe(false);
  });
});
