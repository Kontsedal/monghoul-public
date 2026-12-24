import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS
} from '@modelcontextprotocol/sdk/types.js';
import { sanitizeClientLabel } from '@shared/mcp/mcpSessions';
import { retiredToolGuidance } from '@shared/mcp/mcpToolNames';
import { nanoid } from 'nanoid';
import { broadcastEvent } from '../../platform/eventBus';
import { extractToken, timingSafeEqualStr } from '../../platform/httpServer';
import { logger } from '../../platform/logger';
import { getTelemetry, TelemetryEvents } from '../../telemetry';
import { forgetSessionTrust } from '../access/sessionTrust';
import { createMCPServer, type MCPDependencies } from '../mcpServer';
import { isAllowedMCPOrigin } from './mcpCors';
import {
  mcpSessionClosed,
  mcpSessionOpened,
  mcpSessionStreamClosed,
  mcpSessionStreamOpened,
  mcpSessionTouched
} from './mcpSessionRegistry';

// One server and transport per session, dropped after `SESSION_TTL_MS` idle.
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours — AI assistants may pause between interactions
const SESSION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // check every 5 minutes
const MAX_SESSIONS = 50;
// Below Bun's 255 s `idleTimeout`, or the SSE stream closes and `tools/list_changed` is lost.
const MCP_SSE_KEEPALIVE_MS = 180_000; // 3 min — comfortably under the 255s idleTimeout

/** The request's supported `mcp-protocol-version`, else the spec's default. */
export function recoveryProtocolVersion(header: string | null): string {
  if (header === null) return DEFAULT_NEGOTIATED_PROTOCOL_VERSION;
  return SUPPORTED_PROTOCOL_VERSIONS.includes(header) ? header : LATEST_PROTOCOL_VERSION;
}

/** The SDK's 400 for an unsupported `mcp-protocol-version`; null otherwise. */
export function unsupportedProtocolVersion(header: string | null): Response | null {
  if (header === null || SUPPORTED_PROTOCOL_VERSIONS.includes(header)) return null;
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: `Bad Request: Unsupported protocol version: ${header} (supported versions: ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')})`
      },
      id: null
    }),
    { status: 400, headers: { 'Content-Type': 'application/json' } }
  );
}

/** Twice the SDK's 4 MiB bound, since the sniff copies each body before the SDK refuses it. */
export const MCP_MAX_REQUEST_BODY_BYTES = 8 * 1024 * 1024;

/** Both `Bun.serve` calls in `app.ts` use these, so neither misses the body cap. */
export function mcpServeOptions(
  hostname: string,
  port: number,
  fetch: (request: Request) => Response | Promise<Response>
) {
  // `idleTimeout` must stay above MCP_SSE_KEEPALIVE_MS (above).
  return {
    hostname,
    port,
    idleTimeout: 255,
    maxRequestBodySize: MCP_MAX_REQUEST_BODY_BYTES,
    fetch
  };
}

const sessions = new Map<
  string,
  {
    transport: WebStandardStreamableHTTPServerTransport;
    server: MCPServer;
    lastActivity: number;
    keepAlive: ReturnType<typeof setInterval>;
  }
>();

/** The stale-session sweep runs only while a session exists. */
let sessionCleanupTimer: ReturnType<typeof setInterval> | null = null;

function sweepStaleSessions(): void {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastActivity > SESSION_TTL_MS) {
      logger.info({ sessionId: id }, 'MCP session expired (TTL)');
      clearInterval(session.keepAlive);
      // The transport holds the session's streams and its server.
      session.transport.close().catch(() => {});
      sessions.delete(id);
      forgetSessionTrust(id);
      mcpSessionClosed(id);
    }
  }
  stopSweepWhenEmpty();
}

function startSweep(): void {
  if (sessionCleanupTimer) return;
  sessionCleanupTimer = setInterval(sweepStaleSessions, SESSION_CLEANUP_INTERVAL_MS);
  // Allow the process to exit while the timer runs.
  sessionCleanupTimer.unref?.();
}

function stopSweepWhenEmpty(): void {
  if (sessions.size > 0 || !sessionCleanupTimer) return;
  clearInterval(sessionCleanupTimer);
  sessionCleanupTimer = null;
}

/** Counts closes, so a handshake that completes after a close is refused. */
let sessionGeneration = 0;

/** The answer to a handshake that AI access stopped under. */
function refuseStoppedHandshake(transport: WebStandardStreamableHTTPServerTransport): Response {
  transport.close().catch(() => {});
  return new Response(JSON.stringify({ error: 'AI access stopped' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' }
  });
}

/** Whether the stale-session sweep runs, for the audit's case. */
export function sessionSweepRunning(): boolean {
  return sessionCleanupTimer !== null;
}

/** Drop every live session; stopping `Bun.serve` does not. */
export function closeAllSessions(): void {
  sessionGeneration += 1;
  for (const [id, session] of sessions) {
    clearInterval(session.keepAlive);
    // Best effort: the socket is about to go with the listener either way.
    session.transport.close().catch(() => {});
    sessions.delete(id);
    // Disabling MCP withdraws session trust too.
    forgetSessionTrust(id);
    mcpSessionClosed(id);
  }
  stopSweepWhenEmpty();
}

/** Watch the GET stream to see the client leave: clients rarely send `DELETE`. */
function trackNotificationStream(sessionId: string, response: Response): Response {
  const body = response.body;
  if (!response.ok || !body) return response;
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) return response;

  mcpSessionStreamOpened(sessionId);
  const reader = body.getReader();
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    mcpSessionStreamClosed(sessionId);
  };

  const observed = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          end();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        end();
        controller.error(error);
      }
    },
    cancel(reason) {
      end();
      return reader.cancel(reason);
    }
  });

  return new Response(observed, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  });
}

export async function handleMCPRequest(deps: MCPDependencies, request: Request): Promise<Response> {
  const start = Date.now();
  const url = new URL(request.url);

  // Browser requests only from loopback; no `Origin` is a non-browser client (`mcpCors.ts`).
  const origin = request.headers.get('origin');
  if (origin && !isAllowedMCPOrigin(origin)) {
    logger.warn({ origin }, 'MCP request refused: origin not allowed');
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  // Compared in constant time.
  const token = extractToken(request, url);
  const settings = deps.mcpSettings.get();
  if (!token || !settings.token || !timingSafeEqualStr(token, settings.token)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (!settings.enabled) {
    return new Response(JSON.stringify({ error: 'MCP server is disabled' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const sessionId = request.headers.get('mcp-session-id');

  // Sniffed for the handshake and the refusal row; tool rows live in `mcpServer.ts`.
  let isInitRequest = false;
  /** What the request asked for, for the row written when no handler ever sees it. */
  let attempted: { method?: string; toolName?: string } = {};
  /** The JSON-RPC ID of the request, for an answer this layer gives itself. */
  let requestId: string | number | null = null;
  // Self-reported in the handshake: a label, never authorisation. Absent on auto-recovery.
  let clientInfo: { clientName?: string; clientVersion?: string } | undefined;

  if (request.method === 'POST') {
    try {
      const clone = request.clone();
      const body = (await clone.json()) as {
        id?: unknown;
        method?: string;
        params?: { name?: unknown; clientInfo?: { name?: unknown; version?: unknown } };
      };
      isInitRequest = body.method === 'initialize';
      if (typeof body.id === 'string' || typeof body.id === 'number') requestId = body.id;
      attempted = {
        ...(typeof body.method === 'string' ? { method: body.method } : {}),
        // The tool name, so a row matches what the assistant claims it ran.
        ...(body.method === 'tools/call' && typeof body.params?.name === 'string'
          ? { toolName: body.params.name }
          : {})
      };
      if (isInitRequest) {
        const name = sanitizeClientLabel(body.params?.clientInfo?.name);
        const version = sanitizeClientLabel(body.params?.clientInfo?.version);
        if (name !== undefined || version !== undefined) {
          clientInfo = {
            ...(name === undefined ? {} : { clientName: name }),
            ...(version === undefined ? {} : { clientVersion: version })
          };
        }
      }
    } catch {
      // Body parsing failed — let the transport answer for itself.
    }
  }

  // A tool name 2.0 removed answers with the new names and the guide, and runs nothing.
  const retired =
    attempted.method === 'tools/call' && attempted.toolName !== undefined
      ? retiredToolGuidance(attempted.toolName)
      : undefined;
  if (retired !== undefined) {
    await deps.mcpActivityModel
      .record({
        type: 'tool_call',
        sessionId: sessionId ?? undefined,
        toolName: attempted.toolName,
        outcome: 'error',
        error: retired,
        durationMs: Date.now() - start
      })
      .catch(() => {});
    return Response.json({
      jsonrpc: '2.0',
      id: requestId,
      result: { content: [{ type: 'text', text: retired }], isError: true }
    });
  }

  /** Record a request no handler saw, from the JSON-RPC `error`; never clone an event stream. */
  const recordProtocolError = async (response: Response): Promise<Response> => {
    if (request.method !== 'POST' || isInitRequest) return response;
    if (!(response.headers.get('content-type') ?? '').includes('application/json')) return response;

    try {
      const payload = (await response.clone().json()) as {
        error?: { code?: number; message?: string };
      };
      if (!payload.error) return response;

      await deps.mcpActivityModel
        .record({
          // `tool_call`: a call that was attempted and did not happen. A new type is not worth it.
          type: 'tool_call',
          sessionId: sessionId ?? undefined,
          ...(attempted.toolName ? { toolName: attempted.toolName } : {}),
          outcome: 'error',
          error: `Refused before it ran: ${payload.error.message ?? 'JSON-RPC error'}${
            attempted.toolName || !attempted.method ? '' : ` (${attempted.method})`
          }`,
          durationMs: Date.now() - start
        })
        .catch(() => {});
    } catch {
      // Not JSON: nothing to record.
    }

    return response;
  };

  const recordInit = async (response: Response): Promise<Response> => {
    if (!isInitRequest) return response;
    const failed = response.status >= 400;
    await deps.mcpActivityModel
      .record({
        type: 'session_init',
        sessionId: response.headers.get('mcp-session-id') ?? sessionId ?? undefined,
        // Passed, since a failed handshake registered no session.
        ...(clientInfo ? { client: clientInfo } : {}),
        outcome: failed ? 'error' : 'success',
        error: failed ? `Handshake failed with HTTP ${response.status}` : undefined,
        durationMs: Date.now() - start
      })
      .catch(() => {});

    /** Toast a connection on success only, so a retry loop does not toast every second. */
    if (!failed) {
      broadcastEvent({
        type: 'toast:show',
        payload: {
          // The self-reported name only; the version is in the activity row.
          message: `${clientInfo?.clientName ?? 'Unnamed assistant'} connected`,
          level: 'info',
          source: 'mcp'
        }
      });
    }

    getTelemetry().track(TelemetryEvents.MCP_SESSION_STARTED);
    return response;
  };

  if (request.method === 'GET' || request.method === 'DELETE') {
    if (!sessionId || !sessions.has(sessionId)) {
      return new Response(JSON.stringify({ error: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    const session = sessions.get(sessionId)!;
    session.lastActivity = Date.now();
    mcpSessionTouched(sessionId);
    const response = await session.transport.handleRequest(request);
    // The GET stream is the only way to see the client leave; a DELETE has already closed it.
    return request.method === 'GET' ? trackNotificationStream(sessionId, response) : response;
  }

  if (request.method === 'POST') {
    // Need a new session: either no session ID, or stale session ID
    const needsNewSession = !sessionId || !sessions.has(sessionId);

    if (needsNewSession) {
      // A request the SDK will refuse makes no session; `initialize` negotiates in its body.
      if (!isInitRequest) {
        const refused = unsupportedProtocolVersion(request.headers.get('mcp-protocol-version'));
        if (refused) return recordProtocolError(refused);
      }
      if (sessions.size >= MAX_SESSIONS) {
        return new Response(
          JSON.stringify({ error: 'Too many active sessions. Try again later.' }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        );
      }

      let newSessionId: string | undefined;
      const generation = sessionGeneration;
      let refused = false;
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: () => nanoid(),
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          if (generation !== sessionGeneration) {
            refused = true;
            logger.info({ sessionId: id }, 'MCP session refused: AI access stopped');
            return;
          }
          newSessionId = id;
          logger.info(
            sessionId ? { sessionId: id, previousSessionId: sessionId } : { sessionId: id },
            sessionId ? 'MCP session auto-recovered' : 'MCP session initialized'
          );
          // Keep SSE alive so lazily enabled tools become callable; each beat resyncs the list
          // (pitfalls/mcp-lazy-tools-not-callable-in-claude-code).
          const keepAlive = setInterval(() => {
            mcpServer.server.sendToolListChanged().catch(() => {});
          }, MCP_SSE_KEEPALIVE_MS);
          if (keepAlive.unref) keepAlive.unref();
          sessions.set(id, { transport, server: mcpServer, lastActivity: Date.now(), keepAlive });
          startSweep();
          mcpSessionOpened({ sessionId: id, ...clientInfo });
        },
        onsessionclosed: (id) => {
          logger.info({ sessionId: id }, 'MCP session closed');
          const closed = sessions.get(id);
          if (closed) clearInterval(closed.keepAlive);
          sessions.delete(id);
          forgetSessionTrust(id);
          mcpSessionClosed(id);
          stopSweepWhenEmpty();
        }
      });

      const mcpServer = createMCPServer(deps);
      await mcpServer.connect(transport);

      if (isInitRequest) {
        const response = await transport.handleRequest(request);
        if (refused) return refuseStoppedHandshake(transport);
        return recordInit(response);
      }
      // A non-init request with no valid session: synthesize the handshake, then forward.
      const initResponse = await transport.handleRequest(
        new Request(request.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 0,
            method: 'initialize',
            params: {
              protocolVersion: recoveryProtocolVersion(request.headers.get('mcp-protocol-version')),
              capabilities: {},
              clientInfo: { name: 'auto-recovery', version: '1.0.0' }
            }
          })
        })
      );
      await initResponse.text();

      if (refused) return refuseStoppedHandshake(transport);

      // Complete the lifecycle with notifications/initialized
      await transport.handleRequest(
        new Request(request.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'mcp-session-id': newSessionId || '' },
          body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
        })
      );

      // Forward the original request with the new session ID
      const fwdHeaders = new Headers(request.headers);
      if (newSessionId) fwdHeaders.set('mcp-session-id', newSessionId);
      const forwarded = new Request(request.url, {
        method: request.method,
        headers: fwdHeaders,
        body: request.body,
        duplex: 'half'
      } as RequestInit);

      const response = await recordProtocolError(await transport.handleRequest(forwarded));
      // Recorded, so the audit shows the reconnect. No toast: the client was already attached.

      await deps.mcpActivityModel
        .record({
          type: 'session_init',
          sessionId: newSessionId,
          outcome: 'success',
          durationMs: Date.now() - start
        })
        .catch(() => {});
      getTelemetry().track(TelemetryEvents.MCP_SESSION_STARTED);
      return response;
    }

    const session = sessions.get(sessionId)!;
    session.lastActivity = Date.now();
    mcpSessionTouched(sessionId);
    const response = await recordProtocolError(await session.transport.handleRequest(request));
    return recordInit(response);
  }

  return new Response('Method Not Allowed', { status: 405 });
}
