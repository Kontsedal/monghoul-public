import { consoleExportSource } from '@renderer/features/redis/console/redisConsole.export';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { describe, expect, it } from 'vitest';

/**
 * A console result's export source: the Redis route, the formats by the reply's shape, a cut value,
 * the count's noun, and none for a result that has no reply to write.
 */

const bulk = (text: string, size = text.length) =>
  ({ kind: 'bulk', bytes: { base64: btoa(text), size } }) as const;

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  command: 'XRANGE',
  commandClass: 'read',
  reply: { kind: 'array', items: [bulk('a')] },
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

const TABLE = {
  kind: 'tabular' as const,
  columns: [],
  rows: [],
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete' as const,
    continuation: null,
    rerunRequired: false
  }
};

describe('consoleExportSource', () => {
  it("names the Redis route, the reply's formats, its noun, and no All rows", () => {
    expect(consoleExportSource(result())).toEqual({
      engine: 'redis',
      hasCut: false,
      formats: ['json'],
      unit: { one: 'item', many: 'items' }
    });
    expect(
      consoleExportSource(result({ reply: { kind: 'map', entries: [] }, table: TABLE }))
    ).toEqual({
      engine: 'redis',
      hasCut: false,
      formats: ['csv', 'tsv', 'json', 'excel'],
      unit: { one: 'entry', many: 'entries' }
    });
  });

  it('says a value is cut', () => {
    expect(consoleExportSource(result({ reply: bulk('abc', 9) }))?.hasCut).toBe(true);
  });

  it('gives none for an error, a stop, a withheld reply or no result', () => {
    expect(consoleExportSource(undefined)).toBeUndefined();
    expect(consoleExportSource(result({ status: 'error', reply: undefined }))).toBeUndefined();
    expect(consoleExportSource(result({ status: 'cancelled' }))).toBeUndefined();
    expect(consoleExportSource(result({ reply: undefined }))).toBeUndefined();
    expect(consoleExportSource(result({ rowsWithheld: true }))).toBeUndefined();
  });

  it('marks an item, size or depth cut partial with the kept count; a value cut is not', () => {
    const items = consoleExportSource(
      result({
        completeness: { complete: false, reason: 'item-limit' },
        reply: { kind: 'array', items: [bulk('a'), bulk('b')], cut: { kept: 2, total: 9 } }
      })
    );
    expect(items).toMatchObject({ partial: true, kept: 2 });
    for (const reason of ['byte-limit', 'depth-limit'] as const) {
      expect(
        consoleExportSource(result({ completeness: { complete: false, reason } }))
      ).toMatchObject({ partial: true, kept: 1 });
    }
    const values = consoleExportSource(
      result({ completeness: { complete: false, reason: 'value-limit' } })
    );
    expect(values).not.toHaveProperty('partial');
    expect(values).not.toHaveProperty('kept');
  });
});
