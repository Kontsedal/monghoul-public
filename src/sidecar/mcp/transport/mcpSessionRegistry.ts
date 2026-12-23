/**
 * Which AI clients are attached now, and what each calls itself. Its own registry rather than a
 * read of `transport.ts`'s session map, which sits behind the dynamic import that keeps the MCP SDK
 * off the boot path; this module imports only the event bus at runtime. The transport makes every
 * change.
 *
 * A session stays registered until it is deleted or its 4-hour TTL sweeps it, and almost no client
 * deletes, so counting the map would overstate who is connected. `isConnected` reads the client's
 * GET notification stream instead, which ends with the client; a session without one counts as
 * connected only if active within `NO_STREAM_GRACE_MS`. That is for display only:
 * `getSessionClient` answers for any registered session, because it labels audit rows.
 *
 * The names are the client's own unverified claim (`clientInfo`): a label, never an authorisation
 * (see `shared/mcp/mcpSessions.ts`).
 */

import type { MCPClientSession } from '@shared/mcp/mcpSessions';
import { broadcastEvent } from '../../platform/eventBus';

/** A registered session, plus the two things only this module needs to decide it is live. */
interface RegisteredSession extends MCPClientSession {
  /** The client's GET notification stream is open right now. */
  streamOpen: boolean;
  /** It has held one at some point — which is what makes a closed one mean "gone". */
  streamSeen: boolean;
}

const sessions = new Map<string, RegisteredSession>();

/**
 * How long a session with no notification stream counts as connected after its last request.
 *
 * Only reachable by a client that never opens the GET channel, which in practice is a script
 * posting JSON. Generous enough to cover the gap between `initialize` and the GET a real client
 * follows it with, short enough that a script which ran once and left stops being "connected".
 */
const NO_STREAM_GRACE_MS = 5 * 60 * 1000;

function isConnected(session: RegisteredSession, now: number): boolean {
  if (session.streamOpen) return true;
  if (session.streamSeen) return false;
  return now - session.lastActivity < NO_STREAM_GRACE_MS;
}

/** The public shape — the two liveness fields are this module's bookkeeping, not the wire's. */
function toClientSession(session: RegisteredSession): MCPClientSession {
  const { streamOpen: _streamOpen, streamSeen: _streamSeen, ...client } = session;
  return client;
}

export interface MCPSessionOpenedInput {
  sessionId: string;
  /** Already sanitised by the caller — the transport is what sees the raw handshake. */
  clientName?: string;
  clientVersion?: string;
}

export function mcpSessionOpened(input: MCPSessionOpenedInput): void {
  const now = Date.now();
  sessions.set(input.sessionId, {
    sessionId: input.sessionId,
    ...(input.clientName === undefined ? {} : { clientName: input.clientName }),
    ...(input.clientVersion === undefined ? {} : { clientVersion: input.clientVersion }),
    connectedAt: now,
    lastActivity: now,
    streamOpen: false,
    streamSeen: false
  });
  broadcastEvent({ type: 'mcp:sessions-changed' });
}

/**
 * The client opened its GET notification stream — it is here, and stays counted until the stream
 * ends however long it then sits idle.
 */
export function mcpSessionStreamOpened(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session || session.streamOpen) return;
  session.streamOpen = true;
  session.streamSeen = true;
  session.lastActivity = Date.now();
  broadcastEvent({ type: 'mcp:sessions-changed' });
}

/**
 * The stream ended — the client quit, reloaded, or lost the socket. The session is NOT deleted:
 * its `sessionId` may still be trusted (`sessionTrust.ts`) and a client that reconnects the
 * stream picks it straight back up, where a delete would have made it re-approve everything it
 * had already been granted. It simply stops counting as connected.
 */
export function mcpSessionStreamClosed(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session?.streamOpen) return;
  session.streamOpen = false;
  broadcastEvent({ type: 'mcp:sessions-changed' });
}

/** Idempotent, and silent when it knows nothing about the id: a double close changes nothing. */
export function mcpSessionClosed(sessionId: string): void {
  if (!sessions.delete(sessionId)) return;
  broadcastEvent({ type: 'mcp:sessions-changed' });
}

/**
 * Deliberately silent — no event. It fires on every request a live client makes, and broadcasting
 * that would push the renderer to refetch its settings once per tool call.
 */
export function mcpSessionTouched(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (session) session.lastActivity = Date.now();
}

/** Connected clients, not registered sessions — see this module's header. */
export function getActiveSessionCount(): number {
  const now = Date.now();
  let count = 0;
  for (const session of sessions.values()) if (isConnected(session, now)) count++;
  return count;
}

/**
 * The connected clients, oldest connection first so a list of them does not reshuffle as clients
 * come and go. Counted by exactly the rule `getActiveSessionCount` counts by, so the chip and the
 * tooltip beside it cannot disagree.
 */
export function listActiveSessions(): MCPClientSession[] {
  const now = Date.now();
  return [...sessions.values()]
    .filter((session) => isConnected(session, now))
    .sort((a, b) => a.connectedAt - b.connectedAt)
    .map(toClientSession);
}

/**
 * What a session calls itself, for stamping onto an audit row at write time.
 *
 * Denormalised at write like `connection_name` already is — the row has to survive the session
 * that produced it, and a session id alone names nothing once the client has gone.
 */
export function getSessionClient(
  sessionId: string | undefined
): { clientName?: string; clientVersion?: string } | undefined {
  if (!sessionId) return undefined;
  const session = sessions.get(sessionId);
  if (!session) return undefined;
  if (session.clientName === undefined && session.clientVersion === undefined) return undefined;
  return {
    ...(session.clientName === undefined ? {} : { clientName: session.clientName }),
    ...(session.clientVersion === undefined ? {} : { clientVersion: session.clientVersion })
  };
}

/** Suites share a process, and a session left behind is one the next file's count sees. */
export function clearSessionRegistryForTests(): void {
  sessions.clear();
}
