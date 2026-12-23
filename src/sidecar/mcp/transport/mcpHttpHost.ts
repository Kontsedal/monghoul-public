/**
 * The MCP server's own HTTP port and its lifecycle. `app.ts` builds the tool context
 * (`MCPDependencies`) once the provider runtime is there, hands it over with `setDependencies`,
 * and starts, stops or restarts the server as the AI Access settings say. The tRPC server is not
 * here: it has its own port and its own module.
 */
import { broadcastEvent } from '../../platform/eventBus';
import { logger } from '../../platform/logger';
import type { MCPSettingsManager } from '../access/mcpSettings';
import type { MCPDependencies } from '../mcpServer';
import { buildMCPCorsHeaders } from './mcpCors';
import { endTransportGeneration, startTransportGeneration } from './transportGeneration';

// Loopback only. The MCP port is user-chosen and fixed, so binding every
// interface would put it on any untrusted network the machine joins with the
// auth token as the sole gate.
export const MCP_HOSTNAME = '127.0.0.1';

/**
 * What the AI Access screens say of the server. `enabled` is the user's choice and the host never
 * writes it, so a server that could not bind keeps it on and reports `failed` with the reason.
 */
export type MCPServerState =
  | { state: 'off' }
  | { state: 'starting' }
  | { state: 'running'; port: number }
  | { state: 'failed'; reason: string };

type ServeOptions = ReturnType<typeof import('./transport').mcpServeOptions>;

/** The reason a bind failed, in the user's words. It names the port, never a token. */
function bindFailureText(savedPort: number | null, error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error)).trim();
  const detail = /[.?!]$/.test(raw) ? raw : `${raw}.`;
  return savedPort
    ? `Port ${savedPort} is in use or blocked, and no other port could be opened. The system said: ${detail}`
    : `No port on ${MCP_HOSTNAME} could be opened. The system said: ${detail}`;
}

export interface MCPHttpHostOptions {
  settings: MCPSettingsManager;
  /** Binds the listener; `Bun.serve` when absent. Tests make a bind fail through it. */
  serve?: (options: ServeOptions) => ReturnType<typeof Bun.serve>;
  /** The operations a stop cancels: the unattended runs of the generation it ends. */
  operations: Parameters<typeof endTransportGeneration>[0];
  /** The approvals a stop expires; read at the stop, because the runtime is built later. */
  approvals: () => Parameters<typeof endTransportGeneration>[1];
}

export class MCPHttpHost {
  private readonly options: MCPHttpHostOptions;
  private deps: MCPDependencies | null = null;
  private server: ReturnType<typeof Bun.serve> | null = null;
  private boundPort: number | null = null;
  /** Why the last start bound no port; cleared by the next start or stop. */
  private failure: string | null = null;
  /** Counts the stops, so a start that a later stop or start overtook binds nothing. */
  private stops = 0;
  /**
   * The lazily-imported transport module, held so `stop` can reach its session map.
   * Null until MCP is first enabled — importing it eagerly is what the dynamic import exists to
   * avoid, and a server that never started has no sessions to close.
   */
  private transport: typeof import('./transport') | null = null;

  constructor(options: MCPHttpHostOptions) {
    this.options = options;
  }

  /** The tool context every request uses; a request before it answers 503. */
  setDependencies(deps: MCPDependencies): void {
    this.deps = deps;
  }

  /** The port the server bound, or null while it is stopped. */
  port(): number | null {
    return this.boundPort;
  }

  /** The server's URL, or '' while it is stopped. */
  url(): string {
    return this.boundPort ? `http://${MCP_HOSTNAME}:${this.boundPort}/mcp` : '';
  }

  /**
   * The server as it is now. On with no listener and no failure is `starting`: the boot starts the
   * server after the app is ready, and a settings change restarts it.
   */
  state(): MCPServerState {
    if (this.server && this.boundPort !== null) return { state: 'running', port: this.boundPort };
    if (this.failure !== null) return { state: 'failed', reason: this.failure };
    return this.options.settings.get().enabled ? { state: 'starting' } : { state: 'off' };
  }

  async start(): Promise<void> {
    this.stop();
    const mine = this.stops;
    // A new transport generation: the unattended runs of this start are its.
    startTransportGeneration();

    // Loaded here rather than imported at the top of this file: this is the line that pulls the MCP
    // SDK and the 19 tool modules, and it must not run for the (default) disabled case. Awaited once
    // per server start, then closed over — the module cache makes repeat calls free.
    const transport = await import('./transport');
    this.transport = transport;
    if (mine !== this.stops) return;
    const { handleMCPRequest, mcpServeOptions } = transport;

    const savedPort = this.options.settings.get().port;
    const serve = this.options.serve ?? ((options: ServeOptions) => Bun.serve(options));
    const fetchHandler = async (request: Request) => {
      // Per-request rather than a module constant: the allow-origin header is only emitted for an
      // origin on the allowlist.
      const mcpCorsHeaders = buildMCPCorsHeaders(request.headers.get('origin'));

      if (request.method === 'OPTIONS') {
        return new Response(null, { headers: mcpCorsHeaders });
      }

      if (!this.deps) {
        return new Response(JSON.stringify({ error: 'MCP not initialized' }), {
          status: 503,
          headers: { ...mcpCorsHeaders, 'Content-Type': 'application/json' }
        });
      }

      try {
        const response = await handleMCPRequest(this.deps, request);
        const newHeaders = new Headers(response.headers);
        for (const [name, value] of Object.entries(mcpCorsHeaders)) newHeaders.set(name, value);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: newHeaders
        });
      } catch (error) {
        logger.error({ error }, 'MCP request failed');
        return new Response(JSON.stringify({ error: 'Internal server error' }), {
          status: 500,
          headers: { ...mcpCorsHeaders, 'Content-Type': 'application/json' }
        });
      }
    };

    // Try the saved port first, fall back to OS-assigned port
    if (savedPort) {
      try {
        this.server = serve(mcpServeOptions(MCP_HOSTNAME, savedPort, fetchHandler));
        this.boundPort = this.server.port ?? null;
        logger.info({ port: this.boundPort }, 'MCP HTTP server started on saved port');
        return;
      } catch {
        logger.warn(
          { port: savedPort },
          'Saved MCP port unavailable, falling back to dynamic port'
        );
      }
    }

    try {
      this.server = serve(mcpServeOptions(MCP_HOSTNAME, 0, fetchHandler));
      this.boundPort = this.server.port ?? null;
      logger.info({ port: this.boundPort }, 'MCP HTTP server started on dynamic port');
      /*
       * The port we BOUND is `boundPort`, which the settings read reports as `activePort`. It
       * is deliberately NOT written back to the user's `port` column.
       *
       * A user who pinned 5000 so their client config stays valid, and whose 5000 is taken at one
       * launch, keeps 5000 as the setting. The panel's port-conflict warning
       * (`port !== activePort`) needs the two to differ to show at all. And "Auto" (`port: null`)
       * stays Auto rather than turning into the last number the OS handed out.
       */
    } catch (error) {
      this.server = null;
      this.boundPort = null;
      // `enabled` stays on: it is the user's choice. AI Access shows this reason and a Retry.
      this.failure = bindFailureText(savedPort, error);
      logger.error({ error }, 'Failed to start MCP HTTP server');
      broadcastEvent({
        type: 'toast:show',
        payload: {
          message: 'AI access could not start. Open AI Access for the reason and Retry.',
          level: 'error'
        }
      });
    }
  }

  stop(): void {
    this.stops += 1;
    this.failure = null;
    // MCP stop cancels the unattended runs of the generation it ends, and nothing shared.
    // Before the sessions close, so no run outlives its stop.
    if (this.transport) endTransportGeneration(this.options.operations, this.options.approvals());
    // Sessions first, and only if the transport was ever loaded — `transport` stays null for the
    // default disabled case, which is the whole point of the dynamic import. Stopping the listener
    // alone leaves this module's session map, its keepalive intervals and the session counter behind.
    this.transport?.closeAllSessions();
    if (this.server) {
      this.server.stop();
      this.server = null;
      this.boundPort = null;
      logger.info('MCP HTTP server stopped');
    }
  }

  /** The AI Access settings changed: the server stops, and starts again when MCP is on. */
  async applySettings(): Promise<void> {
    this.stop();
    if (this.options.settings.get().enabled) {
      await this.start();
    }
  }
}
