/**
 * A Redis command as a stored copy keeps it: the log's row, the AI Access trail and the review card
 * take this form, never the typed text.
 *
 * Each command line is one stored line. The name and the subcommand show in upper case when the
 * table knows them; an unknown name is `<N bytes>`, because a password pasted alone on a line reads
 * as the command name. A key shows quoted as redis-cli reads it, cut at 256 bytes; a credential is
 * `<hidden>`; every other argument is `<N bytes>`. A text the tokenizer cannot read is stored as
 * its byte count only. `hideConfigSecrets` hides the secret values of a `CONFIG GET` reply.
 */
import { redisCliQuote } from '@shared/providers/redis/redisBytesText';
import { redisKeyPositions } from '@shared/providers/redis/redisCommandKeys';
import {
  lookupRedisCommand,
  redisCommandName,
  redisRefusedCommands
} from '@shared/providers/redis/redisCommandTable';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import type { RedisReply } from '../client/redisReplies';

/** The configuration names whose values are secrets, folded to lower case. */
export const REDIS_SECRET_CONFIGS: ReadonlySet<string> = new Set([
  'requirepass',
  'masterauth',
  'masteruser',
  'tls-key-file-pass',
  'tls-client-key-file-pass',
  'primaryauth',
  'primaryuser'
]);

const KEY_BYTES = 256;
const HIDDEN = '<hidden>';

const sizeOf = (bytes: Uint8Array) => `<${bytes.length} ${bytes.length === 1 ? 'byte' : 'bytes'}>`;
const wordAt = (args: readonly Uint8Array[], at: number) =>
  args[at] === undefined ? null : redisCommandName(args[at]);

/** A key as the stored line shows it: quoted as redis-cli reads it, cut at 256 bytes. */
function keyText(bytes: Uint8Array): string {
  if (bytes.length <= KEY_BYTES) return redisCliQuote(bytes);
  return `${redisCliQuote(bytes.subarray(0, KEY_BYTES))}<+${bytes.length - KEY_BYTES} bytes>`;
}

/** The places of the credentials of a command, found by walking its options. */
function credentialPositions(name: string, args: readonly Uint8Array[]): Set<number> {
  const hidden = new Set<number>();
  if (name === 'AUTH') {
    for (let at = 1; at < args.length; at++) hidden.add(at);
  } else if (name === 'HELLO') {
    // HELLO [protover [AUTH user password] [SETNAME name]]; a bare `HELLO AUTH` too.
    for (let at = 1; at < args.length; at++) {
      const word = wordAt(args, at);
      if (word === 'AUTH') {
        hidden.add(at + 1).add(at + 2);
        at += 2;
      } else if (word === 'SETNAME') at += 1;
    }
  } else if (name === 'MIGRATE') {
    // MIGRATE host port key db timeout [COPY] [REPLACE] [AUTH password | AUTH2 user password] [KEYS ...]
    for (let at = 6; at < args.length; at++) {
      const word = wordAt(args, at);
      if (word === 'KEYS') break;
      if (word === 'AUTH') hidden.add(++at);
      else if (word === 'AUTH2') {
        hidden.add(at + 1).add(at + 2);
        at += 2;
      }
    }
  } else if (name === 'ACL SETUSER') {
    // A rule that sets or removes a password or its hash.
    for (let at = 3; at < args.length; at++) {
      const lead = args[at]?.[0];
      if (lead === 0x3e || lead === 0x3c || lead === 0x23 || lead === 0x21) hidden.add(at);
    }
  } else if (name === 'CONFIG SET') {
    for (let at = 2; at + 1 < args.length; at += 2) {
      const config = new TextDecoder().decode(args[at]).toLowerCase();
      if (REDIS_SECRET_CONFIGS.has(config)) hidden.add(at + 1);
    }
  }
  return hidden;
}

/** A line's command name when the table holds it, as a read, a write or a refused command. */
function knownName(args: readonly Uint8Array[]): string | null {
  const read = lookupRedisCommand(args);
  const words = args.slice(0, read.words).map((word) => redisCommandName(word));
  const typed = words.every((word) => word !== null) ? words.join(' ') : null;
  // A lone container is a known name too, as `CONFIG` alone.
  return 'entry' in read
    ? read.entry.name
    : typed !== null && (redisRefusedCommands().has(typed) || read.refusal === 'no-subcommand')
      ? typed
      : null;
}

function redactLine(args: readonly Uint8Array[]): string {
  const read = lookupRedisCommand(args);
  const name = knownName(args);
  // An unknown name may be a pasted password: it shows as its size; a known container shows.
  const shown =
    name !== null
      ? [name]
      : args
          .slice(0, read.words)
          .map((word, at) =>
            at === 0 && read.words === 2 ? (redisCommandName(word) ?? sizeOf(word)) : sizeOf(word)
          );
  const keys = new Set(
    'entry' in read ? redisKeyPositions(read.entry.name, read.entry.keys, args) : []
  );
  const hidden = name === null ? new Set<number>() : credentialPositions(name, args);
  for (let at = read.words; at < args.length; at++) {
    const arg = args[at] as Uint8Array;
    if (hidden.has(at)) shown.push(HIDDEN);
    else if (keys.has(at)) shown.push(keyText(arg));
    else shown.push(sizeOf(arg));
  }
  return shown.join(' ');
}

/**
 * One command of the server's slow log as the Cluster Monitor shows it: every argument as
 * redis-cli quotes it, cut at 256 bytes, and a credential as `<hidden>` by the same walk of the
 * command's options as a stored line. Keys and values show: the slow log is the user's own
 * server, and a slow command is found by its arguments. The text is shown, never logged.
 */
export function redisArgsDisplay(args: readonly Uint8Array[]): string {
  const name = knownName(args);
  const hidden = name === null ? new Set<number>() : credentialPositions(name, args);
  return args.map((arg, at) => (hidden.has(at) ? HIDDEN : keyText(arg))).join(' ');
}

/** `text` as a stored copy keeps it, one line a command; an unreadable text as its byte count. */
export function redactRedisText(text: string): string {
  const lines = tokenizeRedisText(text);
  if (lines.some((line) => !line.ok)) return `<${Buffer.byteLength(text, 'utf8')} bytes>`;
  return lines.flatMap((line) => (line.ok ? [redactLine(line.args)] : [])).join('\n');
}

const HIDDEN_VALUE: RedisReply = {
  kind: 'bulk',
  bytes: new TextEncoder().encode('hidden by Monghoul')
};

const nameOf = (reply: RedisReply | undefined) =>
  reply && (reply.kind === 'bulk' || reply.kind === 'simple')
    ? new TextDecoder().decode(reply.bytes).toLowerCase()
    : '';

/**
 * A `CONFIG GET` reply with the value of each secret configuration hidden, as a RESP3 map or a
 * RESP2 flat array. The pair's name decides, not the pattern the user typed.
 */
export function hideConfigSecrets(reply: RedisReply): RedisReply {
  if (reply.kind === 'map') {
    return {
      ...reply,
      entries: reply.entries.map(([name, value]) => [
        name,
        REDIS_SECRET_CONFIGS.has(nameOf(name)) ? HIDDEN_VALUE : value
      ])
    };
  }
  if (reply.kind === 'array') {
    return {
      ...reply,
      items: reply.items.map((item, at) =>
        at % 2 === 1 && REDIS_SECRET_CONFIGS.has(nameOf(reply.items[at - 1])) ? HIDDEN_VALUE : item
      )
    };
  }
  return reply;
}

/** The first words of a line that does not parse and may hold a credential. */
const CREDENTIAL_HEADS = [
  ['AUTH'],
  ['HELLO'],
  ['MIGRATE'],
  ['ACL', 'SETUSER'],
  ['CONFIG', 'SET'],
  ['SENTINEL', 'SET']
];

/**
 * `SENTINEL SET <master> auth-pass <password>` and `sentinel-pass`: the command table has no
 * SENTINEL, so it has its own rule.
 */
const SENTINEL_SECRETS = new Set(['AUTH-PASS', 'SENTINEL-PASS']);

function isSentinelCredential(words: readonly string[]): boolean {
  return (
    words[0] === 'SENTINEL' &&
    words[1] === 'SET' &&
    words.slice(2).some((word) => SENTINEL_SECRETS.has(word))
  );
}

/**
 * The lines of `text`, counted from 0, that send a credential: a readable line whose command has
 * a credential argument (`AUTH u p`, `HELLO 3 AUTH u p`, `ACL SETUSER u >p`, `MIGRATE ... AUTH p`,
 * `CONFIG SET requirepass p`), or a line that does not parse whose first words name such a
 * command. A saved favorite holds none of them.
 */
export function redisCredentialLines(text: string): number[] {
  const found: number[] = [];
  const raw = text.split('\n');
  for (const line of tokenizeRedisText(text)) {
    if (line.ok) {
      const name = knownName(line.args);
      const words = line.args.map((arg) => Buffer.from(arg).toString('latin1').toUpperCase());
      if (
        (name !== null && credentialPositions(name, line.args).size > 0) ||
        isSentinelCredential(words)
      ) {
        found.push(line.line);
      }
      continue;
    }
    // A quoted word reads as itself: `"AUTH" u "p` starts like AUTH.
    const words = (raw[line.line] ?? '')
      .trim()
      .split(/\s+/)
      .map((word) => word.replace(/^["']+|["']+$/g, '').toUpperCase());
    if (CREDENTIAL_HEADS.some((head) => head.every((word, at) => words[at] === word))) {
      found.push(line.line);
    }
  }
  return found;
}

/**
 * A console's text as an assistant reads it: each line
 * that sends a credential is its stored line, `AUTH <hidden> <hidden>`, and a line that does not
 * parse and starts like one is its byte count; every other line stays as typed, with the line
 * breaks. The stored text, the user's console, the palette and Copy keep the typed text.
 */
export function maskRedisCredentials(text: string): string {
  const masked = new Set(redisCredentialLines(text));
  if (masked.size === 0) return text;
  const lines = text.split('\n');
  const read = new Map(
    tokenizeRedisText(text).flatMap((line) => (line.ok ? [[line.line, line.args] as const] : []))
  );
  return lines
    .map((line, at) => {
      if (!masked.has(at)) return line;
      const args = read.get(at);
      return args ? redactLine(args) : `<${Buffer.byteLength(line, 'utf8')} bytes>`;
    })
    .join('\n');
}

/**
 * `code` with each line that is the masked form of a credential line of `current` put back as
 * the typed line, in order. An assistant reads the masked text and sends it back
 * with its edit, and the masks must never replace what the user typed. A masked line with no
 * typed line behind it stays as it is.
 */
export function restoreRedisCredentials(code: string, current: string): string {
  const typed = current.split('\n');
  const typedOf = new Map<string, string[]>();
  maskRedisCredentials(current)
    .split('\n')
    .forEach((masked, at) => {
      const line = typed[at];
      if (line === undefined || line === masked) return;
      typedOf.set(masked, [...(typedOf.get(masked) ?? []), line]);
    });
  if (typedOf.size === 0) return code;
  return code
    .split('\n')
    .map((line) => typedOf.get(line)?.shift() ?? line)
    .join('\n');
}
