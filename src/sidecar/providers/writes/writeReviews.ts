/**
 * The user's review of a write, for every engine: a single-use token that lets one Run send a write that needs a confirm.
 * `providerTabs.prepareWriteReview` issues it after the client showed MongoDB's confirm;
 * `providerTabs.execute` consumes it. A SQL token is bound to the tab, its request revision, the
 * statement's range, the executed text, the target, the class and the profile's configuration
 * revision; a command engine's token (Redis) to the tab or the action, the request's digest, the
 * target, the configuration revision and the reasons the confirm showed. It lives 60 seconds. A
 * changed source, a changed target, a new revision or a second use refuses it, and a refused
 * token is spent. A token of one kind
 * never reviews a binding of the other.
 */
import { createHash, randomUUID } from 'node:crypto';

/** How long a review token lives. */
export const WRITE_REVIEW_TTL_MS = 60_000;
/** The most tokens kept at once; the oldest goes first. Each window asks for one at a time. */
const MAX_TOKENS = 256;

/** What a SQL review token is bound to. */
export interface SqlWriteReviewBinding {
  /** The draft's tab and revision; null for a tree action, which has no tab. */
  tabId: string | null;
  requestRevision: number | null;
  /**
   * A tree action's verb and target (`drop:<locator key>`), or null for a draft's Run: a token of
   * one never reviews the other.
   */
  subject: string | null;
  startUtf16: number;
  endUtf16: number;
  /** SHA-256 of the executed text. */
  textDigest: string;
  connectionId: string;
  database: string;
  schema: string | null;
  statementClass: 'dml' | 'ddl';
  configRevision: number;
}

/**
 * What a command engine's review token is bound to: the request's digest stands for its
 * text, so a text changed after the review is a new request and is classified again. The
 * reasons are the codes the confirm showed, sorted: a write that became destructive after the
 * review, such as a RENAME onto a key another client made, needs a new review.
 */
export interface CommandWriteReviewBinding {
  engine: 'command';
  tabId: string | null;
  requestRevision: number | null;
  subject: string | null;
  requestDigest: string;
  connectionId: string;
  database: string;
  configRevision: number;
  reasons: string;
}

/** What a review token is bound to. */
export type WriteReviewBinding = SqlWriteReviewBinding | CommandWriteReviewBinding;

/** The digest a binding keeps of the executed text. */
export function reviewTextDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The same keys with the same values: a SQL binding never equals a command binding. */
function same(a: WriteReviewBinding, b: WriteReviewBinding): boolean {
  const left = Object.entries(a);
  const right = new Map(Object.entries(b));
  if (left.length !== right.size) return false;
  return left.every(([key, value]) => right.has(key) && right.get(key) === value);
}

export class WriteReviews {
  private readonly tokens = new Map<string, { binding: WriteReviewBinding; expiresAt: number }>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  prepare(binding: WriteReviewBinding): { token: string; expiresAt: number } {
    this.prune();
    while (this.tokens.size >= MAX_TOKENS) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }
    const token = randomUUID();
    const expiresAt = this.now() + WRITE_REVIEW_TTL_MS;
    this.tokens.set(token, { binding: { ...binding }, expiresAt });
    return { token, expiresAt };
  }

  /**
   * Whether `token` reviews exactly `binding` now. The token is spent either way: one review
   * authorizes one Run.
   */
  consume(token: string, binding: WriteReviewBinding): boolean {
    const entry = this.tokens.get(token);
    if (!entry) return false;
    this.tokens.delete(token);
    return entry.expiresAt > this.now() && same(entry.binding, binding);
  }

  private prune(): void {
    const now = this.now();
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= now) this.tokens.delete(token);
    }
  }
}
