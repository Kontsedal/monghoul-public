/**
 * Which arguments of a command are keys. A command with a fixed
 * place for its keys takes the server's `first, last, step`; a command the server flags
 * `movablekeys` walks its options word by word as the server does, and never searches for a word,
 * because a key can be named `STORE`, `STREAMS`, `COUNT` or `BLOCK`. The places count from the
 * command's name, as the server's do.
 */
import { redisCommandName } from './redisCommandTable';
import type { RedisKeyRule } from './redisCommandTypes';

const wordAt = (args: readonly Uint8Array[], at: number) =>
  args[at] === undefined ? null : redisCommandName(args[at]);

/** A count argument as the server reads it, or null for no count. */
function countAt(args: readonly Uint8Array[], at: number): number | null {
  const text = wordAt(args, at);
  return text !== null && /^(0|[1-9][0-9]{0,8})$/.test(text) ? Number(text) : null;
}

/** The places of the keys after `STREAMS`: half of the rest, the IDs being the other half. */
function streamKeys(args: readonly Uint8Array[]): number[] {
  // XREADGROUP starts with GROUP group consumer; both take COUNT, BLOCK and NOACK before STREAMS.
  let at = 1;
  while (at < args.length) {
    const word = wordAt(args, at);
    if (word === 'STREAMS') break;
    if (word === 'GROUP') at += 3;
    // CLAIM takes its idle time on Redis 8.4 and newer.
    else if (word === 'COUNT' || word === 'BLOCK' || word === 'CLAIM') at += 2;
    else if (word === 'NOACK') at += 1;
    else return [];
  }
  const rest = args.length - at - 1;
  if (at >= args.length || rest <= 0 || rest % 2 !== 0) return [];
  return Array.from({ length: rest / 2 }, (_, i) => at + 1 + i);
}

/** SORT's key and the key after `STORE`. */
function sortKeys(args: readonly Uint8Array[]): number[] {
  const keys = args.length > 1 ? [1] : [];
  let at = 2;
  while (at < args.length) {
    const word = wordAt(args, at);
    if (word === 'BY') at += 2;
    else if (word === 'LIMIT') at += 3;
    else if (word === 'GET') at += 2;
    else if (word === 'ASC' || word === 'DESC' || word === 'ALPHA') at += 1;
    else if (word === 'STORE') {
      if (at + 1 < args.length) keys.push(at + 1);
      at += 2;
    } else break;
  }
  return keys;
}

/** GEORADIUS's key and the keys after `STORE` and `STOREDIST`. */
function storeOptionKeys(name: string, args: readonly Uint8Array[]): number[] {
  const keys = args.length > 1 ? [1] : [];
  // GEORADIUS key lon lat radius unit; GEORADIUSBYMEMBER key member radius unit.
  let at = name === 'GEORADIUS' ? 6 : 5;
  while (at < args.length) {
    const word = wordAt(args, at);
    if (word === 'STORE' || word === 'STOREDIST') {
      if (at + 1 < args.length) keys.push(at + 1);
      at += 2;
    } else if (word === 'COUNT') at += 2;
    else at += 1;
  }
  return keys;
}

/** The places of the keys of a command named `name` with arguments `args`, the name first. */
export function redisKeyPositions(
  name: string,
  rule: RedisKeyRule,
  args: readonly Uint8Array[]
): number[] {
  if (rule === 'none') return [];
  if (rule === 'streams') return streamKeys(args);
  if (rule === 'sort') return sortKeys(args);
  if (rule === 'store-option') return storeOptionKeys(name, args);
  if (!Array.isArray(rule)) {
    const { numkeys, dest } = rule as { numkeys: number; dest?: number };
    // A count past the arguments there are would build a huge list: it is cut first.
    const count = Math.min(countAt(args, numkeys) ?? 0, Math.max(0, args.length - numkeys - 1));
    const keys = Array.from({ length: count }, (_, i) => numkeys + 1 + i);
    return dest === undefined || dest >= args.length ? keys : [dest, ...keys];
  }
  const [first, last, step] = rule as readonly [number, number, number];
  const end = last < 0 ? args.length + last : last;
  const keys: number[] = [];
  for (let at = first; at <= end && at < args.length; at += step) keys.push(at);
  return keys;
}
