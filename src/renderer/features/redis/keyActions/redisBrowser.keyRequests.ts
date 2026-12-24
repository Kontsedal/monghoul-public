/**
 * Set TTL, Rename and Delete from the key list: a row's menu, F2 and the Delete key ask for an
 * action on a key that may not be on view. The key opens in the inspector
 * through the draft's guard, as a click opens it, and the action runs once its read is done. The
 * user sees the key and its facts before the form or the confirm.
 *
 * - Delete runs `keyWrites.remove()`, which asks its own confirm.
 * - Set TTL and Rename ask the inspector's head to open its form in place (`form`).
 * - A key that takes no key action says why in a toast, in the words of the head's menu.
 * - Another key on view, or a no at the guard, drops the request.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import type { RedisInspectorWrite } from '@shared/providers/redis/redisInspector';
import type { RedisInspectorState } from '../inspector/redisBrowser.inspector';
import { KEY_BUSY_TEXT, keyActionRefusal } from './redisBrowser.keyWrites';

export type RedisKeyRequest = 'ttl' | 'rename' | 'delete';

/** The head's form a request opens; `seq` makes a second request of the same form open it again. */
export interface RedisKeyFormRequest {
  kind: 'ttl' | 'rename';
  key: string;
  seq: number;
}

export interface RedisKeyRequests {
  readonly form: ReadSignal<RedisKeyFormRequest | null>;
  /** Asks for an action on a key, which opens first when it is not on view. */
  request(key: string, kind: RedisKeyRequest): void;
  /** The head opened the requested form. */
  takeForm(): void;
}

const ACTION_WORD: Readonly<Record<RedisKeyRequest, string>> = {
  ttl: 'Set TTL',
  rename: 'Rename',
  delete: 'Delete'
};

export function createRedisKeyRequests(
  ctx: Ctx,
  deps: {
    state: ReadSignal<RedisInspectorState | null>;
    /** The tab's write, for a read that carries none. */
    write(): RedisInspectorWrite;
    /** A key action or the draft's Apply runs now. */
    busy(): boolean;
    /** Puts the list's cursor on the key's row, when the list shows it. */
    cursorTo(key: string): void;
    /** Opens a key through the draft's guard; `before` runs on a yes, before the read starts. */
    open(key: string, before: () => void): void;
    remove(): void;
    toastError(text: string): void;
  }
): RedisKeyRequests {
  const form = signal<RedisKeyFormRequest | null>(null);
  let pending: { key: string; kind: RedisKeyRequest } | null = null;
  let seq = 0;

  const run = (state: RedisInspectorState, kind: RedisKeyRequest) => {
    const refusal = deps.busy()
      ? KEY_BUSY_TEXT
      : keyActionRefusal(state, state.write ?? deps.write());
    if (refusal !== null) {
      deps.toastError(`${ACTION_WORD[kind]} is off. ${refusal}`);
      return;
    }
    if (kind === 'delete') deps.remove();
    else form.set({ kind, key: state.base64, seq: ++seq });
  };

  ctx.effect(() => {
    const state = deps.state.value;
    if (pending === null) return;
    if (state?.base64 !== pending.key) {
      pending = null;
      return;
    }
    if (state.phase !== 'done') return;
    const { kind } = pending;
    pending = null;
    run(state, kind);
  });

  return {
    form,
    request(key, kind) {
      deps.cursorTo(key);
      const state = deps.state.peek();
      // The key on view runs now, or after the read that runs.
      if (state?.base64 === key) {
        if (state.phase === 'done') run(state, kind);
        else pending = { key, kind };
        return;
      }
      deps.open(key, () => {
        pending = { key, kind };
      });
    },
    takeForm() {
      form.set(null);
    }
  };
}
