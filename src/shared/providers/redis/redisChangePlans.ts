/**
 * The change plans of the Redis key inspector: one plan a key, of one type, built from the staged
 * changes. The window builds it for the draft and Copy draft; the sidecar parses it again
 * (`redisChangePlanSchema.ts`), rebuilds the commands here and never trusts a client's text.
 *
 * Bytes are base64, as the inspector's request writes the key. A score is text, as the server
 * sent it, so `0.10` stays `0.10`. Each change keeps what the inspector showed
 * (`before`), which the apply compares with the key before it writes (WATCH, then the reads).
 *
 * - **hash**: HSET of the fields set, then HDEL of the fields deleted (`after: null`).
 * - **list**: LSET of an item by its index; no item is added or removed.
 * - **set**: SADD and SREM.
 * - **zset**: ZADD of a member with its score, ZREM of a member (`after: null`).
 * - **stream**: XADD of an entry, XDEL of an entry; an entry is never edited, so a delete's
 *   `before` may be empty: the check needs only that the entry is still there.
 * - **string**: `SET key value KEEPTTL`, so the key keeps its TTL.
 * - **json**: `JSON.SET key $ value XX` of the whole document.
 */
import { redisCliQuote } from './redisBytesText';

/** Base64 of the exact bytes. */
type B64 = string;

export type RedisChangePlan = { key: B64; expect: string } & (
  | { type: 'hash'; fields: { field: B64; before: B64 | null; after: B64 | null }[] }
  | { type: 'list'; length: string; items: { index: string; before: B64; after: B64 }[] }
  | { type: 'set'; members: { member: B64; present: boolean; make: 'add' | 'remove' }[] }
  | { type: 'zset'; members: { member: B64; before: string | null; after: string | null }[] }
  | {
      type: 'stream';
      add: { id: string; fields: [B64, B64][] }[];
      del: { id: string; before: [B64, B64][] }[];
    }
  | { type: 'string'; before: B64; after: B64 }
  | { type: 'json'; before: B64; after: B64 }
);

/** The most changes one plan holds, and the most bytes of its block's text. */
export const PLAN_CHANGES = 100;
export const PLAN_TEXT_BYTES = 1024 * 1024;

/** A score as the server takes it: a decimal or an exponent number, or an infinity. */
const SCORE = /^(?:[+-]?inf|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/;
/** An entry ID for XADD: `*`, `<ms>-<seq>` or `<ms>-*`. */
const ENTRY_ID = /^(?:\*|\d{1,20}-(?:\d{1,20}|\*))$/;
/** An entry ID of an entry that exists, for XDEL. */
const EXISTING_ID = /^\d{1,20}-\d{1,20}$/;

export const SCORE_TEXT = 'A score is a number, such as 3.5 or -inf.';
export const ENTRY_ID_TEXT = 'An entry ID is *, or two numbers such as 1700000000000-0.';

/** Whether `text` is a score the server takes; `nan` and an empty text are not. */
export const isRedisScore = (text: string) => SCORE.test(text.trim()) && text.trim() === text;
/** Whether `text` is an entry ID XADD takes. */
export const isRedisEntryId = (text: string) => ENTRY_ID.test(text);

/** The bytes of base64 text, in the window and in the sidecar alike. */
export function bytesOfBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const word = (text: string) => new TextEncoder().encode(text);

/** How many changes a plan holds. */
export function planChangeCount(plan: RedisChangePlan): number {
  switch (plan.type) {
    case 'hash':
      return plan.fields.length;
    case 'list':
      return plan.items.length;
    case 'set':
    case 'zset':
      return plan.members.length;
    case 'stream':
      return plan.add.length + plan.del.length;
    case 'string':
    case 'json':
      return 1;
  }
}

/** Why a plan cannot run as it is, or null: the limits and the text rules. */
export function planRefusal(plan: RedisChangePlan): string | null {
  const count = planChangeCount(plan);
  if (count === 0) return 'There is no change to apply.';
  if (count > PLAN_CHANGES)
    return `A plan holds at most ${PLAN_CHANGES} changes. Apply some first.`;
  if (
    plan.type === 'zset' &&
    plan.members.some((one) => one.after !== null && !isRedisScore(one.after))
  ) {
    return SCORE_TEXT;
  }
  if (plan.type === 'stream') {
    if (plan.add.some((one) => !isRedisEntryId(one.id) || one.fields.length === 0)) {
      return ENTRY_ID_TEXT;
    }
    if (plan.del.some((one) => !EXISTING_ID.test(one.id))) return ENTRY_ID_TEXT;
  }
  if (new TextEncoder().encode(redisChangePlanText(plan)).length > PLAN_TEXT_BYTES) {
    // One change cannot be split, so it goes to the console.
    return count === 1
      ? 'This change passes 1 MiB. Make it in the console.'
      : 'The changes pass 1 MiB. Apply some first.';
  }
  return null;
}

/** The commands of a plan's MULTI block, in order, with no MULTI and EXEC. */
export function redisChangePlanCommands(plan: RedisChangePlan): Uint8Array[][] {
  const key = bytesOfBase64(plan.key);
  const commands: Uint8Array[][] = [];
  switch (plan.type) {
    case 'hash': {
      const sets = plan.fields.filter((one) => one.after !== null);
      const dels = plan.fields.filter((one) => one.after === null);
      if (sets.length > 0) {
        commands.push([
          word('HSET'),
          key,
          ...sets.flatMap((one) => [bytesOfBase64(one.field), bytesOfBase64(one.after as B64)])
        ]);
      }
      if (dels.length > 0) {
        commands.push([word('HDEL'), key, ...dels.map((one) => bytesOfBase64(one.field))]);
      }
      break;
    }
    case 'list':
      for (const one of plan.items) {
        commands.push([word('LSET'), key, word(one.index), bytesOfBase64(one.after)]);
      }
      break;
    case 'set': {
      const add = plan.members.filter((one) => one.make === 'add');
      const remove = plan.members.filter((one) => one.make === 'remove');
      if (add.length > 0) {
        commands.push([word('SADD'), key, ...add.map((one) => bytesOfBase64(one.member))]);
      }
      if (remove.length > 0) {
        commands.push([word('SREM'), key, ...remove.map((one) => bytesOfBase64(one.member))]);
      }
      break;
    }
    case 'zset': {
      const sets = plan.members.filter((one) => one.after !== null);
      const dels = plan.members.filter((one) => one.after === null);
      if (sets.length > 0) {
        commands.push([
          word('ZADD'),
          key,
          ...sets.flatMap((one) => [word(one.after as string), bytesOfBase64(one.member)])
        ]);
      }
      if (dels.length > 0) {
        commands.push([word('ZREM'), key, ...dels.map((one) => bytesOfBase64(one.member))]);
      }
      break;
    }
    case 'stream':
      for (const one of plan.add) {
        commands.push([
          word('XADD'),
          key,
          word(one.id),
          ...one.fields.flatMap(([field, value]) => [bytesOfBase64(field), bytesOfBase64(value)])
        ]);
      }
      if (plan.del.length > 0) {
        commands.push([word('XDEL'), key, ...plan.del.map((one) => word(one.id))]);
      }
      break;
    case 'string':
      commands.push([word('SET'), key, bytesOfBase64(plan.after), word('KEEPTTL')]);
      break;
    case 'json':
      commands.push([word('JSON.SET'), key, word('$'), bytesOfBase64(plan.after), word('XX')]);
      break;
  }
  return commands;
}

/**
 * The plan's block as a console text: MULTI, one command a line with each argument in
 * redis-cli's quoting, and EXEC. It has no cut, so Copy draft pastes the exact bytes, and the
 * console's tokenizer reads the same arguments back.
 */
export function redisChangePlanText(plan: RedisChangePlan): string {
  const lines = redisChangePlanCommands(plan).map((args) =>
    args.map((arg, at) => (at === 0 ? new TextDecoder().decode(arg) : redisCliQuote(arg))).join(' ')
  );
  return ['MULTI', ...lines, 'EXEC'].join('\n');
}
