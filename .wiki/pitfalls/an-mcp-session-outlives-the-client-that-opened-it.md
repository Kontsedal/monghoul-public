---
title: An MCP session outlives the client that opened it, so counting sessions counts launches
type: pitfall
covers:
  - src/sidecar/mcp/transport/mcpSessionRegistry.ts @eb6b07df6f66
  - src/sidecar/mcp/transport/transport.ts @5ae2a6cca50a
  - src/shared/mcp/mcpSessions.ts @dd4383b9a7f1
edges:
  - {type: uses, target: ../modules/mcp.md}
  - {type: related, target: mcp-lazy-tools-not-callable-in-claude-code.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/transport/__tests__/mcpSessionRegistry.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/mcp/transport/transport.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# An MCP session outlives the client that opened it, so counting sessions counts launches

The app shows how many AI assistants are connected to its MCP server. This page says why that number
comes from open streams and not from the list of sessions. Read it before you change the count or
the session lifetime.

## Symptom of a wrong count

The AI Activity drawer, the AI Access header and the status bar all say *"3 assistants connected"*
on a machine with one assistant attached. Restarting the assistant makes it four.

## The cause: nothing tells the server that the client left

A session enters `mcpSessionRegistry` on `initialize`, or on the first request that names a session
the server does not know. It leaves on three events:

- `onsessionclosed`, which the SDK fires for an explicit `DELETE /mcp`, and
- the TTL sweep in `transport.ts`, `SESSION_TTL_MS` after the session's last request, which is
  **four hours**. The sweep timer runs only while a session exists. An expired session closes its
  transport.
- `closeAllSessions`, when the user turns AI access off.

Real clients rarely send the `DELETE`: an assistant is quit, restarted or reloaded without a word.
So the map gains one entry per launch and keeps it for four idle hours. A count of the sessions
reports *launches in the last four hours* under the word *connected*.

These look like they could detect it, and cannot:

- **The 3-minute keepalive.** `sendToolListChanged()` is delivered on the standalone SSE stream, and
  the SDK **returns silently** when that stream is gone rather than throwing (its `send` checks
  `_streamMapping.get(_standaloneSseStreamId) === undefined` and returns). A dead session's beat is
  indistinguishable from a live one's.
- **`lastActivity`.** It moves on requests, and an attached-but-idle assistant makes none. A lower
  TTL would drop assistants that are there.
- **`transport.close()` / `transport.onclose`.** Both report that the app shut the transport down,
  not that the client went away.

## The rule: follow the notification stream, not the session record

What ends with the client is the **GET SSE stream** it holds open for the length of the
session: the runtime cancels the response body when the socket drops. `transport.ts` wraps that
body in a pass-through `ReadableStream` (`trackNotificationStream`). It reports each of its endings
(`done`, `cancel` or a read error) to the registry, which keeps `streamOpen` / `streamSeen` per session.

`isConnected` is then: the stream is open, **or** it has never been opened and the session was
active inside `NO_STREAM_GRACE_MS` (5 min). The second clause is for a client that only POSTs: a
script, or a real client in the gap between `initialize` and the GET that follows it.

This keeps two properties on purpose:

- **The session is not deleted.** `forgetSessionTrust` would fire with it, so a client that merely
  reloaded would have to re-approve everything the user had already granted it. It stops *counting*;
  a reconnected stream picks it straight back up.
- **`getSessionClient` still answers for a non-counted session.** It stamps a client name onto an
  audit row at write time, and a call arriving over a session this module would not count is still a
  call that happened.

## The general shape

**Registered is not connected, and a registry that cannot tell the two apart will report the
first while its label promises the second.** Any presence count built on "we saw them arrive and
have not seen them leave" is a count of arrivals, because the leave event is the one nobody sends.
Bind the count to something the peer has to actively hold, here an open stream, and let the
record outlive it.
