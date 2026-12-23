import { scopeRowsOf } from '@renderer/features/modals/system/mcpModal/mcpModal.scope';
import { describe, expect, it } from 'vitest';

/**
 * The AI Access scope picker's rows: a Redis profile opens to its cached database indexes, as a SQL
 * profile opens to its cached databases, and a restricted scope ticks the ones it allows.
 */

const profile = (id: string, providerId: string) =>
  ({ id, providerId, name: id, color: null, availability: 'available' }) as never;

describe('scopeRowsOf', () => {
  it("lists a Redis profile's cached indexes, ticking those the scope allows", () => {
    const rows = scopeRowsOf({
      profiles: [profile('r1', 'redis'), profile('p1', 'postgresql')],
      mongoResources: [],
      sqlDatabases: [
        { connectionId: 'r1', name: '0' },
        { connectionId: 'r1', name: '10' },
        { connectionId: 'r1', name: '3' },
        { connectionId: 'p1', name: 'shop' }
      ],
      scope: { mode: 'selected', connections: [{ connectionId: 'r1', databases: ['3'] }] },
      expanded: ['r1']
    });
    expect(rows[0]).toMatchObject({
      connectionId: 'r1',
      providerId: 'redis',
      state: 'partial',
      expanded: true,
      // By number, named as the tree names them.
      databases: [
        { name: '0', label: 'db0', allowed: false },
        { name: '3', label: 'db3', allowed: true },
        { name: '10', label: 'db10', allowed: false }
      ]
    });
    expect(rows[1]?.databases).toEqual([{ name: 'shop', allowed: false }]);
  });
});
