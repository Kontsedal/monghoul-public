import { describe, expect, it } from 'bun:test';
import {
  type RedisCheckKey,
  redisCheckDraftText,
  redisWriteFamily,
  redisWrittenKeys
} from '@shared/providers/redis/redisCheckDraft';
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';

/**
 * The read draft of a write with an unknown outcome: the keys a text writes, the family of each
 * write, and a draft of reads only.
 */

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
const shown = (keys: RedisCheckKey[]) => keys.map((one) => [text(one.key), one.family]);

describe('the keys a text writes', () => {
  it("takes each write's key places once, in order, with the write's family; reads name none", () => {
    const keys = redisWrittenKeys(
      'GET r\nMULTI\nHSET h f v\nSET s v\nHDEL h f\nRENAME a b\nZADD z 1 m\nEXEC'
    );
    expect(shown(keys)).toEqual([
      ['h', 'hash'],
      ['s', 'string'],
      ['a', null],
      ['b', null],
      ['z', 'zset']
    ]);
  });

  it('a key named by a write of no family takes the family of a later write', () => {
    expect(shown(redisWrittenKeys('EXPIRE k 60\nRPUSH k a'))).toEqual([['k', 'list']]);
  });

  it('families: the names that look alike are not taken for a list', () => {
    expect(redisWriteFamily('RENAME')).toBeNull();
    expect(redisWriteFamily('BITOP')).toBe('string');
    expect(redisWriteFamily('RPUSH')).toBe('list');
    expect(redisWriteFamily('BLMOVE')).toBe('list');
    expect(redisWriteFamily('SMOVE')).toBe('set');
    expect(redisWriteFamily('XADD')).toBe('stream');
    expect(redisWriteFamily('JSON.SET')).toBe('json');
    expect(redisWriteFamily('DEL')).toBeNull();
  });

  it('a geo set reads as a sorted set and a HyperLogLog as a string', () => {
    expect(shown(redisWrittenKeys('GEOADD g 13.4 52.5 berlin\nPFADD h a b'))).toEqual([
      ['g', 'zset'],
      ['h', 'string']
    ]);
    expect(redisWriteFamily('GEOSEARCHSTORE')).toBe('zset');
    expect(redisWriteFamily('PFMERGE')).toBe('string');
  });
});

describe('the draft', () => {
  it('TYPE, PTTL and one bounded read a key, quoted, a blank line between keys', () => {
    const keys: RedisCheckKey[] = [
      { key: Uint8Array.from([0x75, 0xff]), family: 'hash' },
      { key: new TextEncoder().encode('gone'), family: null }
    ];
    expect(redisCheckDraftText(keys)).toBe(
      'TYPE "u\\xff"\nPTTL "u\\xff"\nHSCAN "u\\xff" 0 COUNT 20\n\nTYPE gone\nPTTL gone'
    );
  });

  it('a UTF-8 key shows as its text, not as escapes', () => {
    const keys: RedisCheckKey[] = [{ key: new TextEncoder().encode('café'), family: 'string' }];
    expect(redisCheckDraftText(keys)).toBe('TYPE café\nPTTL café\nGETRANGE café 0 255');
  });

  it('every line of every family is a read the server runs as a read', () => {
    const families = ['string', 'hash', 'list', 'set', 'zset', 'stream', 'json', null] as const;
    const draft = redisCheckDraftText(
      families.map((family) => ({ key: new TextEncoder().encode('k'), family }))
    );
    for (const line of tokenizeRedisText(draft)) {
      if (!line.ok || line.args.length === 0) continue;
      const command = classifyRedisCommand(line.args);
      expect([text(line.args[0] as Uint8Array), command.ok && command.commandClass]).toEqual([
        text(line.args[0] as Uint8Array),
        'read'
      ]);
    }
  });
});
