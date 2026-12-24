import { describe, expect, it } from 'bun:test';
import { planPostgresqlRun } from '@sidecar/providers/postgresql/contract/postgresqlRunPlan';
import type { PostgresqlRunProfile } from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import { StatementNotSupportedError } from '@sidecar/providers/providerUnavailable';
import { reviewTextDigest, WriteReviews } from '@sidecar/providers/writes/writeReviews';
import {
  needsWriteReview,
  requireWriteReview,
  reviewBindingOf,
  WRITE_REVIEW_INVALID_TEXT,
  WRITE_REVIEW_REQUIRED_TEXT
} from '@sidecar/query/providerWriteReview';

/** Which Run needs the user's review, and what its token is bound to. */

const plan = (text: string) =>
  planPostgresqlRun(
    selectPostgresqlStatement,
    text,
    { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
    { explain: false, parameters: [], writes: true }
  );

const profile = (
  over: { accessMode?: 'read-only' | 'read-write'; writeProtection?: boolean } = {}
) =>
  ({
    id: 'pg-1',
    providerId: 'postgresql',
    name: 'Shop',
    storeResultDocs: 'on',
    writeProtection: over.writeProtection ?? false,
    target: {
      connectionId: 'pg-1',
      revision: 7,
      config: { accessMode: over.accessMode ?? 'read-write' }
    }
  }) as unknown as PostgresqlRunProfile;

describe('needsWriteReview', () => {
  it('a destructive write and a write on a protected profile ask; a read and a plain write do not', async () => {
    expect(needsWriteReview(await plan('DELETE FROM t'), profile())).toBe(true);
    expect(needsWriteReview(await plan('INSERT INTO t VALUES (1)'), profile())).toBe(false);
    expect(
      needsWriteReview(await plan('INSERT INTO t VALUES (1)'), profile({ writeProtection: true }))
    ).toBe(true);
    expect(needsWriteReview(await plan('SELECT 1'), profile({ writeProtection: true }))).toBe(
      false
    );
  });

  it('a read-only profile asks nothing it would refuse', async () => {
    const destructive = await plan('DELETE FROM t');
    expect(needsWriteReview(destructive, profile({ accessMode: 'read-only' }))).toBe(false);
  });
});

describe('reviewBindingOf', () => {
  it('binds the tab, the revision, the place, the text, the target, the class and the configuration', async () => {
    const planned = await plan('DELETE FROM t');
    expect(
      reviewBindingOf(
        { id: 'tab-1', requestRevision: 3, request: { database: 'shop', schema: 'sales' } },
        planned,
        profile()
      )
    ).toEqual({
      tabId: 'tab-1',
      requestRevision: 3,
      subject: null,
      startUtf16: 0,
      endUtf16: 13,
      textDigest: reviewTextDigest('DELETE FROM t'),
      connectionId: 'pg-1',
      database: 'shop',
      schema: 'sales',
      statementClass: 'dml',
      configRevision: 7
    });
  });
});

describe('requireWriteReview', () => {
  const tab = { id: 'tab-1', requestRevision: 3, request: { database: 'shop', schema: 'sales' } };

  function refusalOf(work: () => void): StatementNotSupportedError {
    try {
      work();
    } catch (error) {
      expect(error).toBeInstanceOf(StatementNotSupportedError);
      return error as StatementNotSupportedError;
    }
    throw new Error('The review was not refused');
  }

  it('a Run with no token is write-review-required, and a wrong token is write-review-invalid', async () => {
    const binding = reviewBindingOf(tab, await plan('DELETE FROM t'), profile());
    const reviews = new WriteReviews();
    const missing = refusalOf(() => requireWriteReview(reviews, undefined, binding));
    expect(missing.reason).toBe('write-review-required');
    expect(missing.message).toBe(WRITE_REVIEW_REQUIRED_TEXT);
    const wrong = refusalOf(() => requireWriteReview(reviews, 'not-a-token', binding));
    expect(wrong.reason).toBe('write-review-invalid');
    expect(wrong.message).toBe(WRITE_REVIEW_INVALID_TEXT);
    // No review service at all: a token cannot be valid.
    expect(refusalOf(() => requireWriteReview(undefined, 'x', binding)).reason).toBe(
      'write-review-invalid'
    );
  });

  it('a prepared token passes once and is spent', async () => {
    const binding = reviewBindingOf(tab, await plan('DELETE FROM t'), profile());
    const reviews = new WriteReviews();
    const { token } = reviews.prepare(binding);
    expect(() => requireWriteReview(reviews, token, binding)).not.toThrow();
    expect(refusalOf(() => requireWriteReview(reviews, token, binding)).reason).toBe(
      'write-review-invalid'
    );
  });
});
