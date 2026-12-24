/**
 * The key browser's key actions (New key, Set TTL, Persist, Rename, Delete) as key plans on
 * `redisTabs.applyPlan`, reviewed first when needed, then the list and inspector updated. One
 * action at a time, none while the draft applies. Set TTL and Persist change no value, so the draft
 * stays and the key is reread. Rename and Delete end the draft's key: they ask its guard first and
 * discard it only after a commit. A rename onto an existing target gets one confirm naming it and
 * runs RENAME with that review's token; a free target runs RENAMENX, so RENAME never runs
 * unconfirmed. New key leaves the draft and opens the key through the guard. New or renamed keys
 * join the list only if the tab's pattern and type match.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import { failureDetail } from '@renderer/data/mutations';
import type { ConfirmOptions } from '@renderer/platform/services';
import { redisWriteConfirm } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import { isLostReply } from '@renderer/workspace/providers/runSubmissions';
import type { RedisApplyAnswer } from '@shared/providers/redis/redisApply';
import { redisBytesText } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import type { RedisCheckFamily } from '@shared/providers/redis/redisCheckDraft';
import type { RedisInspectorWrite } from '@shared/providers/redis/redisInspector';
import {
  NEW_KEY_TYPE_WORD,
  type RedisKeyPlan,
  type RedisNewKey
} from '@shared/providers/redis/redisKeyPlans';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import type { RedisInspectorState } from '../inspector/redisBrowser.inspector';
import {
  LOST_REPLY_TEXT,
  nextOutcomeSeq,
  type RedisEditOutcome,
  reasonOf,
  reviewBeforeWrite,
  UNKNOWN_OUTCOME_TEXT
} from '../inspector/redisInspector.edit';
import {
  READ_ONLY_EDIT_TEXT,
  UNKNOWN_WRITE_EDIT_TEXT
} from '../inspector/redisInspector.editRules';

export const KEY_TAKEN_TEXT = 'A key with this name exists. Pick another name.';
export const NO_TTL_TEXT = 'This key has no TTL.';
export const KEY_BUSY_TEXT = 'Another change is being applied.';
/** New key's unknown outcome while another key stays on view. */
export const UNKNOWN_CREATE_TEXT = `${UNKNOWN_OUTCOME_TEXT} Go to the key to check it.`;

export type RedisTtlUnit = 'seconds' | 'minutes' | 'hours' | 'days';
const UNIT_SECONDS: Readonly<Record<RedisTtlUnit, number>> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86_400
};

/** A TTL typed as a whole number and a unit, as EXPIRE seconds, or null for a number that is not whole. */
export function ttlSecondsOf(amount: string, unit: RedisTtlUnit): string | null {
  if (!/^[0-9]{1,12}$/.test(amount.trim())) return null;
  return String(Number(amount.trim()) * UNIT_SECONDS[unit]);
}

/** A read that ended with no type of the key: a key action needs the type it checks. */
export const READ_FAILED_TEXT = 'The key could not be read. Read it again first.';
export const READ_STOPPED_TEXT = 'The read was stopped. Read the key again first.';

/**
 * Why the key on view takes no key action now, or null: any type takes them, and so does
 * a key too large to read, so that it can be deleted, and a key whose value read failed
 * when its type is known. A key that changed type takes none until Refresh reads
 * it again.
 */
export function keyActionRefusal(
  state: RedisInspectorState | null,
  write: RedisInspectorWrite
): string | null {
  if (write === 'read-only') return READ_ONLY_EDIT_TEXT;
  if (write === 'unknown') return UNKNOWN_WRITE_EDIT_TEXT;
  if (state?.phase !== 'done') return 'Wait until the key is read.';
  switch (state.answer) {
    case 'ok':
    case 'too-large':
      return null;
    case 'changed':
      return 'Refresh first. This key changed type.';
    case 'gone':
      return 'This key no longer exists.';
    case 'denied':
      return 'No permission to read this key.';
    case 'error':
      return state.fact?.type === undefined ? READ_FAILED_TEXT : null;
    default:
      // No answer: the read threw, or Stop ended it.
      return state.stopped && !state.error ? READ_STOPPED_TEXT : READ_FAILED_TEXT;
  }
}

/** A key's bytes as the Go to key field writes them, for the confirm's words. */
const keyText = (base64: string) => redisBytesText(bytesOfBase64(base64));

export interface RedisKeyWritesDeps {
  /** The key on view and its type word, or null while none is read. */
  current(): { key: string; expect: string } | null;
  /** Whether the draft applies now. */
  draftBusy(): boolean;
  /** The draft's guard with the discard left to the caller (`pendingEdits.ask`). */
  ask(action: string): Promise<boolean | (() => void)>;
  /** One run; the window names its operation, so a lost reply can be asked about. */
  applyPlan(
    plan: RedisKeyPlan,
    writeReviewToken?: string,
    operationId?: string
  ): Promise<RedisApplyAnswer>;
  /** The review; with the operation of a lost call, it says whether that call was refused. */
  prepareApply(plan: RedisKeyPlan, refusedOperationId?: string): Promise<RedisWriteReview>;
  confirm(options: ConfirmOptions): Promise<boolean>;
  /** Reads the key on view again; a draft is not made stale. */
  refresh(key: string): void;
  /** The inspector's `readCount` now. */
  reads(): number;
  /** Opens a key through the draft's guard; false on a no at the guard. */
  inspect(key: string): Promise<boolean>;
  /** Empties the inspector. */
  clear(key: string): void;
  /** Adds a key to the list when the tab's filters match it, or takes it out. */
  listAdd(key: string, type: string): void;
  listRemove(key: string): void;
  /** A rename: the old name leaves, and the new one joins when the filters match it. */
  listMove(from: string, to: string, type: string): void;
  toastSuccess(text: string): void;
  toastError(text: string, detail?: string): void;
  /** Opens the read draft of keys whose write may have run. */
  openCheck(keys: readonly { key: string; family: RedisCheckFamily | null }[]): void;
}

/** The line of a key action; `check` names the keys an unknown outcome may have written. */
export type RedisKeyOutcome = RedisEditOutcome & { key: string; check?: readonly string[] };

export interface RedisKeyWrites {
  readonly busy: ReadSignal<boolean>;
  /** The line of a Set TTL, Persist or Rename, for the key it names. */
  readonly outcome: ReadSignal<RedisKeyOutcome | null>;
  /** Each returns null when done, or the words to show in the form; `''` keeps it open quietly. */
  setTtl(seconds: string): Promise<string | null>;
  /**
   * True when the form closes: the write ran or may have run, or the key is gone or changed.
   * False on a no at the confirm or a failed write; the band or a toast says why.
   */
  persist(): Promise<boolean>;
  rename(to: string): Promise<string | null>;
  remove(): Promise<void>;
  create(key: string, content: RedisNewKey, seconds?: string): Promise<string | null>;
  clearOutcome(): void;
  /** The key on view, or null: the line of another key goes. */
  noteKey(key: string | null): void;
  /** Opens the read draft of an unknown outcome's keys. */
  checkKeys(keys: readonly string[]): void;
}

export function createRedisKeyWrites(_ctx: Ctx, deps: RedisKeyWritesDeps): RedisKeyWrites {
  const busy = signal(false);
  const outcome = signal<RedisKeyOutcome | null>(null);
  /**
   * The family of a key New key may have made, for its read draft: the plan's
   * kind names it. The other actions write the key itself, so TYPE and PTTL say enough.
   */
  const families = new Map<string, RedisCheckFamily>();

  /** Sends a plan; an answer that did not reach the window is unknown: it may have run. */
  const sendOf =
    (plan: RedisKeyPlan) =>
    (token?: string): Promise<RedisApplyAnswer> =>
      deps.applyPlan(plan, token).catch((error: unknown): RedisApplyAnswer => {
        if (isLostReply(error)) return { state: 'unknown', message: LOST_REPLY_TEXT };
        throw error;
      });

  /**
   * One plan's run: the route first, and on `write-review-required` the review, the confirm and
   * the route again with the token. Null: the user said no, and nothing ran.
   */
  async function run(
    plan: RedisKeyPlan,
    words?: (options: ConfirmOptions) => ConfirmOptions
  ): Promise<RedisApplyAnswer | null> {
    let review: RedisWriteReview | null;
    const first = crypto.randomUUID();
    try {
      return await deps.applyPlan(plan, undefined, first);
    } catch (error) {
      if (isLostReply(error)) {
        // The route says whether it refused that call before it wrote, so a lost reply of it
        // wrote nothing; else the outcome is unknown.
        review = await reviewBeforeWrite(() => deps.prepareApply(plan, first));
        if (!review) return { state: 'unknown', message: LOST_REPLY_TEXT };
      } else if (reasonOf(error) !== 'write-review-required') throw error;
      else review = await deps.prepareApply(plan);
    }
    const options = redisWriteConfirm(review);
    if (!(await deps.confirm(words ? words(options) : options))) return null;
    return sendOf(plan)(review.token);
  }

  /**
   * The review of RENAME onto a key that exists, or null: the target is free, the plan needs no
   * review, or the review cannot be read now. A null runs RENAMENX, which never replaces a key.
   */
  const replaceReview = (plan: RedisKeyPlan) =>
    deps
      .prepareApply(plan)
      .then((review) => (review.reasons.includes('rename-existing') ? review : null))
      .catch(() => null);

  /**
   * A rename's run. The review of RENAME comes first, so the one confirm can
   * name a target that exists, and RENAME runs only with that confirm's token. A free target runs
   * RENAMENX, with the profile's own review when it asks for one. A target that a client makes
   * between the review and RENAMENX is reviewed once more.
   */
  async function renameRun(
    now: { key: string; expect: string },
    to: string
  ): Promise<RedisApplyAnswer | null> {
    const free: RedisKeyPlan = { ...now, type: 'rename', to, replace: false };
    const replace: RedisKeyPlan = { ...free, replace: true };
    let answer: RedisApplyAnswer | null = null;
    for (let round = 0; round < 2; round++) {
      const review = await replaceReview(replace);
      if (review) {
        // The confirm and its button name the target before RENAME replaces it. The key
        // browser's words, with no line of the check, as Delete.
        const { details: _note, ...options } = redisWriteConfirm(review);
        const yes = await deps.confirm({
          ...options,
          message: `A key named "${keyText(to)}" exists. Rename replaces it, and its value is lost. Execute it anyway?`,
          confirmLabel: `Replace ${keyText(to)}`
        });
        return yes ? sendOf(replace)(review.token) : null;
      }
      answer = await run(free);
      if (answer?.state !== 'exists') return answer;
    }
    return answer;
  }

  /** Runs `body` as the one action, or answers why not; a thrown error ends in a toast. */
  async function act<T>(what: string, body: () => Promise<T>, none: T): Promise<T | string> {
    if (busy.peek() || deps.draftBusy()) return KEY_BUSY_TEXT;
    busy.set(true);
    outcome.set(null);
    families.clear();
    try {
      return await body();
    } catch (error) {
      const said = `Failed to ${what}`;
      deps.toastError(said, failureDetail(error, said));
      return none;
    } finally {
      busy.set(false);
    }
  }

  /**
   * Sets the line of `key`. Call it after the read the action starts, so that read does not end a
   * success.
   */
  const say = (
    tone: RedisKeyOutcome['tone'],
    text: string,
    key: string,
    check?: readonly string[]
  ) =>
    outcome.set({
      tone,
      text,
      key,
      seq: nextOutcomeSeq(),
      afterRead: deps.reads(),
      ...(check ? { check } : {})
    });

  /**
   * A gone or changed key, or an unknown outcome: the line says so, and the inspector reads the
   * key again. An unknown outcome names the keys to check, and nothing is sent again.
   */
  const settleStale = (answer: RedisApplyAnswer, key: string, also: readonly string[] = []) => {
    const unknown = answer.state === 'unknown';
    deps.refresh(key);
    say(
      'error',
      unknown ? UNKNOWN_OUTCOME_TEXT : answer.message,
      key,
      unknown ? [key, ...also] : undefined
    );
  };

  return {
    busy,
    outcome,
    async setTtl(seconds) {
      const now = deps.current();
      if (!now) return 'Wait until the key is read.';
      return act(
        'set the TTL',
        async () => {
          const answer = await run({ ...now, type: 'expire', seconds });
          if (answer === null) return '';
          if (answer.state === 'committed') {
            deps.refresh(now.key);
            say('success', answer.message, now.key);
            return null;
          }
          if (answer.state === 'gone' || answer.state === 'changed' || answer.state === 'unknown') {
            settleStale(answer, now.key);
            return null;
          }
          return answer.message;
        },
        ''
      );
    },
    async persist() {
      const now = deps.current();
      if (!now) return false;
      const done = await act(
        'remove the TTL',
        async () => {
          const answer = await run({ ...now, type: 'persist' });
          if (answer === null) return false;
          if (answer.state === 'committed') {
            deps.refresh(now.key);
            say('success', answer.message, now.key);
            return true;
          }
          // A key that is gone or changed, or an unknown outcome, closes the form as Set TTL's do.
          if (answer.state === 'gone' || answer.state === 'changed' || answer.state === 'unknown') {
            settleStale(answer, now.key);
            return true;
          }
          say('error', answer.message, now.key);
          return false;
        },
        false
      );
      if (typeof done === 'string') {
        deps.toastError(done);
        return false;
      }
      return done;
    },
    async rename(to) {
      const now = deps.current();
      if (!now) return 'Wait until the key is read.';
      if (busy.peek() || deps.draftBusy()) return KEY_BUSY_TEXT;
      // A rename ends the draft's key: ask first, and discard only after the commit.
      const go = await deps.ask('Renaming the key');
      if (go === false) return '';
      return act(
        'rename the key',
        async () => {
          const answer = await renameRun(now, to);
          if (answer === null) return '';
          if (answer.state === 'committed') {
            if (typeof go === 'function') go();
            deps.listMove(now.key, to, now.expect);
            // The new key opens, so its read starts before the line is set.
            void deps.inspect(to);
            say('success', answer.message, to);
            return null;
          }
          if (answer.state === 'unknown') {
            settleStale(answer, now.key, [to]);
            return null;
          }
          if (answer.state === 'gone' || answer.state === 'changed') {
            settleStale(answer, now.key);
            return null;
          }
          return answer.message;
        },
        ''
      );
    },
    async remove() {
      const now = deps.current();
      if (!now) return;
      if (busy.peek() || deps.draftBusy()) {
        deps.toastError(KEY_BUSY_TEXT);
        return;
      }
      const go = await deps.ask('Deleting the key');
      if (go === false) return;
      const words = await act(
        'delete the key',
        async () => {
          // The key browser's words: the user clicked Delete, not a command.
          const answer = await run(
            { ...now, type: 'delete' },
            ({ details: _note, ...options }) => ({
              ...options,
              message: `Delete ${keyText(now.key)}?`,
              confirmLabel: 'Delete Key'
            })
          );
          if (answer === null) return null;
          // A key already gone is gone for the user too.
          if (answer.state === 'committed' || answer.state === 'gone') {
            if (typeof go === 'function') go();
            deps.listRemove(now.key);
            deps.clear(now.key);
            deps.toastSuccess(
              answer.state === 'gone' ? 'The key was already gone.' : answer.message
            );
          } else if (answer.state === 'changed' || answer.state === 'unknown') {
            settleStale(answer, now.key);
          } else {
            say('error', answer.message, now.key);
          }
          return null;
        },
        null
      );
      if (words) deps.toastError(words);
    },
    async create(key, content, seconds) {
      const expect = NEW_KEY_TYPE_WORD[content.kind];
      return act(
        'create the key',
        async () => {
          const answer = await run({
            key,
            expect,
            type: 'create',
            content,
            ...(seconds === undefined ? {} : { seconds })
          });
          if (answer === null) return '';
          // A WATCH abort is a key another client made with that name.
          if (answer.state === 'exists' || answer.state === 'conflict') return KEY_TAKEN_TEXT;
          if (answer.state === 'unknown') {
            // The key may exist now: the window opens it, so the user sees which. A no
            // at the draft's guard keeps another key on view, so the band keeps the words.
            if (!(await deps.inspect(key))) return UNKNOWN_CREATE_TEXT;
            families.set(key, content.kind);
            say('error', UNKNOWN_OUTCOME_TEXT, key, [key]);
            return null;
          }
          if (answer.state !== 'committed') return answer.message;
          deps.listAdd(key, expect);
          deps.toastSuccess(answer.message);
          void deps.inspect(key);
          return null;
        },
        ''
      );
    },
    checkKeys(keys) {
      deps.openCheck(keys.map((key) => ({ key, family: families.get(key) ?? null })));
    },
    clearOutcome() {
      outcome.set(null);
    },
    noteKey(key) {
      // An outcome names its key: a rename's success names the new key, which opens next.
      const shown = outcome.peek();
      if (shown && shown.key !== key) outcome.set(null);
    }
  };
}
