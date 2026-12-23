/**
 * The inspector's TTL as it counts down: "Expires
 * in 4m 12s", then "May have expired" at zero, "No TTL" or "Unknown". The clock lives here, so a
 * tick draws this span only. One timer waits for the next change of the words, and it stops while
 * the tab or the window is hidden; on return the words are read from the clock at once.
 */
import { TTL_WORDS } from '@renderer/features/redis/inspector/redisBrowser.inspector';
import { nextTtlChange, ttlState } from '@renderer/features/redis/inspector/redisKeyTtl';
import { ttlTitle } from '@renderer/features/redis/redisKeyLook';
import { useEffect, useState } from 'react';

const TITLES = {
  none: 'The key has no expiry.',
  'maybe-expired': 'The TTL ran out. Refresh to check.',
  unknown: 'The server gave no TTL for this key.'
} as const;

const shown = () => document.visibilityState !== 'hidden';

export function RedisTtlValue({
  pttl,
  readAt,
  active = true,
  id
}: {
  pttl: string | undefined;
  readAt: number;
  active?: boolean;
  /** The id of the words, so a button can take them into its name. */
  id?: string;
}) {
  const [now, setNow] = useState(Date.now);
  const [visible, setVisible] = useState(shown);
  useEffect(() => {
    const onChange = () => setVisible(shown());
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  // A new read, and a return to view, read the clock at once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each dep is a trigger the body does not read; a change of any of them must take a fresh Date.now().
  useEffect(() => setNow(Date.now()), [pttl, readAt, active, visible]);
  const state = ttlState(pttl, readAt, now);
  const change = active && visible ? nextTtlChange(state) : null;
  // A clock set back before the read shows the PTTL as read until the read time comes again, so
  // the wait counts from there; else a round PTTL would draw every millisecond.
  const wait = change === null ? null : change + Math.max(0, readAt - now);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is a trigger: each tick sets it, and the next timer must start from it even when `wait` is the same.
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [wait, now]);

  const maybeExpired = state.kind === 'maybe-expired';
  return (
    <>
      {state.kind === 'expires' ? (
        <span
          id={id}
          className="tabular-nums"
          title={ttlTitle(pttl ?? '', readAt)}
          data-testid="redis-ttl"
        >
          {state.text}
        </span>
      ) : (
        <span
          id={id}
          title={TITLES[state.kind]}
          style={maybeExpired ? { color: 'var(--color-warning)' } : undefined}
          data-testid="redis-ttl"
        >
          {TTL_WORDS[state.kind]}
        </span>
      )}
      {/* The one message the countdown says out loud. The status is there before its words, so a
          screen reader hears them. */}
      <span role="status" className="sr-only">
        {maybeExpired ? 'The TTL ran out: the key may have expired. Refresh to check.' : ''}
      </span>
    </>
  );
}
