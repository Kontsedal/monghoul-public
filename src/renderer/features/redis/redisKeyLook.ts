/**
 * How a key's facts read in the key browser. Pure.
 *
 * - **The type colour** is an existing type token of the Tree view's badges, so a saved theme needs
 *   no new colour. The badge shows the server's type word as it came.
 * - **The TTL** is static text at the read: the two largest units, read with `BigInt`. A
 *   row stays static; the inspector counts down (`redisKeyTtl.ts`).
 */
import type { RowFacts } from '@renderer/features/sidebar/rows/sidebar.rows';
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';

const TOKENS: Readonly<Record<string, string>> = {
  string: 'string',
  hash: 'object',
  list: 'array',
  set: 'symbol',
  zset: 'double',
  stream: 'timestamp',
  // Not `code`: its colour is all but the string colour's.
  'ReJSON-RL': 'uuid'
};

/** A type's word on screen: JSON for the JSON module's `ReJSON-RL`, as the type filter says. */
export const typeWord = (type: string): string => (type === 'ReJSON-RL' ? 'JSON' : type);

/** The type token whose colour a Redis type's badge takes; `other` for a module's type. */
export const typeToken = (type: string): string => TOKENS[type] ?? 'other';

/** The units of a duration's words, largest first, in milliseconds. */
export const DURATION_UNITS: readonly [string, bigint][] = [
  ['d', 86_400_000n],
  ['h', 3_600_000n],
  ['m', 60_000n],
  ['s', 1_000n]
];

const clock = (at: number) => new Date(at).toTimeString().slice(0, 8);

/** A duration in its two largest units, such as `5m 12s` or `1d 0h`, or `under 1s`. */
export function durationText(ms: bigint): string {
  const parts: string[] = [];
  let rest = ms;
  for (const [unit, size] of DURATION_UNITS) {
    if (parts.length === 2) break;
    const count = rest / size;
    if (count > 0n || parts.length > 0) {
      parts.push(`${count}${unit}`);
      rest -= count * size;
    }
  }
  return parts.length === 0 ? 'under 1s' : parts.join(' ');
}

const BYTE_UNITS = ['KiB', 'MiB', 'GiB', 'TiB'];

/**
 * A byte count as the inspector writes it: `960 bytes` under 1 KiB, else KiB, MiB, GiB or TiB with
 * one decimal, as the notes write MiB; a count that rounds to 1024 of a unit is the next unit.
 */
export function bytesText(count: bigint): string {
  if (count < 1024n) return `${count} ${count === 1n ? 'byte' : 'bytes'}`;
  let value = Number(count) / 1024;
  let unit = 0;
  while (value >= 1023.95 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

/** The title of a TTL read: the exact `PTTL` and the time of the read. */
export const ttlTitle = (pttl: string, readAt: number): string =>
  `PTTL ${pttl} ms when read at ${clock(readAt)}`;

/**
 * A key's TTL as the row shows it, or null for no TTL, and the title with the exact `PTTL` and the
 * time of the read.
 */
export function ttlText(pttl: string, readAt: number): { text: string | null; title: string } {
  const ms = BigInt(pttl);
  if (ms < 0n) return { text: null, title: 'No TTL' };
  return { text: `TTL ${durationText(ms)}`, title: ttlTitle(pttl, readAt) };
}

/** A fact's row look; an error of the read itself is `Details not read`. */
export function rowFacts(
  entry: { fact: RedisKeyFact; readAt: number } | { error: string; readAt: number }
): RowFacts {
  if ('error' in entry) return { note: 'Details not read', title: entry.error };
  const { fact } = entry;
  if (fact.state === 'gone') return { note: 'Expired or deleted', title: 'Expired or deleted' };
  if (fact.state === 'denied') {
    return { note: 'No permission to read this key', title: 'No permission to read this key' };
  }
  if (fact.state === 'error')
    return { note: 'Details not read', title: fact.error ?? 'The read failed' };
  const type = fact.type ?? 'unknown';
  const ttl = fact.pttl === undefined ? null : ttlText(fact.pttl, entry.readAt);
  // The row shows the type's word; its title keeps the server's name.
  return {
    type: typeWord(type),
    token: typeToken(type),
    ...(ttl?.text ? { ttl: ttl.text } : {}),
    title: ttl ? `${type} · ${ttl.title}` : type
  };
}
