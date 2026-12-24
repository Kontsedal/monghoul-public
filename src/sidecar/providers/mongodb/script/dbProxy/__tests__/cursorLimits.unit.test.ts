import { describe, expect, it } from 'bun:test';
import {
  createCursorLimits,
  limitCaps,
  pipelineCaps,
  readCap,
  USER_LIMITED_RESULT_BUDGET
} from '@sidecar/providers/mongodb/script/dbProxy/cursorLimits';

describe('cursorLimits', () => {
  it('records a cursor, and forgets it when its limit is lifted', () => {
    const limits = createCursorLimits();
    const cursor = {};
    expect(limits.has(cursor)).toBe(false);
    limits.set(cursor, true);
    expect(limits.has(cursor)).toBe(true);
    limits.set(cursor, false);
    expect(limits.has(cursor)).toBe(false);
    expect(limits.has(undefined)).toBe(false);
    expect(limits.has([{ a: 1 }])).toBe(false);
  });

  it('reads a limit as the driver does: 0 is no limit', () => {
    expect([5, -5, 0, undefined, Number.NaN, '5'].map(limitCaps)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false
    ]);
  });

  it('finds $limit only among the outer stages', () => {
    expect(pipelineCaps([{ $match: {} }, { $limit: 3 }])).toBe(true);
    expect(pipelineCaps([{ $skip: 3 }])).toBe(false);
    expect(pipelineCaps([{ $facet: { a: [{ $limit: 1 }] } }])).toBe(false);
    expect(pipelineCaps(undefined)).toBe(false);
  });

  it('reads a user-limited cursor to the budget, and any other to the result cap', () => {
    const base = { capUserLimited: false, resultLimit: 1000 };
    expect(readCap({ ...base, userLimited: false })).toBe(1000);
    expect(readCap({ ...base, userLimited: true })).toBe(USER_LIMITED_RESULT_BUDGET);
    expect(readCap({ ...base, userLimited: true, capUserLimited: true })).toBe(1000);
    // A result cap above the budget is not lowered by a limit the user wrote.
    expect(readCap({ ...base, userLimited: true, resultLimit: 200_000 })).toBe(200_000);
  });
});
