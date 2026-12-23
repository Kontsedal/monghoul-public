import { describe, expect, it } from 'bun:test';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import type { TabularPayload } from '@shared/providers/tabular';
import { readCellOf, readValueOf } from '@sidecar/mcp/tools/redis/redisReadValue';

/**
 * A key read in `redis_read_key`'s forms: a string page as text or base64, a page cut inside a
 * character holding its bytes for the next page, table cells in their exact forms, a reply as it
 * is, an info command only when the table runs it, and a stream's XINFO STREAM left out.
 */

type Ok = Extract<RedisInspectorRead, { state: 'ok' }>;

const bulk = (bytes: Uint8Array) =>
  ({
    kind: 'bulk',
    bytes: { base64: Buffer.from(bytes).toString('base64'), size: bytes.length }
  }) as const;

const read = (patch: Partial<Ok>): Ok => ({
  state: 'ok',
  fact: { key: 'aw==', state: 'ok', type: 'string' },
  value: { shape: 'reply', reply: { kind: 'null' } },
  page: { cursor: '0', next: null, unit: 'bytes', kept: 0, cut: null },
  observedAt: 1,
  ...patch
});

const table = (rows: TabularPayload['rows']): TabularPayload => ({
  kind: 'tabular',
  columns: [
    {
      id: 'c0',
      ordinal: 0,
      name: 'field',
      typeName: 'bulk',
      format: 'redis-text',
      category: 'text'
    },
    {
      id: 'c1',
      ordinal: 1,
      name: 'value',
      typeName: 'bulk',
      format: 'redis-text',
      category: 'text'
    }
  ],
  rows,
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
});

describe('the value of a key read', () => {
  it('a string page is its text, or its bytes as base64 when they are not UTF-8', () => {
    const text = readValueOf(
      read({ value: { shape: 'reply', reply: bulk(new TextEncoder().encode('héllo')) } })
    );
    expect(text.value).toEqual({ shape: 'string', text: 'héllo' });
    const binary = readValueOf(
      read({ value: { shape: 'reply', reply: bulk(Uint8Array.of(0xff, 0x00)) } })
    );
    expect(binary.value).toEqual({ shape: 'string', base64: '/wA=', bytes: 2 });
  });

  it('a page cut inside a character holds its bytes back for the next page', () => {
    // 'é' is c3 a9: a page that ends after c3 holds it back, and the next page starts at it.
    const bytes = Uint8Array.of(0x61, 0x62, 0xc3);
    const out = readValueOf(
      read({
        value: { shape: 'reply', reply: bulk(bytes) },
        page: { cursor: '0', next: '3', unit: 'bytes', kept: 3, cut: null }
      })
    );
    expect(out.value).toEqual({ shape: 'string', text: 'ab' });
    expect(out.page).toMatchObject({ next: '2', kept: 2 });
    // A JSON text cut at the bound has no next page, and drops the cut character too.
    const json = readValueOf(
      read({
        fact: { key: 'aw==', state: 'ok', type: 'ReJSON-RL' },
        value: { shape: 'reply', reply: bulk(bytes) },
        page: { cursor: '0', next: null, unit: 'bytes', kept: 3, cut: 'values' }
      })
    );
    expect(json.value).toEqual({ shape: 'string', text: 'ab' });
    expect(json.page).toMatchObject({ next: null, kept: 2, cut: 'values' });
    // On the last page nothing follows, so the bytes stay whole, as base64.
    const last = readValueOf(read({ value: { shape: 'reply', reply: bulk(bytes) } }));
    expect(last.value).toMatchObject({
      shape: 'string',
      base64: Buffer.from(bytes).toString('base64')
    });
  });

  it('a JSON document is a string with its type and memory; another reply stays a reply', () => {
    const json = readValueOf(
      read({
        fact: { key: 'aw==', state: 'ok', type: 'ReJSON-RL' },
        value: {
          shape: 'reply',
          reply: bulk(new TextEncoder().encode('{"a":12345678901234567890}')),
          extra: { jsonType: 'object', memory: '64' }
        }
      })
    );
    expect(json).toMatchObject({
      value: { shape: 'string', text: '{"a":12345678901234567890}' },
      extra: { jsonType: 'object', memory: '64' }
    });
    const reply = readValueOf(
      read({
        fact: { key: 'aw==', state: 'ok', type: 'stream' },
        value: { shape: 'reply', reply: { kind: 'array', items: [] } }
      })
    );
    expect(reply.value).toEqual({ shape: 'reply', reply: { kind: 'array', items: [] } });
  });

  it('table cells keep their exact forms, and numbers stay text', () => {
    expect(readCellOf('42')).toBe('42');
    expect(readCellOf(null)).toBeNull();
    expect(readCellOf({ kind: 'bytes', hex: 'ff00', originalBytes: 2 })).toEqual({
      base64: '/wA=',
      bytes: 2
    });
    expect(readCellOf({ kind: 'bytes', hex: 'ff', originalBytes: 9 })).toEqual({
      base64: '/w==',
      bytes: 9,
      cut: true
    });
    expect(readCellOf({ kind: 'truncated', prefix: 'abc', originalBytes: 40000 })).toEqual({
      text: 'abc',
      bytes: 40000,
      cut: true
    });
    const out = readValueOf(
      read({
        fact: { key: 'aw==', state: 'ok', type: 'hash' },
        value: { shape: 'table', table: table([['name', 'Ada']]), extra: { fieldTtls: 'none' } },
        page: { cursor: '0', next: null, unit: 'fields', kept: 1, cut: null }
      })
    );
    expect(out).toMatchObject({
      value: { shape: 'table', columns: ['field', 'value'], rows: [['name', 'Ada']] },
      extra: { fieldTtls: 'none' }
    });
  });

  it("leaves a stream's XINFO STREAM out, and keeps its groups as a table", () => {
    const out = readValueOf(
      read({
        fact: { key: 'aw==', state: 'ok', type: 'stream' },
        value: {
          shape: 'table',
          table: table([]),
          extra: {
            info: { kind: 'map', entries: [] },
            groups: table([['g1', '2']]),
            groupsState: 'read'
          }
        }
      })
    );
    expect(out.extra).not.toHaveProperty('info');
    expect(out.extra).toMatchObject({
      groups: { columns: ['field', 'value'], rows: [['g1', '2']] },
      groupsState: 'read'
    });
  });

  it('gives an info command only when the command table runs it', () => {
    const accepted = readValueOf(read({ value: { shape: 'none', infoCommand: 'MEMORY USAGE k' } }));
    expect(accepted.value).toEqual({ shape: 'none', infoCommand: 'MEMORY USAGE k' });
    for (const infoCommand of ['BF.INFO k', 'GET a\nGET b', null]) {
      expect(readValueOf(read({ value: { shape: 'none', infoCommand } })).value).toEqual({
        shape: 'none',
        infoCommand: null
      });
    }
  });
});
