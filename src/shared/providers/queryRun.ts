import type { QuerySelection } from '../query/querySelection';

/**
 * The contracts of one query run.
 *
 * The server builds every value here after its route or MCP policy checks. None of them is a
 * client input: a renderer or an MCP client sends a tab, code and options, and the route turns
 * them into these.
 */

/** The MongoDB native request: the database, the code, and an explicit read preference. */
export interface MongoRequest {
  version: 1;
  providerId: 'mongodb';
  kind: 'javascript';
  database: string;
  text: string;
  readPreference?: string;
  /**
   * The place of `text` in the tab's code, when the user ran a selection.
   * The result keeps it, so Load more runs the same part.
   */
  selection?: QuerySelection;
}

/**
 * How a MongoDB run executes. Three separate values, because they differ: an assistant's query
 * that the user approved runs in the USER sandbox (a human answered the prompts) and is logged
 * as MCP (an assistant wrote it).
 */
export interface MongoRunPolicy {
  /**
   * `'mcp'` and `'autoRun'` withdraw the network globals. `'autoRun'` is a tab's run on open:
   * it also runs under a guard that protects every target.
   */
  sandboxOrigin: 'user' | 'mcp' | 'autoRun';
  /** What the operation log records as the run's origin. */
  logOrigin: 'user' | 'mcp';
  /** True only when the server decided the user confirmed a write to a protected target. */
  bypassWriteProtection: boolean;
}

/**
 * Who owns the resources of a run, separate from who wrote it. An MCP stop cancels the runs of
 * its transport generation and nothing a user owns.
 */
export type RunOwner =
  | { kind: 'user'; windowId?: string }
  | { kind: 'mcp'; transportGeneration: number; sessionId: string | null }
  | { kind: 'job'; operationId: string };

/**
 * Why the run may execute: the user asked, or an MCP call of `toolName` passed its policy for this
 * scope. The tool is checked again at the run and at a review's claim, as the scope is.
 */
export type RunAuthorization =
  | { kind: 'user' }
  | { kind: 'mcp'; toolName: string; scope: { connectionId: string; database: string } };

/** Options the provider validates; MongoDB uses the result cap and the run timeout. */
export interface ProviderExecutionOptions {
  resultLimit: number;
  /**
   * The window's first row, 0-based: the read skips that many rows of the
   * statement's result, then keeps `resultLimit`. Absent or 0 for the first window. Only a read of
   * a SQL engine pages.
   */
  rowOffset?: number;
  timeoutMs: number;
}
