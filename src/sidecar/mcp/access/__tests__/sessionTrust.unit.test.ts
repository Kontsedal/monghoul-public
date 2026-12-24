import { afterEach, describe, expect, it } from 'bun:test';
import {
  __clearSessionTrustForTests,
  forgetSessionTrust,
  isToolTrustedForSession,
  trustedToolsForSession,
  trustToolForSession
} from '@sidecar/mcp/access/sessionTrust';

/**
 * "Approve, and stop asking me about this one for now."
 *
 * The whole value of this module is what it REFUSES to do: it never persists, it is keyed by a
 * session id the transport minted rather than by a name a client claimed, and it dies on every
 * path a session can leave by. The cases below are those three properties, because everything
 * else about it is a `Map`.
 */
describe('session trust', () => {
  afterEach(() => __clearSessionTrustForTests());

  it('remembers one tool for one session and nothing else', () => {
    trustToolForSession('s1', 'mongodb_collection_copy');

    expect(isToolTrustedForSession('s1', 'mongodb_collection_copy')).toBe(true);
    // Not the same tool on another session…
    expect(isToolTrustedForSession('s2', 'mongodb_collection_copy')).toBe(false);
    // …and not another tool on the same one.
    expect(isToolTrustedForSession('s1', 'drop_collection')).toBe(false);
  });

  /**
   * A request the transport could not attribute has no session, and "trusted everywhere" is not
   * a grant any surface offers — so the honest answer is to record nothing rather than to invent
   * a scope for it.
   */
  it('records nothing for a call with no session id', () => {
    trustToolForSession(null, 'mongodb_collection_copy');
    trustToolForSession(undefined, 'mongodb_collection_copy');

    expect(isToolTrustedForSession(null, 'mongodb_collection_copy')).toBe(false);
    expect(isToolTrustedForSession(undefined, 'mongodb_collection_copy')).toBe(false);
  });

  it('forgets everything when the session ends', () => {
    trustToolForSession('s1', 'mongodb_collection_copy');
    trustToolForSession('s1', 'mongodb_database_copy');
    expect(trustedToolsForSession('s1')).toHaveLength(2);

    forgetSessionTrust('s1');

    expect(trustedToolsForSession('s1')).toEqual([]);
    expect(isToolTrustedForSession('s1', 'mongodb_collection_copy')).toBe(false);
  });

  /**
   * Session ids are minted per connection, so a reconnect is a new id and starts from nothing.
   * This pins that a grant cannot be inherited by whatever connects next — the property that
   * makes "for this session" mean something rather than "until you restart the app".
   */
  it('does not carry a grant into a reconnect', () => {
    trustToolForSession('s1', 'mongodb_collection_copy');
    forgetSessionTrust('s1');

    // The same client, reconnected, gets a new id from the transport.
    expect(isToolTrustedForSession('s2', 'mongodb_collection_copy')).toBe(false);
  });

  it('is idempotent, so approving twice does not double-record', () => {
    trustToolForSession('s1', 'mongodb_collection_copy');
    trustToolForSession('s1', 'mongodb_collection_copy');

    expect(trustedToolsForSession('s1')).toEqual(['mongodb_collection_copy']);
  });
});
