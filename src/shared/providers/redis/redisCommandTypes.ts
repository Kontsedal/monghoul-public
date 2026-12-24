/**
 * The types of the console's command table, in a file of their own so the
 * table and its data files import them with no ring.
 */

export type RedisCommandClass = 'read' | 'write';

/**
 * Where a command's keys are: none, the server's `first, last, step`, or a rule for a command the
 * server flags `movablekeys`: a key count before the keys (with a destination key before it), the
 * keys after `STREAMS`, SORT's key and `STORE`, or GEORADIUS's `STORE` and `STOREDIST`.
 */
export type RedisKeyRule =
  | 'none'
  | readonly [first: number, last: number, step: number]
  | 'sort'
  | 'streams'
  | 'store-option'
  | { readonly numkeys: number; readonly dest?: number };

export interface RedisCommandMarks {
  /** It reads a whole key: it runs with a notice. */
  slow?: true;
  /** Where its block time is: the last argument, an argument's place, or the BLOCK option. */
  blocking?: 'last' | 'BLOCK' | number;
  /** The server flags it `admin` or puts it in `@dangerous`, and the table allows it by name. */
  allowAdmin?: true;
  /** Its class depends on its arguments (SORT: a read without STORE). */
  byArgs?: true;
}

export type RedisCommandRow = readonly [
  name: string,
  commandClass: RedisCommandClass,
  keys: RedisKeyRule,
  marks?: RedisCommandMarks
];

export type RedisRefusalCode =
  | 'unknown'
  | 'no-subcommand'
  | 'keys-blocks'
  | 'database'
  | 'flush'
  | 'watch'
  | 'script'
  | 'client'
  | 'admin'
  | 'cluster'
  | 'pubsub'
  | 'blocking-wait'
  | 'session'
  | 'multi-shape'
  // The classifier's and the run plan's own reasons.
  | 'no-command'
  | 'several-commands'
  | 'memory-samples'
  | 'blocking-in-multi'
  | 'random-count'
  // The server's check before a command is sent.
  | 'server-unknown'
  | 'server-write'
  | 'server-admin'
  | 'no-multi';
