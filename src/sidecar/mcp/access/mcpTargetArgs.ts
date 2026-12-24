/**
 * The house vocabulary for "this argument names WHAT the call acts on".
 *
 * Its own module rather than a pair of exports from `mcpScopeGuard`, where it is enforced. Two
 * consumers need it — the scope guard, which refuses an out-of-scope target, and
 * `mcpArgsSummary`, which keeps exactly these keys verbatim in the audit trail — and the guard
 * reaches the workspace and operations models, so importing it from the summariser would drag a
 * pure function into the router's type ring (`bun run cycles`). A leaf with no imports at all
 * cannot do that, and the two stay unable to disagree about what a target is.
 */

/** The argument pairs the tools use to name a target, in the order they are checked. */
export const TARGET_ARGS = [
  { connection: 'connectionId', database: 'dbName' },
  { connection: 'sourceConnectionId', database: 'sourceDbName' },
  { connection: 'targetConnectionId', database: 'targetDbName' },
  // `profile_delete`'s favorites move, lifted by `toolArgsView`.
  { connection: 'moveToConnectionId', database: 'moveToDbName' }
] as const;

/**
 * The argument names that carry an OPERATION id. `operation_cancel`, `operation_list`,
 * `operation_get` and `result_get` name their target this way, and an operation ID is not a
 * connection or a tab, so `TARGET_ARGS` above cannot see it.
 */
export const OPERATION_ID_ARGS = ['operationId'] as const;

/**
 * The flat view of a call's arguments that the wrapper reads: the scope guard,
 * the write-protection guard, the audit summary, the subject and `liftMCPTarget` read top-level
 * names only. `query_execute` nests its target and its code in `request`, so its view lifts them
 * to the names the other tools use (`dbName`, `code`, `title`, `resultLimit`), and
 * `profile_create`'s view lifts the connection's `name`. Every other tool's view is its
 * arguments.
 */
export function toolArgsView(name: string, args: unknown): unknown {
  if (!args || typeof args !== 'object') return args;
  const record = args as Record<string, unknown>;
  // A saved query named by its ID, and the connection a delete moves saved queries to: the scope
  // guard reads both before the approval gate.
  if (name === 'favorite_remove' && typeof record['id'] === 'string') {
    return { ...record, favoriteId: record['id'] };
  }
  if (name === 'profile_delete') {
    const favorites = record['favorites'];
    const moveTo =
      favorites && typeof favorites === 'object'
        ? (favorites as Record<string, unknown>)['moveTo']
        : undefined;
    return typeof moveTo === 'string' ? { ...record, moveToConnectionId: moveTo } : args;
  }
  // `profile_create` nests the connection in `profile`: its name is what a card and the
  // audit row name it by. The rest stays nested, where the redaction reads every level.
  if (name === 'profile_create') {
    const profile = (args as Record<string, unknown>)['profile'];
    const profileName =
      profile && typeof profile === 'object'
        ? (profile as Record<string, unknown>)['name']
        : undefined;
    return typeof profileName === 'string' ? { ...args, name: profileName } : args;
  }
  // A PostgreSQL object named by its locator (`resource_describe`, `pin_set`):
  // its database is the call's database when the call names none, so the scope guard reads it.
  const locator = record['locator'];
  // `query_explain` takes `query_execute`'s request, so it gets the same view.
  if (name !== 'query_execute' && name !== 'query_explain') {
    const fields =
      locator && typeof locator === 'object' ? (locator as Record<string, unknown>) : undefined;
    // A SQLite object is in the file's one database, main.
    const database = fields?.['providerId'] === 'sqlite' ? 'main' : fields?.['database'];
    return typeof database === 'string' && record['dbName'] === undefined
      ? { ...record, dbName: database }
      : args;
  }
  const { request, limits, presentation, ...rest } = args as Record<string, unknown>;
  const field = (value: unknown, key: string): unknown =>
    value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  const view: Record<string, unknown> = { ...rest };
  const lifted: [string, unknown][] = [
    ['dbName', field(request, 'database')],
    ['code', field(request, 'text')],
    // The engine of the code, so the trail redacts it by that engine's rules.
    ['providerId', field(request, 'providerId')],
    ['title', field(presentation, 'title')],
    ['resultLimit', field(limits, 'resultLimit')]
  ];
  for (const [key, value] of lifted) {
    if (value !== undefined) view[key] = value;
  }
  return view;
}

/**
 * Which connection and database a call names, using the vocabulary above. First pair wins, which
 * makes a clone's SOURCE the target of record — it is the side whose data is read, and the side
 * `mcpScopeGuard` would have refused first.
 *
 * Returns an empty object for a call that names no target at all, which most of the meta and
 * workspace tools do.
 */
export function liftMCPTarget(args: unknown): { connectionId?: string; dbName?: string } {
  if (!args || typeof args !== 'object') return {};
  const record = args as Record<string, unknown>;
  for (const { connection, database } of TARGET_ARGS) {
    const connectionId = record[connection];
    if (typeof connectionId !== 'string' || connectionId === '') continue;
    const dbName = record[database];
    return { connectionId, dbName: typeof dbName === 'string' ? dbName : undefined };
  }
  return {};
}
