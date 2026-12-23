---
title: MCP transport (the HTTP listener, sessions, the token and the MCP stop)
type: module
covers:
  - src/sidecar/mcp/transport/mcpHttpHost.ts @d92c3d77257a
  - src/sidecar/mcp/transport/transport.ts @5ae2a6cca50a
  - src/sidecar/mcp/transport/mcpCors.ts @167e21a3cd6f
  - src/sidecar/mcp/transport/mcpSessionRegistry.ts @eb6b07df6f66
  - src/sidecar/mcp/transport/transportGeneration.ts @baa0d22aa3e1
  - src/sidecar/mcp/activity/mcpActivityContext.ts @b23fe3a88a0b
  - src/sidecar/mcp/access/sessionTrust.ts @570c43a5c530
  - src/sidecar/mcp/access/mcpSettings.ts @9838bce41814
  - src/sidecar/mcp/access/mcpSettingsRepository.ts @493d2e55d858
  - src/sidecar/mcp/tools/schemaTools.ts @bd75e0be8bd1
  - src/sidecar/mcp/tools/replicaTools.ts @993d9b1efbe1
  - src/sidecar/operations/operationsModel.ts @3aee12b4bdb9
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
edges:
  - {type: uses, target: mcp.md}
  - {type: related, target: mcp-gate.md}
  - {type: related, target: ../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md}
  - {type: related, target: ../pitfalls/an-mcp-session-outlives-the-client-that-opened-it.md}
  - {type: related, target: ../entities/OperationsModel.md}
  - {type: documented-in, target: ../decisions/sidecar-auth-token.md}
  - {type: documented-in, target: ../decisions/secrets-key-in-os-keychain.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/transport/__tests__/mcpHttpHost.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/mcpListener.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/transport/__tests__/mcpCors.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/transport/__tests__/mcpSessionRegistry.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/transport/__tests__/transportGeneration.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/mcpTokenAtRest.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# MCP transport

This page covers how an AI client reaches the MCP server: the HTTP listener on its own port, the
checks on each request and the sessions. It also covers the SSE heartbeat, the bearer token, and
what an MCP stop ends. Read it when a client cannot connect, loses its session or does not see a
tool. What happens to a tool call after the transport is on [mcp-gate](mcp-gate.md).

The trap: the SSE heartbeat must stay below Bun's idle timeout. When the stream idle-closes, the
client misses `notifications/tools/list_changed`, and a tool that `enable_tools` loaded stays
uncallable.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/mcp/transport/mcpHttpHost.ts` | `MCPHttpHost`: `start`, `stop`, `applySettings`, the bound port and the URL. |
| `src/sidecar/mcp/transport/transport.ts` | `handleMCPRequest`, the session map, the sweep, the keepalive, `mcpServeOptions`, `closeAllSessions`. |
| `src/sidecar/mcp/transport/mcpCors.ts` | `isAllowedMCPOrigin` and `buildMCPCorsHeaders`. |
| `src/sidecar/mcp/transport/mcpSessionRegistry.ts` | Which AI clients are attached, for the session chip. It imports no SDK. |
| `src/sidecar/mcp/transport/transportGeneration.ts` | The generation counter: start, current, end. It imports no SDK. |
| `src/sidecar/mcp/activity/mcpActivityContext.ts` | The call's `AsyncLocalStorage` store and `toolRunOwner(sessionId)`. |
| `src/sidecar/mcp/access/mcpSettings.ts` | `MCPSettingsManager`: `init`, `get`, `save`, `regenerateToken`. |
| `src/sidecar/mcp/access/mcpSettingsRepository.ts` | The settings row, the token's encryption and the defaults. |

## The listener

- `MCPHttpHost.start` binds `127.0.0.1` only (`MCP_HOSTNAME`). The port is fixed by the user, so
  a bind on every interface would put the server on each network the machine joins.
- It binds the saved port first. When that port is taken, it binds a port the OS gives. It does
  not write that port back, so a pinned port stays the user's choice and the settings panel can
  show the conflict (`port` against `activePort`).
- A failure to bind both leaves `enabled` on, the user's choice, and `MCPHttpHost.state()` answers
  `failed` with the reason. `mcp.getSettings` reports it as `server`, so the AI Access settings,
  the status-bar pill and the AI panel say "AI access could not start", with the reason in the settings. `mcp.restartServer` is the
  Retry: it starts the server again with the stored settings. A toast says it too.
- `state()` is `starting` while the server is on with no listener and no failure: the boot starts
  it after the app is ready, and a settings change restarts it.
- Both `Bun.serve` calls take `mcpServeOptions`, so the body cap and the idle timeout cannot
  differ between them. The idle timeout is 255 seconds, the most Bun allows.
- The body cap is 8 MiB (`MCP_MAX_REQUEST_BODY_BYTES`). The transport reads a copy of each POST
  body before the SDK, so Bun's default of 128 MiB would let a client make the sidecar hold that
  much. Bun answers a plain 413 above 8 MiB. A body between 4 and 8 MiB reaches the SDK, which
  answers its JSON 413 and leaves an audit row.
- An `OPTIONS` request gets the CORS headers only. A request before `setDependencies` gets 503.

## The checks on each request

`handleMCPRequest` runs these checks in this order:

1. An `Origin` that is not loopback over http or https, and not `tauri:`, gets 403. The origin
   `null` is refused. A request with no `Origin` comes from a client that is not a browser, and
   passes.
2. The token comes from `Authorization: Bearer` or from `?token=` (`extractToken`). It is compared
   in constant time with `timingSafeEqualStr`. A missing or wrong token gets 401.
3. A disabled server gets 403 "MCP server is disabled".

- The allow-origin header is sent only for an allowed origin, never as `*`.
- The transport records a handshake (`session_init`), a JSON-RPC `error` that no handler saw
  (`recordProtocolError`) and a call of a removed 1.x tool name, which it answers itself. Any other
  per-tool row is the wrapper's, because a tool that fails answers HTTP 200 with `isError: true`.

## Sessions

- Each session has its own `MCPServer` from `createMCPServer`, so the tools a client enabled are
  that session's only.
- A session expires after 4 hours with no request (`SESSION_TTL_MS`). The sweep runs every 5
  minutes, and only while a session exists. The first session starts it and the last one stops it.
- The server holds 50 sessions at most (`MAX_SESSIONS`). A new session past that gets 429.
- A POST with an unknown session ID, or with none, gets a new session with a synthetic
  `initialize`. A GET or DELETE with an unknown one gets 404.
  `recoveryProtocolVersion` takes the client's `mcp-protocol-version` header when the SDK
  supports it, and the default negotiated version when the header is absent.
- A header the SDK does not support gets the SDK's 400 from `unsupportedProtocolVersion` before
  the handshake. It registers no session, counts toward no cap and records no `session_init`.
- `mcpSessionRegistry.ts` follows the client's GET notification stream to learn when the client
  is gone, because clients rarely send `DELETE`. The client's name is a label from the handshake,
  and nothing authorises on it. See the
  [session pitfall](../pitfalls/an-mcp-session-outlives-the-client-that-opened-it.md).
- A session end clears that session's trust (`forgetSessionTrust`).

## The SSE heartbeat

- Each session sends `tools/list_changed` every 180 seconds (`MCP_SSE_KEEPALIVE_MS`, a constant,
  not an environment variable). Bun closes an idle stream after 255 seconds, and a client does
  not reopen it promptly, so a change sent after the close is lost.
- The heartbeat also makes the client read `tools/list` again, so a missed enable or disable
  heals within one interval.
- The gate's progress notifications carry no `relatedRequestId`. With `enableJsonResponse: true`
  the SDK drops a notification that has one, so the notification goes to the GET stream instead.
- See the [lazy tools pitfall](../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md).

## Start and stop

- `app.ts` builds the tool context (`mcpDependencies`) after `SERVER_READY`, and starts the
  listener only when MCP is enabled. This way the renderer does not wait for the second port.
- `MCPHttpHost.start` loads `transport.ts` with a dynamic `import()`. The SDK and the tool modules
  are slow to load, and MCP is off by default. `stop` counts up `stops`, and a start that a stop or
  another start overtook during that import binds nothing.
- `mcp.updateSettings` restarts the listener only when its input holds `enabled` or `port`. The policy,
  the scope and the args mode are read per call, and a restart would drop every session.
- Turning MCP off expires every pending approval first (`expireAll('mcp_disabled')`), because the
  transport stops answering the assistant.
- `closeAllSessions` closes each session's transport and keepalive. It also counts a session
  generation. A handshake that started before the stop and ends after it gets 503 "AI access
  stopped", and its session is not registered.
- MCP owns no tunnel manager and no pool. A stop closes the listener and the sessions only.

## What an MCP stop ends

Each `MCPHttpHost.start` opens a transport generation. `MCPHttpHost.stop` calls
`endTransportGeneration` before it closes the sessions, and only when the transport was loaded.

- **The call's generation.** `invokeTool` reads `currentTransportGeneration()` on its first line,
  before any await. Therefore a call in flight across a port-change restart belongs to the
  generation it arrived in.
- **Cancelled.** The operations an assistant started with no approval in that generation.
  `OperationsModel.stopByTransportGeneration` stops them with the reason `mcp-stopped`. Their rows
  read "Cancelled because AI access stopped". A disable and a port change both do this. It leaves
  a ClickHouse write that was sent, and a query that can no longer be stopped, to finish.
- **Expired.** The approvals still pending that were asked in that generation
  (`expireGeneration`), decided by `system`.
- **Kept.** The user's runs, the runs the user approved, the shared pooled clients, the tunnels
  and the typed session passwords. An approved call runs under a store with no generation, so its
  run is the user's.
- **Shared.** The pool's connect attempt registers with `shared: true`, so no generation owns it.
  A user who joined an assistant's connect keeps waiting on it after the stop.
- **Late.** A call that registers an operation after its generation ended is cancelled at once
  (`hasTransportGenerationEnded`). Generation 0, before any start in a test app, is open.
- **A disconnect is not a stop.** A session's own disconnect cancels nothing and expires no
  approval.
- **Tools that own an operation.** `mongodb_schema_analyze`, `mongodb_database_stats`,
  `mongodb_collection_stats` and `mongodb_replica_status` run through `runOuterOperation` with
  the owner `toolRunOwner(sessionId)`. An MCP stop, the footer's Cancel, a disconnect and a delete
  or edit of the profile stop them.

## The token

- `MCPSettingsManager.init` makes a token (`nanoid(32)`) on the first run. `regenerateToken`
  makes a new one on request.
- The token is encrypted at rest under the keychain's root key (`MCP_TOKEN_AAD`).
- `save` writes the token column only when the caller sets a token. In a degraded key state the
  read token is `''`, so a save of an unrelated setting would otherwise overwrite the ciphertext
  and lock out every configured client.
- A token this launch cannot decrypt reads with `tokenUnreadable`. `init` does not make a new
  token then, because a keychain missing for one launch would break every client's config. The
  token stays `''`, so each request gets 401 for that launch.
- `save` returns the token that is on disk. A token it could not write comes back `''`.

## How to change the common things

- **Change the heartbeat or the idle timeout.** Keep `MCP_SSE_KEEPALIVE_MS` in `transport.ts`
  below `idleTimeout` in `mcpServeOptions`.
- **Make a tool's work stop with AI access.** Run it through `runOuterOperation` with the owner
  `toolRunOwner(sessionId)`, as `src/sidecar/mcp/tools/schemaTools.ts` does.
- **Change the body cap.** Edit `MCP_MAX_REQUEST_BODY_BYTES`. Keep it above the SDK's 4 MiB, so a
  body the SDK refuses still leaves an audit row.
- **Add a check on each request.** Add it to `handleMCPRequest` after the origin and the token, so
  an unauthenticated caller learns nothing from it.

## Related

- [mcp](mcp.md): the map of the MCP pages
- [mcp-gate](mcp-gate.md): what the wrapper does with a call
- [sidecar-bootstrap](sidecar-bootstrap.md): where `app.ts` starts the listener
- [sidecar-auth-token](../decisions/sidecar-auth-token.md): why the tRPC and MCP ports differ
- [password-storage](password-storage.md): the key under the token
