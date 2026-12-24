import { describe, expect, it } from 'bun:test';
import {
  type CommandWriteReviewBinding,
  reviewTextDigest,
  type SqlWriteReviewBinding,
  WRITE_REVIEW_TTL_MS,
  type WriteReviewBinding,
  WriteReviews
} from '@sidecar/providers/writes/writeReviews';

/**
 * The review tokens of SQL writes: single use, 60 seconds, bound to the tab, the revision, the
 * statement's place, the text, the target, the class and the configuration revision. A refused
 * token is spent.
 */

const binding = (over: Partial<SqlWriteReviewBinding> = {}): SqlWriteReviewBinding => ({
  tabId: 'tab-1',
  requestRevision: 3,
  subject: null,
  startUtf16: 0,
  endUtf16: 13,
  textDigest: reviewTextDigest('DELETE FROM t'),
  connectionId: 'pg-1',
  database: 'shop',
  schema: 'public',
  statementClass: 'dml',
  configRevision: 7,
  ...over
});

describe('write review tokens', () => {
  it("a tree action's token reviews its subject only, never a draft's Run", () => {
    const reviews = new WriteReviews(() => 0);
    const action = binding({ tabId: null, requestRevision: null, subject: 'drop:k1' });
    const forDraft = reviews.prepare(binding());
    expect(reviews.consume(forDraft.token, action)).toBe(false);
    const forTable = reviews.prepare(action);
    expect(reviews.consume(forTable.token, { ...action, subject: 'drop:k2' })).toBe(false);
    const again = reviews.prepare(action);
    expect(reviews.consume(again.token, action)).toBe(true);
    expect(reviews.consume(again.token, action)).toBe(false);
  });

  it('a token reviews its binding once', () => {
    const reviews = new WriteReviews();
    const { token, expiresAt } = reviews.prepare(binding());
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(expiresAt).toBeGreaterThan(Date.now());
    expect(reviews.consume(token, binding())).toBe(true);
    expect(reviews.consume(token, binding())).toBe(false);
  });

  it('each bound field refuses another value, and the refusal spends the token', () => {
    const changes: Partial<WriteReviewBinding>[] = [
      { tabId: 'tab-2' },
      { requestRevision: 4 },
      { startUtf16: 1 },
      { endUtf16: 12 },
      { textDigest: reviewTextDigest('DELETE FROM u') },
      { connectionId: 'pg-2' },
      { database: 'other' },
      { schema: null },
      { statementClass: 'ddl' },
      { configRevision: 8 }
    ];
    const reviews = new WriteReviews();
    for (const change of changes) {
      const { token } = reviews.prepare(binding());
      expect([change, reviews.consume(token, binding(change))]).toEqual([change, false]);
      expect(reviews.consume(token, binding())).toBe(false);
    }
  });

  it('a token expires after 60 seconds, and an unknown token reviews nothing', () => {
    let now = 1_000;
    const reviews = new WriteReviews(() => now);
    const { token, expiresAt } = reviews.prepare(binding());
    expect(expiresAt).toBe(1_000 + WRITE_REVIEW_TTL_MS);
    now += WRITE_REVIEW_TTL_MS;
    expect(reviews.consume(token, binding())).toBe(false);
    expect(reviews.consume('00000000-0000-4000-8000-000000000000', binding())).toBe(false);
  });

  it('keeps at most 256 tokens; the oldest goes first', () => {
    const reviews = new WriteReviews();
    const first = reviews.prepare(binding()).token;
    const second = reviews.prepare(binding()).token;
    for (let i = 0; i < 255; i++) reviews.prepare(binding());
    expect(reviews.consume(first, binding())).toBe(false);
    expect(reviews.consume(second, binding())).toBe(true);
  });
});

describe("a command engine's review tokens", () => {
  const command = (over: Partial<CommandWriteReviewBinding> = {}): CommandWriteReviewBinding => ({
    engine: 'command',
    tabId: 'tab-r',
    requestRevision: 2,
    subject: null,
    requestDigest: 'digest-of-the-request',
    connectionId: 'rd-1',
    database: '0',
    configRevision: 4,
    reasons: 'del-many',
    ...over
  });

  it('reviews exactly its binding, once', () => {
    const reviews = new WriteReviews(() => 0);
    const { token } = reviews.prepare(command());
    expect(reviews.consume(token, command())).toBe(true);
    expect(reviews.consume(token, command())).toBe(false);
  });

  it('a change of any field refuses it, and the token is spent', () => {
    const reviews = new WriteReviews(() => 0);
    for (const changed of [
      { requestDigest: 'another-text' },
      { database: '1' },
      { configRevision: 5 },
      { tabId: 'tab-other' },
      { requestRevision: 3 },
      { subject: 'delete:k' },
      { connectionId: 'rd-2' },
      // A reason the confirm did not show.
      { reasons: 'del-many,rename-existing' }
    ]) {
      const { token } = reviews.prepare(command());
      expect(reviews.consume(token, command(changed))).toBe(false);
      expect(reviews.consume(token, command())).toBe(false);
    }
  });

  it('a SQL token never reviews a command binding, nor the reverse', () => {
    const reviews = new WriteReviews(() => 0);
    const sql = reviews.prepare(binding());
    expect(reviews.consume(sql.token, command() as WriteReviewBinding)).toBe(false);
    const forCommand = reviews.prepare(command());
    expect(reviews.consume(forCommand.token, binding())).toBe(false);
    // A binding with an extra key is another binding: the check compares the key counts too.
    const plain = reviews.prepare(binding());
    const extra = { ...binding(), engine: 'command' } as unknown as WriteReviewBinding;
    expect(reviews.consume(plain.token, extra)).toBe(false);
  });
});
