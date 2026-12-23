import { buildCommandResults } from '@renderer/features/commandPalette/commandPalette.commands';
import { describe, expect, it } from 'vitest';

/**
 * A tab command is a palette row only over a tab of its types. Clone tab takes a PostgreSQL draft.
 */
describe('buildCommandResults', () => {
  it('Clone tab is a row over a PostgreSQL draft and not over a cluster monitor', () => {
    const over = (type: 'provider-query' | 'cluster-monitor') =>
      buildCommandResults(['tab.clone'], {}, { id: 't1', type, title: 'orders' }).map(
        (row) => row.commandId
      );
    expect(over('provider-query')).toEqual(['tab.clone']);
    expect(over('cluster-monitor')).toEqual([]);
  });

  it('Format code is a row over a SQL draft, naming it, and not over a markdown tab', () => {
    const over = (type: 'provider-query' | 'markdown') =>
      buildCommandResults(['editor.format'], {}, { id: 't1', type, title: 'orders' });
    expect(over('provider-query')).toMatchObject([
      { kind: 'command', commandId: 'editor.format', targetTitle: 'orders', targetTabId: 't1' }
    ]);
    expect(over('markdown')).toEqual([]);
  });
});

describe('buildCommandResults — the log commands', () => {
  const tab = { id: 't1', type: 'provider-query' as const, title: 'orders', connectionId: 'c1' };
  const orders = (id: string) =>
    id === 'c1' ? { name: 'Orders', providerId: 'postgresql' } : null;

  it('lists a log command only while its handler is registered', () => {
    expect(buildCommandResults([], {}, tab, orders).map((r) => r.commandId)).toEqual([]);
    expect(
      buildCommandResults(['logs.failedAttempts'], {}, tab, orders).map((r) => r.commandId)
    ).toEqual(['logs.failedAttempts']);
  });

  it('binds a scoped command to the active tab`s connection and names it with its engine', () => {
    const [row] = buildCommandResults(['logs.attemptsForConnection'], {}, tab, orders);
    expect(row).toMatchObject({
      scopeConnectionId: 'c1',
      targetTabId: 't1',
      scope: 'Connection attempts for Orders (PostgreSQL)'
    });
    expect(row?.unavailableReason).toBeUndefined();
    // Unbound by default: the row shows no chord.
    expect(row?.keys).toEqual([]);
  });

  it('makes a deleted profile`s scoped command unavailable', () => {
    const [row] = buildCommandResults(['logs.forConnection'], {}, tab, () => null);
    expect(row?.unavailableReason).toMatch(/deleted/);
    expect(row?.scope).toBe('Operation logs of a deleted connection');
  });

  it('lists no scoped command where no tab names a connection, and the global ones still', () => {
    const ids = buildCommandResults(
      ['logs.open', 'logs.forConnection', 'logs.attemptsForConnection', 'logs.failedAttempts'],
      {},
      null,
      orders
    ).map((r) => r.commandId);
    expect(ids).toEqual(['logs.open', 'logs.failedAttempts']);
  });
});
