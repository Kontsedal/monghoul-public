import { isConnectionAllowed, isDatabaseAllowed, type MCPScope } from '@shared/mcp/mcpScope';
import type { RunAuthorization } from '@shared/providers/queryRun';

/**
 * The reader of `RunAuthorization`.
 *
 * An MCP call passed its scope check when it arrived, but a review can wait ten minutes, and the
 * user can switch AI Access off, switch the tool off or narrow its scope meanwhile. The coordinator
 * asks this before it admits a run, and the claim route asks it before it claims a review, so a
 * run the current settings do not allow never starts, whatever order the changes came in. A
 * user's own run is always allowed.
 */

/** AI Access was switched off after the assistant asked. */
export const MCP_OFF_TEXT = "AI Access is off, so the assistant's query did not run.";
/** The connection or the database left AI Access's scope after the assistant asked. */
export const MCP_SCOPE_TEXT =
  "AI Access no longer allows this connection or database, so the assistant's query did not run.";

/** The tool was switched off, or its switches cannot be read, after the assistant asked. */
export const MCP_TOOL_OFF_TEXT =
  "AI Access no longer allows this tool, so the assistant's query did not run.";

/** The settings the check reads, per call: a change applies to the next run, not after a restart. */
export interface MCPRunAccess {
  enabled: boolean;
  scope: MCPScope;
  /** Whether the tool is switched off now, by its own switch, its group's or a damaged list. */
  isBlocked: (toolName: string) => boolean;
}

/** Answers why a run may not start, or `undefined` when it may. */
export type RunAuthorizer = (authorization: RunAuthorization) => string | undefined;

export function createRunAuthorizer(access: () => MCPRunAccess): RunAuthorizer {
  return (authorization) => {
    if (authorization.kind === 'user') return undefined;
    const { enabled, scope, isBlocked } = access();
    if (!enabled) return MCP_OFF_TEXT;
    if (isBlocked(authorization.toolName)) return MCP_TOOL_OFF_TEXT;
    const { connectionId, database } = authorization.scope;
    if (
      !isConnectionAllowed(scope, connectionId) ||
      !isDatabaseAllowed(scope, connectionId, database)
    ) {
      return MCP_SCOPE_TEXT;
    }
    return undefined;
  };
}
