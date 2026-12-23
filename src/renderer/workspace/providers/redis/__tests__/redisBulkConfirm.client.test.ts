import {
  PATTERN_COUNT_NOTE,
  redisBulkConfirm
} from '@renderer/workspace/providers/redis/redisBulkConfirm';
import { REDIS_NO_UNDO_NOTE } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import type { RedisBulkAction, RedisBulkReview } from '@shared/providers/redis/redisBulk';
import { describe, expect, it } from 'vitest';

/**
 * The confirm of a key browser bulk action: MongoDB's write confirm with the count in the message
 * and the button, the first keys in the strip, the protected title on a write-protected connection,
 * and "at least" for a pattern's count that stopped.
 */

const b64 = (text: string) => btoa(text);

const review = (over: Partial<RedisBulkReview>): RedisBulkReview => ({
  token: 't',
  expiresAt: 0,
  kind: 'delete',
  keys: 7,
  counted: 'all',
  sample: ['user:1', 'user 2', 'u:3', 'u:4', 'u:5'].map(b64),
  reasons: ['bulk-delete'],
  reasonLabels: ['UNLINK of each selected key'],
  writeProtected: false,
  connectionName: 'Sessions',
  database: '3',
  ...over
});

describe('redisBulkConfirm', () => {
  it('a selection names the count, the first keys and how many more', () => {
    const action: RedisBulkAction = { kind: 'delete', keys: [] };
    const options = redisBulkConfirm(review({}), action);
    expect(options).toMatchObject({
      title: 'Delete Keys',
      message: 'Delete 7 keys from db3?',
      confirmLabel: 'Delete 7 Keys',
      note: REDIS_NO_UNDO_NOTE,
      variant: 'danger'
    });
    expect(options.protection).toMatchObject({
      kind: 'destructive',
      connectionName: 'Sessions',
      dbName: 'db3',
      operations: ['UNLINK of each selected key']
    });
    expect(options.protection?.statement).toBe(
      [
        'UNLINK user:1',
        'UNLINK "user 2"',
        'UNLINK u:3',
        'UNLINK u:4',
        'UNLINK u:5',
        'and 2 keys more, one command a key'
      ].join('\n')
    );
  });

  it('one key is named; Set TTL says the TTL; a protected connection takes its title', () => {
    const one = redisBulkConfirm(review({ keys: 1, sample: [b64('only')] }), {
      kind: 'delete',
      keys: []
    });
    expect(one.message).toBe('Delete only from db3?');
    expect(one.confirmLabel).toBe('Delete 1 Key');
    const ttl = redisBulkConfirm(
      review({ kind: 'expire', writeProtected: true, keys: 2, sample: [b64('a'), b64('b')] }),
      { kind: 'expire', keys: [], seconds: '60' },
      '1 minute'
    );
    expect(ttl).toMatchObject({
      title: 'Write-Protected Connection',
      message: 'Set a TTL of 1 minute on 2 keys in db3?',
      confirmLabel: 'Set TTL on 2 Keys'
    });
    expect(ttl.protection?.kind).toBe('protected');
    expect(ttl.protection?.statement).toBe('EXPIRE a 60\nEXPIRE b 60');
  });

  it('a pattern names its count, its type, the SCAN it sends and the note on later keys', () => {
    const action: RedisBulkAction = { kind: 'pattern', pattern: 'user:*', type: 'hash' };
    const options = redisBulkConfirm(review({ kind: 'pattern', keys: 1234 }), action);
    expect(options.message).toBe(
      'Delete the 1,234 keys that match user:* and are of type hash in db3?'
    );
    expect(options.confirmLabel).toBe('Delete 1,234 Keys');
    expect(options.note).toBe(`${PATTERN_COUNT_NOTE} ${REDIS_NO_UNDO_NOTE}`);
    expect(options.protection?.statement?.split('\n').slice(0, 2)).toEqual([
      'SCAN 0 MATCH user:* COUNT 1000 TYPE hash',
      'UNLINK of each key it finds. The first keys:'
    ]);
  });

  it('a count that stopped says "at least"; * with no type is every key', () => {
    const stopped = redisBulkConfirm(
      review({ kind: 'pattern', keys: 1_000_000, counted: 'keys' }),
      {
        kind: 'pattern',
        pattern: '*'
      }
    );
    expect(stopped.message).toBe('Delete every key of db3?');
    expect(stopped.details).toBe(
      'At least 1,000,000 keys match. The count stopped at its key limit.'
    );
    expect(stopped.confirmLabel).toBe('Delete Keys');
    const all = redisBulkConfirm(review({ kind: 'pattern', keys: 5 }), {
      kind: 'pattern',
      pattern: '*'
    });
    expect(all.message).toBe('Delete all 5 keys of db3?');
  });
});
