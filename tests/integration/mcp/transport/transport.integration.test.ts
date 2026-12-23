import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  DEFAULT_NEGOTIATED_PROTOCOL_VERSION,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS
} from '@modelcontextprotocol/sdk/types.js';
import type { MCPDependencies } from '@sidecar/mcp/mcpServer';
import {
  getActiveSessionCount,
  listActiveSessions
} from '@sidecar/mcp/transport/mcpSessionRegistry';
import {
  closeAllSessions,
  handleMCPRequest,
  sessionSweepRunning
} from '@sidecar/mcp/transport/transport';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The HTTP door an AI client actually knocks on. `handleMCPRequest` is a plain
 * `Request → Response` function, so it can be driven without standing up `Bun.serve` — and it
 * has to be driven, because it holds ALL of the gate: the token, the enabled flag, the method
 * allowlist, the per-session `MCPServer` map, and the auto-recovery
 * handshake that lets a client whose session died keep working.
 *
 * `sessions` is module-global, deliberately: the transport is a singleton in the sidecar. Each
 * test therefore mints its own session and never assumes an empty map.
 */
describe('MCP HTTP transport', () => {
  let app: TestApp;
  let deps: MCPDependencies;
  let token: string;

  const URL_BASE = 'http://localhost:27320/mcp';

  beforeEach(async () => {
    app = await createTestApp('mcp-transport');
    await app.caller.mcp.updateSettings({ enabled: true });
    token = (await app.caller.mcp.getSettings()).token;
    deps = buildDeps();
  });

  afterEach(async () => {
    for (const [name, value] of restoreEnv.reverse()) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    restoreEnv.length = 0;
    await app.cleanup();
  });

  /** The same dependency set `initializeMCPDeps()` builds, over this app's models. */
  function buildDeps(): MCPDependencies {
    const models = app.mcpModels;
    const services = app.runtime;
    return {
      mcpSettings: models.mcpSettings,
      mcpActivityModel: models.mcpActivityModel,
      connectionService: services.connectionService,
      profileService: services.profileService,
      catalogService: services.catalogService,
      features: services.features,
      exportService: services.exportService,
      queryRunCoordinator: services.queryRunCoordinator,
      operationResults: services.operationResults,
      approvalBroker: services.approvalBroker,
      workspaceModel: models.workspaceModel,
      operationsModel: models.operationsModel,
      pinnedCollectionsModel: models.pinnedCollectionsModel,
      postgresqlPins: services.postgresqlPins,
      favoriteQueriesModel: models.favoriteQueriesModel,
      uiStateModel: models.uiStateModel,
      operationLogsModel: models.operationLogsModel,
      themesModel: models.themesModel,
      sidebarTreeModel: models.sidebarTreeModel,
      databaseMapModel: models.databaseMapModel
    };
  }

  const post = (body: unknown, headers: Record<string, string> = {}, query = `?token=${token}`) =>
    handleMCPRequest(
      deps,
      new Request(`${URL_BASE}${query}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...headers
        },
        body: JSON.stringify(body)
      })
    );

  const INIT_BODY = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' }
    }
  };

  /** Run the handshake and hand back the session id the transport minted. */
  async function openSession(): Promise<string> {
    const response = await post(INIT_BODY);
    expect(response.status).toBe(200);
    const sessionId = response.headers.get('mcp-session-id');
    expect(sessionId).toBeString();
    await post(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { 'mcp-session-id': sessionId as string }
    );
    return sessionId as string;
  }

  async function bodyOf(response: Response): Promise<any> {
    const text = await response.text();
    // `enableJsonResponse` is on, but the SDK still answers SSE-framed text for some replies.
    if (text.startsWith('event:') || text.startsWith('data:')) {
      const line = text.split('\n').find((l) => l.startsWith('data:'));
      return JSON.parse((line ?? '').slice(5).trim());
    }
    return JSON.parse(text);
  }

  const restoreEnv: Array<[string, string | undefined]> = [];
  function setEnv(name: string, value: string): void {
    restoreEnv.push([name, process.env[name]]);
    process.env[name] = value;
  }

  /**
   * Open the standalone GET SSE stream and read JSON-RPC frames off it as they arrive.
   *
   * This is the only way to observe a SERVER-INITIATED notification the way a client does, and
   * the reason it had to be written: `InMemoryTransport` delivers every notification on one
   * channel, so a test through it is green whether or not the routing under `enableJsonResponse`
   * puts the frame anywhere a real client would look.
   */
  async function openNotificationStream(sessionId: string) {
    const response = await handleMCPRequest(
      deps,
      new Request(`${URL_BASE}?token=${token}`, {
        method: 'GET',
        headers: { 'mcp-session-id': sessionId, Accept: 'text/event-stream' }
      })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const seen: any[] = [];
    let buffer = '';

    /** Drain one chunk into `seen`. False means the read timed out or the stream ended. */
    async function pump(timeoutMs: number): Promise<boolean> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs);
        })
      ]);
      if (timer) clearTimeout(timer);
      if (chunk === 'timeout' || chunk.done) return false;
      buffer += decoder.decode(chunk.value, { stream: true });
      // Frames are separated by a blank line. A keepalive is a `:` comment with no `data:` line.
      let split = buffer.indexOf('\n\n');
      while (split !== -1) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const data = frame.split('\n').find((l) => l.startsWith('data:'));
        if (data) {
          try {
            seen.push(JSON.parse(data.slice(5).trim()));
          } catch {
            // Not a JSON-RPC frame — nothing this helper is looking for.
          }
        }
        split = buffer.indexOf('\n\n');
      }
      return true;
    }

    return {
      seen,
      async waitFor(match: (message: any) => boolean, timeoutMs = 15_000): Promise<any> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
          const hit = seen.find(match);
          if (hit) return hit;
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          await pump(Math.min(remaining, 500));
        }
        throw new Error(`No matching frame in ${timeoutMs}ms. Saw: ${JSON.stringify(seen)}`);
      },
      close: () => reader.cancel().catch(() => {})
    };
  }

  // The gate

  describe('the gate', () => {
    it('refuses a request with no token', async () => {
      const response = await post(INIT_BODY, {}, '');

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'Unauthorized' });
    });

    it('refuses a request with the wrong token', async () => {
      const response = await post(INIT_BODY, {}, '?token=not-the-token');

      expect(response.status).toBe(401);
    });

    /**
     * The documented way in. A token in `?token=` is retained by shell history, a checked-in client
     * config and any proxy log on the way, so a header is what the modal's snippets generate, and
     * the query form survives only for the one client that cannot set one.
     */
    it('accepts the token in an Authorization header, with no query param at all', async () => {
      const response = await post(INIT_BODY, { Authorization: `Bearer ${token}` }, '');

      expect(response.status).toBe(200);
      expect(response.headers.get('mcp-session-id')).toBeString();
    });

    it('refuses a Bearer header carrying the wrong token', async () => {
      const response = await post(INIT_BODY, { Authorization: 'Bearer not-the-token' }, '');

      expect(response.status).toBe(401);
    });

    it('refuses a scheme that is not Bearer, even with the right token', async () => {
      // `extractToken` only reads `Bearer `, so `Basic <token>` falls through to the query param
      // — which is absent here.
      const response = await post(INIT_BODY, { Authorization: `Basic ${token}` }, '');

      expect(response.status).toBe(401);
    });

    /**
     * `Origin` is set by the browser, never by the page, so it is the one thing that separates a
     * real client from a site the user happens to have open. Header-only CORS is not a gate: a
     * `no-cors` POST still RUNS, the page just cannot read the reply. So the refusal is here, ahead
     * of the token check: a page that guessed the port must not get a blind write.
     */
    it('refuses a browser request from an origin that is not loopback', async () => {
      const response = await post(
        INIT_BODY,
        { Origin: 'https://evil.example', Authorization: `Bearer ${token}` },
        ''
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'Origin not allowed' });
    });

    it('refuses a disallowed origin before it looks at the token', async () => {
      // Ordering matters: otherwise the reply distinguishes "wrong token" from "bad origin" and
      // hands a probing page an oracle for the token.
      const response = await post(INIT_BODY, { Origin: 'https://evil.example' }, '?token=wrong');

      expect(response.status).toBe(403);
    });

    it('serves the Tauri webview and loopback origins', async () => {
      for (const origin of ['tauri://localhost', 'http://tauri.localhost', 'http://127.0.0.1:9090'])
        expect((await post(INIT_BODY, { Origin: origin })).status).toBe(200);
    });

    it('refuses every request while MCP is disabled, token or not', async () => {
      await app.caller.mcp.updateSettings({ enabled: false });

      const response = await post(INIT_BODY);

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'MCP server is disabled' });
    });

    it('refuses a method it does not serve', async () => {
      const response = await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, { method: 'PUT' })
      );

      expect(response.status).toBe(405);
      expect(await response.text()).toBe('Method Not Allowed');
    });

    it('answers 404 for a GET or DELETE with no session', async () => {
      for (const method of ['GET', 'DELETE']) {
        const response = await handleMCPRequest(
          deps,
          new Request(`${URL_BASE}?token=${token}`, { method })
        );
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: 'Session not found' });
      }
    });

    it('answers 404 for a GET naming a session that is not there', async () => {
      const response = await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'GET',
          headers: { 'mcp-session-id': 'never-existed' }
        })
      );

      expect(response.status).toBe(404);
    });
  });

  // Sessions

  describe('sessions', () => {
    it('mints a session on the handshake and serves tool calls on it', async () => {
      const sessionId = await openSession();

      const listed = await post(
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { 'mcp-session-id': sessionId }
      );

      expect(listed.status).toBe(200);
      const body = await bodyOf(listed);
      expect(body.result.tools.map((t: { name: string }) => t.name)).toContain('workspace_get');
    });

    it('runs a tool over the session and returns its result', async () => {
      const sessionId = await openSession();

      const response = await post(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': sessionId }
      );

      const body = await bodyOf(response);
      const workspace = JSON.parse(body.result.content[0].text);
      expect(workspace.panels[app.defaultPanelId]).toBeDefined();
    });

    it('keeps two sessions apart', async () => {
      const first = await openSession();
      const second = await openSession();

      expect(first).not.toBe(second);
      for (const sessionId of [first, second]) {
        const response = await post(
          { jsonrpc: '2.0', id: 4, method: 'tools/list' },
          { 'mcp-session-id': sessionId }
        );
        expect(response.status).toBe(200);
      }
    });

    it('closes a session on DELETE, and stops serving it', async () => {
      const sessionId = await openSession();

      const deleted = await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'DELETE',
          headers: { 'mcp-session-id': sessionId }
        })
      );
      expect(deleted.status).toBeLessThan(300);

      const after = await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'GET',
          headers: { 'mcp-session-id': sessionId }
        })
      );
      expect(after.status).toBe(404);
    });

    it('runs the stale-session sweep only while a session exists', async () => {
      closeAllSessions();
      expect(sessionSweepRunning()).toBe(false);
      await openSession();
      expect(sessionSweepRunning()).toBe(true);
      closeAllSessions();
      expect(sessionSweepRunning()).toBe(false);
    });

    const deleteSession = (sessionId: string) =>
      handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'DELETE',
          headers: { 'mcp-session-id': sessionId }
        })
      );

    it('the sweep runs while one session remains, and stops with the last DELETE', async () => {
      closeAllSessions();
      const first = await openSession();
      const second = await openSession();
      expect((await deleteSession(first)).status).toBeLessThan(300);
      expect(sessionSweepRunning()).toBe(true);
      expect((await deleteSession(second)).status).toBeLessThan(300);
      expect(sessionSweepRunning()).toBe(false);
    });

    it('two sessions start one sweep timer', async () => {
      closeAllSessions();
      const timers = spyOn(globalThis, 'setInterval');
      try {
        await openSession();
        await openSession();
        const sweeps = timers.mock.calls.filter(([, ms]) => ms === 5 * 60 * 1000);
        expect(sweeps).toHaveLength(1);
      } finally {
        timers.mockRestore();
        closeAllSessions();
      }
    });

    it('a recovered session starts the sweep', async () => {
      closeAllSessions();
      const response = await post(
        {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': 'a-session-from-a-previous-life' }
      );
      expect(response.status).toBe(200);
      expect(sessionSweepRunning()).toBe(true);
      closeAllSessions();
    });

    it('an expired session closes its transport, and the sweep stops', async () => {
      closeAllSessions();
      const timers = spyOn(globalThis, 'setInterval');
      const closes = spyOn(WebStandardStreamableHTTPServerTransport.prototype, 'close');
      let now: ReturnType<typeof spyOn> | undefined;
      try {
        await openSession();
        const sweep = timers.mock.calls.find(([, ms]) => ms === 5 * 60 * 1000)?.[0] as
          | (() => void)
          | undefined;
        expect(sweep).toBeFunction();
        const later = Date.now() + 5 * 60 * 60 * 1000;
        now = spyOn(Date, 'now').mockReturnValue(later);
        closes.mockClear();
        sweep?.();
        expect(getActiveSessionCount()).toBe(0);
        expect(closes).toHaveBeenCalledTimes(1);
        expect(sessionSweepRunning()).toBe(false);
      } finally {
        now?.mockRestore();
        closes.mockRestore();
        timers.mockRestore();
        closeAllSessions();
      }
    });

    it('a handshake that ends after AI access stopped is refused', async () => {
      closeAllSessions();
      const handle = WebStandardStreamableHTTPServerTransport.prototype.handleRequest;
      let stopped = false;
      const spy = spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        'handleRequest'
      ).mockImplementation(function (this: WebStandardStreamableHTTPServerTransport, ...args) {
        // The listener stops while the first handshake is in flight.
        if (!stopped) {
          stopped = true;
          closeAllSessions();
        }
        return handle.apply(this, args as never);
      });
      try {
        const response = await post(INIT_BODY);
        expect(response.status).toBe(503);
        expect(getActiveSessionCount()).toBe(0);
        expect(sessionSweepRunning()).toBe(false);
      } finally {
        spy.mockRestore();
      }
      // A handshake that starts after the stop is the next generation's, and it is served.
      await openSession();
      expect(getActiveSessionCount()).toBe(1);
      closeAllSessions();
    });

    /**
     * The recovery path that keeps a client working after its session has gone — the sidecar
     * restarted, or the TTL swept it. The transport runs a synthetic handshake and forwards the
     * original call, so the client never sees the gap.
     */
    it('recovers a tool call that names a session it no longer has', async () => {
      const response = await post(
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': 'a-session-from-a-previous-life' }
      );

      expect(response.status).toBe(200);
      const body = await bodyOf(response);
      expect(body.result.content[0].text).toContain('panels');
    });

    /**
     * The synthetic handshake asks for the version the client's request names; with no header, the
     * default negotiated version the spec says to assume. A version the SDK does not support is
     * answered 400 before any handshake.
     */
    it('recovers with the protocol version the client speaks', async () => {
      const asked: string[] = [];
      const handle = WebStandardStreamableHTTPServerTransport.prototype.handleRequest;
      const spy = spyOn(
        WebStandardStreamableHTTPServerTransport.prototype,
        'handleRequest'
      ).mockImplementation(async function (this: unknown, request: Request, ...rest: unknown[]) {
        const body = await request
          .clone()
          .text()
          .catch(() => '');
        if (body.includes('"auto-recovery"')) asked.push(JSON.parse(body).params.protocolVersion);
        return (handle as (...args: unknown[]) => Promise<Response>).call(this, request, ...rest);
      } as never);
      try {
        const older = SUPPORTED_PROTOCOL_VERSIONS.find((v) => v !== LATEST_PROTOCOL_VERSION);
        if (older === undefined) throw new Error('the SDK supports one protocol version only');
        const call = {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        };
        for (const header of [older, undefined, '1999-01-01']) {
          const response = await post(call, header ? { 'mcp-protocol-version': header } : {});
          expect(response.status).toBe(header === '1999-01-01' ? 400 : 200);
        }
        expect(asked).toEqual([older, DEFAULT_NEGOTIATED_PROTOCOL_VERSION]);
      } finally {
        spy.mockRestore();
      }
    });

    /**
     * A stale session ID with a version the SDK does not support made a recovered session: it was
     * registered, counted toward the cap and recorded as a `session_init` success, and then the
     * forwarded request answered 400.
     */
    it('makes no session for a stale ID with an unsupported protocol version', async () => {
      await app.mcpModels.mcpActivityModel.clear();
      const sessions = getActiveSessionCount();
      const response = await post(
        {
          jsonrpc: '2.0',
          id: 14,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': 'a-session-that-died', 'mcp-protocol-version': '1999-01-01' }
      );

      expect(response.status).toBe(400);
      const body = await bodyOf(response);
      expect(body.error.message).toContain('Unsupported protocol version: 1999-01-01');
      expect(response.headers.get('mcp-session-id')).toBeNull();
      expect(getActiveSessionCount()).toBe(sessions);
      const trail = await app.mcpModels.mcpActivityModel.list();
      expect(trail.filter((entry) => entry.type === 'session_init')).toEqual([]);
      // The refusal keeps its trail row, as the SDK's own 400 did.
      expect(trail.map((entry) => [entry.type, entry.outcome, entry.toolName])).toEqual([
        ['tool_call', 'error', 'workspace_get']
      ]);
    });

    /**
     * A 1.x tool name that 2.0 removed is answered here with the 2.0 tools that carry it and the
     * guide, runs nothing, and leaves an AI Activity row.
     */
    it('answers a removed 1.x tool name with its 2.0 name and the guide', async () => {
      await app.mcpModels.mcpActivityModel.clear();
      const sessions = getActiveSessionCount();
      const response = await post({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'execute_query', arguments: { connectionId: 'x', dbName: 'y', code: '1' } }
      });

      expect(response.status).toBe(200);
      const body = await bodyOf(response);
      expect(body.id).toBe(11);
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toContain('"query_execute"');
      expect(body.result.content[0].text).toContain(
        'https://monghoul.com/docs/reference/mcp-2-migration/'
      );
      expect(getActiveSessionCount()).toBe(sessions);
      const [row] = await app.mcpModels.mcpActivityModel.list({ limit: 10 });
      expect(row).toMatchObject({ toolName: 'execute_query', outcome: 'error' });
      expect(row?.error).toContain('"query_execute"');
    });

    it('leaves a name both versions share, and a 2.0 name, to the server', async () => {
      const shared = await bodyOf(
        await post({
          jsonrpc: '2.0',
          id: 12,
          method: 'tools/call',
          params: { name: 'discover_tools', arguments: {} }
        })
      );
      expect(shared.result.content[0].text).not.toContain('1.x tool name');
      const current = await bodyOf(
        await post({
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        })
      );
      expect(current.result.content[0].text).toContain('panels');
    });

    it('recovers a tool call that carries no session at all', async () => {
      const response = await post({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'workspace_get', arguments: {} }
      });

      expect(response.status).toBe(200);
      const body = await bodyOf(response);
      expect(body.result.content[0].text).toContain('panels');
    });

    /**
     * What recovery does NOT restore: the tool set. A recovered session is a brand-new
     * `MCPServer`, so only the essentials are live and anything the client had turned on with
     * `enable_tools` comes back "disabled" — the call is answered rather than dropped, which is
     * the difference that matters, but the client has to enable its tools again. See
     * `.wiki/pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md`.
     */
    it('gives a recovered session the essentials only', async () => {
      const response = await post(
        {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'theme_list', arguments: {} }
        },
        { 'mcp-session-id': 'gone' }
      );

      expect(response.status).toBe(200);
      const body = await bodyOf(response);
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toContain('Tool theme_list disabled');
    });
  });

  // Shutdown

  /**
   * Stopping `Bun.serve` does not stop this module: the session map, the per-session keepalive
   * intervals and the session counter all live here, so without this a disable-then-enable would
   * leave the intervals firing at a server nobody can reach and the "N clients connected" chip
   * counting sessions that are gone. `stopMCPHttpServer` calls this.
   */
  // Client identity

  /**
   * `clientInfo` rides the `initialize` params, which this layer is already parsing to recognise
   * the handshake — so capturing it is one property access and no SDK import on a path kept off
   * the boot graph.
   *
   * It is SELF-REPORTED. Everything here treats it as a label: it is sanitised on the way in, it
   * never becomes an authorisation, and a client that sends none is a session like any other.
   */
  describe('client identity', () => {
    const initWith = (clientInfo: unknown) => ({
      jsonrpc: '2.0',
      id: 11,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo }
    });

    it('registers the name and version a client claims', async () => {
      const sessionId = await openSession();

      const session = listActiveSessions().find((s) => s.sessionId === sessionId);
      expect(session?.clientName).toBe('test');
      expect(session?.clientVersion).toBe('1.0.0');
      expect(session?.connectedAt).toBeNumber();
    });

    it('trims and caps what the client sent', async () => {
      const response = await post(initWith({ name: `  ${'n'.repeat(200)}  `, version: '  9.9  ' }));
      const sessionId = response.headers.get('mcp-session-id')!;

      const session = listActiveSessions().find((s) => s.sessionId === sessionId);
      expect(session?.clientName).toHaveLength(64);
      expect(session?.clientVersion).toBe('9.9');
    });

    /**
     * A session with nothing to name is still a session. It cannot arrive by OMITTING
     * `clientInfo` — the SDK's `initialize` schema requires it and refuses the handshake outright
     * — so the way in is a name that is technically a string and says nothing. `undefined`, not
     * `''`: an empty label would print as a gap where a name should be.
     */
    it('treats a blank name as no name, and still registers the session', async () => {
      const response = await post(initWith({ name: '   ', version: '1.0.0' }));
      const sessionId = response.headers.get('mcp-session-id')!;

      const session = listActiveSessions().find((s) => s.sessionId === sessionId);
      expect(session).toBeDefined();
      expect(session?.clientName).toBeUndefined();
      expect(session?.clientVersion).toBe('1.0.0');
    });

    /** The SDK will not mint a session for a handshake it cannot parse, so neither do we. */
    it('registers nothing for a handshake the SDK refuses', async () => {
      const before = listActiveSessions().length;

      const response = await post(initWith({ name: { evil: true }, version: 7 }));

      expect(response.headers.get('mcp-session-id')).toBeNull();
      expect(listActiveSessions()).toHaveLength(before);
    });

    /**
     * The auto-recovery handshake is one WE synthesise for a client that sent a tool call without
     * a live session. Its `clientInfo` describes this code, not the caller, so stamping it onto a
     * row would attribute the call to nobody — the honest answer is no name.
     */
    it('attributes nothing to a session it recovered on the caller behalf', async () => {
      const response = await post(
        {
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': 'a-session-that-died' }
      );
      expect(response.status).toBe(200);

      const recovered = listActiveSessions().find((s) => s.clientName === 'auto-recovery');
      expect(recovered).toBeUndefined();
      const init = (await app.mcpModels.mcpActivityModel.list()).find(
        (entry) => entry.type === 'session_init'
      );
      expect(init?.clientName).toBeUndefined();
    });

    it('drops a session from the registry when it closes', async () => {
      const sessionId = await openSession();
      expect(listActiveSessions().some((s) => s.sessionId === sessionId)).toBe(true);

      await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'DELETE',
          headers: { 'mcp-session-id': sessionId }
        })
      );

      expect(listActiveSessions().some((s) => s.sessionId === sessionId)).toBe(false);
    });
  });

  /**
   * *"3 assistants connected"* on a machine with one attached: a session is registered until it
   * is DELETEd or its four-hour TTL sweeps it, and assistants do not send DELETE — they are quit
   * and relaunched — so the map held one entry per launch. What ends with the client is its GET
   * notification stream, so the transport reads that stream through and reports both of its
   * endings to the registry.
   */
  describe('the notification stream as the liveness signal', () => {
    /** Open the standalone SSE channel a real client holds for the length of its session. */
    const openStream = (sessionId: string) =>
      handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'GET',
          headers: { Accept: 'text/event-stream', 'mcp-session-id': sessionId }
        })
      );

    it('drops a session from the connected list when the client abandons its stream', async () => {
      const sessionId = await openSession();
      const stream = await openStream(sessionId);
      expect(stream.headers.get('content-type')).toContain('text/event-stream');
      expect(listActiveSessions().some((s) => s.sessionId === sessionId)).toBe(true);

      // What the runtime does to the body when the socket drops.
      await stream.body!.cancel();

      expect(listActiveSessions().some((s) => s.sessionId === sessionId)).toBe(false);
      // Registered, not connected — the id keeps its trust and can pick the stream back up.
      const reopened = await openStream(sessionId);
      expect(reopened.status).toBe(200);
      expect(listActiveSessions().some((s) => s.sessionId === sessionId)).toBe(true);
      await reopened.body!.cancel();
    });

    /** A DELETE has already unregistered the session; there is no stream left to follow. */
    it('leaves a DELETE to close the session as it always has', async () => {
      const sessionId = await openSession();
      await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'DELETE',
          headers: { 'mcp-session-id': sessionId }
        })
      );
      expect(listActiveSessions().some((s) => s.sessionId === sessionId)).toBe(false);
    });
  });

  describe('closing the listener', () => {
    it('drops every live session and takes the counter back to zero', async () => {
      await openSession();
      const second = await openSession();
      expect(getActiveSessionCount()).toBeGreaterThan(0);

      closeAllSessions();

      expect(getActiveSessionCount()).toBe(0);
      const after = await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'GET',
          headers: { 'mcp-session-id': second }
        })
      );
      expect(after.status).toBe(404);
    });
  });

  // Audit trail

  /**
   * The transport records ONE thing: the handshake. Tool calls are recorded by the wrapper in
   * `mcpServer.ts`, which is the only layer that can see whether the tool itself failed: this one
   * answers 200 either way, and reading the status code here would paint a failed call green.
   * `mcpActivityAudit.integration.test.ts` owns the tool half.
   */
  describe('the audit trail', () => {
    const trail = () => app.mcpModels.mcpActivityModel.list();

    it('records the handshake as a session_init, naming the client that made it', async () => {
      await openSession();

      const init = (await trail()).find((entry) => entry.type === 'session_init');
      expect(init?.outcome).toBe('success');
      expect(init?.durationMs).toBeNumber();
      expect(init?.clientName).toBe('test');
      expect(init?.clientVersion).toBe('1.0.0');
    });

    it('records a tool call by name, with the session it came in on', async () => {
      const sessionId = await openSession();

      await post(
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': sessionId }
      );

      const call = (await trail()).find((entry) => entry.type === 'tool_call');
      expect(call?.toolName).toBe('workspace_get');
      expect(call?.sessionId).toBe(sessionId);
      expect(call?.outcome).toBe('success');
      // Denormalised at write from the session registry, so the row still says who asked once the
      // session has gone — a session id names nothing after that.
      expect(call?.clientName).toBe('test');
    });

    it('records nothing for a request the gate turned away', async () => {
      await post(INIT_BODY, {}, '?token=wrong');

      expect(await trail()).toEqual([]);
    });

    it('records nothing for a request that is neither an init nor a tool call', async () => {
      const sessionId = await openSession();
      await app.mcpModels.mcpActivityModel.clear();

      await post({ jsonrpc: '2.0', id: 8, method: 'tools/list' }, { 'mcp-session-id': sessionId });

      expect(await trail()).toEqual([]);
    });

    it('survives a POST body that is not JSON', async () => {
      const response = await handleMCPRequest(
        deps,
        new Request(`${URL_BASE}?token=${token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: 'not json at all'
        })
      );

      // The body sniff is best-effort; the request still reaches the transport.
      expect(response.status).toBeGreaterThanOrEqual(200);
      // It carried no session, so the recovery path minted one, and a session that exists is one
      // the trail records, or the session chip and the audit disagree about who is connected.
      //
      // The unparseable frame writes a row of its own: it reaches no handler, so the tool wrapper
      // that writes the audit trail never runs, and without this row a user who saw the assistant
      // report a failure would find nothing to match it against. The transport records it from the
      // JSON-RPC `error` member, which only a request no handler answered can carry.
      const rows = await trail();
      expect(rows.map((entry) => entry.type)).toEqual(['session_init', 'tool_call']);

      const refused = rows.find((entry) => entry.type === 'tool_call');
      expect(refused?.outcome).toBe('error');
      expect(refused?.error).toContain('Refused before it ran');
      // Nothing was parseable, so there is no method to name and the row does not invent one.
      expect(refused?.toolName ?? '').toBe('');
    });

    /** The recovery handshake is a session too: the counter and the trail have to agree. */
    it('records the session the recovery path mints for a call that lost its own', async () => {
      await post(
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: {} }
        },
        { 'mcp-session-id': 'a-session-from-a-previous-life' }
      );

      const rows = await trail();
      expect(rows.filter((entry) => entry.type === 'session_init')).toHaveLength(1);
      expect(rows.find((entry) => entry.type === 'tool_call')?.toolName).toBe('workspace_get');
    });
  });

  /**
   * The SDK bounds what one POST may carry: 4 MiB of body and 100 messages in a batch (SDK 1.30.1
   * and later, `server/requestBody.js`). The transport passes the raw `Request` on, so the SDK's
   * own reader applies the bound and no tool handler runs.
   */
  describe("the SDK's request bounds", () => {
    const trail = () => app.mcpModels.mcpActivityModel.list();
    const SDK_MAX_BODY_BYTES = 4 * 1024 * 1024;

    it('rejects a request body over the SDK bound before any tool runs', async () => {
      const sessionId = await openSession();
      await app.mcpModels.mcpActivityModel.clear();

      const response = await post(
        {
          jsonrpc: '2.0',
          id: 21,
          method: 'tools/call',
          params: { name: 'workspace_get', arguments: { pad: 'x'.repeat(SDK_MAX_BODY_BYTES) } }
        },
        { 'mcp-session-id': sessionId }
      );

      expect(response.status).toBe(413);
      expect((await bodyOf(response)).error.message).toContain('Payload Too Large');
      // The only row is the transport's own refusal: the tool wrapper, which writes a row for
      // every call it runs, never ran.
      const rows = await trail();
      expect(rows.map((entry) => [entry.type, entry.toolName, entry.outcome])).toEqual([
        ['tool_call', 'workspace_get', 'error']
      ]);
      expect(rows[0]?.error).toContain('Refused before it ran');
    });

    it('rejects a batch of more than 100 messages before any tool runs', async () => {
      const sessionId = await openSession();
      await app.mcpModels.mcpActivityModel.clear();

      const batch = Array.from({ length: 101 }, (_, i) => ({
        jsonrpc: '2.0',
        id: 100 + i,
        method: 'tools/call',
        params: { name: 'workspace_get', arguments: {} }
      }));
      const response = await post(batch, { 'mcp-session-id': sessionId });

      expect(response.status).toBe(400);
      expect((await bodyOf(response)).error.message).toContain('Batch must not exceed 100');
      const rows = await trail();
      expect(rows.map((entry) => [entry.type, entry.outcome])).toEqual([['tool_call', 'error']]);
    });
  });

  // The standalone GET notification stream

  /**
   * Where the hold-window progress ping goes, over the transport that actually ships.
   *
   * `approvalFlow.integration.test.ts` proves the ping is SENT — it watches for it through
   * `InMemoryTransport`, which hands every notification to the client on one channel. That is
   * exactly the property the real transport does not have: `enableJsonResponse: true` makes
   * `send()` DROP a notification carrying a `relatedRequestId` (the JSON branch never writes it,
   * and a notification is not a response, so nothing else picks it up), while one without a
   * request id goes to the standalone GET stream — and to nowhere at all if that stream is not
   * open. So the in-memory case would stay green if `mcpServer.ts`'s `notify` grew a
   * `relatedRequestId`, and the user-visible symptom would be an assistant sitting in silence
   * through a held approval.
   *
   * These two cases pin both halves of that: it arrives on the GET stream, and it arrives only
   * when the client asked for progress.
   */
  describe('the hold-window progress ping', () => {
    /** Everything a held approval needs: a slow hold, a fast ping, and a tool that asks. */
    async function armHeldApproval(): Promise<{ sessionId: string; connectionId: string }> {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
      setEnv('MONGHOUL_MCP_PROGRESS_MS', '100');
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
      });
      const connectionId = seedConnection(app, {
        name: 'doomed',
        uri: 'mongodb://localhost:27025'
      });
      const sessionId = await openSession();
      // Lazy exposure is the default, and `profile_delete` is not an essential.
      await post(
        {
          jsonrpc: '2.0',
          id: 20,
          method: 'tools/call',
          params: { name: 'enable_tools', arguments: { categories: ['*'] } }
        },
        { 'mcp-session-id': sessionId }
      );
      return { sessionId, connectionId };
    }

    /** Answer whatever is waiting, so the held call settles rather than running out the file. */
    async function drainApprovals(): Promise<void> {
      for (const approval of await app.caller.mcp.listPendingApprovals()) {
        await app.caller.mcp
          .resolveApproval({ approvalId: approval.id, decision: 'rejected' })
          .catch(() => {});
      }
    }

    it('reaches the standalone GET stream while the call is still held', async () => {
      const { sessionId, connectionId } = await armHeldApproval();
      const stream = await openNotificationStream(sessionId);

      // NOT awaited: the point is that the ping arrives while this is still in flight.
      const call = post(
        {
          jsonrpc: '2.0',
          id: 21,
          method: 'tools/call',
          params: {
            name: 'profile_delete',
            arguments: { connectionId },
            _meta: { progressToken: 'ping-me' }
          }
        },
        { 'mcp-session-id': sessionId }
      );

      const ping = await stream.waitFor((m) => m.method === 'notifications/progress');
      expect(ping.params.progressToken).toBe('ping-me');
      // The ping is a heartbeat for the client, so it has to name what is being waited on.
      expect(ping.params.message).toContain('profile_delete');
      expect(ping.params.message).toContain('operation_get');
      // No request id: that is what routes it here rather than into the dropped JSON branch.
      expect(ping.id).toBeUndefined();

      await drainApprovals();
      await call;
      await stream.close();
    });

    it('sends nothing when the client did not ask for progress', async () => {
      const { sessionId, connectionId } = await armHeldApproval();
      const stream = await openNotificationStream(sessionId);

      const call = post(
        {
          jsonrpc: '2.0',
          id: 22,
          method: 'tools/call',
          // No `_meta.progressToken` — an unsolicited progress notification violates the spec.
          params: { name: 'profile_delete', arguments: { connectionId } }
        },
        { 'mcp-session-id': sessionId }
      );

      // Long enough for several ticks of the 100ms ping interval to have fired if it were armed.
      const timedOut = await rejection(
        stream.waitFor((m) => m.method === 'notifications/progress', 1000)
      );
      expect(timedOut.message).toContain('No matching frame');
      // Named, so a future failure says what DID arrive rather than only that the ping did not.
      expect(stream.seen.filter((m) => m.method === 'notifications/progress')).toEqual([]);

      await drainApprovals();
      await call;
      await stream.close();
    });
  });
});
