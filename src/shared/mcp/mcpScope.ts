/**
 * The allowlist bounding the MCP server. `all` is the default. Under `selected` only listed
 * connections are reachable, with every database or the named ones; an empty list denies all.
 * Connection scope is a hard boundary. Database scope is a targeting rule: the driver can reach
 * siblings, and a ClickHouse view or dictionary function still reads what it names.
 */

interface MCPScopeConnection {
  connectionId: string;
  /** `null` or absent allows every database in the connection. */
  databases?: string[] | null;
}

export interface MCPScope {
  mode: 'all' | 'selected';
  connections: MCPScopeConnection[];
}

/** How much of one connection is in scope — the tri-state a checkbox renders. */
export type MCPConnectionScopeState = 'all' | 'partial' | 'none';

export function defaultMCPScope(): MCPScope {
  return { mode: 'all', connections: [] };
}

/** The scope that reaches nothing, which an unreadable stored scope degrades to. */
export function denyAllMCPScope(): MCPScope {
  return { mode: 'selected', connections: [] };
}

/**
 * The canonical form of a scope whose shape is already checked (`mcp/access/mcpScopeSchema.ts` in the
 * sidecar). A connection listed twice is dropped, because the app never writes one twice and
 * keeping either entry could keep the wider one.
 */
export function normalizeMCPScope(scope: MCPScope): MCPScope {
  const listed = new Map<string, number>();
  for (const entry of scope.connections) {
    listed.set(entry.connectionId, (listed.get(entry.connectionId) ?? 0) + 1);
  }
  const connections: MCPScopeConnection[] = [];

  for (const { connectionId, databases } of scope.connections) {
    if (connectionId === '' || listed.get(connectionId) !== 1) continue;
    const names = databases ? uniqueNames(databases) : null;
    // An entry with no databases reaches nothing and the picker cannot show it.
    if (names?.length === 0) continue;
    connections.push({ connectionId, databases: names });
  }

  return { mode: scope.mode, connections };
}

export function isMCPScopeRestricted(scope: MCPScope | null | undefined): boolean {
  return scope?.mode === 'selected';
}

export function isConnectionAllowed(
  scope: MCPScope | null | undefined,
  connectionId: string
): boolean {
  if (!isMCPScopeRestricted(scope)) return true;
  return findEntry(scope, connectionId) !== undefined;
}

/** No `dbName` targets the connection itself, which a partial allowlist permits. */
export function isDatabaseAllowed(
  scope: MCPScope | null | undefined,
  connectionId: string,
  dbName?: string | null
): boolean {
  if (!isMCPScopeRestricted(scope)) return true;
  const entry = findEntry(scope, connectionId);
  if (!entry) return false;
  if (!entry.databases) return true;
  if (!dbName) return true;
  return entry.databases.includes(dbName);
}

/** The scope lists the databases of this connection: it allows some, not every one. */
export function hasDatabaseAllowlist(
  scope: MCPScope | null | undefined,
  connectionId: string
): boolean {
  if (!isMCPScopeRestricted(scope)) return false;
  return Boolean(findEntry(scope, connectionId)?.databases);
}

export function filterAllowedDatabases(
  scope: MCPScope | null | undefined,
  connectionId: string,
  names: string[]
): string[] {
  if (!isMCPScopeRestricted(scope)) return names;
  return names.filter((name) => isDatabaseAllowed(scope, connectionId, name));
}

export function connectionScopeState(
  scope: MCPScope | null | undefined,
  connectionId: string
): MCPConnectionScopeState {
  if (!isMCPScopeRestricted(scope)) return 'all';
  const entry = findEntry(scope, connectionId);
  if (!entry) return 'none';
  return entry.databases && entry.databases.length > 0 ? 'partial' : 'all';
}

/** Allowing a connection resets it to every database. */
export function withConnectionInScope(
  scope: MCPScope,
  connectionId: string,
  allowed: boolean
): MCPScope {
  const others = scope.connections.filter((c) => c.connectionId !== connectionId);
  return {
    mode: scope.mode,
    connections: allowed ? [...others, { connectionId, databases: null }] : others
  };
}

/**
 * Ticking one database makes an explicit list, so later databases stay out. Unticking the last one
 * drops the connection. `knownDatabases` expands an "every database" entry.
 */
export function withDatabaseInScope(
  scope: MCPScope,
  connectionId: string,
  dbName: string,
  allowed: boolean,
  knownDatabases: string[]
): MCPScope {
  const entry = findEntry(scope, connectionId);
  const others = scope.connections.filter((c) => c.connectionId !== connectionId);

  if (allowed) {
    if (entry && !entry.databases) return scope;
    const databases = uniqueNames([...(entry?.databases ?? []), dbName]);
    return { mode: scope.mode, connections: [...others, { connectionId, databases }] };
  }

  if (!entry) return scope;
  const current = entry.databases ?? knownDatabases;
  const databases = current.filter((name) => name !== dbName);
  return {
    mode: scope.mode,
    connections: databases.length > 0 ? [...others, { connectionId, databases }] : others
  };
}

/**
 * Drop allowlisted names a connection no longer has, so a recreated database is not in scope
 * unticked. An unsynced connection is left alone. Returns the same object when nothing changed.
 */
export function pruneScopeToKnownDatabases(
  scope: MCPScope,
  known: ReadonlyMap<string, readonly string[]>
): MCPScope {
  let changed = false;
  const connections: MCPScopeConnection[] = [];

  for (const entry of scope.connections) {
    const names = known.get(entry.connectionId);
    if (!entry.databases || !names || names.length === 0) {
      connections.push(entry);
      continue;
    }
    const kept = entry.databases.filter((name) => names.includes(name));
    if (kept.length === entry.databases.length) {
      connections.push(entry);
      continue;
    }
    changed = true;
    if (kept.length > 0) connections.push({ connectionId: entry.connectionId, databases: kept });
  }

  return changed ? { mode: scope.mode, connections } : scope;
}

/** Under a restricted scope a query favorite with no connection is left out. */
export function filterScopedFavorites<
  T extends { type?: string | null; connectionId?: string | null; dbName?: string | null }
>(scope: MCPScope | null | undefined, rows: T[]): T[] {
  if (!isMCPScopeRestricted(scope)) return rows;
  return filterScopedRows(scope, rows).filter(
    (row) => row.type === 'markdown' || Boolean(row.connectionId)
  );
}

/** Drops rows the scope does not reach. Rows without a connection stay. */
export function filterScopedRows<
  T extends { connectionId?: string | null; dbName?: string | null }
>(scope: MCPScope | null | undefined, rows: T[]): T[] {
  if (!isMCPScopeRestricted(scope)) return rows;
  return rows.filter(
    (row) => !row.connectionId || isDatabaseAllowed(scope, row.connectionId, row.dbName)
  );
}

function findEntry(
  scope: MCPScope | null | undefined,
  connectionId: string
): MCPScopeConnection | undefined {
  return scope?.connections.find((c) => c.connectionId === connectionId);
}

function uniqueNames(values: unknown[]): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))];
}
