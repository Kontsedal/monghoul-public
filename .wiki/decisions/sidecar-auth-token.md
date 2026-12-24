---
title: Every call to the sidecar carries a token that lives for one launch
type: decision
covers:
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/platform/httpServer.ts @98f0486ac5ef
  - src/sidecar/platform/hostLines.ts @32fc4ccbaade
  - src/sidecar/mcp/transport/transport.ts @5ae2a6cca50a
  - src/sidecar/mcp/transport/mcpCors.ts @167e21a3cd6f
  - src/sidecar/mcp/transport/mcpHttpHost.ts @d92c3d77257a
edges:
  - {type: related, target: ../modules/sidecar-bootstrap.md}
  - {type: related, target: trpc-over-http-not-tauri-ipc.md}
  - {type: related, target: webview-content-security-policy.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/transport/__tests__/mcpCors.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Every call to the sidecar carries a token that lives for one launch

The renderer talks to the sidecar over HTTP on `127.0.0.1:<random-port>`, and anything on the same
machine can reach that port. So the protection is a secret that the sidecar makes at each launch.
Read this page before you add an HTTP route or change how a request is checked. The trap: a route
that is mounted outside `createHttpServer`'s check is open to every local program.

## The shape

- On startup, `buildTransports` in `app.ts` generates `authToken` with `nanoid(32)`.
- `startApplication()` prints the token to stdout in the `SERVER_READY` JSON line (`serverReadyLine` in `platform/hostLines.ts`). The Tauri shell parses it and forwards it to the renderer when starting the tRPC client.
- `startHttpServer` in `app.ts` hands the token to `createHttpServer` (`platform/httpServer.ts`), which checks it on every `/trpc` request.
- Every `/trpc` request must carry the token in an `Authorization: Bearer <token>` header.
  `bearerToken` reads it. A request with no token, a wrong token or a token only in `?token=`
  gets a 401 `Unauthorized` answer.
- A request whose `Host` is not a loopback name with the server's port gets a 403 before every other
  check (`isLoopbackHost`), which stops DNS rebinding.
- Token comparison is constant-time for equal lengths (`timingSafeEqualStr`). A different length returns at once.
- The renderer's event stream sends the header too. The SSE link reads the stream with the
  `eventsource` package, which runs on `fetch` (`src/renderer/platform/trpcLinks.ts`). The browser's own
  `EventSource` cannot set a header, so it would put the token in the stream's URL.

## Why no token in a URL

A URL is kept where a header is not: in a log line, a proxy, a crash report and the webview's
history. The sidecar logs no request URL, and two tests send a `?token=` probe and check
that it never reaches the log (`src/sidecar/platform/__tests__/httpServer.unit.test.ts`,
`tests/clientIntegration/sidecarTransport.client.integration.test.ts`). Refusing the form keeps a later log line from
leaking it.

## Why

- **Loopback is not private.** Any process on the user's machine can issue `fetch('http://127.0.0.1:<port>/trpc/...')`. Without auth, any local app could read connections, exfiltrate query results, mutate workspaces, etc.
- **Per-launch beats per-install.** A static token in the binary or config would be a forever-shared secret. `nanoid(32)` per launch limits the blast radius to the current session.
- **Constant-time compare blocks timing oracles.** Length-then-byte-XOR with `|=` accumulation means an attacker can't measure how many leading characters they got right.
- **Only `/trpc` takes the token.** Other paths return 404, except the `/host/` routes described below.

## CORS, separately

CORS and the origin check are a **secondary** defense, layered on top:

- `originVerdict` (`platform/httpServer.ts`) answers `allow`, `unmeasured` or `refuse` for each
  `Origin`. No `Origin`, a documented webview origin and, in a source run, a Vite origin are
  allowed. A page on a web host is refused on every platform, with 403 ahead of the token check.
  On Windows every other origin is refused too.
- On macOS and Linux the webview's `Origin` is not measured, so an origin it could send is
  `unmeasured`: served and logged once. That is `null`, a scheme other than `http` and `https`, or
  a page on a loopback or `.localhost` host. Enforcing the documented set there would cost an app
  that cannot reach its sidecar if the set is wrong, found only at the release rehearsal. After the
  header-only token, an `unmeasured` page can do nothing without the token, so the log-only choice
  costs little. The rehearsal reads the logged origin (`RELEASING.md`, step 10).
- The server logs each distinct `Origin` once per run, 20 at most, with the verdict and no URL.
- `buildCorsHeaders` echoes an allowed origin, never `'*'`. A preflight also names `GET`, `POST`
  and the headers the renderer sends. A refused origin and no origin get no
  `Access-Control-Allow-*` header. Every answer carries `Vary: Origin`.

## The MCP server

The optional MCP HTTP server (`MCPHttpHost.start`, `src/sidecar/mcp/transport/mcpHttpHost.ts`) runs
on its own port. Every client Monghoul documents takes a header, and the modal's snippets generate
one. Codex takes it through `http_headers` in its `config.toml`, since `codex mcp add` has no header
flag.

It runs the same three defenses as `/trpc`:

- **`extractToken` + `timingSafeEqualStr`**, so `Authorization: Bearer
  <token>` is the documented way in and `?token=` is the fallback for a client that
  cannot set a header (`handleMCPRequest` in `src/sidecar/mcp/transport/transport.ts`). A URL is
  retained by shell history, a checked-in client config and every proxy on the way; a header is not.
  `/trpc` takes no such fallback. MCP keeps it, because a user's saved AI client config may use it:
  Codex setups from 2.x hold the token in the URL. No snippet generates the query form, and
  `tests/integration/mcp/transport/mcpTokenLog.integration.test.ts` checks that neither form reaches
  the log or the activity trail.
- **An origin allowlist rather than a reflector** (`src/sidecar/mcp/transport/mcpCors.ts`) —
  loopback and the Tauri webview. With no cookies in play, a server that echoes any origin grants a
  browser what `*` grants. The MCP surface is the one where a blind write matters. `/trpc` refuses a
  page on a web host on every platform.
- **A hard 403 on a disallowed origin, ahead of the token check**
  (the first check in `handleMCPRequest`). Header-only CORS is not a gate: a `no-cors` POST still
  RUNS, but the page cannot read the reply. The refusal comes first so the reply cannot be used
  to distinguish "wrong token" from "bad origin".

The browser sets `Origin` and the page cannot change it, so the check can trust it. A client that is
not a browser sends none, so a request with no `Origin` is allowed and needs the token.

If you add HTTP routes that need network-callable auth, prefer to extend the tRPC handler rather
than mounting beside MCP.

A script injected into the renderer holds the token. The webview's Content Security Policy is the
layer for that: see
[webview-content-security-policy](webview-content-security-policy.md).

## How to apply

- Renderer tRPC client setup: the shell hands the renderer the token at startup; never hardcoded.
- Dev tooling: the client-integration harness uses the app's own links, so it sends the header. Standalone Vite takes `?port=` and `?token=` in the page URL, and the renderer then sends the header.
- New HTTP routes on the same server: must run through the auth check + CORS handler in `createHttpServer` (`platform/httpServer.ts`). Adding a route outside that envelope bypasses both. The `/host/` routes are the one deliberate exception: they take the host secret, not the tRPC token, and send no CORS headers.
