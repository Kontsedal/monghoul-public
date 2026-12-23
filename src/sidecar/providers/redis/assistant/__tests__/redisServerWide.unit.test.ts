import { describe, expect, it } from 'bun:test';
import {
  REDIS_SERVER_WIDE,
  redisScopeRefusal,
  serverWideCommandOf
} from '@sidecar/providers/redis/assistant/redisServerWide';

/**
 * The Redis reads that see the whole server: an assistant runs them only with access to every
 * database of the connection.
 */

describe('the reads of the whole server', () => {
  it('finds one in a line, in any case, with any section, and inside a MULTI block', () => {
    expect(serverWideCommandOf('INFO')).toBe('INFO');
    expect(serverWideCommandOf('info keyspace')).toBe('INFO');
    expect(serverWideCommandOf('SLOWLOG GET 128')).toBe('SLOWLOG GET');
    expect(serverWideCommandOf('acl log')).toBe('ACL LOG');
    expect(serverWideCommandOf('MEMORY STATS')).toBe('MEMORY STATS');
    expect(serverWideCommandOf('CLIENT LIST')).toBe('CLIENT LIST');
    expect(serverWideCommandOf('MULTI\nGET a\nINFO memory\nEXEC')).toBe('INFO');
    // A line that does not parse is read past, not taken as the end.
    expect(serverWideCommandOf('GET "open\nINFO')).toBe('INFO');
    for (const text of ['GET a', 'SLOWLOG LEN', 'MEMORY USAGE k', 'CLIENT INFO', 'DBSIZE']) {
      expect(serverWideCommandOf(text), text).toBeNull();
    }
    expect([...REDIS_SERVER_WIDE].sort()).toEqual([
      'ACL LOG',
      'CLIENT LIST',
      'INFO',
      'MEMORY STATS',
      'SLOWLOG GET'
    ]);
  });

  it('refuses one only under an allowlist that names some of the connection databases', () => {
    const some = {
      mode: 'selected' as const,
      connections: [{ connectionId: 'r1', databases: ['0'] }]
    };
    const every = { mode: 'selected' as const, connections: [{ connectionId: 'r1' }] };
    expect(redisScopeRefusal(some, 'r1', 'INFO keyspace')).toBe(
      'INFO reads the whole server, every database included. An assistant runs it only with access to every database of this connection.'
    );
    expect(redisScopeRefusal(some, 'r1', 'GET a')).toBeNull();
    expect(redisScopeRefusal(every, 'r1', 'INFO')).toBeNull();
    expect(redisScopeRefusal({ mode: 'all', connections: [] }, 'r1', 'INFO')).toBeNull();
    expect(redisScopeRefusal(null, 'r1', 'SLOWLOG GET')).toBeNull();
  });
});
