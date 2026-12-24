import { describe, expect, it } from 'bun:test';
import { noSkips } from '@shared/providers/redis/redisKeysExport';
import { importSummaryText, noImportCounts } from '@shared/providers/redis/redisKeysImport';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  headerLineOf,
  keyLineOf,
  summaryLineOf
} from '@sidecar/providers/redis/transfer/redisKeysExportLines';
import {
  classifyImportReplies,
  IMPORT_CHUNK,
  redisImportBlock
} from '@sidecar/providers/redis/transfer/redisKeysImportBlock';
import {
  parseImportLine,
  type RedisImportRecord
} from '@sidecar/providers/redis/transfer/redisKeysImportLines';

/**
 * Import keys, the pure part: every line the export writes reads back to the same bytes, a bad line
 * names its reason, each type's block, replace's UNLINK and the TTL in the same block, and how the
 * replies end.
 */

const enc = (text: string) => new TextEncoder().encode(text);
const latin = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
const BIN = Uint8Array.from([0x00, 0xff, 0x80]);
const keyOf = (line: string): RedisImportRecord => {
  const parsed = parseImportLine(line);
  if (parsed.kind !== 'key') throw new Error(`not a key: ${JSON.stringify(parsed)}`);
  return parsed.record;
};
const words = (commands: Uint8Array[][]) => commands.map((args) => args.map(latin));

describe('the lines the export writes read back', () => {
  it('the header and the summary', () => {
    const header = {
      monghoulRedisKeys: 1 as const,
      server: 'redis' as const,
      serverVersion: '8.0.0',
      database: 3,
      exportedAt: '2026-11-02T00:00:00.000Z',
      pattern: null,
      type: null
    };
    expect(parseImportLine(headerLineOf(header))).toEqual({ kind: 'header', header });
    const summary = { keys: 2, skipped: noSkips(), ended: 'complete' as const };
    expect(parseImportLine(summaryLineOf(summary))).toEqual({ kind: 'summary', summary });
  });

  it('every type, with binary bytes, a BOM, and a TTL past 2^53 with every digit', () => {
    const string = keyOf(
      keyLineOf(BIN, 'string', '5000', { base64: Buffer.from(BIN).toString('base64') })
    );
    expect([latin(string.key), string.ttlMs]).toEqual([latin(BIN), '5000']);
    expect(string.value).toEqual({ type: 'string', bytes: new Uint8Array(BIN) });
    const bom = keyOf(keyLineOf(enc('k'), 'string', '-1', { text: '﻿v' }));
    expect(bom.ttlMs).toBeNull();
    expect(latin((bom.value as { bytes: Uint8Array }).bytes)).toBe(latin(enc('﻿v')));
    const hash = keyOf(
      keyLineOf(enc('h'), 'hash', '-1', { fields: [[{ text: 'f' }, { base64: 'AP8=' }]] })
    );
    expect(hash.value).toEqual({
      type: 'hash',
      fields: [[enc('f'), Uint8Array.from([0x00, 0xff])]]
    });
    const zset = keyOf(keyLineOf(enc('z'), 'zset', '-1', { members: [[{ text: 'm' }, '0.10']] }));
    expect(zset.value).toEqual({ type: 'zset', members: [[enc('m'), '0.10']] });
    const stream = keyOf(
      keyLineOf(enc('s'), 'stream', '-1', {
        entries: [
          { id: '1-1', fields: [[{ text: 'f' }, { text: 'v' }]] },
          { id: '1-2', fields: [[{ text: 'f' }, { text: 'w' }]] }
        ]
      })
    );
    expect((stream.value as { entries: unknown[] }).entries).toHaveLength(2);
    expect(keyOf(keyLineOf(enc('e'), 'stream', '-1', { entries: [] })).value).toEqual({
      type: 'stream',
      entries: []
    });
    expect(keyOf(keyLineOf(enc('j'), 'json', '-1', { text: '{"a":1}' })).value.type).toBe('json');
    const big = keyLineOf(enc('k'), 'string', '9007199254740993', { text: 'v' });
    expect(keyOf(big).ttlMs).toBe('9007199254740993');
    const over = keyLineOf(enc('k'), 'string', '9223372036854775808', { text: 'v' });
    expect(parseImportLine(over)).toEqual({ kind: 'invalid', reason: 'ttl' });
  });

  it('a TTL of 0 had run out: the key is expired, not written', () => {
    expect(parseImportLine(keyLineOf(enc('k'), 'string', '0', { text: 'v' }))).toEqual({
      kind: 'expired'
    });
  });

  it('a bad line names its reason, never its text', () => {
    const line = (value: unknown, type = 'string', ttl = 'null') =>
      `{"key":{"text":"k"},"type":${JSON.stringify(type)},"ttlMs":${ttl},"value":${JSON.stringify(value)}}`;
    expect(parseImportLine('{not json')).toEqual({ kind: 'invalid', reason: 'json' });
    expect(parseImportLine(line({ text: 'v' }, 'vector'))).toEqual({
      kind: 'invalid',
      reason: 'type'
    });
    expect(parseImportLine(line({ text: '\uD800' }))).toEqual({ kind: 'invalid', reason: 'bytes' });
    expect(parseImportLine(line({ base64: 'AP8' }))).toEqual({ kind: 'invalid', reason: 'bytes' });
    expect(parseImportLine(line({ text: 'v', base64: 'AA==' }))).toEqual({
      kind: 'invalid',
      reason: 'bytes'
    });
    expect(parseImportLine(line({ items: [] }, 'list'))).toEqual({
      kind: 'invalid',
      reason: 'empty'
    });
    expect(parseImportLine(line({ members: [[{ text: 'm' }, 'nan']] }, 'zset'))).toEqual({
      kind: 'invalid',
      reason: 'score'
    });
    const entries = (ids: string[]) => ({
      entries: ids.map((id) => ({ id, fields: [[{ text: 'f' }, { text: 'v' }]] }))
    });
    for (const ids of [['0-0'], ['2-1', '1-9'], ['1-1', '1-1'], ['18446744073709551616-0']]) {
      expect(parseImportLine(line(entries(ids), 'stream'))).toEqual({
        kind: 'invalid',
        reason: 'entryId'
      });
    }
    expect(parseImportLine(line({ text: '{"a":' }, 'json'))).toEqual({
      kind: 'invalid',
      reason: 'document'
    });
  });
});

describe('the block of one key', () => {
  const record = (
    value: RedisImportRecord['value'],
    ttlMs: string | null = null
  ): RedisImportRecord => ({
    key: enc('k'),
    ttlMs,
    value
  });

  it('skip writes the value and the TTL; replace puts UNLINK first', () => {
    const r = record({ type: 'string', bytes: enc('v') }, '600');
    expect(words(redisImportBlock(r, 'skip'))).toEqual([
      ['SET', 'k', 'v'],
      ['PEXPIRE', 'k', '600']
    ]);
    expect(words(redisImportBlock(r, 'replace'))[0]).toEqual(['UNLINK', 'k']);
  });

  it('each type, in commands of at most 500 parts', () => {
    const many = Array.from({ length: IMPORT_CHUNK + 1 }, (_, i) => enc(`m${i}`));
    const set = words(redisImportBlock(record({ type: 'set', items: many }), 'skip'));
    expect(set.map((args) => [args[0], args.length - 2])).toEqual([
      ['SADD', IMPORT_CHUNK],
      ['SADD', 1]
    ]);
    expect(
      words(redisImportBlock(record({ type: 'zset', members: [[enc('m'), '1.5']] }), 'skip'))
    ).toEqual([['ZADD', 'k', '1.5', 'm']]);
    expect(words(redisImportBlock(record({ type: 'json', bytes: enc('{}') }), 'skip'))).toEqual([
      ['JSON.SET', 'k', '$', '{}']
    ]);
    expect(
      words(
        redisImportBlock(
          record({ type: 'stream', entries: [{ id: '1-1', fields: [[enc('f'), enc('v')]] }] }),
          'skip'
        )
      )
    ).toEqual([['XADD', 'k', '1-1', 'f', 'v']]);
    expect(words(redisImportBlock(record({ type: 'stream', entries: [] }), 'skip'))).toEqual([
      ['XGROUP', 'CREATE', 'k', 'monghoul-import', '$', 'MKSTREAM'],
      ['XGROUP', 'DESTROY', 'k', 'monghoul-import']
    ]);
  });
});

describe('how the replies end', () => {
  const ok: RedisReply = { kind: 'simple', bytes: enc('OK') };
  const queued: RedisReply = { kind: 'simple', bytes: enc('QUEUED') };
  const error = (text: string): RedisReply => ({ kind: 'error', bytes: enc(text) });
  const exec = (...items: RedisReply[]): RedisReply => ({ kind: 'array', items });

  it('written, and replaced when UNLINK found a key', () => {
    expect(
      classifyImportReplies(
        [ok, queued, queued, exec({ kind: 'integer', text: '1' }, ok)],
        'replace'
      )
    ).toEqual({
      kind: 'written',
      replaced: true
    });
    expect(
      classifyImportReplies(
        [ok, queued, queued, exec({ kind: 'integer', text: '0' }, ok)],
        'replace'
      )
    ).toEqual({
      kind: 'written',
      replaced: false
    });
  });

  it('EXEC null is a conflict; a queue-time NOPERM is denied; an unknown command is unsupported', () => {
    expect(classifyImportReplies([ok, queued, { kind: 'null' }], 'skip').kind).toBe('conflict');
    expect(classifyImportReplies([ok, error('NOPERM no'), error('EXECABORT x')], 'skip')).toEqual({
      kind: 'denied',
      prefix: 'NOPERM'
    });
    expect(
      classifyImportReplies(
        [ok, error("ERR unknown command 'JSON.SET'"), error('EXECABORT x')],
        'skip'
      ).kind
    ).toBe('unsupported');
  });

  it('an error inside EXEC failed; OOM and READONLY stop the run', () => {
    expect(classifyImportReplies([ok, queued, exec(error('WRONGTYPE x'))], 'skip')).toEqual({
      kind: 'failed',
      prefix: 'WRONGTYPE'
    });
    expect(classifyImportReplies([ok, queued, exec(error('OOM no memory'))], 'skip')).toMatchObject(
      {
        kind: 'stop',
        prefix: 'OOM'
      }
    );
    expect(
      classifyImportReplies([ok, error('READONLY replica'), error('EXECABORT x')], 'skip').kind
    ).toBe('stop');
  });
});

describe('the summary in words', () => {
  it('counts what was written and why the rest was not', () => {
    const counts = { ...noImportCounts(), written: 120, replaced: 3, existed: 2, invalid: 1 };
    expect(importSummaryText(counts, 'complete')).toBe(
      '120 keys written, 3 of them replaced. 2 keys existed and were kept. 1 line was not valid.'
    );
    expect(importSummaryText(noImportCounts(), 'stopped')).toBe(
      '0 keys written. Stopped: the rest of the file was not read.'
    );
  });
});
