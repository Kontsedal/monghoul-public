import { describe, expect, it } from 'bun:test';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import {
  REDIS_EXPORT_JSON_VERSION,
  redisExportCount,
  redisExportFormats,
  redisReplyJsonText,
  redisResultHasCut
} from '@shared/providers/redis/redisResultExport';

/**
 * The pure half of a console result's export: the formats by the reply's shape, a cut value found
 * at any depth, the count each format writes, and the typed JSON with the command's name and no
 * argument.
 */

const bulk = (text: string, size = Buffer.byteLength(text)): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: Buffer.from(text).toString('base64'), size }
});

const TABLE = {
  kind: 'tabular' as const,
  columns: [],
  rows: [
    ['1', 'a'],
    ['2', 'b']
  ],
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete' as const,
    continuation: null,
    rerunRequired: false
  }
};

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '3',
  command: 'LRANGE',
  commandClass: 'read',
  reply: { kind: 'array', items: [bulk('a'), bulk('b')] },
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

describe('a console result export', () => {
  it('offers every format for a table and JSON only for any other reply', () => {
    expect(redisExportFormats(result({ table: TABLE }))).toEqual(['csv', 'tsv', 'json', 'xlsx']);
    expect(redisExportFormats(result())).toEqual(['json']);
    expect(redisExportFormats(result({ reply: bulk('v') }))).toEqual(['json']);
  });

  it('finds a cut value in the table or at any depth of the reply, and nothing else', () => {
    expect(redisResultHasCut(result({ table: TABLE }))).toBe(false);
    expect(
      redisResultHasCut(
        result({
          table: { ...TABLE, completeness: { ...TABLE.completeness, valuesComplete: false } }
        })
      )
    ).toBe(true);
    const deep: RedisReplyJson = {
      kind: 'map',
      entries: [[bulk('k'), { kind: 'array', items: [{ kind: 'array', items: [bulk('x', 9)] }] }]]
    };
    expect(redisResultHasCut(result({ reply: deep }))).toBe(true);
    const cutKey: RedisReplyJson = { kind: 'map', entries: [[bulk('k', 9), bulk('v')]] };
    expect(redisResultHasCut(result({ reply: cutKey }))).toBe(true);
    // An item cut is not a cut value: the badge and the strip say it.
    expect(
      redisResultHasCut(
        result({
          completeness: { complete: false, reason: 'item-limit' },
          reply: { kind: 'array', items: [bulk('a')], cut: { kept: 1, total: 9 } }
        })
      )
    ).toBe(false);
    expect(redisResultHasCut(result({ reply: undefined }))).toBe(false);
  });

  it('counts the table rows in a flat format and the kept top-level items in JSON', () => {
    expect(redisExportCount(result({ table: TABLE }), 'csv')).toBe(2);
    expect(redisExportCount(result({ table: TABLE }), 'xlsx')).toBe(2);
    const cut = result({
      reply: { kind: 'array', items: [bulk('a')], cut: { kept: 1, total: 9 } }
    });
    expect(redisExportCount(cut, 'json')).toBe(1);
    expect(
      redisExportCount(
        result({ reply: { kind: 'map', entries: [[bulk('k'), bulk('v')]] } }),
        'json'
      )
    ).toBe(1);
    expect(redisExportCount(result({ reply: bulk('v') }), 'json')).toBe(1);
    expect(redisExportCount(result({ reply: { kind: 'null' } }), 'json')).toBe(0);
    expect(redisExportCount(result({ reply: undefined }), 'json')).toBe(0);
    // A flat format of a reply with no table counts as JSON does.
    expect(redisExportCount(result(), 'csv')).toBe(2);
    // JSON writes the whole kept reply, though a table cut at its budget holds fewer rows.
    const three = { kind: 'array' as const, items: [bulk('a'), bulk('b'), bulk('c')] };
    expect(redisExportCount(result({ reply: three, table: TABLE }), 'json')).toBe(3);
    expect(redisExportCount(result({ reply: three, table: TABLE }), 'tsv')).toBe(2);
  });

  it('writes the typed reply with its command name, database, time, cut and notices', () => {
    const json = JSON.parse(
      redisReplyJsonText(
        result({
          completeness: { complete: false, reason: 'item-limit' },
          notices: [{ code: 'count-cut', text: 'COUNT 100000 was cut to 5000' }]
        })
      )
    );
    expect(json).toEqual({
      version: REDIS_EXPORT_JSON_VERSION,
      command: 'LRANGE',
      database: '3',
      executedAt: '2026-11-01T12:00:00.000Z',
      reply: { kind: 'array', items: [bulk('a'), bulk('b')] },
      completeness: { complete: false, reason: 'item-limit' },
      notices: [{ code: 'count-cut', text: 'COUNT 100000 was cut to 5000' }]
    });
    const bare = JSON.parse(redisReplyJsonText(result({ command: undefined, reply: undefined })));
    expect([bare.command, bare.reply, bare.notices]).toEqual([null, null, []]);
  });
});
