import { sqlRootRow } from '@renderer/features/sidebar/providerTrees/sidebar.sqlRows';
import { describe, expect, it } from 'vitest';

/**
 * A SQL or Redis root names its engine, so the tree draws the engine's logo in place of the link
 * (the user, 2026-11-06); a root with no engine keeps the link.
 */
describe('sqlRootRow and its engine', () => {
  const input = {
    connectionId: 'p1',
    name: 'Analytics',
    color: '#3b82f6',
    typeLabel: 'PostgreSQL',
    searchTerm: '',
    connected: true
  };

  it("carries the engine on the root's icon, with its colour and state", () => {
    const row = sqlRootRow({ ...input, engine: 'postgresql' }, undefined, () => []);
    expect(row.icon).toEqual({
      kind: 'item',
      itemId: 'connection:p1',
      loading: false,
      color: '#3b82f6',
      engine: 'postgresql',
      connected: true
    });
  });

  it('a root with no engine has none, so it keeps the link icon', () => {
    const row = sqlRootRow(input, undefined, () => []);
    expect(row.icon).not.toHaveProperty('engine');
  });
});
