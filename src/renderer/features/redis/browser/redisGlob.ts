/**
 * Redis's glob match on bytes, as SCAN's MATCH reads it, so the key browser adds a new or renamed
 * key only when the tab's pattern matches (a wrong answer changes the list, never data). `*` is any
 * bytes, `?` one byte, `[abc]`, `[a-z]` and `[^a]` one byte of a set (a reversed range is the same
 * range), `\` escapes; other bytes match themselves, case-sensitively. Backtracking goes only to
 * the last `*`, so cost is at most pattern length times key length (re-trying every split took
 * seconds for a few stars, as in the server before CVE-2022-36021).
 */

const STAR = 0x2a;
const QUESTION = 0x3f;
const OPEN = 0x5b;
const CLOSE = 0x5d;
const CARET = 0x5e;
const DASH = 0x2d;
const BACKSLASH = 0x5c;

/** Whether `byte` is in the set that starts after `[` at `from`, and where the set ends. */
function inSet(p: Uint8Array, from: number, byte: number): { matched: boolean; next: number } {
  let at = from;
  const not = p[at] === CARET;
  if (not) at++;
  let matched = false;
  while (at < p.length && p[at] !== CLOSE) {
    const one = p[at] as number;
    if (one === BACKSLASH && at + 1 < p.length) {
      if (p[at + 1] === byte) matched = true;
      at += 2;
    } else if (p[at + 1] === DASH && p.length - at >= 3) {
      const a = one;
      const b = p[at + 2] as number;
      if (byte >= Math.min(a, b) && byte <= Math.max(a, b)) matched = true;
      at += 3;
    } else {
      if (one === byte) matched = true;
      at++;
    }
  }
  // A set with no `]` runs to the end of the pattern, as the server reads it.
  return { matched: not ? !matched : matched, next: Math.min(at + 1, p.length) };
}

/** Where the pattern goes on when its token at `at` matches `byte`, or -1. */
function step(p: Uint8Array, at: number, byte: number): number {
  const one = p[at];
  if (one === QUESTION) return at + 1;
  if (one === OPEN) {
    const set = inSet(p, at + 1, byte);
    return set.matched ? set.next : -1;
  }
  if (one === BACKSLASH && at + 1 < p.length) return p[at + 1] === byte ? at + 2 : -1;
  return one === byte ? at + 1 : -1;
}

/** Whether the pattern matches the key, both as bytes. */
export function redisGlobMatch(pattern: Uint8Array, key: Uint8Array): boolean {
  let at = 0;
  let i = 0;
  // The last `*`: where the pattern goes on after it, and the key byte it now starts at.
  let starAt = -1;
  let starFrom = 0;
  while (i < key.length) {
    if (at < pattern.length && pattern[at] === STAR) {
      while (pattern[at] === STAR) at++;
      if (at === pattern.length) return true;
      starAt = at;
      starFrom = i;
      continue;
    }
    const next = at < pattern.length ? step(pattern, at, key[i] as number) : -1;
    if (next !== -1) {
      at = next;
      i++;
    } else if (starAt !== -1) {
      // The last `*` takes one more byte, and the rest is tried from there.
      starFrom++;
      at = starAt;
      i = starFrom;
    } else {
      return false;
    }
  }
  while (pattern[at] === STAR) at++;
  return at === pattern.length;
}
