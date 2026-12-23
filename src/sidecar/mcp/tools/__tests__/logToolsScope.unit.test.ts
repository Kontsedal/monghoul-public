import { describe, expect, it } from 'bun:test';
import type { ActivityRequest, ActivityRow } from '@shared/activity';
import { scopeKey } from '@sidecar/mcp/tools/logTools';

/**
 * The database `activity_list` checks a row against: a Redis row has no native target, so its
 * stored request names the index. A row whose request does not names `?`, which no allowlist holds.
 * The other engines keep their rules.
 */

const row = (providerId: string, native?: Record<string, unknown>): ActivityRow =>
  ({
    providerId,
    connectionId: 'c1',
    targetSnapshot: {
      kind: 'saved',
      profileId: 'p1',
      ...(native ? { native } : {})
    }
  }) as unknown as ActivityRow;

const redisRequest = (database: string): ActivityRequest => ({
  version: 1,
  providerId: 'redis',
  kind: 'command',
  database,
  text: 'GET k'
});

describe("activity_list's scope key", () => {
  it("a Redis row names its request's index, or ? when it has none", () => {
    expect(scopeKey(row('redis'), redisRequest('3'))).toEqual({ connectionId: 'p1', dbName: '3' });
    expect(scopeKey(row('redis'), undefined)).toEqual({ connectionId: 'p1', dbName: '?' });
    // A request of another engine on a Redis row is no index.
    expect(
      scopeKey(row('redis'), { version: 1, providerId: 'mongodb', text: 'x' } as ActivityRequest)
    ).toEqual({ connectionId: 'p1', dbName: '?' });
  });

  it('the other engines keep their rules, whatever the request says', () => {
    expect(
      scopeKey(row('mongodb', { providerId: 'mongodb', database: 'shop' }), redisRequest('3'))
    ).toEqual({ connectionId: 'p1', dbName: 'shop' });
    expect(scopeKey(row('sqlite'), undefined)).toEqual({ connectionId: 'p1', dbName: 'main' });
    expect(scopeKey(row('other'), undefined)).toEqual({ connectionId: 'p1', dbName: null });
  });
});
