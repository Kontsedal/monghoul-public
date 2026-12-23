import { storedPlaceOf } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * The place a stored result names: a restored read runs its own statement again, while the tab's
 * text is at the result's revision and the result is the tab's own.
 */

const TEXT = 'SELECT 1; SELECT 2';

const result = (patch: Partial<SqlResult> = {}): SqlResult =>
  ({
    providerId: 'postgresql',
    operationId: 'op-1',
    requestRevision: 3,
    statement: { sourceStartUtf16: 10, sourceEndUtf16: 18 },
    ...patch
  }) as SqlResult;

const tab = (patch: Partial<ProviderQueryTab> = {}, shown: SqlResult = result()) =>
  ({
    requestRevision: 3,
    request: { text: TEXT },
    result: shown,
    ...patch
  }) as ProviderQueryTab;

describe('storedPlaceOf', () => {
  it("gives the statement's place and text at the result's revision", () => {
    expect(storedPlaceOf(result(), tab())).toEqual({
      operationId: 'op-1',
      executedText: 'SELECT 2',
      sourceStartUtf16: 10,
      sourceEndUtf16: 18,
      prefixUtf16: 0,
      requestRevision: 3
    });
  });

  it('a ClickHouse result has the same place', () => {
    const shown = result({ providerId: 'clickhouse' } as Partial<SqlResult>);
    expect(storedPlaceOf(shown, tab({}, shown))?.executedText).toBe('SELECT 2');
  });

  it('none when another window moved the text past the result', () => {
    expect(storedPlaceOf(result(), tab({ requestRevision: 4 }))).toBeNull();
  });

  it('none for a script step: its kept grid is not the tab result', () => {
    const step = result({ operationId: 'op-step' });
    expect(storedPlaceOf(step, tab())).toBeNull();
  });

  it('none for a result with no place, and for offsets outside the text', () => {
    const noPlace = result({ statement: undefined });
    expect(storedPlaceOf(noPlace, tab({}, noPlace))).toBeNull();
    const past = result({ statement: { sourceStartUtf16: 10, sourceEndUtf16: 99 } });
    expect(storedPlaceOf(past, tab({}, past))).toBeNull();
    const backwards = result({ statement: { sourceStartUtf16: 12, sourceEndUtf16: 10 } });
    expect(storedPlaceOf(backwards, tab({}, backwards))).toBeNull();
    expect(storedPlaceOf(result(), undefined)).toBeNull();
  });
});
