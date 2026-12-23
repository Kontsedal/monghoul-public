import { describe, expect, it, spyOn } from 'bun:test';
import type { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import { MCPHttpHost } from '@sidecar/mcp/transport/mcpHttpHost';
import * as transport from '@sidecar/mcp/transport/transport';
import {
  currentTransportGeneration,
  hasTransportGenerationEnded
} from '@sidecar/mcp/transport/transportGeneration';

/**
 * The MCP server's start and stop open and end a transport generation. Without the start, every
 * MCP run would belong to a generation the first stop ends; without the stop, no run of a stopped
 * server would stop. The cases run `MCPHttpHost`, which owns the lifecycle.
 */
describe('the MCP server lifecycle (MCPHttpHost)', () => {
  it('a start opens a transport generation; a stop ends it, with its approvals, before it closes the sessions', async () => {
    const order: string[] = [];
    const expired: number[] = [];
    const host = new MCPHttpHost({
      settings: { get: () => ({ enabled: true, port: null }) } as unknown as MCPSettingsManager,
      operations: {
        stopByTransportGeneration: (generation: number) => {
          order.push(`end ${generation}`);
          return 0;
        }
      } as never,
      approvals: () =>
        ({
          expireGeneration: async (generation: number) => {
            expired.push(generation);
          }
        }) as never
    });
    const before = currentTransportGeneration();
    await host.start();
    const generation = currentTransportGeneration();
    expect(generation).toBe(before + 1);
    expect(hasTransportGenerationEnded(generation)).toBe(false);

    const close = spyOn(transport, 'closeAllSessions').mockImplementation(() => {
      order.push('close');
    });
    try {
      host.stop();
    } finally {
      close.mockRestore();
    }
    expect(order).toEqual([`end ${generation}`, 'close']);
    expect(expired).toEqual([generation]);
    expect(hasTransportGenerationEnded(generation)).toBe(true);
    expect(host.port()).toBeNull();
  });
});
