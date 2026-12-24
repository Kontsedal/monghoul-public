import { describe, expect, it } from 'bun:test';
import type { MCPScope } from '@shared/mcp/mcpScope';
import {
  createRunAuthorizer,
  MCP_OFF_TEXT,
  MCP_SCOPE_TEXT,
  MCP_TOOL_OFF_TEXT,
  type MCPRunAccess
} from '@sidecar/providers/run/runAuthorization';

/**
 * The reader of `RunAuthorization`: an MCP run is checked against the AI Access settings of NOW,
 * read per call, and a user's run is never asked about.
 */

const ALL: MCPScope = { mode: 'all', connections: [] };
const SHOP_ONLY: MCPScope = {
  mode: 'selected',
  connections: [{ connectionId: 'c1', databases: ['shop'] }]
};
const mcp = (connectionId: string, database: string, toolName = 'query_execute') =>
  ({ kind: 'mcp', toolName, scope: { connectionId, database } }) as const;
const open = () => false;

describe('createRunAuthorizer', () => {
  it('allows a user run whatever the settings say', () => {
    const authorize = createRunAuthorizer(() => ({
      enabled: false,
      scope: SHOP_ONLY,
      isBlocked: open
    }));
    expect(authorize({ kind: 'user' })).toBeUndefined();
  });

  it('refuses an MCP run while AI Access is off', () => {
    const authorize = createRunAuthorizer(() => ({ enabled: false, scope: ALL, isBlocked: open }));
    expect(authorize(mcp('c1', 'shop'))).toBe(MCP_OFF_TEXT);
  });

  it('refuses an MCP run on a connection or a database the scope leaves out', () => {
    const authorize = createRunAuthorizer(() => ({
      enabled: true,
      scope: SHOP_ONLY,
      isBlocked: open
    }));
    expect(authorize(mcp('c2', 'shop'))).toBe(MCP_SCOPE_TEXT);
    expect(authorize(mcp('c1', 'admin'))).toBe(MCP_SCOPE_TEXT);
    expect(authorize(mcp('c1', 'shop'))).toBeUndefined();
  });

  it('reads the settings per call, so a change applies to the next run', () => {
    let access: MCPRunAccess = { enabled: true, scope: ALL, isBlocked: open };
    const authorize = createRunAuthorizer(() => access);
    expect(authorize(mcp('c2', 'any'))).toBeUndefined();
    access = { enabled: true, scope: SHOP_ONLY, isBlocked: open };
    expect(authorize(mcp('c2', 'any'))).toBe(MCP_SCOPE_TEXT);
  });

  it('refuses an MCP run of a tool that is switched off now, and only that tool', () => {
    const off = new Set(['query_explain']);
    const authorize = createRunAuthorizer(() => ({
      enabled: true,
      scope: ALL,
      isBlocked: (tool) => off.has(tool)
    }));
    expect(authorize(mcp('c1', 'shop', 'query_explain'))).toBe(MCP_TOOL_OFF_TEXT);
    expect(authorize(mcp('c1', 'shop', 'query_execute'))).toBeUndefined();
    off.add('query_execute');
    expect(authorize(mcp('c1', 'shop', 'query_execute'))).toBe(MCP_TOOL_OFF_TEXT);
  });
});
