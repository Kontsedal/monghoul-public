/**
 * Check an inspector change plan on the write's own connection: `WATCH key`, one pipeline of
 * reads, then a byte compare with what was shown. Nothing here writes. A value changed and set
 * back is not seen. `checkPlanParts` runs the same compare without WATCH on the browse connection.
 */
import type { RedisPartsCheck } from '@shared/providers/redis/redisApply';
import {
  bytesOfBase64,
  PLAN_CHANGES,
  type RedisChangePlan
} from '@shared/providers/redis/redisChangePlans';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import type { RedisConnection } from '../client/redisConnection';
import { keptReplies } from '../client/redisKeptReplies';
import {
  DEFAULT_RESP_LIMITS,
  NODE_COST,
  type RedisArgument,
  type RedisReply,
  type RespKeep,
  replyText
} from '../client/redisReplies';

/** The codes of a check that stops the write. The route reads them. */
export const KEY_GONE = 'KEY_GONE';
export const KEY_CHANGED = 'KEY_CHANGED';
export const WRITE_CONFLICT = 'WRITE_CONFLICT';
export const PART_EXISTS = 'PART_EXISTS';
export const FIELD_TTL_UNREAD = 'FIELD_TTL_UNREAD';

export const PART_EXISTS_TEXT =
  'A field or member you add is already in the key. Nothing was written. Edit it instead.';

/** What the check answers: why the write stops, or the commands the block adds, or nothing. */
export type RedisPlanCheck = { code: string; message: string } | { more: RedisArgument[][] } | null;

export const KEY_GONE_TEXT = 'This key no longer exists. Nothing was written.';
/** The server's own words are cleared of the password by `serverError`. */
const fieldTtlUnreadText = (reason: string) =>
  `The server did not give the TTLs of the fields you edited (HPEXPIRETIME), and saving would remove them: ${reason.replace(/[.\s]*$/, '')}. Nothing was written.`;
export const keyChangedText = (type: string) =>
  `This key is now of type ${type}. Nothing was written.`;
/** "the value", "all 3 values" or "1 of the 3 values". */
export function conflictText(parts: number, of: number): string {
  const which =
    of === 1 ? 'the value' : parts === of ? `all ${of} values` : `${parts} of the ${of} values`;
  return `Another client changed ${which} you edited. Nothing was written.`;
}

const equal = (reply: RedisReply | undefined, base64: string | null): boolean => {
  if (reply === undefined) return false;
  if (base64 === null) return reply.kind === 'null';
  if (reply.kind !== 'bulk' && reply.kind !== 'simple') return false;
  // A cut value is longer than any value the plan compares.
  if (reply.size !== undefined) return false;
  const want = bytesOfBase64(base64);
  return reply.bytes.length === want.length && reply.bytes.every((byte, i) => byte === want[i]);
};

/** The flat field and value list of a stream entry, as RESP2 or RESP3 sends it. */
function entryFields(reply: RedisReply | undefined): RedisReply[] | null {
  if (reply?.kind !== 'array' || reply.items.length !== 1) return null;
  const entry = reply.items[0];
  if (entry?.kind !== 'array') return null;
  const fields = entry.items[1];
  if (fields?.kind === 'array') return fields.items;
  if (fields?.kind === 'map') return fields.entries.flat();
  return null;
}

/** The bytes of the longest value the plan compares: a field's, an item's, a score's text. */
function longestBefore(plan: RedisChangePlan): number {
  const sizes = (() => {
    switch (plan.type) {
      case 'hash':
        return plan.fields.map((one) =>
          one.before === null ? 0 : bytesOfBase64(one.before).length
        );
      case 'list':
        return plan.items.map((one) => bytesOfBase64(one.before).length);
      case 'zset':
        return plan.members.map((one) => new TextEncoder().encode(one.before ?? '').length);
      case 'string':
      case 'json':
        return [bytesOfBase64(plan.before).length];
      default:
        // A set's reads are integers, and a stream's compare is only that the entry is there.
        return [];
    }
  })();
  return sizes.reduce((most, size) => Math.max(most, size), 0);
}

/** One byte past the longest compared value, so a grown value is cut and differs. */
export function checkKeep(plan: RedisChangePlan): RespKeep {
  const cellBytes = Math.max(longestBefore(plan) + 1, DEFAULT_RESP_LIMITS.maxLineBytes);
  const node = NODE_COST + Math.ceil(cellBytes / 3) * 4;
  return {
    items: DEFAULT_RESP_LIMITS.maxReplyItems,
    payloadBytes: Math.max(RD_CONSOLE_REPLY.payloadBytes, (PLAN_CHANGES + 2) * node),
    cellBytes,
    depth: RD_CONSOLE_REPLY.depth
  };
}

/** The reads of a plan after the TYPE read. */
function readsOf(plan: RedisChangePlan, key: Uint8Array): RedisArgument[][] {
  switch (plan.type) {
    case 'hash':
      return [['HMGET', key, ...plan.fields.map((one) => bytesOfBase64(one.field))]];
    case 'list':
      return [['LLEN', key], ...plan.items.map((one) => ['LINDEX', key, one.index])];
    case 'set':
      return plan.members.map((one) => ['SISMEMBER', key, bytesOfBase64(one.member)]);
    case 'zset':
      return plan.members.map((one) => ['ZSCORE', key, bytesOfBase64(one.member)]);
    case 'stream':
      return plan.del.map((one) => ['XRANGE', key, one.id, one.id]);
    case 'string':
      return [['STRLEN', key]];
    case 'json':
      return [['JSON.GET', key]];
  }
}

/** Parts that differ; a string's value is read after its length matched. */
async function differing(
  plan: RedisChangePlan,
  replies: RedisReply[],
  value: () => Promise<RedisReply>
): Promise<{ parts: number; of: number; exists?: number }> {
  switch (plan.type) {
    case 'hash': {
      const values = replies[0]?.kind === 'array' ? replies[0].items : [];
      const parts = plan.fields.filter((one, i) => !equal(values[i], one.before)).length;
      const added = plan.fields.filter(
        (one, i) => one.before === null && values[i] !== undefined && values[i]?.kind !== 'null'
      );
      return { parts, of: plan.fields.length, exists: added.length };
    }
    case 'list': {
      // A list of another length moved its indexes: every item is a conflict.
      if (replyText(replies[0] ?? { kind: 'null' }) !== plan.length) {
        return { parts: plan.items.length, of: plan.items.length };
      }
      const parts = plan.items.filter((one, i) => !equal(replies[i + 1], one.before)).length;
      return { parts, of: plan.items.length };
    }
    case 'set': {
      const now = (i: number) => replyText(replies[i] ?? { kind: 'null' });
      const parts = plan.members.filter((one, i) => now(i) !== (one.present ? '1' : '0')).length;
      const exists = plan.members.filter((one, i) => one.make === 'add' && now(i) === '1').length;
      return { parts, of: plan.members.length, exists };
    }
    case 'zset': {
      const parts = plan.members.filter((one, i) => {
        const reply = replies[i];
        if (reply === undefined) return true;
        if (one.before === null) return reply.kind !== 'null';
        return reply.kind === 'null' || replyText(reply) !== one.before;
      }).length;
      const exists = plan.members.filter(
        (one, i) => one.before === null && replies[i] !== undefined && replies[i]?.kind !== 'null'
      ).length;
      return { parts, of: plan.members.length, exists };
    }
    case 'stream': {
      const parts = plan.del.filter((_one, i) => entryFields(replies[i]) === null).length;
      return { parts, of: plan.del.length };
    }
    case 'string': {
      const length = bytesOfBase64(plan.before).length;
      if (replyText(replies[0] ?? { kind: 'null' }) !== String(length)) return { parts: 1, of: 1 };
      // Another client can set a longer value after STRLEN: GET keeps a part too.
      return { parts: equal(await value(), plan.before) ? 0 : 1, of: 1 };
    }
    case 'json':
      return { parts: equal(replies[0], plan.before) ? 0 : 1, of: 1 };
  }
}

/**
 * Restore field TTLs that HSET clears on Redis 7.4+. Only "unknown command" means a server with no
 * field TTLs, which adds nothing. Any other answer, such as an ACL refusal, stops the write: an
 * edit that went on would drop each field's TTL without a word.
 */
async function keptFieldTtls(
  connection: RedisConnection,
  plan: RedisChangePlan,
  key: Uint8Array
): Promise<RedisArgument[][] | { code: string; message: string }> {
  if (plan.type !== 'hash') return [];
  const overwritten = plan.fields.filter((one) => one.before !== null && one.after !== null);
  if (overwritten.length === 0) return [];
  const fields = overwritten.map((one) => bytesOfBase64(one.field));
  const [times] = await connection.pipeline([
    ['HPEXPIRETIME', key, 'FIELDS', String(fields.length), ...fields]
  ]);
  if (times?.kind === 'error') {
    const error = connection.serverError(times);
    if (/^ERR unknown command/i.test(error.message)) return [];
    return { code: FIELD_TTL_UNREAD, message: fieldTtlUnreadText(error.message) };
  }
  const items = times?.kind === 'array' ? times.items : null;
  if (items?.length !== fields.length || items.some((item) => item.kind !== 'integer')) {
    return {
      code: FIELD_TTL_UNREAD,
      message: fieldTtlUnreadText('The reply was not a list of times.')
    };
  }
  return items.flatMap((item, i) => {
    const at = item.kind === 'integer' ? item.text : '';
    // -1 has no TTL, -2 no field: only a time in the future is set again.
    return /^[1-9][0-9]*$/.test(at) && fields[i]
      ? [['HPEXPIREAT', key, at, 'FIELDS', '1', fields[i] as Uint8Array]]
      : [];
  });
}

/** Null to send the block, the commands it adds, or a reason that names no value. */
export async function checkRedisPlan(
  connection: RedisConnection,
  plan: RedisChangePlan
): Promise<RedisPlanCheck> {
  const key = bytesOfBase64(plan.key);
  const watched = await connection.send(['WATCH', key]);
  if (watched.kind === 'error') throw new Error(replyText(watched));
  // TYPE and the reads go at once; only the reads keep a part of a long value.
  const typed = connection.send(['TYPE', key]);
  const read = keptReplies(connection, readsOf(plan, key), checkKeep(plan));
  const [type, replies] = await Promise.all([typed, read]);
  if (type.kind === 'error') throw connection.serverError(type);
  // The type first: a read of another type answers WRONGTYPE, which is a changed key.
  const now = replyText(type);
  if (now === 'none') return { code: KEY_GONE, message: KEY_GONE_TEXT };
  if (now !== plan.expect) return { code: KEY_CHANGED, message: keyChangedText(now) };
  // A read the server refused (NOPERM) is its error, never a conflict.
  const refused = replies.find((reply) => reply.kind === 'error');
  if (refused?.kind === 'error') throw connection.serverError(refused);
  const {
    parts,
    of,
    exists = 0
  } = await differing(plan, replies, () =>
    connection.send(['GET', key], { keep: checkKeep(plan) })
  );
  // An add of a part the key holds is the user's, not another client's.
  if (exists > 0) return { code: PART_EXISTS, message: PART_EXISTS_TEXT };
  if (parts > 0) return { code: WRITE_CONFLICT, message: conflictText(parts, of) };
  const more = await keptFieldTtls(connection, plan, key);
  if (!Array.isArray(more)) return more;
  return more.length > 0 ? { more } : null;
}

/** What Check them says of an add whose part the key now holds. */
export const PART_EXISTS_CHECK_TEXT =
  'A field or member you add is already in the key. Edit it instead.';

/**
 * Without WATCH or a write; a cut reply counts as changed, and an existing added part is `exists`.
 */
export async function checkPlanParts(
  read: (commands: RedisArgument[][], keep: RespKeep) => Promise<RedisReply[]>,
  plan: RedisChangePlan
): Promise<RedisPartsCheck> {
  const key = bytesOfBase64(plan.key);
  const keep = checkKeep(plan);
  const [type, ...replies] = await read([['TYPE', key], ...readsOf(plan, key)], keep);
  if (!type || type.kind === 'error') throw new Error(type ? replyText(type) : 'No reply.');
  const now = replyText(type);
  if (now === 'none') return { state: 'gone', message: 'This key no longer exists.' };
  if (now !== plan.expect) return { state: 'changed', message: `This key is now of type ${now}.` };
  const refused = replies.find((reply) => reply.kind === 'error');
  if (refused?.kind === 'error') throw new Error(replyText(refused));
  const {
    parts,
    of,
    exists = 0
  } = await differing(plan, replies, async () => {
    const [value] = await read([['GET', key]], keep);
    return value ?? { kind: 'null' };
  });
  if (exists > 0) return { state: 'exists', message: PART_EXISTS_CHECK_TEXT };
  if (parts === 0) return { state: 'same' };
  const which =
    of === 1 ? 'the value' : parts === of ? `all ${of} values` : `${parts} of the ${of} values`;
  return { state: 'conflict', message: `Another client changed ${which} you edited.` };
}
