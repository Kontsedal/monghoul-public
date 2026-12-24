/**
 * The scope a connection attempt reads its parent, origin and source from. The work that can open a
 * connection (the run coordinator, the catalog procedures, the MCP wrapper) enters a scope, so the
 * engines' lease and open calls keep their signatures, and a shared start belongs to its first
 * caller. `AsyncLocalStorage`, as in `mcp/activity/mcpActivityContext.ts`, so the scope follows every await.
 * Work with no scope (a monitoring poll) is `system` from `background`, with no parent.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ActivityOrigin } from '@shared/activity';
import type { ActivitySource } from './activity/activitySchema';

export interface AttemptScope {
  /** The operation the attempt is a child of, such as the query that needs the connection. */
  parentOperationId: string | null;
  origin: ActivityOrigin;
  source: ActivitySource;
}

/** The scope of work that no user or MCP operation started. */
export const SYSTEM_SCOPE: AttemptScope = Object.freeze({
  parentOperationId: null,
  origin: 'system',
  source: 'background'
});

/** The scope of the user's Connect on a connection's root in the sidebar. */
export const SIDEBAR_CONNECT_SCOPE: AttemptScope = Object.freeze({
  parentOperationId: null,
  origin: 'user',
  source: 'sidebar'
});

const storage = new AsyncLocalStorage<AttemptScope>();

/** Runs `run` inside `scope`. An inner scope hides the outer one until it returns. */
export function withAttemptScope<T>(scope: AttemptScope, run: () => T): T {
  return storage.run(scope, run);
}

/** The scope of the code that asks, or `SYSTEM_SCOPE` outside every scope. */
export function currentAttemptScope(): AttemptScope {
  return storage.getStore() ?? SYSTEM_SCOPE;
}
