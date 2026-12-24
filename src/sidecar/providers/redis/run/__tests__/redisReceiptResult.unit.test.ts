import { describe, expect, it } from 'bun:test';
import {
  WRITE_NOT_SENT,
  WRITE_OUTCOME_UNKNOWN,
  WRITE_ROLLED_BACK
} from '@shared/providers/providerErrors';
import type { WriteReceiptPhase } from '@shared/providers/writeReceipts';
import {
  REDIS_RECORDED_NOT_SENT_TEXT,
  REDIS_RECORDED_REFUSED_TEXT,
  REDIS_UNKNOWN_TEXT,
  redisReceiptResult
} from '@sidecar/providers/redis/run/redisReceiptResult';
import { decodeRedisResult } from '@sidecar/providers/redis/run/redisResultSchema';

/**
 * A Redis write's result from its receipt alone: each phase's outcome, the command's name and no
 * reply, and a result the stored decoder reads back.
 */

const RECEIPT = {
  operationId: 'op-1',
  requestDigest: 'digest',
  targetDatabase: '13',
  phase: 'committed' as WriteReceiptPhase,
  command: 'HSET',
  createdAt: Date.UTC(2026, 10, 2, 9, 0, 0)
};

describe('redisReceiptResult', () => {
  it('a committed write keeps its command and no reply', () => {
    const result = redisReceiptResult(RECEIPT, { requestRevision: 4 });
    expect(result).toEqual({
      version: 1,
      providerId: 'redis',
      operationId: 'op-1',
      requestDigest: 'digest',
      status: 'success',
      executedAt: '2026-11-02T09:00:00.000Z',
      executionTimeMs: 0,
      connectionTimeMs: 0,
      database: '13',
      requestRevision: 4,
      command: 'HSET',
      commandClass: 'write',
      completeness: { complete: true, reason: 'complete' },
      writeOutcome: 'committed'
    });
    expect(decodeRedisResult(result)).toEqual(result);
  });

  it('a refused write changed nothing; the receipt says so as the live run does', () => {
    const result = redisReceiptResult({ ...RECEIPT, phase: 'rolled-back' });
    expect(result.status).toBe('error');
    expect(result.writeOutcome).toBeUndefined();
    expect(result.error).toEqual({
      code: WRITE_ROLLED_BACK,
      message: REDIS_RECORDED_REFUSED_TEXT,
      retryable: false
    });
    expect('requestRevision' in result).toBe(false);
  });

  it('a write that was not sent, from its phase or a restart of a registered receipt', () => {
    for (const phase of ['not-dispatched', 'registered'] as const) {
      const result = redisReceiptResult({ ...RECEIPT, phase });
      expect([phase, result.status, result.writeOutcome]).toEqual([
        phase,
        'error',
        'not-dispatched'
      ]);
      expect(result.error).toEqual({
        code: WRITE_NOT_SENT,
        message: REDIS_RECORDED_NOT_SENT_TEXT,
        retryable: false
      });
    }
  });

  it('a write that went out with no reply is unknown and never runs again', () => {
    for (const phase of ['unknown', 'executing', 'commit-pending'] as const) {
      const result = redisReceiptResult({ ...RECEIPT, phase, command: null });
      expect([phase, result.status, result.writeOutcome]).toEqual([phase, 'unknown', 'unknown']);
      expect(result.error).toEqual({
        code: WRITE_OUTCOME_UNKNOWN,
        message: REDIS_UNKNOWN_TEXT,
        retryable: false
      });
      expect('command' in result).toBe(false);
      expect(decodeRedisResult(result)).toEqual(result);
    }
  });
});
