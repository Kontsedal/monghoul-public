/**
 * The key plans of the Redis key browser (New key, Set TTL, Persist, Rename, Delete of one key), on
 * the change plans' route (`redisTabs.applyPlan`): the window builds them, the sidecar reparses
 * them (`redisKeyPlanSchema.ts`) and rebuilds the commands here. expire: `EXPIRE key seconds`;
 * persist: `PERSIST key` (no WATCH: a key action means the key, not its value). rename: `RENAMENX
 * key to`, or `RENAME` once the confirm named the target. delete: `UNLINK key`. create: MULTI, the
 * first part's command, `EXPIRE` for a TTL, EXEC; strings use `SET ... NX EX`, JSON `JSON.SET key $
 * value NX`, other types rely on the check's WATCH and `TYPE`. `expect` is the type the inspector
 * read, or for create the new key's type.
 */
import { redisCliQuote } from './redisBytesText';
import {
  bytesOfBase64,
  ENTRY_ID_TEXT,
  isRedisEntryId,
  isRedisScore,
  PLAN_TEXT_BYTES,
  planRefusal,
  type RedisChangePlan,
  redisChangePlanCommands,
  redisChangePlanText,
  SCORE_TEXT
} from './redisChangePlans';

/** Base64 of the exact bytes. */
type B64 = string;

/** The first part of a new key: one value, field, item, member or entry. */
export type RedisNewKey =
  | { kind: 'string' | 'json' | 'list'; value: B64 }
  | { kind: 'set'; member: B64 }
  | { kind: 'hash'; field: B64; value: B64 }
  | { kind: 'zset'; member: B64; score: string }
  | { kind: 'stream'; id: string; field: B64; value: B64 };

export type RedisKeyPlan = { key: B64; expect: string } & (
  | { type: 'expire'; seconds: string }
  | { type: 'persist' }
  | { type: 'rename'; to: B64; replace: boolean }
  | { type: 'delete' }
  | { type: 'create'; seconds?: string; content: RedisNewKey }
);

/** A plan `redisTabs.applyPlan` takes: a value plan of the draft, or a key plan. */
export type RedisPlan = RedisChangePlan | RedisKeyPlan;

/** Ten years, the longest TTL the window sets. */
export const TTL_MAX_SECONDS = 315_360_000;
/** The most bytes of a new key's first value, as the inspector's edits. */
export const NEW_VALUE_BYTES = 256 * 1024;

export const TTL_TEXT = 'A TTL is a whole number of seconds, from 1 to 10 years.';
export const SAME_NAME_TEXT = 'The new name is the same as the old one.';
export const NEW_VALUE_TEXT = 'This value is 256 KiB or more. Create it in the console.';
export const NEW_JSON_TEXT = 'This is not valid JSON.';
/** An empty name is a valid key, but a form sent too early makes it. */
export const EMPTY_NAME_TEXT = 'Type a key name.';

/** The type word TYPE answers for a new key of each kind. */
export const NEW_KEY_TYPE_WORD: Readonly<Record<RedisNewKey['kind'], string>> = {
  string: 'string',
  json: 'ReJSON-RL',
  list: 'list',
  set: 'set',
  hash: 'hash',
  zset: 'zset',
  stream: 'stream'
};

const KEY_PLAN_TYPES: ReadonlySet<string> = new Set([
  'expire',
  'persist',
  'rename',
  'delete',
  'create'
]);

export const isRedisKeyPlan = (plan: RedisPlan): plan is RedisKeyPlan =>
  KEY_PLAN_TYPES.has(plan.type);

/** Whether `text` is a TTL the window sets: a whole number of seconds from 1 to ten years. */
export const isRedisTtl = (text: string) =>
  /^[1-9][0-9]{0,8}$/.test(text) && Number(text) <= TTL_MAX_SECONDS;

const word = (text: string) => new TextEncoder().encode(text);

/** The command that makes a new key with its first part; a string takes its TTL in it. */
function createCommand(key: Uint8Array, content: RedisNewKey, seconds?: string): Uint8Array[] {
  const b = bytesOfBase64;
  switch (content.kind) {
    case 'string':
      return [
        word('SET'),
        key,
        b(content.value),
        word('NX'),
        ...(seconds === undefined ? [] : [word('EX'), word(seconds)])
      ];
    case 'json':
      return [word('JSON.SET'), key, word('$'), b(content.value), word('NX')];
    case 'list':
      return [word('RPUSH'), key, b(content.value)];
    case 'set':
      return [word('SADD'), key, b(content.member)];
    case 'hash':
      return [word('HSET'), key, b(content.field), b(content.value)];
    case 'zset':
      return [word('ZADD'), key, word(content.score), b(content.member)];
    case 'stream':
      return [word('XADD'), key, word(content.id), b(content.field), b(content.value)];
  }
}

/** The commands of a key plan, with no MULTI and EXEC. */
function redisKeyPlanCommands(plan: RedisKeyPlan): Uint8Array[][] {
  const key = bytesOfBase64(plan.key);
  switch (plan.type) {
    case 'expire':
      return [[word('EXPIRE'), key, word(plan.seconds)]];
    case 'persist':
      return [[word('PERSIST'), key]];
    case 'rename':
      return [[word(plan.replace ? 'RENAME' : 'RENAMENX'), key, bytesOfBase64(plan.to)]];
    case 'delete':
      return [[word('UNLINK'), key]];
    case 'create': {
      const make = createCommand(key, plan.content, plan.seconds);
      // A string's TTL is in its SET; the others set it after the first part.
      return plan.seconds === undefined || plan.content.kind === 'string'
        ? [make]
        : [make, [word('EXPIRE'), key, word(plan.seconds)]];
    }
  }
}

/** The commands of any plan, with no MULTI and EXEC. */
export function redisPlanCommands(plan: RedisPlan): Uint8Array[][] {
  return isRedisKeyPlan(plan) ? redisKeyPlanCommands(plan) : redisChangePlanCommands(plan);
}

/**
 * A plan as a console text, in redis-cli's quoting: a key action is its one command, and New key
 * and a value plan are a MULTI block. The text is what runs, and what the review shows.
 */
export function redisPlanText(plan: RedisPlan): string {
  if (!isRedisKeyPlan(plan)) return redisChangePlanText(plan);
  const lines = redisKeyPlanCommands(plan).map((args) =>
    args.map((arg, at) => (at === 0 ? new TextDecoder().decode(arg) : redisCliQuote(arg))).join(' ')
  );
  return plan.type === 'create' ? ['MULTI', ...lines, 'EXEC'].join('\n') : lines.join('\n');
}

/** Why a new key's first part cannot be written as it is, or null. */
function newKeyRefusal(content: RedisNewKey): string | null {
  const values =
    content.kind === 'set'
      ? [content.member]
      : content.kind === 'zset'
        ? [content.member]
        : content.kind === 'hash' || content.kind === 'stream'
          ? [content.field, content.value]
          : [content.value];
  if (values.some((one) => bytesOfBase64(one).length >= NEW_VALUE_BYTES)) return NEW_VALUE_TEXT;
  if (content.kind === 'zset' && !isRedisScore(content.score)) return SCORE_TEXT;
  // XADD refuses 0-0, and the block's EXPIRE would then write nothing.
  if (content.kind === 'stream' && (!isRedisEntryId(content.id) || /^0+-0+$/.test(content.id))) {
    return ENTRY_ID_TEXT;
  }
  if (content.kind === 'json') {
    try {
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytesOfBase64(content.value)));
    } catch {
      return NEW_JSON_TEXT;
    }
  }
  return null;
}

/** Why a plan cannot run as it is, or null: the value plans' rules, and the key plans' own. */
export function redisPlanRefusal(plan: RedisPlan): string | null {
  if (!isRedisKeyPlan(plan)) return planRefusal(plan);
  switch (plan.type) {
    case 'expire':
      // EXPIRE of 0 or less deletes the key.
      if (!isRedisTtl(plan.seconds)) return TTL_TEXT;
      break;
    case 'rename':
      if (plan.to === '') return EMPTY_NAME_TEXT;
      if (plan.to === plan.key) return SAME_NAME_TEXT;
      break;
    case 'create': {
      if (plan.key === '') return EMPTY_NAME_TEXT;
      if (plan.seconds !== undefined && !isRedisTtl(plan.seconds)) return TTL_TEXT;
      const refusal = newKeyRefusal(plan.content);
      if (refusal) return refusal;
      break;
    }
    default:
      break;
  }
  if (new TextEncoder().encode(redisPlanText(plan)).length > PLAN_TEXT_BYTES) {
    return 'This change passes 1 MiB. Make it in the console.';
  }
  return null;
}
