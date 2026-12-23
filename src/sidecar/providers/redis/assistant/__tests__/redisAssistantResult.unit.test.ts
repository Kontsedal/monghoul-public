import { describe, expect, it } from 'bun:test';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { assistantRedisResult } from '@sidecar/providers/redis/assistant/redisAssistantResult';

/**
 * A Redis result as an assistant reads it: no request digest, and the reply as it is stored. The
 * stored reply already hides ACL hashes by the command that gave them, so a `MULTI` block's user
 * data is never read as a secret.
 */

const HASH = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);
const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: Buffer.from(text).toString('base64'), size: Buffer.byteLength(text) }
});

const result = (command: string, reply: RedisReplyJson): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'digest-of-the-text',
  status: 'success',
  executedAt: '2026-11-02T03:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  command,
  commandClass: 'read',
  reply,
  completeness: { complete: true, reason: 'complete' }
});

describe('assistantRedisResult', () => {
  it('blanks the request digest in a copy', () => {
    const stored = result('GET', bulk('v'));
    const shown = assistantRedisResult(stored);
    expect(shown.requestDigest).toBe('');
    expect(stored.requestDigest).toBe('digest-of-the-text');
    expect({ ...shown, requestDigest: stored.requestDigest }).toEqual(stored);
  });

  it("keeps a MULTI block's values: a passwords value and a # with 64 hex digits are user data", () => {
    const reply: RedisReplyJson = {
      kind: 'array',
      items: [bulk('passwords'), bulk('plain data'), bulk(`color #${HASH}`)]
    };
    expect(assistantRedisResult(result('MULTI', reply)).reply).toEqual(reply);
  });
});
