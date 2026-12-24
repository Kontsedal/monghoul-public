import { describe, expect, it } from 'bun:test';
import type { MCPSettingsManager } from '@sidecar/mcp/access/mcpSettings';
import {
  MCP_HOSTNAME,
  MCPHttpHost,
  type MCPHttpHostOptions
} from '@sidecar/mcp/transport/mcpHttpHost';

/**
 * The MCP server's port and lifecycle, split out of `app.ts`: it binds the loopback address,
 * answers 503 until the tool context is set, and a stop or a settings change that turns MCP off
 * frees the port.
 */
function hostWith(
  settings: { enabled: boolean; port: number | null },
  serve?: MCPHttpHostOptions['serve']
) {
  const stopped: number[] = [];
  const host = new MCPHttpHost({
    ...(serve ? { serve } : {}),
    settings: { get: () => settings } as unknown as MCPSettingsManager,
    operations: {
      stopByTransportGeneration: (generation: number) => {
        stopped.push(generation);
        return 0;
      }
    } as never,
    approvals: () => undefined
  });
  return { host, stopped };
}

describe('MCPHttpHost', () => {
  it('binds the loopback address, answers 503 before the tool context, and stops', async () => {
    const settings = { enabled: true, port: null as number | null };
    const { host, stopped } = hostWith(settings);
    expect(host.port()).toBeNull();
    expect(host.url()).toBe('');
    await host.start();
    const port = host.port();
    expect(port).toBeGreaterThan(0);
    expect(host.url()).toBe(`http://${MCP_HOSTNAME}:${port}/mcp`);
    const answer = await fetch(host.url(), { method: 'POST', body: '{}' });
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ error: 'MCP not initialized' });

    // MCP turned off: the server stops and its generation ends.
    settings.enabled = false;
    await host.applySettings();
    expect(host.port()).toBeNull();
    expect(host.url()).toBe('');
    expect(stopped).toHaveLength(1);
    host.stop();
  });

  it('falls back to a free port when the saved one is taken, and says which it bound', async () => {
    const taken = Bun.serve({ hostname: MCP_HOSTNAME, port: 0, fetch: () => new Response('') });
    try {
      const { host } = hostWith({ enabled: true, port: taken.port ?? 0 });
      await host.start();
      const state = host.state();
      expect(state.state).toBe('running');
      expect(state.state === 'running' && state.port).not.toBe(taken.port);
      host.stop();
    } finally {
      taken.stop(true);
    }
  });

  it('reports a failed start with its reason, keeps the choice on, and binds on a Retry', async () => {
    const taken = Bun.serve({ hostname: MCP_HOSTNAME, port: 0, fetch: () => new Response('') });
    let fallbackFails = true;
    const settings = { enabled: true, port: taken.port ?? 0 };
    // The saved port is really taken; the fallback to a free port fails too.
    const { host } = hostWith(settings, (options) => {
      if (options.port === 0 && fallbackFails) throw new Error('No free port.');
      return Bun.serve(options);
    });
    try {
      await host.start();
      expect(host.state()).toEqual({
        state: 'failed',
        reason: `Port ${taken.port} is in use or blocked, and no other port could be opened. The system said: No free port.`
      });
      expect(host.port()).toBeNull();
      expect(host.url()).toBe('');
      expect(settings.enabled).toBe(true);

      fallbackFails = false;
      await host.applySettings();
      expect(host.state().state).toBe('running');
    } finally {
      host.stop();
      taken.stop(true);
    }
  });

  it('says starting while on with no listener yet, and off once turned off', async () => {
    const settings = { enabled: true, port: null as number | null };
    const { host } = hostWith(settings, () => {
      throw new Error('No free port.');
    });
    expect(host.state()).toEqual({ state: 'starting' });
    await host.start();
    expect(host.state()).toEqual({
      state: 'failed',
      reason: `No port on ${MCP_HOSTNAME} could be opened. The system said: No free port.`
    });
    settings.enabled = false;
    await host.applySettings();
    expect(host.state()).toEqual({ state: 'off' });
  });

  it('turned off while it starts, it binds nothing', async () => {
    const settings = { enabled: true, port: null as number | null };
    let binds = 0;
    const { host } = hostWith(settings, (options) => {
      binds += 1;
      return Bun.serve(options);
    });
    const starting = host.start();
    settings.enabled = false;
    await host.applySettings();
    await starting;
    expect(binds).toBe(0);
    expect(host.state()).toEqual({ state: 'off' });
  });

  it('two starts at once bind one listener, and a stop closes it', async () => {
    const servers: ReturnType<typeof Bun.serve>[] = [];
    const { host } = hostWith({ enabled: true, port: null }, (options) => {
      const server = Bun.serve(options);
      servers.push(server);
      return server;
    });
    try {
      await Promise.all([host.start(), host.applySettings()]);
      expect(servers).toHaveLength(1);
      expect(host.port()).toBe(servers[0]?.port ?? null);
    } finally {
      host.stop();
      for (const server of servers) server.stop(true);
    }
  });
});
