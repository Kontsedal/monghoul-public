/**
 * A Redis console's Run: the Run action's arm for a `redis` tab, beside the SQL draft's (guard,
 * Stop, lost reply and `adopt` stay the Run action's). It reads the profile (asking for a password
 * once), drains the console's save lane, and sends the saved revision with the editor's offsets, or
 * a margin button's range while the saved text still holds it. The route picks and plans the
 * command; the answer's range goes to `place`, so Retry reruns it. A write refused for want of a
 * review asks one through `redisWriteConfirm` and sends once with the token; Cancel sends nothing.
 * A token near its end is re-asked, and the confirm repeats only if the facts changed.
 */

import { failureDetail } from '@renderer/data/mutations';
import type { RedisRunAnswer, RedisTab } from '@shared/providers/redis/redisTab';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import { SEVERAL_SELECTIONS_TEXT } from '@shared/query/querySelection';
import {
  REVIEW_MARGIN_MS,
  type RedisReviewVars,
  type RunEnv,
  type RunPlacement,
  type RunRequest
} from '../runSubmissions.types';
import { redisWriteConfirm } from './redisWriteConfirm';

export type { RedisExecuteVars } from '../runSubmissions.types';

/** What the arm reads through the Run action's env. */
export type RedisRunEnv = Pick<
  RunEnv,
  | 'consoleLane'
  | 'providerProfile'
  | 'askPassword'
  | 'sqlOffsets'
  | 'executeRedis'
  | 'prepareRedisReview'
  | 'confirm'
  | 'toastError'
>;

/** What the arm answers: the send, the password, the place and, for a write, the review. */
export interface RedisPrepared {
  send(operationId: string): Promise<unknown>;
  askPassword(): Promise<boolean>;
  answered(operationId: string, answer: unknown): void;
  /** The review; a Stop aborts `signal`, and no confirm opens after it. */
  review?: (signal: AbortSignal) => Promise<RedisPrepared | null>;
  /** One more review after a reviewed send was refused for new reasons. */
  reviewAgain?: (signal: AbortSignal) => Promise<RedisPrepared | null>;
  /** The confirm of a command with a log's hidden-part marks, then its send. */
  sendHidden?: () => Promise<RedisPrepared | null>;
  /** The Run action's toasts say "command" for a console. */
  unit: 'command';
}

/** The words of a Run the arm cannot send. The Run action owns the other words. */
export const REDIS_UNAVAILABLE = 'The connection of this tab is unavailable';
export const REDIS_STILL_SAVING = 'The console is still being saved';
export const REDIS_TEXT_CHANGED = 'The command changed since that run; run it again';

/** The confirm of a command that holds a log's hidden-part marks. */
export const HIDDEN_PARTS_CONFIRM = {
  title: 'Hidden Values',
  message:
    'The log hid parts of this command as <N bytes>, <+N bytes> or <hidden>. If you send it, Redis gets each mark as text, also in a key name.',
  confirmLabel: 'Send As It Is',
  cancelLabel: 'Cancel',
  variant: 'primary' as const
};

/** Two reviews of one Run show the same facts: every field but the token and its end. */
function sameFacts(a: RedisWriteReview, b: RedisWriteReview): boolean {
  const { token: _a, expiresAt: _aEnd, ...left } = a;
  const { token: _b, expiresAt: _bEnd, ...right } = b;
  return JSON.stringify(left) === JSON.stringify(right);
}

const reasonOf = (error: unknown) =>
  (error as { data?: { reason?: unknown } } | null)?.data?.reason;

/** How many flushes a Run waits for while the user keeps typing. */
const FLUSH_TRIES = 3;

const within = (value: number, length: number) => Math.max(0, Math.min(value, length));

/** The send of a console's Run, or `null` when it stops with nothing to say. */
export async function prepareRedis(
  tab: RedisTab,
  request: RunRequest,
  env: RedisRunEnv,
  place: (placement: RunPlacement) => void = () => {},
  now: () => number = Date.now
): Promise<RedisPrepared | null> {
  if (tab.unavailable || tab.view !== 'console' || !tab.console) return null;
  const profile = await env.providerProfile(tab.connectionId);
  if (!profile || profile.availability === 'unsupported') throw new Error(REDIS_UNAVAILABLE);
  // No password ask before the send: the route plans first and asks for it only for a text it
  // will run, so a text the analysis refuses never asks. The Run action asks
  // after the route's PASSWORD_REQUIRED, then sends once more.
  // A change typed during a flush waits for the next one: the offsets need the saved text.
  let tries = 0;
  do {
    if (tries === FLUSH_TRIES) throw new Error(REDIS_STILL_SAVING);
    tries++;
    await env.consoleLane.flush(tab.id);
  } while (!env.consoleLane.settled(tab.id));
  // With no save in this window, the record's revision goes with the record's text.
  const base = env.consoleLane.base(tab.id);
  const text =
    base === undefined
      ? tab.console.text
      : (env.consoleLane.saved(tab.id)?.text ?? tab.console.text);
  const revision = base ?? tab.console.requestRevision;
  if (
    request.range?.text !== undefined &&
    text.slice(request.range.startUtf16, request.range.endUtf16) !== request.range.text
  ) {
    throw new Error(REDIS_TEXT_CHANGED);
  }
  // Several ranges with text: Run takes none of them, as on a MongoDB tab.
  if (!request.range && env.sqlOffsets(tab.id)?.several) throw new Error(SEVERAL_SELECTIONS_TEXT);
  const offsets = request.range
    ? {
        selectionStart: request.range.startUtf16,
        selectionEnd: request.range.endUtf16,
        cursorOffset: request.range.startUtf16
      }
    : (env.sqlOffsets(tab.id) ?? { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 });
  const vars: RedisReviewVars = {
    tabId: tab.id,
    expectedRequestRevision: revision,
    selectionStart: within(offsets.selectionStart, text.length),
    selectionEnd: within(offsets.selectionEnd, text.length),
    cursorOffset: within(offsets.cursorOffset, text.length)
  };
  const send = (operationId: string, writeReviewToken?: string) =>
    env.executeRedis({
      ...vars,
      operationId,
      ...(writeReviewToken === undefined ? {} : { writeReviewToken })
    });
  /**
   * The review and the confirm; the send with the token. The first reviewed send may ask once
   * more when the sidecar refuses it for new reasons; that second one may not.
   */
  async function reviewed(again: boolean, signal: AbortSignal): Promise<RedisPrepared | null> {
    const ask = async (): Promise<RedisWriteReview | 'notNeeded' | null> => {
      try {
        return await env.prepareRedisReview(vars);
      } catch (error) {
        // The keys changed since the Run: it runs again once, with no token.
        if (reasonOf(error) === 'write-review-not-needed') return 'notNeeded';
        env.toastError(
          'Failed to execute command',
          failureDetail(error, 'Failed to execute command')
        );
        return null;
      }
    };
    const { review: _asked, reviewAgain: _again, ...rest } = prepared;
    let review = await ask();
    if (review === 'notNeeded') return rest;
    while (review !== null) {
      // A Stop during the key read: no confirm opens.
      if (signal.aborted) return null;
      if (!(await env.confirm(redisWriteConfirm(review, again)))) return null;
      if (now() < review.expiresAt - REVIEW_MARGIN_MS) break;
      const shown: RedisWriteReview = review;
      const next = await ask();
      if (next === 'notNeeded') return rest;
      review = next;
      if (review !== null && sameFacts(shown, review)) break;
    }
    if (review === null) return null;
    const { token } = review;
    return {
      ...rest,
      send: (operationId) => send(operationId, token),
      ...(again ? {} : { reviewAgain: (next: AbortSignal) => reviewed(true, next) })
    };
  }
  const prepared: RedisPrepared = {
    unit: 'command',
    send: (operationId) => send(operationId),
    askPassword: () => env.askPassword(profile),
    review: (signal) => reviewed(false, signal),
    // The user sends the marks as they are, once, after the confirm: the next refusal toasts.
    async sendHidden() {
      if (vars.sendHiddenParts) return null;
      if (!(await env.confirm(HIDDEN_PARTS_CONFIRM))) return null;
      vars.sendHiddenParts = true;
      const { sendHidden: _asked, ...rest } = prepared;
      return rest;
    },
    answered(operationId, answer) {
      const { statement } = answer as RedisRunAnswer;
      place({
        operationId,
        executedText: text.slice(statement.startUtf16, statement.endUtf16),
        sourceStartUtf16: statement.startUtf16,
        sourceEndUtf16: statement.endUtf16,
        prefixUtf16: 0,
        requestRevision: revision
      });
    }
  };
  return prepared;
}
