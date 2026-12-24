import { describe, expect, it } from 'bun:test';
import {
  connectionScopeState,
  defaultMCPScope,
  denyAllMCPScope,
  filterAllowedDatabases,
  filterScopedFavorites,
  filterScopedRows,
  isConnectionAllowed,
  isDatabaseAllowed,
  isMCPScopeRestricted,
  type MCPScope,
  normalizeMCPScope,
  pruneScopeToKnownDatabases,
  withConnectionInScope,
  withDatabaseInScope
} from '@shared/mcp/mcpScope';

const UNRESTRICTED = defaultMCPScope();

function selected(...connections: MCPScope['connections']): MCPScope {
  return { mode: 'selected', connections };
}

describe('mcpScope — the unrestricted default', () => {
  it('allows every connection and database', () => {
    expect(isMCPScopeRestricted(UNRESTRICTED)).toBe(false);
    expect(isConnectionAllowed(UNRESTRICTED, 'anything')).toBe(true);
    expect(isDatabaseAllowed(UNRESTRICTED, 'anything', 'admin')).toBe(true);
    expect(connectionScopeState(UNRESTRICTED, 'anything')).toBe('all');
  });

  it('treats a missing scope the same way, so a pre-feature row is not a lockout', () => {
    expect(isConnectionAllowed(undefined, 'c1')).toBe(true);
    expect(isConnectionAllowed(null, 'c1')).toBe(true);
    expect(isDatabaseAllowed(null, 'c1', 'shop')).toBe(true);
  });
});

describe('mcpScope — a restricted scope', () => {
  it('denies a connection that is not listed', () => {
    const scope = selected({ connectionId: 'c1', databases: null });
    expect(isConnectionAllowed(scope, 'c1')).toBe(true);
    expect(isConnectionAllowed(scope, 'c2')).toBe(false);
    expect(isDatabaseAllowed(scope, 'c2', 'shop')).toBe(false);
  });

  it('denies everything when nothing is selected', () => {
    const scope = selected();
    expect(isMCPScopeRestricted(scope)).toBe(true);
    expect(isConnectionAllowed(scope, 'c1')).toBe(false);
  });

  it('a `null` database list means every database, including one synced later', () => {
    const scope = selected({ connectionId: 'c1', databases: null });
    expect(isDatabaseAllowed(scope, 'c1', 'shop')).toBe(true);
    expect(isDatabaseAllowed(scope, 'c1', 'brand-new')).toBe(true);
    expect(connectionScopeState(scope, 'c1')).toBe('all');
  });

  it('an explicit list allows only those databases', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop', 'analytics'] });
    expect(isDatabaseAllowed(scope, 'c1', 'shop')).toBe(true);
    expect(isDatabaseAllowed(scope, 'c1', 'admin')).toBe(false);
    expect(connectionScopeState(scope, 'c1')).toBe('partial');
  });

  it('allows a call that names the connection but no database', () => {
    // resource_list / mongodb_replica_status target the server, not one database.
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    expect(isDatabaseAllowed(scope, 'c1', undefined)).toBe(true);
    expect(isDatabaseAllowed(scope, 'c1', null)).toBe(true);
    expect(isDatabaseAllowed(scope, 'c2', undefined)).toBe(false);
  });

  it('filters database name lists', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    expect(filterAllowedDatabases(scope, 'c1', ['shop', 'admin', 'local'])).toEqual(['shop']);
    expect(filterAllowedDatabases(scope, 'c2', ['shop'])).toEqual([]);
    expect(filterAllowedDatabases(UNRESTRICTED, 'c2', ['shop', 'admin'])).toEqual([
      'shop',
      'admin'
    ]);
  });
});

describe('mcpScope — filterScopedRows', () => {
  const scope = selected({ connectionId: 'c1', databases: ['shop'] });

  it('keeps rows in scope and drops the rest', () => {
    const rows = [
      { id: 'a', connectionId: 'c1', dbName: 'shop' },
      { id: 'b', connectionId: 'c1', dbName: 'admin' },
      { id: 'c', connectionId: 'c2', dbName: 'shop' }
    ];
    expect(filterScopedRows(scope, rows).map((r) => r.id)).toEqual(['a']);
  });

  it('keeps rows that name no connection', () => {
    // A markdown tab or a log row with no connection is not connection-scoped data.
    const rows = [{ id: 'a' }, { id: 'b', connectionId: 'c2' }];
    expect(filterScopedRows(scope, rows).map((r) => r.id)).toEqual(['a']);
  });

  it('returns the array untouched when unrestricted', () => {
    const rows = [{ connectionId: 'c9', dbName: 'whatever' }];
    expect(filterScopedRows(UNRESTRICTED, rows)).toBe(rows);
  });
});

describe('mcpScope — filterScopedFavorites', () => {
  const scope = selected({ connectionId: 'c1', databases: ['shop'] });
  const rows = [
    { id: 'in', type: 'query', connectionId: 'c1', dbName: 'shop' },
    { id: 'out', type: 'query', connectionId: 'c2', dbName: 'shop' },
    // Its connection was deleted: its source came from a connection the scope
    // may exclude, so a restricted scope does not list it.
    { id: 'orphan', type: 'query', connectionId: null, dbName: 'shop' },
    { id: 'notes', type: 'markdown', connectionId: null },
    { id: 'notes-out', type: 'markdown', connectionId: 'c2' }
  ];

  it('drops a query favorite with no connection; a markdown favorite keeps the v1 rule', () => {
    expect(filterScopedFavorites(scope, rows).map((r) => r.id)).toEqual(['in', 'notes']);
  });

  it('returns the array untouched when unrestricted', () => {
    expect(filterScopedFavorites(UNRESTRICTED, rows)).toBe(rows);
    expect(filterScopedFavorites(null, rows)).toBe(rows);
  });
});

describe('mcpScope — normalizeMCPScope', () => {
  it('keeps a valid scope, drops empty names and repeats within a list', () => {
    expect(
      normalizeMCPScope(
        selected({ connectionId: 'c1', databases: ['shop', 'shop', ''] }, { connectionId: 'c2' })
      )
    ).toEqual(
      selected({ connectionId: 'c1', databases: ['shop'] }, { connectionId: 'c2', databases: null })
    );
  });

  it('drops an entry whose database list is empty — listed but unreachable is not a state', () => {
    // `withDatabaseInScope` never writes one; a hand-edited or third-party row could.
    expect(
      normalizeMCPScope(
        selected(
          { connectionId: 'c1', databases: [] },
          { connectionId: 'c2', databases: [''] },
          { connectionId: 'c3', databases: ['shop'] }
        )
      )
    ).toEqual(selected({ connectionId: 'c3', databases: ['shop'] }));
  });

  it('drops a connection listed twice, whichever entry is wider', () => {
    for (const connections of [
      [
        { connectionId: 'c1', databases: ['shop'] },
        { connectionId: 'c1', databases: null }
      ],
      [
        { connectionId: 'c1', databases: null },
        { connectionId: 'c1', databases: ['shop'] }
      ]
    ]) {
      expect(normalizeMCPScope(selected(...connections, { connectionId: 'c2' }))).toEqual(
        selected({ connectionId: 'c2', databases: null })
      );
    }
  });

  it('keeps the mode it was given', () => {
    expect(normalizeMCPScope(UNRESTRICTED)).toEqual(UNRESTRICTED);
    expect(normalizeMCPScope(denyAllMCPScope())).toEqual(denyAllMCPScope());
  });
});

describe('mcpScope — the picker transitions', () => {
  it('ticking a connection allows all of it and clears a partial selection', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    const next = withConnectionInScope(scope, 'c1', true);
    expect(next.connections).toEqual([{ connectionId: 'c1', databases: null }]);
  });

  it('unticking a connection removes it', () => {
    const scope = selected({ connectionId: 'c1', databases: null }, { connectionId: 'c2' });
    expect(withConnectionInScope(scope, 'c1', false).connections).toEqual([{ connectionId: 'c2' }]);
  });

  it('ticking a database on an unlisted connection lists just that database', () => {
    const next = withDatabaseInScope(selected(), 'c1', 'shop', true, ['shop', 'admin']);
    expect(next.connections).toEqual([{ connectionId: 'c1', databases: ['shop'] }]);
  });

  it('ticking a second database appends without duplicating', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    const next = withDatabaseInScope(scope, 'c1', 'admin', true, ['shop', 'admin']);
    expect(next.connections).toEqual([{ connectionId: 'c1', databases: ['shop', 'admin'] }]);
    expect(withDatabaseInScope(next, 'c1', 'admin', true, []).connections).toEqual(
      next.connections
    );
  });

  it('ticking a database on an "all databases" connection changes nothing', () => {
    const scope = selected({ connectionId: 'c1', databases: null });
    expect(withDatabaseInScope(scope, 'c1', 'shop', true, ['shop'])).toBe(scope);
  });

  it('unticking one database of an "all databases" connection pins the rest', () => {
    const scope = selected({ connectionId: 'c1', databases: null });
    const next = withDatabaseInScope(scope, 'c1', 'admin', false, ['shop', 'admin', 'analytics']);
    expect(next.connections).toEqual([{ connectionId: 'c1', databases: ['shop', 'analytics'] }]);
  });

  it('unticking the last database drops the connection', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop'] }, { connectionId: 'c2' });
    const next = withDatabaseInScope(scope, 'c1', 'shop', false, ['shop']);
    expect(next.connections).toEqual([{ connectionId: 'c2' }]);
  });

  it('leaves the mode alone, so the picks survive a trip through "all"', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    expect(withConnectionInScope(scope, 'c2', true).mode).toBe('selected');
    expect(withDatabaseInScope(scope, 'c1', 'admin', true, []).mode).toBe('selected');
  });
});

describe('mcpScope — pruneScopeToKnownDatabases', () => {
  const known = (entries: Record<string, string[]>) => new Map(Object.entries(entries));

  it('drops a name the connection no longer has', () => {
    const scope = selected({ connectionId: 'c1', databases: ['shop', 'gone'] });
    const next = pruneScopeToKnownDatabases(scope, known({ c1: ['shop', 'admin'] }));
    expect(next.connections).toEqual([{ connectionId: 'c1', databases: ['shop'] }]);
  });

  it('drops the connection when nothing it allowed survives', () => {
    // The same end state as unticking the last database, which is the only other
    // way to get here — a connection in scope with nothing reachable is a state
    // the picker cannot show.
    const scope = selected({ connectionId: 'c1', databases: ['gone'] }, { connectionId: 'c2' });
    const next = pruneScopeToKnownDatabases(scope, known({ c1: ['shop'], c2: ['x'] }));
    expect(next.connections).toEqual([{ connectionId: 'c2' }]);
  });

  it('returns the same object when there is nothing to drop', () => {
    // By identity, so the caller can skip the write rather than re-sending the
    // scope the server already holds on every render.
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    expect(pruneScopeToKnownDatabases(scope, known({ c1: ['shop', 'admin'] }))).toBe(scope);
  });

  it('leaves an "all databases" connection alone', () => {
    // `databases: null` means "every database, including ones synced later" —
    // there is no list to prune, and materialising one here would freeze it.
    const scope = selected({ connectionId: 'c1', databases: null });
    expect(pruneScopeToKnownDatabases(scope, known({ c1: ['shop'] }))).toBe(scope);
  });

  it('leaves a connection with no known databases alone', () => {
    // The load-bearing guard. An unsynced connection reads as zero databases, and
    // pruning against that would silently revoke an allowlist the user set — a
    // narrowing nobody asked for, from a read that had simply not arrived.
    const scope = selected({ connectionId: 'c1', databases: ['shop'] });
    expect(pruneScopeToKnownDatabases(scope, known({ c1: [] }))).toBe(scope);
    expect(pruneScopeToKnownDatabases(scope, known({}))).toBe(scope);
  });

  it('prunes one connection without touching its neighbours', () => {
    const scope = selected(
      { connectionId: 'c1', databases: ['shop', 'gone'] },
      { connectionId: 'c2', databases: ['orders'] },
      { connectionId: 'unsynced', databases: ['whatever'] }
    );
    const next = pruneScopeToKnownDatabases(scope, known({ c1: ['shop'], c2: ['orders'] }));
    expect(next.connections).toEqual([
      { connectionId: 'c1', databases: ['shop'] },
      { connectionId: 'c2', databases: ['orders'] },
      { connectionId: 'unsynced', databases: ['whatever'] }
    ]);
  });

  it('keeps the mode, including an unrestricted one', () => {
    expect(pruneScopeToKnownDatabases(UNRESTRICTED, known({ c1: ['shop'] }))).toBe(UNRESTRICTED);
    const scope = selected({ connectionId: 'c1', databases: ['gone'] });
    expect(pruneScopeToKnownDatabases(scope, known({ c1: ['shop'] })).mode).toBe('selected');
  });

  it('closes the silent-regrant path, which is the reason this exists', () => {
    // A dropped database leaves its name behind. Recreate one with that name and
    // the stale entry puts it in scope with nobody having ticked it.
    const stale = selected({ connectionId: 'c1', databases: ['payroll'] });
    expect(isDatabaseAllowed(stale, 'c1', 'payroll')).toBe(true);

    const pruned = pruneScopeToKnownDatabases(stale, known({ c1: ['shop'] }));
    expect(isDatabaseAllowed(pruned, 'c1', 'payroll')).toBe(false);
    expect(isConnectionAllowed(pruned, 'c1')).toBe(false);
  });
});
