import { describe, expect, it } from 'bun:test';
import { duplicateWriteErrors } from '@sidecar/dataTransfer/workers/generateData';

/**
 * Generating into a collection with a unique index must survive a collision.
 *
 * `insertMany(docs, { ordered: false })` inserts everything it can, but it still throws a
 * `MongoBulkWriteError` afterwards to report what it could not. An unguarded `await` would turn
 * "996 of 1000 inserted" into a failed operation that reports nothing. The case is ordinary:
 * generate 1,000 documents twice into the same collection. `makeUnique` derives a unique-indexed
 * field from the document's position, so the second run replays the first run's values and every
 * insert in it is a duplicate.
 *
 * This is the predicate that decides survivable from not. A duplicate is expected and gets
 * counted. Anything else, such as a validation rule, a lost connection or a full disk, must keep
 * propagating, because those are not partial successes.
 */
describe('duplicateWriteErrors', () => {
  it('returns null for an error carrying no write errors at all', () => {
    expect(duplicateWriteErrors(new Error('connection reset'))).toBeNull();
    expect(duplicateWriteErrors({ code: 11000 })).toBeNull();
    expect(duplicateWriteErrors({ writeErrors: [] })).toBeNull();
    expect(duplicateWriteErrors(undefined)).toBeNull();
  });

  it('counts a batch that failed only on duplicate keys, and keeps the driver’s inserted count', () => {
    const result = duplicateWriteErrors({
      writeErrors: [{ code: 11000 }, { code: 11000 }, { code: 11000 }],
      result: { insertedCount: 997 }
    });
    expect(result).toEqual({ count: 3, inserted: 997 });
  });

  it('reads the code from the nested `err` shape the driver also uses', () => {
    const result = duplicateWriteErrors({
      writeErrors: [{ err: { code: 11000 } }],
      result: { insertedCount: 999 }
    });
    expect(result).toEqual({ count: 1, inserted: 999 });
  });

  it('accepts a single write error that is not wrapped in an array', () => {
    const result = duplicateWriteErrors({ writeErrors: { code: 11000 }, insertedCount: 42 });
    expect(result).toEqual({ count: 1, inserted: 42 });
  });

  /**
   * The arm that must NOT be swallowed. One non-duplicate in the batch means the run has a real
   * problem, and reporting it as a partial success would hide it behind a plausible number.
   */
  it('refuses a batch where any write error is not a duplicate', () => {
    expect(
      duplicateWriteErrors({
        writeErrors: [{ code: 11000 }, { code: 121 }],
        result: { insertedCount: 998 }
      })
    ).toBeNull();
  });

  it('falls back to zero inserted when the driver reports no count', () => {
    expect(duplicateWriteErrors({ writeErrors: [{ code: 11000 }] })).toEqual({
      count: 1,
      inserted: 0
    });
  });
});
