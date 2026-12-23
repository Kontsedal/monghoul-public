import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { sanitizeClientLabel } from '@shared/mcp/mcpSessions';
import {
  clearSessionRegistryForTests,
  getActiveSessionCount,
  getSessionClient,
  listActiveSessions,
  mcpSessionClosed,
  mcpSessionOpened,
  mcpSessionStreamClosed,
  mcpSessionStreamOpened,
  mcpSessionTouched
} from '@sidecar/mcp/transport/mcpSessionRegistry';

/**
 * The registry is a module singleton: the transport writes it and the tRPC router reads it, and
 * the two live in service graphs that never meet. It imports nothing at runtime but the event bus,
 * on purpose: reaching the transport's own session map from the router would pull the MCP SDK
 * onto the sidecar's boot path. The cases pin a double close and a session that named itself
 * nothing.
 */
describe('mcpSessionRegistry', () => {
  afterEach(() => {
    clearSessionRegistryForTests();
    setSystemTime();
  });

  it('holds what a client called itself, oldest connection first', () => {
    mcpSessionOpened({ sessionId: 's-1', clientName: 'Claude Code', clientVersion: '2.1.0' });
    mcpSessionOpened({ sessionId: 's-2', clientName: 'Cursor' });

    expect(getActiveSessionCount()).toBe(2);
    const listed = listActiveSessions();
    expect(listed.map((s) => s.sessionId)).toEqual(['s-1', 's-2']);
    expect(listed[0]?.clientName).toBe('Claude Code');
    expect(listed[0]?.clientVersion).toBe('2.1.0');
    // Absent rather than empty: a client that sent no version has none, and `''` would print.
    expect(listed[1]).not.toHaveProperty('clientVersion');
  });

  /** A session that sent no `clientInfo` is still a session — it just has nothing to name. */
  it('keeps a session that named itself nothing', () => {
    mcpSessionOpened({ sessionId: 's-1' });

    expect(getActiveSessionCount()).toBe(1);
    expect(getSessionClient('s-1')).toBeUndefined();
  });

  /**
   * Two closes for one session must not take the chip to -1. Closing by id cannot, and closing an
   * id it never knew is silent rather than wrong.
   */
  it('is idempotent on close, and silent about an id it never had', () => {
    mcpSessionOpened({ sessionId: 's-1', clientName: 'Claude Code' });

    mcpSessionClosed('s-1');
    mcpSessionClosed('s-1');
    mcpSessionClosed('never-existed');

    expect(getActiveSessionCount()).toBe(0);
    expect(listActiveSessions()).toEqual([]);
  });

  it('answers what a row should be stamped with, and nothing for a session that has gone', () => {
    mcpSessionOpened({ sessionId: 's-1', clientName: 'Claude Code', clientVersion: '2.1.0' });

    expect(getSessionClient('s-1')).toEqual({
      clientName: 'Claude Code',
      clientVersion: '2.1.0'
    });
    expect(getSessionClient(undefined)).toBeUndefined();
    expect(getSessionClient('s-nope')).toBeUndefined();
  });

  it('moves lastActivity without announcing it', () => {
    mcpSessionOpened({ sessionId: 's-1' });
    const opened = listActiveSessions()[0]!;

    mcpSessionTouched('s-1');
    mcpSessionTouched('s-nope');

    expect(listActiveSessions()[0]!.lastActivity).toBeGreaterThanOrEqual(opened.lastActivity);
    expect(getActiveSessionCount()).toBe(1);
  });

  /** The list is a snapshot: mutating what a reader got must not reach the registry. */
  it('hands out copies', () => {
    mcpSessionOpened({ sessionId: 's-1', clientName: 'Claude Code' });

    const [copy] = listActiveSessions();
    copy!.clientName = 'Something Else';

    expect(listActiveSessions()[0]?.clientName).toBe('Claude Code');
  });
});

/**
 * A drawer must not say *"3 assistants connected"* on a machine with one attached. A session is
 * registered until it is DELETEd or its four-hour TTL sweeps it, and assistants do not send
 * DELETE: they are quit and restarted. So the map holds one entry per launch, and the count must
 * not be the number of launches.
 *
 * What ends with the client is its GET notification stream. These cases pin the three states that
 * distinguishes: holding one, having lost one, and never having had one.
 */
describe('mcpSessionRegistry — connected vs registered', () => {
  afterEach(() => {
    clearSessionRegistryForTests();
    setSystemTime();
  });

  it('stops counting a session whose notification stream ended', () => {
    mcpSessionOpened({ sessionId: 's-1', clientName: 'Claude Code' });
    mcpSessionStreamOpened('s-1');
    expect(getActiveSessionCount()).toBe(1);

    mcpSessionStreamClosed('s-1');

    expect(getActiveSessionCount()).toBe(0);
    expect(listActiveSessions()).toEqual([]);
    // Registered, not connected: the row an in-flight call writes still gets a client name, and
    // the session id keeps whatever trust the user granted it.
    expect(getSessionClient('s-1')).toEqual({ clientName: 'Claude Code' });
  });

  it('counts a client that has held a stream however long it then sits idle', () => {
    setSystemTime(new Date(1_000_000));
    mcpSessionOpened({ sessionId: 's-1', clientName: 'Claude Code' });
    mcpSessionStreamOpened('s-1');

    // An assistant can sit untouched between conversations; the open channel is the answer, and
    // it outranks any staleness window.
    setSystemTime(new Date(1_000_000 + 3 * 60 * 60 * 1000));

    expect(getActiveSessionCount()).toBe(1);
  });

  it('picks a client back up when it reconnects its stream', () => {
    mcpSessionOpened({ sessionId: 's-1' });
    mcpSessionStreamOpened('s-1');
    mcpSessionStreamClosed('s-1');
    expect(getActiveSessionCount()).toBe(0);

    mcpSessionStreamOpened('s-1');

    expect(getActiveSessionCount()).toBe(1);
  });

  /**
   * A client that only POSTs — a script, and every real client between `initialize` and the GET
   * that follows it — has no channel to observe, so recent activity is all there is to go on.
   */
  it('falls back to recent activity for a session that never opened a stream', () => {
    setSystemTime(new Date(1_000_000));
    mcpSessionOpened({ sessionId: 's-1' });
    expect(getActiveSessionCount()).toBe(1);

    setSystemTime(new Date(1_000_000 + 6 * 60 * 1000));
    expect(getActiveSessionCount()).toBe(0);

    mcpSessionTouched('s-1');
    expect(getActiveSessionCount()).toBe(1);
  });

  it('ignores a stream event for a session it does not know', () => {
    mcpSessionStreamOpened('never-existed');
    mcpSessionStreamClosed('never-existed');
    expect(getActiveSessionCount()).toBe(0);
  });

  /** The liveness bookkeeping is this module's; it must not leak onto the wire shape. */
  it('does not publish its own liveness fields', () => {
    mcpSessionOpened({ sessionId: 's-1' });
    mcpSessionStreamOpened('s-1');

    const listed = listActiveSessions()[0]!;
    expect(listed).not.toHaveProperty('streamOpen');
    expect(listed).not.toHaveProperty('streamSeen');
  });
});

/**
 * The name is whatever the client wrote about itself in its handshake. Nothing verifies it, so the
 * only thing standing between a hostile string and a 380px drawer is this.
 */
describe('sanitizeClientLabel', () => {
  it('trims, and treats blank as absent', () => {
    expect(sanitizeClientLabel('  Claude Code  ')).toBe('Claude Code');
    expect(sanitizeClientLabel('   ')).toBeUndefined();
    expect(sanitizeClientLabel('')).toBeUndefined();
  });

  it('refuses anything that is not a string', () => {
    expect(sanitizeClientLabel(undefined)).toBeUndefined();
    expect(sanitizeClientLabel(null)).toBeUndefined();
    expect(sanitizeClientLabel(42)).toBeUndefined();
    expect(sanitizeClientLabel({ name: 'x' })).toBeUndefined();
  });

  /** The only thing a client gains from a longer one is a wider row. */
  it('caps a long one', () => {
    expect(sanitizeClientLabel('x'.repeat(500))).toHaveLength(64);
  });
});
