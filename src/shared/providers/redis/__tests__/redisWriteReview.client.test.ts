import { REDIS_REVIEW_LABELS } from '@shared/providers/redis/redisWriteReview';
import { describe, expect, it } from 'vitest';

/**
 * The review's reason labels: each reads after the confirm strip's WRITES as a short noun phrase,
 * as SQL's do ("every row (no WHERE)", "DROP").
 */
describe('REDIS_REVIEW_LABELS', () => {
  it('each label is a noun phrase with no article, and the three that were sentences are short', () => {
    for (const label of Object.values(REDIS_REVIEW_LABELS)) {
      expect(label, label).not.toMatch(/^(a|an|the) /i);
    }
    expect(REDIS_REVIEW_LABELS['store-existing']).toBe(
      '*STORE, BITOP, COPY, SORT or GEORADIUS result over a key that exists'
    );
    expect(REDIS_REVIEW_LABELS['not-checked-existing']).toBe('keys that may exist (not checked)');
    expect(REDIS_REVIEW_LABELS['import-replace']).toBe('Import over keys that exist');
  });
});
