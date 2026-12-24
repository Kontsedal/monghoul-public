/**
 * Set TTL and Rename in place: the TTL form takes the place of the fact line, and the
 * rename field the place of the key's name. Enter runs the form and Escape closes it, and the
 * button that opened it takes the focus back. The TTL form shows the TTL as read. A refused value
 * and the server's words stay in the form under the field. The head owns the values, so they
 * stay while the TTL ticks or a read ends, and `useKeyForms` says how each form runs. The key list
 * asks for a form too (`keyForm`); such a form gives the focus back to the list.
 */
import { useValue } from '@kontsedal/olas-react';
import {
  type RedisTtlUnit,
  ttlSecondsOf
} from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import { base64Of } from '@renderer/features/redis/values/redisValue.bytes';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { redisBytesText, redisTextBytes } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import {
  EMPTY_NAME_TEXT,
  isRedisTtl,
  SAME_NAME_TEXT,
  TTL_TEXT
} from '@shared/providers/redis/redisKeyPlans';
import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';
import { RedisTtlValue } from '../inspector/redisTtlValue';
import { copyKeyName, pasteKeyName } from './redisKeyPaste';
import { RedisTtlField, RedisTtlPresets } from './redisTtlField';

/** The open form of a key, with its values and the words of its last refusal. */
type KeyForm =
  | { kind: 'ttl'; key: string; amount: string; unit: RedisTtlUnit; error: string | null }
  | { kind: 'rename'; key: string; name: string; error: string | null };

function FormError({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="text-xs" style={{ color: 'var(--color-error)' }} role="alert">
      {text}
    </div>
  );
}

/**
 * The form of the key on view, and how to open, change, run and close it. A form opened for
 * another key is closed.
 */
export function useKeyForms(
  c: RedisBrowserBridge,
  key: string,
  /** The head, which holds the buttons that take the focus back. */
  head: RefObject<HTMLElement | null>
) {
  const [form, setForm] = useState<KeyForm | null>(null);
  // The button that opened the form takes the focus back when the user closes it, so the focus
  // does not drop to the page: the TTL for Set TTL, More actions for Rename.
  const back = useRef<KeyForm['kind'] | 'list' | null>(null);
  /** The open form came from the key list, which takes the focus back. */
  const fromList = useRef(false);
  useEffect(() => {
    if (back.current === null || form !== null) return;
    const to = back.current;
    back.current = null;
    if (to === 'list') {
      head.current
        ?.closest('[data-testid="redis-key-browser"]')
        ?.querySelector<HTMLElement>('[role="tree"]')
        ?.focus();
      return;
    }
    const testId = to === 'ttl' ? 'redis-fact-ttl' : 'redis-inspector-menu';
    head.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus();
  });
  // A form the key list asked for opens once its key is on view.
  const request = c.keyForm;
  const { keyRequests } = c;
  useEffect(() => {
    if (request?.key !== key) return;
    fromList.current = true;
    setForm(
      request.kind === 'ttl'
        ? { kind: 'ttl', key, amount: '', unit: 'seconds', error: null }
        : { kind: 'rename', key, name: redisBytesText(bytesOfBase64(key)), error: null }
    );
    keyRequests.takeForm();
  }, [request, key, keyRequests]);
  // Another key on view closes the form, so it is not there again on a return to its key.
  if (form !== null && form.key !== key) setForm(null);
  const open = form?.key === key ? form : null;
  /** Where the focus goes when the open form closes. */
  const backOf = (kind: KeyForm['kind']) => (fromList.current ? 'list' : kind);
  const close = () => {
    if (open) back.current = backOf(open.kind);
    fromList.current = false;
    setForm(null);
  };
  /** Sets the words of the form of `key`, if it is still open. */
  const refuse = (error: string | null) =>
    setForm((was) => (was?.key === key ? { ...was, error } : was));
  /** Closes the form of `key` after its write, if it is still open, and the focus goes back. */
  const done = () => {
    if (open) back.current = backOf(open.kind);
    fromList.current = false;
    setForm((was) => (was?.key === key ? null : was));
  };
  // `null` closes the form; `''` keeps it with no words.
  const settle = (words: string | null) => {
    if (words === null) done();
    else refuse(words === '' ? null : words);
  };
  const submit = async () => {
    if (!open) return;
    if (open.kind === 'ttl') {
      const seconds = ttlSecondsOf(open.amount, open.unit);
      // The range in the form, not a toast from the route.
      if (seconds === null || !isRedisTtl(seconds)) {
        refuse(TTL_TEXT);
        return;
      }
      settle(await c.keyWrites.setTtl(seconds));
      return;
    }
    const bytes = redisTextBytes(open.name);
    if ('error' in bytes) {
      refuse(bytes.error);
      return;
    }
    if (bytes.length === 0) {
      refuse(EMPTY_NAME_TEXT);
      return;
    }
    const to = base64Of(bytes);
    if (to === key) {
      refuse(SAME_NAME_TEXT);
      return;
    }
    settle(await c.keyWrites.rename(to));
  };
  return {
    open,
    /** Escape and Cancel. */
    close,
    done,
    submit,
    /** A new value clears the words of the last refusal. */
    change: (next: { amount?: string; unit?: RedisTtlUnit; name?: string }) =>
      setForm((was) => (was?.key === key ? ({ ...was, error: null, ...next } as KeyForm) : was)),
    openTtl: () => {
      fromList.current = false;
      setForm({ kind: 'ttl', key, amount: '', unit: 'seconds', error: null });
    },
    openRename: () => {
      fromList.current = false;
      setForm({ kind: 'rename', key, name: redisBytesText(bytesOfBase64(key)), error: null });
    }
  };
}

export type RedisKeyForms = ReturnType<typeof useKeyForms>;

/** The TTL form in place of the fact line: the number and the unit, Set TTL, Remove TTL, Cancel. */
export function RedisTtlForm({
  c,
  forms,
  noTtl,
  now,
  isActive
}: {
  c: RedisBrowserBridge;
  forms: RedisKeyForms;
  /** Why Remove TTL is off: the key has no TTL, or another change runs. */
  noTtl: string | null;
  /** The TTL as read, which the form shows while the user picks a new one. */
  now: { pttl: string | undefined; readAt: number } | null;
  /** The tab shows: the TTL counts down only then. */
  isActive: boolean;
}) {
  const busy = useValue(c.keyWrites.busy);
  const form = forms.open;
  if (form?.kind !== 'ttl') return null;
  return (
    <form
      className="flex flex-col gap-1.5 min-w-0"
      data-testid="redis-ttl-form"
      onSubmit={(event) => {
        event.preventDefault();
        void forms.submit();
      }}
    >
      {now ? (
        // Not read out as it ticks.
        <div
          aria-live="off"
          className="text-xs text-foreground-secondary"
          data-testid="redis-ttl-now"
        >
          Now: <RedisTtlValue pttl={now.pttl} readAt={now.readAt} active={isActive} />
        </div>
      ) : null}
      <RedisTtlField
        label="TTL"
        amount={form.amount}
        unit={form.unit}
        autoFocus
        onAmount={(amount) => forms.change({ amount })}
        onUnit={(unit) => forms.change({ unit })}
        onEscape={forms.close}
      />
      <RedisTtlPresets onPick={(amount, unit) => forms.change({ amount, unit })} />
      <FormError text={form.error} />
      {/* The count starts at the click, not at the time the form opened. */}
      <p className="text-11 text-foreground-tertiary">The time starts when you click Set TTL.</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="submit" variant="primary" size="xs" disabled={busy}>
          Set TTL
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={noTtl !== null}
          title={noTtl ?? 'Remove TTL'}
          // The form closes only when the write ran; else the band or a toast says why, and the
          // form stays.
          onClick={async () => {
            if (await c.keyWrites.persist()) forms.done();
          }}
          data-testid="redis-ttl-remove"
        >
          Remove TTL
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={forms.close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The rename field in place of the name, starting from the name, with Rename and Cancel. */
export function RedisRenameForm({ c, forms }: { c: RedisBrowserBridge; forms: RedisKeyForms }) {
  const busy = useValue(c.keyWrites.busy);
  const whyId = useId();
  const form = forms.open;
  if (form?.kind !== 'rename') return null;
  // The typed name is the key's own name: Rename has nothing to do. It says so, in its title and
  // its description, as the edit bar's off buttons do.
  const bytes = redisTextBytes(form.name);
  const same = !('error' in bytes) && base64Of(bytes) === form.key;
  return (
    <form
      className="flex flex-1 flex-col gap-1.5 min-w-0"
      data-testid="redis-rename-form"
      onSubmit={(event) => {
        event.preventDefault();
        void forms.submit();
      }}
    >
      <Input
        aria-label="New name"
        inputSize="xs"
        value={form.name}
        autoFocus
        title={form.name}
        onChange={(event) => forms.change({ name: event.target.value })}
        onPaste={(event) => pasteKeyName(event, (name) => forms.change({ name }))}
        onCopy={copyKeyName}
        onCut={copyKeyName}
        onKeyDown={(event) => {
          if (event.key === 'Escape') forms.close();
        }}
      />
      <FormError text={form.error} />
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="submit"
          variant="primary"
          size="xs"
          disabled={busy || same}
          title={same ? SAME_NAME_TEXT : undefined}
          aria-describedby={same ? whyId : undefined}
        >
          Rename
        </Button>
        {same ? (
          <span id={whyId} className="sr-only">
            {SAME_NAME_TEXT}
          </span>
        ) : null}
        <Button type="button" variant="ghost" size="xs" onClick={forms.close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
