/**
 * The key inspector's draft: staged changes of the one key on view, applied as one change plan and
 * reviewed first on a protected profile. Anything that makes the baseline doubtful marks it stale;
 * after a commit, even partial, the draft is dropped, since a second Apply would repeat writes.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import { failureDetail } from '@renderer/data/mutations';
import { redisWriteConfirm } from '@renderer/workspace/providers/redis/redisWriteConfirm';
import { isLostReply } from '@renderer/workspace/providers/runSubmissions';
import type { RedisApplyAnswer, RedisPartsCheck } from '@shared/providers/redis/redisApply';
import {
  planChangeCount,
  planRefusal,
  type RedisChangePlan,
  redisChangePlanText
} from '@shared/providers/redis/redisChangePlans';
import type { RedisCheckFamily } from '@shared/providers/redis/redisCheckDraft';
import type { RedisWriteReview } from '@shared/providers/redis/redisWriteReview';
import type { RedisEditType } from './redisInspector.editRules';
import { textOfBase64 } from './redisInspector.editRules';
import { type RedisStagedChange, type RedisStagedKind, stagedKind } from './redisStagedChange';

export type { RedisStagedChange, RedisStagedKind } from './redisStagedChange';

export interface RedisDraft {
  key: string;
  /** The type word the inspector read, which the check compares. */
  expect: string;
  type: RedisEditType;
  changes: ReadonlyMap<string, RedisStagedChange>;
}

/** The sidecar may have taken the write, so its own words are not shown. */
export const LOST_REPLY_TEXT = 'The server did not reply, so the changes may have been written.';

/** The line of an unknown outcome, for an Apply and for a key action. */
export const UNKNOWN_OUTCOME_TEXT = `Outcome unknown. ${LOST_REPLY_TEXT}`;

/**
 * The review of a plan whose untokened call wrote nothing, or null. The call decides, not the
 * profile now; an unreadable answer leaves the outcome unknown.
 */
export async function reviewBeforeWrite(
  prepare: () => Promise<RedisWriteReview>
): Promise<RedisWriteReview | null> {
  try {
    const review = await prepare();
    return review.firstCallRefused === true ? review : null;
  } catch {
    return null;
  }
}

export type RedisDraftStale = 'changed' | 'gone' | 'conflict' | 'refreshed' | 'unknown';

/** The line of the band after an Apply or a key action. */
export interface RedisEditOutcome {
  tone: 'success' | 'error';
  text: string;
  /** The order of the outcome among the Apply's and the key actions': the newer one shows. */
  seq: number;
  /** The inspector's `readCount` after the read the action started: a later read ends a success. */
  afterRead: number;
  /** The parts a committed Apply added, which the read after it may not show. */
  added?: RedisAddedParts;
  /** The inspector's `moreCount` then: a Load more does not end the line of added parts. */
  moreAt?: number;
}

/** The parts a draft adds: the band says when the first page does not show them. */
export interface RedisAddedParts {
  /** The value table's column that names a part. */
  column: 'field' | 'member' | 'id';
  /** The noun of one part and of many. */
  nouns: readonly [string, string];
  /** Each added part's name as text; null for a stream entry whose ID the server picks. */
  names: readonly (string | null)[];
}

/** The parts a draft adds, or null when it adds none. */
export function addedPartsOf(draft: RedisDraft): RedisAddedParts | null {
  const names: (string | null)[] = [];
  for (const change of draft.changes.values()) {
    if (change.kind === 'hash-set' && change.before === null) {
      names.push(textOfBase64(change.field));
    } else if (
      change.kind === 'set-add' ||
      (change.kind === 'zset-set' && change.before === null)
    ) {
      names.push(textOfBase64(change.member));
    } else if (change.kind === 'stream-add') {
      names.push(change.id === '*' ? null : change.id);
    }
  }
  if (names.length === 0) return null;
  if (draft.type === 'hash') return { column: 'field', nouns: ['field', 'fields'], names };
  if (draft.type === 'stream') return { column: 'id', nouns: ['entry', 'entries'], names };
  return { column: 'member', nouns: ['member', 'members'], names };
}

let lastSeq = 0;

/** The next `seq` of an outcome, shared by the draft and the key actions. */
export function nextOutcomeSeq(): number {
  lastSeq += 1;
  return lastSeq;
}

export interface RedisInspectorEditDeps {
  /** The key and type on view, for a new draft. */
  current(): { key: string; expect: string; type: RedisEditType } | null;
  /** One Apply; the window names its operation, so a lost reply can be asked about. */
  applyPlan(
    plan: RedisChangePlan,
    writeReviewToken?: string,
    operationId?: string
  ): Promise<RedisApplyAnswer>;
  /** The review; with the operation of a lost call, it says whether that call was refused. */
  prepareApply(plan: RedisChangePlan, refusedOperationId?: string): Promise<RedisWriteReview>;
  confirm(options: ReturnType<typeof redisWriteConfirm>): Promise<boolean>;
  copy(text: string): void;
  refresh(): void;
  /** The inspector's `readCount` now. */
  reads(): number;
  /** The inspector's `moreCount` now: the reads that were a Load more. */
  moreReads?(): number;
  /** A change was staged: the key action's outcome goes. */
  onStage?(): void;
  toastError(message: string, detail?: string): void;
  /** A key action runs: Apply waits for it. */
  blocked?(): boolean;
  /** Opens the read draft of keys whose write may have run. */
  openCheck?(keys: readonly { key: string; family: RedisCheckFamily | null }[]): void;
  /** The key's size as read, or null. */
  size?(key: string): number | null;
  /** Reads the plan's staged parts on the server and compares them, writing nothing. */
  checkParts?(plan: RedisChangePlan): Promise<RedisPartsCheck>;
  /** The draft against the read on view after a conflict, or why not. */
  rebase?(draft: RedisDraft): RedisDraft | string;
  /** Whether a good read of the draft's key is on view, so `rebase` can run. */
  keepReady?(draft: RedisDraft): boolean;
  /** Changed parts' current values by id; null for deleted. */
  changedParts?(draft: RedisDraft): ReadonlyMap<string, string | null>;
}

/** The strip's line when a Refresh's read did not show every edited value. */
export const UNCHECKED_TEXT =
  'The read did not show every edited value. Check them reads those on the server.';
export const KEEP_UNKNOWN_TEXT = 'The outcome of the Apply is not known. Check the key first.';
export const KEPT_TEXT = 'Your changes now apply to the new values. Apply writes them.';
/** Keep my changes, with the values another client changed that Apply writes over. */
export const keptText = (over: number) =>
  over === 0
    ? KEPT_TEXT
    : `Your changes now apply to the new values. Apply writes over ${over} ${over === 1 ? 'value' : 'values'} another client changed.`;
/** Why an edit is off while the draft is stale; after a conflict it names Keep my changes. */
export const STALE_EDIT_TEXT = 'Copy or discard the changes first.';
export const CONFLICT_EDIT_TEXT = 'Use Keep my changes, or copy or discard the changes first.';
export const staleEditText = (stale: RedisDraftStale) =>
  stale === 'conflict' ? CONFLICT_EDIT_TEXT : STALE_EDIT_TEXT;
export const KEPT_NONE_TEXT = 'The key already holds your changes. Nothing is left to apply.';

export interface RedisInspectorEdit {
  readonly draft: ReadSignal<RedisDraft | null>;
  /** After a conflict, Keep my changes can run on the read on view. */
  readonly canKeep: ReadSignal<boolean>;
  readonly count: ReadSignal<number>;
  /** Each staged line in order: the whole `text`, its `change` and the value `now`. */
  readonly lines: ReadSignal<
    { id: string; text: string; change: string; now: string; kind: RedisStagedKind }[]
  >;
  readonly stale: ReadSignal<RedisDraftStale | null>;
  readonly busy: ReadSignal<boolean>;
  readonly outcome: ReadSignal<RedisEditOutcome | null>;
  /** The words when Apply removes the key's last field or member, so Redis deletes the key. */
  readonly lastPart: ReadSignal<string | null>;
  /** A Refresh's read did not show every staged part, and none on view differs. */
  readonly unchecked: ReadSignal<boolean>;
  /** Check them runs. */
  readonly checking: ReadSignal<boolean>;
  /** Why the last Check them failed; it can run again. */
  readonly checkFailed: ReadSignal<string | null>;
  /** Reads the staged parts the read did not show; a match makes the draft usable. */
  checkParts(): Promise<void>;
  /** After a conflict: the changes against the new values, or why not. Writes nothing. */
  keepMine(): string | null;
  /** Stages a change of the key on view: null, or why not. */
  stage(change: RedisStagedChange): string | null;
  unstage(id: string): void;
  apply(): Promise<void>;
  copyDraft(): void;
  discard(): void;
  discardAndRefresh(): void;
  /** Opens the read draft of the draft's key, after an unknown outcome. */
  checkKeys(): void;
  /** The band's Dismiss: the outcome line goes, and the draft stays. */
  dismissOutcome(): void;
  /** A read of the key answered: a changed type or a gone key makes the draft stale. */
  noteAnswer(answer: string | undefined, key: string): void;
  /** A re-read with changes pending; with `recheck` the next read decides. */
  noteRefresh(options?: { recheck?: boolean }): void;
  /** `same` when the read shows every staged part as drafted. */
  noteRead(same: boolean, unchecked?: boolean): void;
  /** The key on view; another key drops the Apply outcome line. */
  noteKey(key: string | null): void;
}

/** A part's identity: one change a part, so a second stage replaces the first. */
function idOf(change: RedisStagedChange): string {
  switch (change.kind) {
    case 'hash-set':
    case 'hash-delete':
      return `f:${change.field}`;
    case 'list-set':
      return `i:${change.index}`;
    case 'set-add':
    case 'set-remove':
    case 'zset-set':
    case 'zset-remove':
      return `m:${change.member}`;
    case 'stream-add':
      return `a:${change.id}:${change.fields.flat().join(',')}`;
    case 'stream-delete':
      return `d:${change.id}`;
    case 'value-set':
      return 'v';
  }
}

/** A change that leaves the part as the inspector showed it. */
const unchanged = (change: RedisStagedChange) =>
  (change.kind === 'hash-set' ||
    change.kind === 'zset-set' ||
    change.kind === 'list-set' ||
    change.kind === 'value-set') &&
  change.before === change.after;

/** A value in a staged line: its text, cut at 40 characters. */
function shortText(base64: string): string {
  // Cut by code points, so an emoji at the cut stays whole.
  const chars = Array.from(textOfBase64(base64));
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : chars.join('');
}

/** A conflicting part's value now, so the user sees what Keep my changes overwrites. */
export function nowText(change: RedisStagedChange, now: string | null): string {
  // A part a removal names is gone already; a part a set names was deleted.
  const removal =
    change.kind === 'hash-delete' ||
    change.kind === 'set-remove' ||
    change.kind === 'zset-remove' ||
    change.kind === 'stream-delete';
  if (now === null) return removal ? ' (already gone)' : ' (now deleted)';
  switch (change.kind) {
    case 'zset-set':
    case 'zset-remove':
      return ` (now score ${textOfBase64(now)})`;
    case 'set-add':
    case 'set-remove':
      return ' (now in the key)';
    case 'stream-add':
    case 'stream-delete':
      return '';
    default:
      return ` (now "${shortText(now)}")`;
  }
}

/** How many changes of `next` write over a value another client changed since `draft`. */
function overwrites(draft: RedisDraft, next: RedisDraft): number {
  let over = 0;
  for (const [id, change] of next.changes) {
    const old = draft.changes.get(id);
    if (old && 'before' in old && 'before' in change && old.before !== change.before) over++;
  }
  return over;
}

/** The words of a staged change in the list. */
export function changeText(change: RedisStagedChange): string {
  const t = textOfBase64;
  switch (change.kind) {
    case 'hash-set':
      return change.before === null
        ? `Add field "${t(change.field)}" with "${t(change.after)}"`
        : `Set field "${t(change.field)}" to "${t(change.after)}"`;
    case 'hash-delete':
      return `Delete field "${t(change.field)}"`;
    case 'list-set':
      return `Set item ${change.index} to "${t(change.after)}"`;
    case 'set-add':
      return `Add member "${t(change.member)}"`;
    case 'set-remove':
      return `Remove member "${t(change.member)}"`;
    case 'zset-set':
      return change.before === null
        ? `Add member "${t(change.member)}" with score ${change.after}`
        : `Set the score of "${t(change.member)}" to ${change.after}`;
    case 'zset-remove':
      return `Remove member "${t(change.member)}"`;
    case 'stream-add':
      return `Add entry ${change.id} with ${change.fields.length} ${change.fields.length === 1 ? 'field' : 'fields'}`;
    case 'stream-delete':
      return `Delete entry ${change.id}`;
    case 'value-set':
      return 'Set the value';
  }
}

export function planOf(draft: RedisDraft): RedisChangePlan {
  const all = [...draft.changes.values()];
  const base = { key: draft.key, expect: draft.expect };
  switch (draft.type) {
    case 'hash':
      return {
        ...base,
        type: 'hash',
        fields: all.flatMap(
          (one): { field: string; before: string | null; after: string | null }[] =>
            one.kind === 'hash-set'
              ? [{ field: one.field, before: one.before, after: one.after }]
              : one.kind === 'hash-delete'
                ? [{ field: one.field, before: one.before, after: null }]
                : []
        )
      };
    case 'list': {
      const items = all.flatMap((one) => (one.kind === 'list-set' ? [one] : []));
      return {
        ...base,
        type: 'list',
        length: items[0]?.length ?? '0',
        items: items.map(({ index, before, after }) => ({ index, before, after }))
      };
    }
    case 'set':
      return {
        ...base,
        type: 'set',
        members: all.flatMap(
          (one): { member: string; present: boolean; make: 'add' | 'remove' }[] =>
            one.kind === 'set-add'
              ? [{ member: one.member, present: false, make: 'add' as const }]
              : one.kind === 'set-remove'
                ? [{ member: one.member, present: true, make: 'remove' as const }]
                : []
        )
      };
    case 'zset':
      return {
        ...base,
        type: 'zset',
        members: all.flatMap(
          (one): { member: string; before: string | null; after: string | null }[] =>
            one.kind === 'zset-set'
              ? [{ member: one.member, before: one.before, after: one.after }]
              : one.kind === 'zset-remove'
                ? [{ member: one.member, before: one.before, after: null }]
                : []
        )
      };
    case 'stream':
      return {
        ...base,
        type: 'stream',
        add: all.flatMap((one) =>
          one.kind === 'stream-add' ? [{ id: one.id, fields: one.fields }] : []
        ),
        del: all.flatMap((one) =>
          one.kind === 'stream-delete' ? [{ id: one.id, before: [] }] : []
        )
      };
    case 'string':
    case 'json': {
      const value = all.find((one) => one.kind === 'value-set');
      const before = value?.kind === 'value-set' ? value.before : '';
      const after = value?.kind === 'value-set' ? value.after : '';
      return { ...base, type: draft.type, before, after };
    }
  }
}

/** The noun of a part a draft can remove, by the draft's type; a list and a stream remove none. */
const PART_NOUN: Partial<Record<RedisEditType, string>> = {
  hash: 'field',
  set: 'member',
  zset: 'member'
};

/** Redis deletes a hash, set or sorted set, and its TTL, when its last part goes. */
export function lastPartText(draft: RedisDraft, size: number): string | null {
  const noun = PART_NOUN[draft.type];
  if (!noun) return null;
  let removed = 0;
  let added = 0;
  for (const change of draft.changes.values()) {
    const kind = change.kind;
    if (kind === 'hash-delete' || kind === 'set-remove' || kind === 'zset-remove') removed++;
    else if (change.kind === 'set-add') added++;
    else if ((change.kind === 'hash-set' || change.kind === 'zset-set') && change.before === null)
      added++;
  }
  if (removed === 0 || size - removed + added > 0) return null;
  return `Apply removes the last ${noun}, so Redis deletes the key.`;
}

export const reasonOf = (error: unknown) =>
  (error as { data?: { reason?: unknown } } | null)?.data?.reason;
const messageOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Unknown error';

/** The toast of an Apply that failed; the reason goes in its detail. */
const APPLY_FAILED_TEXT = 'Failed to apply changes';

export function createRedisInspectorEdit(
  _ctx: Ctx,
  deps: RedisInspectorEditDeps
): RedisInspectorEdit {
  const draft = signal<RedisDraft | null>(null);
  const stale = signal<RedisDraftStale | null>(null);
  const busy = signal(false);
  const outcome = signal<RedisEditOutcome | null>(null);
  /** The key the inspector shows, as `noteKey` last heard it. */
  let shownKey: string | null = null;
  /** A Refresh made the draft stale, and the read after it decides. */
  let recheck = false;
  /** Stale only from the user's Refresh, so another Refresh may recheck. */
  let fromRefresh = false;
  const count = computed(() => draft.value?.changes.size ?? 0);
  const lines = computed(() => {
    const now = draft.value;
    // After a conflict each part another client changed says its value now.
    const changed = now && stale.value === 'conflict' ? (deps.changedParts?.(now) ?? null) : null;
    return [...(now?.changes ?? new Map<string, RedisStagedChange>()).entries()].map(
      ([id, change]) => {
        const value = changed?.get(id);
        const what = changeText(change);
        const now = value === undefined ? '' : nowText(change, value);
        // The view cuts `change`, never `now`.
        return { id, text: `${what}${now}`, change: what, now, kind: stagedKind(change) };
      }
    );
  });
  /** Keep my changes can run: a conflict, and a good read of the key on view. */
  const canKeep = computed(() => {
    const now = draft.value;
    return stale.value === 'conflict' && now !== null && (deps.keepReady?.(now) ?? true);
  });
  const lastPart = computed(() => {
    const now = draft.value;
    const size = now ? (deps.size?.(now.key) ?? null) : null;
    return now && size !== null ? lastPartText(now, size) : null;
  });

  /** The read after a Refresh left staged parts it did not show. */
  const uncheckedRaw = signal(false);
  const checking = signal(false);
  const checkFailed = signal<string | null>(null);
  const drop = () => {
    draft.set(null);
    stale.set(null);
    recheck = false;
    fromRefresh = false;
    uncheckedRaw.set(false);
    checkFailed.set(null);
  };

  /** Sets the line. Call it after the read the answer starts, so the read does not end it. */
  const say = (tone: RedisEditOutcome['tone'], text: string, added?: RedisAddedParts | null) =>
    outcome.set({
      tone,
      text,
      seq: nextOutcomeSeq(),
      afterRead: deps.reads(),
      ...(added ? { added, moreAt: deps.moreReads?.() ?? 0 } : {})
    });

  /** The answer of an Apply: the draft's next state and the band's line. */
  const settle = (answer: RedisApplyAnswer, changes: number, applied?: RedisDraft) => {
    switch (answer.state) {
      case 'committed':
        drop();
        deps.refresh();
        // The read after it starts at the first page, so an added part may be past it.
        say(
          'success',
          `${changes} ${changes === 1 ? 'change' : 'changes'} applied.`,
          applied ? addedPartsOf(applied) : null
        );
        return;
      case 'partial':
        drop();
        deps.refresh();
        say('error', answer.message);
        return;
      case 'conflict':
        stale.set('conflict');
        deps.refresh();
        // The draft's buttons say what to do next, so the outcome says what happened.
        say('error', answer.message);
        return;
      case 'changed':
      case 'gone':
        stale.set(answer.state);
        say('error', answer.message);
        return;
      case 'unknown':
        stale.set('unknown');
        // Check key is on the draft's row, and the read runs now.
        deps.refresh();
        say('error', UNKNOWN_OUTCOME_TEXT);
        return;
      default:
        say('error', answer.message);
    }
  };

  return {
    draft,
    canKeep,
    unchecked: computed(() => stale.value === 'refreshed' && uncheckedRaw.value),
    checking,
    checkFailed,
    async checkParts() {
      const now = draft.peek();
      if (!now || !deps.checkParts || checking.peek() || busy.peek()) return;
      if (stale.peek() !== 'refreshed' || !uncheckedRaw.peek()) return;
      checking.set(true);
      checkFailed.set(null);
      const readsAt = deps.reads();
      try {
        const answer = await deps.checkParts(planOf(now));
        // A newer draft or read makes this answer old.
        if (draft.peek() !== now || stale.peek() !== 'refreshed') return;
        if (!uncheckedRaw.peek() || deps.reads() !== readsAt) return;
        uncheckedRaw.set(false);
        if (answer.state === 'same') {
          stale.set(null);
          return;
        }
        // An existing part is the user's to edit, with no stale state.
        if (answer.state === 'exists') {
          stale.set(null);
          say('error', answer.message);
          return;
        }
        stale.set(answer.state);
        say('error', answer.message);
      } catch (error) {
        checkFailed.set(`The check failed: ${messageOf(error)}`);
      } finally {
        checking.set(false);
      }
    },
    keepMine() {
      const now = draft.peek();
      if (!now || busy.peek()) return null;
      // A refusal is the band's outcome line, so it shows where the button was.
      const refuse = (text: string) => {
        say('error', text);
        return text;
      };
      if (stale.peek() === 'unknown') return refuse(KEEP_UNKNOWN_TEXT);
      if (stale.peek() !== 'conflict' || !deps.rebase) return null;
      const next = deps.rebase(now);
      if (typeof next === 'string') return refuse(next);
      if (next.changes.size === 0) {
        drop();
        say('success', KEPT_NONE_TEXT);
        return null;
      }
      draft.set(next);
      stale.set(null);
      say('success', keptText(overwrites(now, next)));
      return null;
    },
    count,
    lines,
    stale,
    busy,
    outcome,
    lastPart,
    stage(change) {
      if (busy.peek()) return 'Wait until the changes are applied.';
      const stuck = stale.peek();
      if (stuck !== null) return staleEditText(stuck);
      const current = deps.current();
      if (!current) return 'Wait until the key is read.';
      const now = draft.peek();
      // One draft, one key: a change of another key waits.
      if (now && now.key !== current.key)
        return 'Apply or discard the changes of the other key first.';
      const base = now ?? {
        key: current.key,
        expect: current.expect,
        type: current.type,
        changes: new Map()
      };
      const changes = new Map(base.changes);
      const id = idOf(change);
      if (unchanged(change)) changes.delete(id);
      else changes.set(id, change);
      outcome.set(null);
      deps.onStage?.();
      draft.set(changes.size === 0 ? null : { ...base, changes });
      return null;
    },
    unstage(id) {
      const now = draft.peek();
      if (!now || busy.peek()) return;
      const changes = new Map(now.changes);
      changes.delete(id);
      draft.set(changes.size === 0 ? null : { ...now, changes });
      if (changes.size === 0) stale.set(null);
    },
    async apply() {
      const now = draft.peek();
      if (!now || busy.peek() || stale.peek() !== null || deps.blocked?.()) return;
      busy.set(true);
      outcome.set(null);
      try {
        // In the try: a plan that fails to build ends in a toast.
        const plan = planOf(now);
        const refusal = planRefusal(plan);
        if (refusal) {
          say('error', refusal);
          return;
        }
        const changes = planChangeCount(plan);
        let answer: RedisApplyAnswer;
        const first = crypto.randomUUID();
        try {
          answer = await deps.applyPlan(plan, undefined, first);
        } catch (error) {
          let review: RedisWriteReview | null;
          if (isLostReply(error)) {
            // A lost reply of a call the route refused before it wrote: nothing ran.
            review = await reviewBeforeWrite(() => deps.prepareApply(plan, first));
            if (!review) throw error;
          } else if (reasonOf(error) !== 'write-review-required') throw error;
          // A write-protected profile: MongoDB's confirm, then one Apply with the token.
          else review = await deps.prepareApply(plan);
          if (!(await deps.confirm(redisWriteConfirm(review)))) return;
          answer = await deps.applyPlan(plan, review.token);
        }
        settle(answer, changes, now);
      } catch (error) {
        // The answer did not reach the window: the block may have run.
        if (isLostReply(error)) settle({ state: 'unknown', message: LOST_REPLY_TEXT }, 0);
        else deps.toastError(APPLY_FAILED_TEXT, failureDetail(error, APPLY_FAILED_TEXT));
      } finally {
        busy.set(false);
      }
    },
    copyDraft() {
      const now = draft.peek();
      if (now) deps.copy(redisChangePlanText(planOf(now)));
    },
    discard() {
      if (busy.peek()) return;
      drop();
      outcome.set(null);
    },
    checkKeys() {
      const now = draft.peek();
      if (now) deps.openCheck?.([{ key: now.key, family: now.type }]);
    },
    dismissOutcome() {
      outcome.set(null);
    },
    discardAndRefresh() {
      if (busy.peek()) return;
      drop();
      outcome.set(null);
      deps.refresh();
    },
    noteAnswer(answer, key) {
      const now = draft.peek();
      if (!now || now.key !== key) return;
      // An unknown outcome stays: its read may find the key gone because the Apply ran.
      if (stale.peek() === 'unknown') return;
      if (answer === 'changed' || answer === 'gone') stale.set(answer);
    },
    noteKey(key) {
      if (key === shownKey) return;
      shownKey = key;
      if (draft.peek()?.key !== key) outcome.set(null);
    },
    noteRefresh(options) {
      if (!draft.peek() || busy.peek()) return;
      const again = options?.recheck === true;
      const now = stale.peek();
      if (now === null) {
        stale.set('refreshed');
        recheck = again;
        fromRefresh = again;
        return;
      }
      if (now !== 'refreshed') return;
      // A profile edit keeps it stale; a second Refresh checks again.
      if (!again) fromRefresh = false;
      recheck = again && fromRefresh;
    },
    noteRead(same, unchecked = false) {
      if (!recheck || stale.peek() !== 'refreshed') return;
      recheck = false;
      // Nothing the draft holds changed on the server, so it takes changes again.
      if (same) stale.set(null);
      // Parts the read did not show: Check them reads them.
      else uncheckedRaw.set(unchecked);
      checkFailed.set(null);
    }
  };
}
