import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { RD_INSPECTOR_PAGE } from '@shared/providers/redis/redisLimits';
import { readRedisKey } from '@sidecar/providers/redis/inspector/redisInspectorReads';
import { b64, inspectorServer, int, keysOf, NOPERM } from '@tests/helpers/servers/inspectorServer';

/**
 * The string reader: `GETRANGE` pages of 1 MiB of bytes by offset, the exact bytes as base64, and
 * the next offset until `STRLEN`.
 */

const enc = new TextEncoder();
const KEYS = () =>
  keysOf({
    'str:big': { type: 'string', value: new Uint8Array(1_100_000).fill(0x78) },
    'str:counter': { type: 'string', value: enc.encode('9007199254740993') },
    'bin:\x00\xff': {
      type: 'string',
      value: Uint8Array.from([0xff, 0xfe, 0x00, ...enc.encode('bytes')])
    },
    'str:empty': { type: 'string', value: new Uint8Array() }
  });

const page = async (key: string, cursor = '0', server = inspectorServer(KEYS())) => {
  const answer = await readRedisKey(server.read, {
    connectionId: 'rd1',
    database: 0,
    key: b64(key),
    cursor,
    ...(cursor === '0' ? {} : { expect: 'string' })
  });
  return answer as Extract<RedisInspectorRead, { state: 'ok' }>;
};
const bytesOf = (answer: Extract<RedisInspectorRead, { state: 'ok' }>) => {
  if (answer.value.shape !== 'reply' || answer.value.reply.kind !== 'bulk')
    throw new Error('no bulk');
  return {
    bytes: Buffer.from(answer.value.reply.bytes.base64, 'base64'),
    size: answer.value.reply.bytes.size
  };
};

describe('the string reader', () => {
  it('reads 1,100,000 bytes in a page of 1 MiB and a last page of the rest', async () => {
    const first = await page('str:big');
    expect(first.page).toEqual({
      cursor: '0',
      next: String(RD_INSPECTOR_PAGE.stringBytes),
      unit: 'bytes',
      kept: 1_048_576,
      cut: null
    });
    expect(bytesOf(first).size).toBe(1_048_576);
    expect(first.fact.size).toEqual({ command: 'STRLEN', count: '1100000' });
    const second = await page('str:big', first.page.next as string);
    expect(second.page).toEqual({
      cursor: '1048576',
      next: null,
      unit: 'bytes',
      kept: 51_424,
      cut: null
    });
    expect(bytesOf(second).bytes.every((byte) => byte === 0x78)).toBe(true);
  });

  it('keeps bytes that are not UTF-8 exact, and a number as its digits', async () => {
    expect([...bytesOf(await page('bin:\x00\xff')).bytes]).toEqual([
      0xff,
      0xfe,
      0x00,
      ...enc.encode('bytes')
    ]);
    expect(bytesOf(await page('str:counter')).bytes.toString()).toBe('9007199254740993');
  });

  it('an empty value is an empty bulk with no next page', async () => {
    const empty = await page('str:empty');
    expect(bytesOf(empty)).toEqual({ bytes: Buffer.alloc(0), size: 0 });
    expect(empty.page.next).toBeNull();
  });

  it('a cursor past the end answers an empty last page', async () => {
    const past = await page('str:counter', '100');
    expect(past.page).toMatchObject({ kept: 0, next: null });
  });

  it('an empty page is the last, also when STRLEN says more', async () => {
    const shrunk = inspectorServer(KEYS(), ([name]) => (name === 'STRLEN' ? int(10) : undefined));
    expect((await page('str:empty', '0', shrunk)).page).toMatchObject({ kept: 0, next: null });
  });

  it('with STRLEN refused, a full page may have more and a short page is the last', async () => {
    const refused = () =>
      inspectorServer(KEYS(), ([name]) => (name === 'STRLEN' ? NOPERM : undefined));
    const full = await page('str:big', '0', refused());
    expect(full.fact.size).toBeUndefined();
    expect(full.page.next).toBe('1048576');
    expect((await page('str:big', '1048576', refused())).page.next).toBeNull();
  });
});
