import { describe, expect, it } from 'bun:test';
import { containsCredential, REDACTED, redactQueryText } from '@shared/query/queryRedaction';

/**
 * The credential cases that reached `operation_logs.query_code` in clear text, and the
 * non-credential cases that must survive untouched.
 *
 * The second group is the one that matters for regressions: a redactor that eats an ordinary
 * field makes the log wrong, and a wrong log is harder to notice than a missing one.
 */

describe('redactQueryText, on a credential', () => {
  it('takes the password out of createUser and leaves the rest of the query', () => {
    const code = "db.createUser({ user: 'svc', pwd: 'hunter2', roles: ['readWrite'] })";
    const out = redactQueryText(code);

    expect(out).not.toContain('hunter2');
    expect(out).toBe(`db.createUser({ user: 'svc', pwd: '${REDACTED}', roles: ['readWrite'] })`);
  });

  it('handles the double-quoted and backtick spellings', () => {
    expect(redactQueryText('db.createUser({ pwd: "s3cret" })')).toBe(
      `db.createUser({ pwd: "${REDACTED}" })`
    );
    expect(redactQueryText('db.createUser({ pwd: `s3cret` })')).toBe(
      `db.createUser({ pwd: \`${REDACTED}\` })`
    );
  });

  it('redacts every secret-shaped key, not only the first', () => {
    const out = redactQueryText("({ apiKey: 'a', privateKey: 'b', sessionToken: 'c' })");

    expect(out).not.toContain("'a'");
    expect(out).not.toContain("'b'");
    expect(out).not.toContain("'c'");
  });

  it('keeps the username but not the password in a connection URI', () => {
    const out = redactQueryText("connect('mongodb+srv://appuser:p%40ssw0rd@cluster.example.net')");

    expect(out).toContain('appuser');
    expect(out).not.toContain('p%40ssw0rd');
    expect(out).toBe(`connect('mongodb+srv://appuser:${REDACTED}@cluster.example.net')`);
  });

  it('survives a quote escaped inside the secret', () => {
    const out = redactQueryText("db.createUser({ pwd: 'it\\'s secret', user: 'svc' })");

    expect(out).not.toContain('secret');
    expect(out).toContain("user: 'svc'");
  });
});

describe('redactQueryText, on a query with nothing to hide', () => {
  it('returns an ordinary find unchanged', () => {
    const code = "db.orders.find({ status: { $ne: 'cancelled' } }).sort({ placedAt: -1 })";

    expect(redactQueryText(code)).toBe(code);
  });

  it('keeps a field whose name merely starts with a secret word', () => {
    const code = "db.users.find({ passwordResetAt: { $gt: ISODate('2026-01-01') } })";

    expect(redactQueryText(code)).toBe(code);
  });

  it('keeps a field whose name merely ends with one, because the key is not the secret', () => {
    // `lastToken` is somebody's own field. Only a whole-word key is a credential.
    const code = "db.sessions.find({ lastToken: 'abc' })";

    expect(redactQueryText(code)).toBe(code);
  });

  it('leaves a mongodb URI with no credentials alone', () => {
    const code = "connect('mongodb://localhost:27017/shop')";

    expect(redactQueryText(code)).toBe(code);
  });
});

/**
 * The same two patterns, asked as a question.
 *
 * `favorite_queries.code` and `snippets` are the artifacts this module deliberately does not
 * redact, because one that comes back holding `[redacted]` is broken rather than safe. The app
 * warns on save instead, and this is what it asks.
 */
describe('containsCredential', () => {
  it('finds a password on a key', () => {
    expect(containsCredential("db.createUser({ user: 'svc', pwd: 'hunter2' })")).toBe(true);
  });

  it('finds a credential in a connection URI', () => {
    expect(containsCredential("connect('mongodb://svc:hunter2@cluster0/shop')")).toBe(true);
  });

  it('says no to a query with no credential in it', () => {
    expect(containsCredential("db.orders.find({ status: 'paid' })")).toBe(false);
  });

  it('says no to a field whose name merely ends with a secret word', () => {
    expect(containsCredential("db.sessions.find({ lastToken: 'abc' })")).toBe(false);
  });

  it('says no to a URI with no credentials', () => {
    expect(containsCredential("connect('mongodb://localhost:27017/shop')")).toBe(false);
  });

  it('treats absent and empty text as nothing to warn about', () => {
    expect(containsCredential(undefined)).toBe(false);
    expect(containsCredential('')).toBe(false);
  });

  /**
   * Both patterns carry `/g`, and `test` on a global regex advances `lastIndex` and resumes from
   * there, so the same string would answer true then false. The detector builds non-global copies
   * from `.source` for exactly this.
   */
  it('gives the same answer every time it is asked', () => {
    const code = "db.createUser({ pwd: 'hunter2' })";
    const uri = "connect('mongodb://svc:hunter2@cluster0/shop')";
    for (let i = 0; i < 3; i++) {
      expect(containsCredential(code)).toBe(true);
      expect(containsCredential(uri)).toBe(true);
    }
  });

  /** And it never changes the text — redaction is the other function. */
  it('reads without rewriting', () => {
    const code = "db.createUser({ pwd: 'hunter2' })";
    containsCredential(code);
    expect(code).toBe("db.createUser({ pwd: 'hunter2' })");
  });
});
