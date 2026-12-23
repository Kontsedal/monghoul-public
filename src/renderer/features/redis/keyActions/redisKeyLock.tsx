/**
 * Why the key on view takes no key action now: another change runs, the tab may not
 * write, or the key is not read. The `...` menu asks here, and so do the fact line's TTL and the
 * TTL form, so they never give different words.
 */
import { useValue } from '@kontsedal/olas-react';
import {
  KEY_BUSY_TEXT,
  keyActionRefusal,
  NO_TTL_TEXT
} from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import type { RedisBrowserBridge } from '../browser/redisBrowser.bridge';

export interface RedisKeyLock {
  /** Why no key action runs now, or null. */
  locked: string | null;
  /** Why Remove TTL is off on top of `locked`: the key has no TTL. */
  noTtl: string | null;
}

export function useKeyLock(c: RedisBrowserBridge): RedisKeyLock {
  const busy = useValue(c.keyWrites.busy);
  const draftBusy = useValue(c.edit.busy);
  const state = c.inspector;
  // Only an `ok` read carries its own `write`; the tab's answer stands in for the others.
  const write = state?.write ?? c.write;
  return {
    locked: busy || draftBusy ? KEY_BUSY_TEXT : keyActionRefusal(state, write),
    noTtl: state?.fact?.pttl === '-1' ? NO_TTL_TEXT : null
  };
}
