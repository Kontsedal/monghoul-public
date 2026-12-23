/**
 * Who is connected over MCP right now.
 *
 * `clientName` and `clientVersion` come from the `initialize` handshake's `clientInfo`, which the
 * CLIENT writes about itself. Nothing verifies it. That makes it a LABEL — good enough for
 * *"Claude Code · connected 4m ago"*, and not a basis for any decision: anything that revokes or
 * authorises has to key on a token this app issued, never on a name a client chose.
 */

export interface MCPClientSession {
  sessionId: string;
  /** Absent when the client sent no `clientInfo`, or when the session was auto-recovered. */
  clientName?: string;
  clientVersion?: string;
  /** Epoch ms. */
  connectedAt: number;
  lastActivity: number;
}

/**
 * The cap a self-reported string is trimmed to before it is stored or shown.
 *
 * Small on purpose: this is a label in a 380px drawer and a column in an audit row, and the only
 * thing a client gains by sending a longer one is a wider row.
 */
const MCP_CLIENT_LABEL_MAX = 64;

/**
 * Trim, cap, and treat anything that is not a non-empty string as absent.
 *
 * Shared because both ends need the same answer: the transport sanitises what it stores, and the
 * renderer must not have to guess whether what it got was already clean.
 */
export function sanitizeClientLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, MCP_CLIENT_LABEL_MAX);
  return trimmed === '' ? undefined : trimmed;
}

/**
 * One client, as a label: the name it gave, with its version when it gave one.
 *
 * A session that reported neither reads as *"Unnamed assistant"* rather than as a session id.
 * The id is a nanoid — it names nothing to anyone, and putting it here would only make the row
 * look like it said something.
 */
function clientLabel(session: MCPClientSession): string {
  if (!session.clientName) return 'Unnamed assistant';
  return session.clientVersion
    ? `${session.clientName} ${session.clientVersion}`
    : session.clientName;
}

/**
 * What is connected, in a sentence — the same one on the drawer's chip, the AI Access header and
 * the setup flow's "did this work" line, so the three cannot disagree.
 *
 * One client is NAMED, because that is the answer to "who is asking". More than one falls back to
 * the count: three names do not fit a chip, and the list belongs in a tooltip beside it.
 */
export function describeClients(clients: readonly MCPClientSession[]): string {
  const first = clients[0];
  if (!first) return 'Nothing connected';
  if (clients.length === 1) {
    return first.clientName ? `${first.clientName} connected` : '1 assistant connected';
  }
  return `${clients.length} assistants connected`;
}

/**
 * The tooltip beside it. Names every client and says where the names came from — self-reported is
 * the one thing a user has to know before reading a name as identification.
 */
export function describeClientsTitle(clients: readonly MCPClientSession[]): string {
  if (clients.length === 0) return 'No AI client is connected over MCP';
  return `${clients.map(clientLabel).join(', ')} — connected over MCP. Names are reported by the client itself.`;
}
