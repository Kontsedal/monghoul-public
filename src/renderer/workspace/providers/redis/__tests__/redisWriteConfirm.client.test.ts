import {
  PLAN_CHECK_TEXT,
  REDIS_NO_UNDO_NOTE,
  redisWriteConfirm
} from '@renderer/workspace/providers/redis/redisWriteConfirm';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import { describe, expect, it } from 'vitest';

/**
 * The confirm of a Redis console write: MongoDB's dialog with the SQL strip, the protected and the
 * destructive words, a block's count, and the exact commands as the review wrote them.
 */

const REVIEW: RedisWriteReview = {
  token: 't',
  expiresAt: 0,
  text: 'DEL a "\\xff"',
  command: 'DEL',
  commands: 1,
  commandNames: ['DEL'],
  keyCount: 2,
  reasons: ['del-many'],
  reasonLabels: ['DEL or UNLINK of more than one key'],
  writeProtected: false,
  connectionName: 'Cache',
  database: '13'
};

describe('redisWriteConfirm', () => {
  it('asks a destructive write with its reasons and the exact commands', () => {
    expect(redisWriteConfirm(REVIEW)).toEqual({
      title: 'Destructive Write',
      message: 'This command can delete or overwrite data. Execute it anyway?',
      confirmLabel: 'Execute Anyway',
      cancelLabel: 'Cancel',
      variant: 'danger',
      note: REDIS_NO_UNDO_NOTE,
      protection: {
        kind: 'destructive',
        connectionName: 'Cache',
        dbName: 'db13',
        operations: ['DEL or UNLINK of more than one key'],
        statement: 'DEL a "\\xff"'
      }
    });
    expect(REDIS_NO_UNDO_NOTE).toBe('Redis cannot undo a write.');
  });

  it("asks a protected write with MongoDB's words, and names the command when no reason is given", () => {
    const options = redisWriteConfirm({
      ...REVIEW,
      command: 'SET',
      reasons: [],
      reasonLabels: [],
      writeProtected: true
    });
    expect(options).toMatchObject({
      title: 'Write-Protected Connection',
      message: 'This command writes to a write-protected database. Execute it anyway?',
      confirmLabel: 'Execute Anyway',
      protection: { kind: 'protected', operations: ['SET'] }
    });
  });

  it("counts a block's commands without MULTI and EXEC", () => {
    const block = { ...REVIEW, command: 'MULTI', commands: 5 };
    expect(redisWriteConfirm(block).message).toBe(
      'This block runs 3 commands, one after another, and at least one can delete or overwrite data. Execute it anyway?'
    );
    expect(redisWriteConfirm({ ...block, commands: 3, writeProtected: true }).message).toBe(
      'This block runs 1 command, one after another, and writes to a write-protected database. Execute it anyway?'
    );
    // A protected block with no reason names its commands, never MULTI.
    const protectedBlock = redisWriteConfirm({
      ...block,
      reasons: [],
      reasonLabels: [],
      commandNames: ['HSET', 'EXPIRE'],
      writeProtected: true
    });
    expect(protectedBlock.protection?.operations).toEqual(['HSET, EXPIRE']);
  });
});

describe("an inspector plan's check note", () => {
  it('says what the plan checks: the values, the key, or that no key has the name', () => {
    expect(redisWriteConfirm({ ...REVIEW, checked: 'values' }).details).toBe(PLAN_CHECK_TEXT);
    expect(redisWriteConfirm({ ...REVIEW, checked: 'key' }).details).toBe(
      'Monghoul checks that the key still has its type before it writes.'
    );
    expect(redisWriteConfirm({ ...REVIEW, checked: 'absent' }).details).toBe(
      'Monghoul checks that no key has this name before it writes.'
    );
    expect(redisWriteConfirm(REVIEW).details).toBeUndefined();
  });
});
