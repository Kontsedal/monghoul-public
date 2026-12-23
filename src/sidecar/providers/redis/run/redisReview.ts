/**
 * The review of a Redis console write: the reasons that make it destructive, the keys it names and
 * the text the confirm shows.
 *
 * Most reasons come from the arguments alone, read word by word as the classifier reads them,
 * because a key can be named `REPLACE`. Some depend on the server's keys: RENAME onto a key that
 * exists, MSET over one, a result stored over one, SET, SETEX or PSETEX over a key of another
 * type. For those the route sends one pipeline of `TYPE` reads first. An answer the server
 * refused is a reason of its own, so the user is asked (fail closed); a read that could not reach
 * the server throws, and the route ends the Run with nothing sent.
 */

import { redisCliQuote } from '@shared/providers/redis/redisBytesText';
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import { redisCommandName } from '@shared/providers/redis/redisCommandTable';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import type { RedisReviewCode } from '@shared/providers/redis/redisWriteReview';
import type { RedisArgument, RedisReply } from '../client/redisReplies';

/** A key whose type only the server can say, and the reason it gives when it exists. */
export interface RedisCandidate {
  code: Extract<
    RedisReviewCode,
    'rename-existing' | 'mset-existing' | 'store-existing' | 'set-other-type'
  >;
  key: Uint8Array;
}

/** What the arguments alone say of a planned text. */
export interface RedisReviewStatic {
  reasons: RedisReviewCode[];
  candidates: RedisCandidate[];
  /** The distinct keys of every command, by their bytes. */
  keyCount: number;
}

/** The most keys one review reads the type of; past it the keys are not checked. */
export const REVIEW_TYPE_READS = 64;
/** The bytes of a value the review text shows; a key shows up to `KEY_BYTES`. */
const VALUE_BYTES = 512;
const KEY_BYTES = 2048;
/** The characters of the whole review text. */
export const REVIEW_TEXT_CHARS = 65_536;

/** The commands whose first key is a destination they replace. */
const STORE_FIRST = new Set([
  'SINTERSTORE',
  'SUNIONSTORE',
  'SDIFFSTORE',
  'ZUNIONSTORE',
  'ZINTERSTORE',
  'ZDIFFSTORE',
  'ZRANGESTORE',
  'GEOSEARCHSTORE',
  'BITOP'
]);
const ZREMRANGE = new Set(['ZREMRANGEBYRANK', 'ZREMRANGEBYSCORE', 'ZREMRANGEBYLEX']);
const JSON_ROOT = new Set(['JSON.DEL', 'JSON.FORGET', 'JSON.CLEAR']);
const ALWAYS: Readonly<Record<string, RedisReviewCode>> = {
  XTRIM: 'xtrim',
  LTRIM: 'ltrim',
  'XGROUP DESTROY': 'xgroup-destroy',
  'XGROUP DELCONSUMER': 'xgroup-delconsumer',
  'XGROUP SETID': 'xgroup-setid',
  XSETID: 'xsetid'
};

const keyId = (key: Uint8Array) => Buffer.from(key).toString('latin1');

const wordAt = (args: readonly Uint8Array[], at: number) =>
  args[at] === undefined ? null : redisCommandName(args[at]);

/** `RESTORE key ttl value [REPLACE] [ABSTTL] [IDLETIME s] [FREQ f]`, walked option by option. */
function restoreReplaces(args: readonly Uint8Array[]): boolean {
  for (let at = 4; at < args.length; ) {
    const word = wordAt(args, at);
    if (word === 'REPLACE') return true;
    if (word === 'ABSTTL') at += 1;
    else if (word === 'IDLETIME' || word === 'FREQ') at += 2;
    else return false;
  }
  return false;
}

/** The SET options that take one value after them. */
const OPTIONS_WITH_A_VALUE: ReadonlySet<string> = new Set([
  'EX',
  'PX',
  'EXAT',
  'PXAT',
  'IFEQ',
  'IFNE',
  'IFDEQ',
  'IFDNE'
]);

/**
 * Whether `SET key value [options]` can write over a key of another type.
 * NX writes nothing when the key exists, and GET fails with WRONGTYPE over a key that is not a
 * string and writes nothing, so neither can. The options are walked word by word, so a value
 * named `NX` is not an option. Redis 8.4's IFEQ, IFNE, IFDEQ and IFDNE take a value too.
 */
function setOverwritesOtherType(args: readonly Uint8Array[]): boolean {
  for (let at = 3; at < args.length; ) {
    const word = wordAt(args, at);
    if (word === 'NX' || word === 'GET') return false;
    if (OPTIONS_WITH_A_VALUE.has(word ?? '')) at += 2;
    else at += 1;
  }
  return true;
}

/** An amount's form: seconds or milliseconds from now, or a Unix time in either. */
interface ExpireForm {
  at: boolean;
  ms: boolean;
}

/** The commands whose third word is the amount: of the key, or of hash fields. */
const KEY_EXPIRE: Readonly<Record<string, ExpireForm>> = {
  EXPIRE: { at: false, ms: false },
  PEXPIRE: { at: false, ms: true },
  EXPIREAT: { at: true, ms: false },
  PEXPIREAT: { at: true, ms: true }
};
const FIELD_EXPIRE: Readonly<Record<string, ExpireForm>> = {
  HEXPIRE: { at: false, ms: false },
  HPEXPIRE: { at: false, ms: true },
  HEXPIREAT: { at: true, ms: false },
  HPEXPIREAT: { at: true, ms: true }
};

/** The options of GETEX and SET that set a Unix time; EX or PX of 0 is the server's error. */
const TIME_OPTIONS: Readonly<Record<string, ExpireForm>> = {
  EXAT: { at: true, ms: false },
  PXAT: { at: true, ms: true }
};

/**
 * Whether an amount ends at once: 0 or less, or a time at or before `now`. An amount that is not
 * an integer is the server's error.
 */
function endsNow(form: ExpireForm, arg: Uint8Array | undefined, now: number): boolean {
  const amount = arg === undefined ? '' : Buffer.from(arg).toString('latin1');
  if (!/^-?\d+$/.test(amount)) return false;
  const value = Number(amount);
  if (!form.at) return value <= 0;
  return value <= (form.ms ? now : Math.floor(now / 1000));
}

/**
 * Whether a command deletes its key at once: an EXPIRE family
 * command that ends now, or GETEX or SET with an EXAT or PXAT that has passed. The options are
 * walked word by word, as SET's are for its type question.
 */
function expiresNow(name: string, args: readonly Uint8Array[], now: number): boolean {
  const form = KEY_EXPIRE[name];
  if (form !== undefined) return endsNow(form, args[2], now);
  if (name !== 'GETEX' && name !== 'SET') return false;
  for (let at = name === 'GETEX' ? 2 : 3; at < args.length; ) {
    const word = wordAt(args, at) ?? '';
    const time = TIME_OPTIONS[word];
    if (time !== undefined && endsNow(time, args[at + 1], now)) return true;
    at += time !== undefined || OPTIONS_WITH_A_VALUE.has(word) ? 2 : 1;
  }
  return false;
}

/**
 * Whether HGETEX or HSETEX sets its fields an EXAT or PXAT that has passed, so they go at once.
 * The options before `FIELDS` are walked word by word.
 */
function fieldTimePassed(args: readonly Uint8Array[], now: number): boolean {
  for (let at = 2; at < args.length; ) {
    const word = wordAt(args, at) ?? '';
    if (word === 'FIELDS') return false;
    const time = TIME_OPTIONS[word];
    if (time !== undefined && endsNow(time, args[at + 1], now)) return true;
    at += time !== undefined || word === 'EX' || word === 'PX' ? 2 : 1;
  }
  return false;
}

/** `JSON.DEL key [path]`: no path, `$` or `.` is the whole document. */
function atJsonRoot(args: readonly Uint8Array[]): boolean {
  const path = args[2];
  if (path === undefined) return true;
  return path.length === 1 && (path[0] === 0x24 || path[0] === 0x2e);
}

/** The commands of a text, MULTI and EXEC left out. */
function commandsOf(text: string): Uint8Array[][] {
  const all = tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));
  const first = all[0];
  if (first !== undefined && wordAt(first, 0) === 'MULTI') return all.slice(1, -1);
  return all;
}

/** One command's reasons and candidates. `deleted` holds the keys an earlier command deleted. */
function reviewOne(
  args: readonly Uint8Array[],
  name: string,
  keys: readonly number[],
  reasons: Set<RedisReviewCode>,
  candidates: RedisCandidate[],
  deleted: ReadonlySet<string>,
  now: number
): void {
  const keyAt = (place: number | undefined) =>
    place === undefined ? undefined : (args[place] as Uint8Array | undefined);
  const candidate = (code: RedisCandidate['code'], place: number | undefined) => {
    const key = keyAt(place);
    if (key !== undefined) candidates.push({ code, key });
  };
  const always = ALWAYS[name];
  if (always !== undefined) reasons.add(always);
  if ((name === 'DEL' || name === 'UNLINK') && keys.length > 1) reasons.add('del-many');
  if (ZREMRANGE.has(name)) reasons.add('zremrange');
  if (name === 'RESTORE' && restoreReplaces(args)) reasons.add('restore-replace');
  if (JSON_ROOT.has(name) && atJsonRoot(args)) reasons.add('json-root');
  if (expiresNow(name, args, now)) reasons.add('expire-now');
  const fields = FIELD_EXPIRE[name];
  if (fields !== undefined && endsNow(fields, args[2], now)) reasons.add('field-expire-now');
  if ((name === 'HGETEX' || name === 'HSETEX') && fieldTimePassed(args, now)) {
    reasons.add('field-expire-now');
  }
  if (name === 'RENAME') candidate('rename-existing', keys[1]);
  // MSETNX sets nothing when a key exists, so it never replaces one.
  if (name === 'MSET') for (const place of keys) candidate('mset-existing', place);
  if (STORE_FIRST.has(name)) candidate('store-existing', keys[0]);
  if (name === 'SORT' || name === 'GEORADIUS' || name === 'GEORADIUSBYMEMBER') {
    for (const place of keys.slice(1)) candidate('store-existing', place);
  }
  if (name === 'COPY' && args.slice(3).some((arg) => redisCommandName(arg) === 'REPLACE')) {
    candidate('store-existing', keys[1]);
  }
  // SETEX and PSETEX overwrite any type as SET does. A key an earlier command of the text deleted
  // holds no type when the SET runs.
  const setKey = keyAt(keys[0]);
  const setDeleted = setKey !== undefined && deleted.has(keyId(setKey));
  if ((name === 'SETEX' || name === 'PSETEX') && !setDeleted) {
    candidate('set-other-type', keys[0]);
  }
  if (name === 'SET' && !setDeleted && setOverwritesOtherType(args)) {
    candidate('set-other-type', keys[0]);
  }
}

/** The table's names of a text's commands, each once, in order, MULTI and EXEC left out. */
export function redisCommandNames(text: string): string[] {
  const names = new Set<string>();
  for (const args of commandsOf(text)) {
    const command = classifyRedisCommand(args);
    if (command.ok) names.add(command.name);
  }
  return [...names];
}

/** The reasons, the candidates and the key count of a text the plan accepted. */
export function redisReviewStatic(text: string, now: number = Date.now()): RedisReviewStatic {
  const reasons = new Set<RedisReviewCode>();
  const candidates: RedisCandidate[] = [];
  const keys = new Set<string>();
  /** The keys a DEL or UNLINK of the text deleted so far. */
  const deleted = new Set<string>();
  for (const args of commandsOf(text)) {
    const command = classifyRedisCommand(args);
    if (!command.ok) continue;
    for (const place of command.keys) {
      const key = args[place];
      if (key !== undefined) keys.add(keyId(key));
    }
    reviewOne(args, command.name, command.keys, reasons, candidates, deleted, now);
    if (command.name === 'DEL' || command.name === 'UNLINK') {
      for (const place of command.keys) {
        const key = args[place];
        if (key !== undefined) deleted.add(keyId(key));
      }
    }
  }
  return { reasons: [...reasons], candidates, keyCount: keys.size };
}

/**
 * The reasons only the server's keys can give: one pipeline of `TYPE`. A key that exists makes its
 * candidate a reason; SET's only when the key holds another type than a string. An error reply, a
 * missing reply, or more keys than `REVIEW_TYPE_READS` give `not-checked-existing`. A read that
 * throws (no server, the time limit) throws: the caller ends the Run.
 */
export async function redisDynamicReasons(
  read: (commands: readonly (readonly RedisArgument[])[]) => Promise<RedisReply[]>,
  candidates: readonly RedisCandidate[]
): Promise<RedisReviewCode[]> {
  if (candidates.length === 0) return [];
  const unique = new Map<string, Uint8Array>();
  for (const one of candidates) unique.set(keyId(one.key), one.key);
  if (unique.size > REVIEW_TYPE_READS) return ['not-checked-existing'];
  const ids = [...unique.keys()];
  const replies = await read(ids.map((id) => ['TYPE', unique.get(id) as Uint8Array]));
  const types = new Map<string, string>();
  for (const [i, id] of ids.entries()) {
    const reply = replies[i];
    if (reply === undefined || reply.kind !== 'simple') return ['not-checked-existing'];
    types.set(id, new TextDecoder().decode(reply.bytes));
  }
  const reasons = new Set<RedisReviewCode>();
  for (const one of candidates) {
    const type = types.get(keyId(one.key));
    if (type === undefined || type === 'none') continue;
    if (one.code === 'set-other-type' && type === 'string') continue;
    reasons.add(one.code);
  }
  return [...reasons];
}

/** One argument as escaped bytes, cut at `limit` bytes with the rest counted. */
function argumentText(bytes: Uint8Array, limit: number): string {
  if (bytes.length <= limit) return redisCliQuote(bytes);
  const head = redisCliQuote(bytes.subarray(0, limit));
  const quoted = head.startsWith('"') ? head : `"${head}"`;
  return `${quoted} [${(bytes.length - limit).toLocaleString('en-US')} more bytes]`;
}

/**
 * The text the confirm shows: one command a line, the table's name, then each argument as escaped
 * bytes (a byte outside printable ASCII as `\xNN`). A value is cut at `VALUE_BYTES` and a key at
 * `KEY_BYTES`, each with the bytes left. Past `REVIEW_TEXT_CHARS` the text counts what it left
 * out: the arguments of a line, then the commands.
 */
export function redisReviewText(text: string): string {
  const all = tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));
  const lines: string[] = [];
  let chars = 0;
  for (const [i, args] of all.entries()) {
    const command = classifyRedisCommand(args);
    const name = command.ok ? command.name : (wordAt(args, 0) ?? '');
    const nameWords = command.ok ? name.split(' ').length : 1;
    const keys = new Set(command.ok ? command.keys : []);
    const parts = [name];
    let lineChars = name.length;
    for (let at = nameWords; at < args.length; at++) {
      const part = argumentText(args[at] as Uint8Array, keys.has(at) ? KEY_BYTES : VALUE_BYTES);
      if (chars + lineChars + part.length > REVIEW_TEXT_CHARS && at > nameWords) {
        const left = args.length - at;
        parts.push(
          `[${left.toLocaleString('en-US')} more ${left === 1 ? 'argument' : 'arguments'}]`
        );
        break;
      }
      parts.push(part);
      lineChars += part.length + 1;
    }
    const line = parts.join(' ');
    if (chars + line.length > REVIEW_TEXT_CHARS && lines.length > 0) {
      const left = all.length - i;
      lines.push(`[${left.toLocaleString('en-US')} more ${left === 1 ? 'command' : 'commands'}]`);
      break;
    }
    lines.push(line);
    chars += line.length + 1;
  }
  return lines.join('\n');
}

/**
 * Whether a planned Redis text needs the user's review: a write, on a profile that is not
 * read-only, that is destructive or on a protected profile. A read-only profile is refused before
 * any review.
 */
export function needsRedisWriteReview(
  facts: { commandClass: 'read' | 'write'; destructive: boolean },
  profile: { writeProtection: boolean; target: { config: { accessMode: string } } }
): boolean {
  if (facts.commandClass !== 'write') return false;
  if (profile.target.config.accessMode === 'read-only') return false;
  return facts.destructive || profile.writeProtection;
}
