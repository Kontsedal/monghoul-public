/**
 * The key inspector's edits that write at once: a Redis connection whose Stage edits setting is
 * off. An edit takes the Apply's path: it stages the one change in the draft, and `edit.apply`
 * sends its plan, so the check (`WATCH`, the compare with the values shown) and the confirm of a
 * write-protected profile with its token stay.
 *
 * - **When an edit writes.** Only while the draft holds no change and is not stale. A draft with
 *   changes, from a failed write or from edits made before the setting went off, takes new edits
 *   as staged changes, and the strip works as before. A failed or refused write keeps its change
 *   staged in the band, with its words.
 * - **The write and the read after it.** A commit reads the key again. While the write or a read
 *   of the key runs, no edit starts and nothing stages (`locked`), because the new rows close an
 *   open editor. Tab remembers the next row by its part, and its cell opens when the read lands.
 * - **A delete asks first** (a field, a member, an entry), and says when Redis then deletes the
 *   key because the last field or member goes.
 * - **Undo.** A committed change of one value keeps the value it replaced. The band's success line
 *   offers Undo while it shows, and Undo writes the old value back through the same path, with
 *   the value the write set as the one the server compares.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { ConfirmOptions } from '@renderer/platform/services/confirm';
import {
  lastPartText,
  type RedisEditOutcome,
  type RedisInspectorEdit,
  type RedisStagedChange
} from './redisInspector.edit';
import type { RedisEditType } from './redisInspector.editRules';
import { textOfBase64 } from './redisInspector.editRules';

/** Why an edit waits while the write runs or the key is read again. */
export const REDIS_WRITING_TEXT = 'Wait until the key is read again.';

/** The change that writes `change`'s old value back, or null when it has none to write. */
export function undoChangeOf(change: RedisStagedChange): RedisStagedChange | null {
  switch (change.kind) {
    case 'hash-set':
      return change.before === null
        ? null
        : { ...change, before: change.after, after: change.before };
    case 'zset-set':
      return change.before === null
        ? null
        : { ...change, before: change.after, after: change.before };
    case 'list-set':
    case 'value-set':
      return { ...change, before: change.after, after: change.before };
    default:
      return null;
  }
}

/** The confirm of a direct delete of one part, or null for a change that removes no part. */
export function removeConfirm(
  change: RedisStagedChange,
  key: string,
  type: RedisEditType,
  size: number | null
): ConfirmOptions | null {
  const what =
    change.kind === 'hash-delete'
      ? { title: 'Delete field?', noun: 'field', name: change.field, verb: 'Delete' }
      : change.kind === 'set-remove' || change.kind === 'zset-remove'
        ? { title: 'Remove member?', noun: 'member', name: change.member, verb: 'Remove' }
        : change.kind === 'stream-delete'
          ? { title: 'Delete entry?', noun: 'entry', name: null, verb: 'Delete' }
          : null;
  if (what === null) return null;
  const name =
    what.name === null && change.kind === 'stream-delete'
      ? change.id
      : textOfBase64(what.name ?? '');
  // The draft holds no other change: the key loses this part only.
  const last =
    size === null
      ? null
      : lastPartText({ key, expect: type, type, changes: new Map([['x', change]]) }, size);
  const lastText = last ? ` It is the last ${what.noun}, so Redis deletes the key.` : '';
  return {
    title: what.title,
    message: `This will permanently ${what.verb.toLowerCase()} the ${what.noun} "${name}" of "${textOfBase64(key)}". This cannot be undone.${lastText}`,
    confirmLabel: what.verb,
    cancelLabel: 'Cancel',
    variant: 'danger'
  };
}

export interface RedisDirectInputs {
  edit: RedisInspectorEdit;
  /** The connection's edits stage (the setting on, or a profile not read yet). */
  stages: ReadSignal<boolean>;
  /** The inspector reads the key now (not a Load more). */
  reading: ReadSignal<boolean>;
  /** The inspector's `readCount`: a later read ends a success line, and its Undo. */
  readCount: ReadSignal<number>;
  /** The key on view, its type and its size as the read said, or null. */
  current(): { key: string; type: RedisEditType; size: number | null } | null;
  confirm(options: ConfirmOptions): Promise<boolean>;
  toastError(message: string, detail?: string): void;
}

export function createRedisDirect(_ctx: Ctx, inputs: RedisDirectInputs) {
  const { edit } = inputs;
  const writing = signal(false);
  const undo = signal<{ change: RedisStagedChange; key: string; line: RedisEditOutcome } | null>(
    null
  );
  /** Edits write at once: the setting is off, and the draft holds no change and is not stale. */
  const saves = computed(
    () => !inputs.stages.value && edit.count.value === 0 && edit.stale.value === null
  );
  /** Why no edit starts now: a direct write, or a read of the key, runs. */
  const locked = computed<string | null>(() =>
    !inputs.stages.value && (writing.value || inputs.reading.value) ? REDIS_WRITING_TEXT : null
  );

  async function write(change: RedisStagedChange, key: string, undoable: boolean): Promise<void> {
    writing.set(true);
    undo.set(null);
    try {
      await edit.apply();
    } finally {
      writing.set(false);
    }
    const line = edit.outcome.peek();
    if (undoable && line?.tone === 'success' && undoChangeOf(change)) {
      undo.set({ change, key, line });
    }
  }

  /** Stages a change, and writes it at once while edits save. Null, or why not. */
  function stage(change: RedisStagedChange, undoable = true): string | null {
    const lock = locked.peek();
    if (lock !== null) return lock;
    const now = saves.peek();
    const key = inputs.current()?.key ?? null;
    const answer = edit.stage(change);
    if (answer !== null || !now || key === null) return answer;
    void write(change, key, undoable);
    return null;
  }

  const undoable = computed(() => {
    const kept = undo.value;
    return (
      kept !== null &&
      edit.outcome.value === kept.line &&
      inputs.readCount.value <= kept.line.afterRead &&
      locked.value === null &&
      saves.value &&
      inputs.current()?.key === kept.key
    );
  });

  return {
    saves,
    locked,
    writing: computed(() => writing.value),
    stage,
    /**
     * The confirm of a direct delete, or null when the change only stages or removes no part. A
     * yes stages and writes it.
     */
    confirmRemove(change: RedisStagedChange): Promise<boolean> | null {
      if (!saves.peek()) return null;
      const current = inputs.current();
      if (!current) return null;
      const options = removeConfirm(change, current.key, current.type, current.size);
      return options ? inputs.confirm(options) : null;
    },
    undoable,
    /** Writes the value the last direct change replaced, through the same path. */
    undo(): void {
      const kept = undo.peek();
      const back = kept ? undoChangeOf(kept.change) : null;
      if (!undoable.peek() || back === null) return;
      const refused = stage(back, false);
      if (refused !== null) inputs.toastError('The change was not undone', refused);
    }
  };
}

export type RedisDirect = ReturnType<typeof createRedisDirect>;
