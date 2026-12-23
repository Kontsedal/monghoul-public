/**
 * The key browser's scan state, pure. The controller (`redisBrowser.controller.ts`) holds one
 * state a tab, and `redisBrowser.scanRun.ts` and `redisBrowser.listPort.ts` call these to move it.
 *
 * - **One action** is one `redisScan`: the server ends it at a bound or a Stop,
 *   and answers the keys it had not seen before. The tab keeps every key once, by its bytes as
 *   base64, in the order the scan found it.
 * - **The caps** of a tab: the action that passes 50,000 keys or 32 MiB is kept whole,
 *   and Scan more is then off.
 * - **The status line** at the list's end says what the scan did; it never says a total.
 */
import type { RedisScanEnd, RedisScanPage } from '@shared/providers/redis/redisCatalog';
import {
  RD_BROWSER_KEY_BYTES,
  RD_BROWSER_LOADED_KEYS,
  RD_SCAN_PATTERN_BYTES
} from '@shared/providers/redis/redisLimits';

export type RedisScanPhase = 'idle' | 'scanning' | 'stopping';

export interface RedisScanState {
  phase: RedisScanPhase;
  /** The cursor the next Scan more sends, as text; `0` before a scan and after the last call. */
  cursor: string;
  /** A scan ran in this tab since it opened or since the connection changed. */
  started: boolean;
  /** How the last action ended; null while none ended. */
  ended: RedisScanEnd | null;
  /** The keys the last action added. */
  lastBatch: number;
  /** The keys as base64, in the order the scan found them. */
  keys: readonly string[];
  /** The loaded keys' bytes. */
  bytes: number;
  /** The last action failed, in the route's words. */
  error?: string;
  /** The profile's revision changed, so the keys went. */
  changed?: boolean;
}

export const IDLE_SCAN: RedisScanState = {
  phase: 'idle',
  cursor: '0',
  started: false,
  ended: null,
  lastBatch: 0,
  keys: [],
  bytes: 0
};

/** A key's byte length from its base64. */
export function base64Bytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/** Why a pattern cannot go to the server, or null: the route takes 4 KiB of UTF-8. */
export function patternProblem(pattern: string): string | null {
  return new TextEncoder().encode(pattern).length > RD_SCAN_PATTERN_BYTES
    ? 'The pattern is longer than 4 KiB. Use the console.'
    : null;
}

/** A type the saved row takes (`redisTabData.ts`): a module's, such as `MBbloom--`, too. */
const TYPE_TEXT = /^[A-Za-z0-9_.-]{1,64}$/;

/** Why the Other type cannot be scanned, or null; an empty type is any type. */
export function typeProblem(type: string): string | null {
  return type === '' || TYPE_TEXT.test(type)
    ? null
    : 'A type is up to 64 letters, digits, _, . or -.';
}

/** Whether the tab holds as many keys or bytes as it may. */
export function isCapped(state: RedisScanState): boolean {
  return state.keys.length >= RD_BROWSER_LOADED_KEYS || state.bytes >= RD_BROWSER_KEY_BYTES;
}

/**
 * The state after an action's page: each key the tab has not seen is appended, once. `seen`
 * is the controller's set of the loaded keys, kept beside the state so a page costs its own keys.
 */
export function addPage(
  state: RedisScanState,
  seen: Set<string>,
  page: Pick<RedisScanPage, 'keys' | 'cursor' | 'ended'>
): RedisScanState {
  const added: string[] = [];
  let bytes = state.bytes;
  for (const key of page.keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(key);
    bytes += base64Bytes(key);
  }
  return {
    ...state,
    phase: 'idle',
    cursor: page.cursor,
    ended: page.ended,
    lastBatch: added.length,
    keys: added.length > 0 ? [...state.keys, ...added] : state.keys,
    bytes
  };
}

/** What the status line's link does. */
export type RedisScanLink = 'stop' | 'more' | 'retry' | 'scan';

/** The status line at the list's end. */
export interface RedisScanLine {
  kind: 'note' | 'error';
  text: string;
  link: RedisScanLink | null;
}

const count = (n: number) => n.toLocaleString('en-US');
const loaded = (n: number) => `${count(n)} ${n === 1 ? 'key' : 'keys'} loaded.`;

/** The line for a state; `filtered` is the count the filter of loaded keys shows, when one is on. */
export function scanLine(state: RedisScanState, filtered?: number): RedisScanLine {
  const n = state.keys.length;
  const shown =
    filtered === undefined ? loaded(n) : `${count(filtered)} of ${count(n)} loaded keys match.`;
  if (state.phase !== 'idle') {
    return {
      kind: 'note',
      text: `Scanning. ${shown}`,
      link: state.phase === 'scanning' ? 'stop' : null
    };
  }
  if (state.error) return { kind: 'error', text: state.error, link: 'retry' };
  // The line says what to do, and its link does it, as the toolbar's Scan does: a restored tab's
  // row is no dead end for Enter.
  if (state.changed)
    return { kind: 'note', text: 'The connection changed. Scan again.', link: 'scan' };
  if (!state.started) return { kind: 'note', text: 'Scan to list the keys.', link: 'scan' };
  if (state.cursor === '0') {
    // A whole scan with no key says no key matched, not a count of 0.
    const text =
      n === 0
        ? 'Scan complete. No key matches the pattern and the type.'
        : `Scan complete. ${shown}`;
    return { kind: 'note', text, link: null };
  }
  if (isCapped(state)) {
    return {
      kind: 'note',
      text: `${loaded(n).slice(0, -1)}. Narrow the pattern to see others.`,
      link: null
    };
  }
  if (state.ended === 'stopped') return { kind: 'note', text: `Stopped. ${shown}`, link: 'more' };
  // An action that found no new key is not the end: the cursor still goes on.
  if (state.lastBatch === 0)
    return { kind: 'note', text: `No keys in this batch. ${shown}`, link: 'more' };
  return { kind: 'note', text: shown, link: 'more' };
}

/**
 * The state with one key added at the end, once: a key New key made or a rename named
 * `seen` changes with it, as in `addPage`.
 */
export function withKey(state: RedisScanState, seen: Set<string>, key: string): RedisScanState {
  if (seen.has(key)) return state;
  seen.add(key);
  return { ...state, keys: [...state.keys, key], bytes: state.bytes + base64Bytes(key) };
}

/** The state with one key out: a key Delete removed or a rename moved. */
export function withoutKey(state: RedisScanState, seen: Set<string>, key: string): RedisScanState {
  if (!seen.has(key)) return state;
  seen.delete(key);
  return {
    ...state,
    keys: state.keys.filter((one) => one !== key),
    bytes: Math.max(0, state.bytes - base64Bytes(key))
  };
}

/**
 * The state with many keys out at once: a bulk delete. One pass over the keys, so a delete of
 * 50,000 keys does not filter the list 50,000 times.
 */
export function withoutKeys(
  state: RedisScanState,
  seen: Set<string>,
  keys: ReadonlySet<string>
): RedisScanState {
  let bytes = state.bytes;
  for (const key of keys) {
    if (seen.delete(key)) bytes -= base64Bytes(key);
  }
  return {
    ...state,
    keys: state.keys.filter((one) => !keys.has(one)),
    bytes: Math.max(0, bytes)
  };
}
