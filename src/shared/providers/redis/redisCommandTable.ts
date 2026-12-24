/**
 * The console's command table. Each command the console runs is a read or a write with its key rule and its
 * marks (`redisCommandData.ts`); each command it refuses has a reason (`redisCommandRefusals.ts`);
 * a command in neither is refused as unknown, with nothing sent. In `shared`, so the console's
 * editor and completion read the same table.
 *
 * A name is read as the server reads it: bytes, with an ASCII-only fold to upper case, so `get`
 * and `GeT` are GET and a name with a byte over 0x7F is no command. A container's subcommand is
 * the second argument (`CONFIG GET`); a module command is its flat name (`JSON.GET`).
 */
import { REDIS_COMMAND_ROWS } from './redisCommandData';
import { REDIS_REFUSED_CONTAINERS, REDIS_REFUSED_ROWS } from './redisCommandRefusals';
import type {
  RedisCommandClass,
  RedisCommandMarks,
  RedisKeyRule,
  RedisRefusalCode
} from './redisCommandTypes';

export type { RedisRefusalCode } from './redisCommandTypes';

/** The words of each reason. They name no argument the user typed. */
export const REDIS_REFUSAL_WORDS: Readonly<Record<RedisRefusalCode, string>> = {
  unknown: 'Monghoul does not know this command in this version. Nothing was sent.',
  'no-subcommand': 'This command needs a subcommand. Add one, or write HELP after the command.',
  'keys-blocks':
    'KEYS reads every key name and blocks the server. Use SCAN 0 MATCH with a pattern, or Browse keys.',
  database:
    "This command reaches another database, another server or every database. The console works in this tab's database only: open another database from the sidebar.",
  flush: 'FLUSHDB deletes every key of the database. Delete keys from Browse keys.',
  watch:
    'The console sends MULTI, the commands and EXEC as one block, so no block or watch stays open between runs.',
  script:
    'A script or a function can run any command, so Monghoul cannot tell whether it only reads. Scripts and functions come in a later version.',
  client:
    'This CLIENT command changes this connection or another client. Monghoul runs CLIENT INFO, ID, GETNAME and LIST.',
  admin:
    "This command changes or stops the server. Run it with the server's own command-line tool.",
  cluster: 'Monghoul connects to a standalone server in this version.',
  pubsub:
    'Pub/Sub turns the connection into a stream with no end, and a published message has no receipt. A Pub/Sub tab comes later.',
  'blocking-wait':
    'WAIT and WAITAOF wait for replicas, which the console does not run. Check replication with INFO replication.',
  session:
    'Monghoul owns the session: AUTH, HELLO, QUIT and RESET would change it, and AUTH and HELLO carry a password.',
  'multi-shape':
    'Write MULTI, the commands and EXEC as one block, with nothing after MULTI or EXEC.',
  'no-command': 'Write a command.',
  'several-commands': 'Run one command at a time, or put them in a MULTI ... EXEC block.',
  'memory-samples': 'MEMORY USAGE takes SAMPLES from 1 to 50 here: SAMPLES 0 reads the whole key.',
  'blocking-in-multi':
    'A blocking command cannot run inside MULTI: the server would run it with no wait.',
  'random-count':
    'A negative count repeats members. Use a count from -10,000 up, or a positive count.',
  'server-unknown': 'This server does not know this command. Nothing was sent.',
  'server-write':
    'This server marks this command as a write, so Monghoul does not run it as a read.',
  'server-admin':
    "This server marks this command for its admin. Run it with the server's own command-line tool.",
  'no-multi': 'This server does not run this command inside MULTI.'
};

/** One command of the table. */
export interface RedisCommandEntry {
  name: string;
  commandClass: RedisCommandClass;
  keys: RedisKeyRule;
  marks: RedisCommandMarks;
}

const ENTRIES = new Map<string, RedisCommandEntry>(
  REDIS_COMMAND_ROWS.map(([name, commandClass, keys, marks]) => [
    name,
    { name, commandClass, keys, marks: marks ?? {} }
  ])
);
const REFUSED = new Map<string, RedisRefusalCode>(REDIS_REFUSED_ROWS);

/** The commands that take a subcommand: each name before a space in the table. */
const CONTAINERS = new Set(
  [...ENTRIES.keys(), ...REFUSED.keys(), ...Object.keys(REDIS_REFUSED_CONTAINERS)]
    .filter((name) => name.includes(' ') || name in REDIS_REFUSED_CONTAINERS)
    .map((name) => name.split(' ')[0] as string)
);

/** `bytes` folded to upper case as the server folds a name: ASCII only, or null past 0x7F. */
export function redisCommandName(bytes: Uint8Array): string | null {
  let name = '';
  for (const byte of bytes) {
    if (byte > 0x7f) return null;
    name += String.fromCharCode(byte >= 0x61 && byte <= 0x7a ? byte - 0x20 : byte);
  }
  return name;
}

/** What the table says of a command's arguments: its entry and how many words its name takes. */
export type RedisCommandLookup =
  { entry: RedisCommandEntry; words: 1 | 2 } | { refusal: RedisRefusalCode; words: 1 | 2 };

/** The table's word on `args`, the command's name first. */
export function lookupRedisCommand(args: readonly Uint8Array[]): RedisCommandLookup {
  const first = args[0] === undefined ? null : redisCommandName(args[0]);
  if (first === null || first === '') return { refusal: 'unknown', words: 1 };
  if (CONTAINERS.has(first)) {
    const second = args[1] === undefined ? null : redisCommandName(args[1]);
    // COMMAND alone lists every command; another container needs its subcommand.
    if (second === null) {
      const alone = ENTRIES.get(first);
      if (alone && args.length === 1) return { entry: alone, words: 1 };
      return { refusal: args[1] === undefined ? 'no-subcommand' : 'unknown', words: 1 };
    }
    const name = `${first} ${second}`;
    const entry = ENTRIES.get(name);
    if (entry) return { entry, words: 2 };
    const refusal = REFUSED.get(name) ?? REDIS_REFUSED_CONTAINERS[first];
    if (refusal) return { refusal, words: 2 };
    return { refusal: 'unknown', words: 2 };
  }
  const entry = ENTRIES.get(first);
  if (entry) return { entry, words: 1 };
  return { refusal: REFUSED.get(first) ?? 'unknown', words: 1 };
}

/** Every entry of the table, for the editor's completion and the table's tests. */
export const redisCommandEntries = (): readonly RedisCommandEntry[] => [...ENTRIES.values()];

/**
 * Whether `name` is a command word the table knows, as an entry's first word or a refused name. A
 * word typed in the console that the table does not know may be anything, a password too, so a
 * log never names it.
 */
export function isRedisTableWord(name: string): boolean {
  // A two-word entry's first word is a container's, so the three sets cover every word.
  return REFUSED.has(name) || ENTRIES.has(name) || CONTAINERS.has(name);
}

/** Every refused name with its reason. */
export const redisRefusedCommands = (): ReadonlyMap<string, RedisRefusalCode> => REFUSED;
