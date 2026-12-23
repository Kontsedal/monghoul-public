import type { RedisInspectorState } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { tableNotes } from '@renderer/features/redis/values/redisTableValue';
import { describe, expect, it } from 'vitest';

/**
 * The notes of an inspector table: why a page is short or a column is missing, in words.
 */

const state = (patch: Partial<RedisInspectorState>, valuesComplete = true, fieldTtls?: string) =>
  ({
    base64: 'a',
    phase: 'done',
    goTo: false,
    answer: 'ok',
    value: {
      shape: 'table',
      table: { completeness: { valuesComplete } },
      ...(fieldTtls ? { extra: { fieldTtls } } : {})
    },
    ...patch
  }) as unknown as RedisInspectorState;
const page = (cut: 'bytes' | 'values' | 'items' | null, kept = 1) => ({
  page: { cursor: '0', next: null, unit: 'items' as const, kept, cut }
});

describe('tableNotes', () => {
  it('says why a page is short or a column is missing', () => {
    expect(tableNotes(state(page(null)))).toEqual([]);
    expect(tableNotes(state(page('bytes')))).toEqual([
      'This page stops at 8 MiB. Load more goes on after the last row shown.'
    ]);
    expect(tableNotes(state(page(null), false))).toEqual([
      'Some values are cut at 1 MiB: they show a cut badge.'
    ]);
    expect(tableNotes(state(page(null), true, 'unavailable'))).toEqual([
      'This server cannot read field TTLs (Redis 7.4 and later can).'
    ]);
    expect(tableNotes(state(page(null), true, 'denied'))).toEqual([
      'No permission to read the field TTLs.'
    ]);
    expect(tableNotes(state(page(null), true, 'none'))).toEqual([]);
    expect(tableNotes(state(page(null), true, 'read'))).toEqual([]);
    // The notes cover every page loaded, not only the last.
    const mixed = {
      ...state(page(null), true, 'read'),
      value: {
        shape: 'table',
        table: { completeness: { valuesComplete: true } },
        extra: { fieldTtls: 'read' },
        fieldTtlReads: [{ readAt: 1 }, { unread: 'denied' }, { unread: 'skipped' }]
      }
    } as unknown as RedisInspectorState;
    // Some pages read their TTLs: each note says "some".
    expect(tableNotes(mixed)).toEqual([
      'No permission to read the TTLs of some fields; their rows show Not read.',
      'Some field names are too long to read their TTLs here; their rows show Not read.'
    ]);
    // A page cut at its row bound says how many rows show.
    expect(tableNotes(state(page('items', 10_000)))).toEqual(['Showing the first 10,000 rows.']);
  });
});
