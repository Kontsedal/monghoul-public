/**
 * The Redis result envelope (version 1) a console run or inspector read stores and publishes. It
 * shares `SqlResult`'s envelope fields (ID, digest, status, times, revision, cancellation,
 * `rowsWithheld`), so their readers need no switch; no statement class, notices or script. `reply`
 * is the truth (one reply, or EXEC's array). `table` is a grid view of a flat reply or inspector
 * rows (bytes as hex cells), left out of an assistant's answer. `error` is `RedisError`, carrying
 * the server's prefix for the Query Error pill.
 */
import type { TabularPayload } from '../tabular';
import type { RedisReplyJson } from './redisReply';

/** The version of the stored and published Redis envelope. */
export const REDIS_RESULT_VERSION = 1 as const;

/** A safe error of a Redis run. */
export interface RedisError {
  /** The app's code, such as QUERY_TIMEOUT or CAPABILITY_UNAVAILABLE. */
  code: string;
  message: string;
  retryable: boolean;
  /** The server's first word of an error reply: ERR, WRONGTYPE, NOPERM. */
  prefix?: string;
}

/**
 * Where a write ended: never sent, done, not known, or a conflict (an inspector EXEC that WATCH
 * made answer null). Redis has no rollback and no open transaction.
 */
type RedisWriteOutcome = 'not-dispatched' | 'committed' | 'unknown' | 'conflict';

/**
 * Why a reply or a table is not whole. `depth-limit`: the reply nests deeper than a stored result
 * holds (`REDIS_STORED_DEPTH`), so the executor cut it.
 */
export type RedisCompletenessReason =
  'complete' | 'item-limit' | 'byte-limit' | 'value-limit' | 'depth-limit';

/**
 * What a console run changed or knows and says beside its reply: a COUNT cut to
 * 5,000, a block time cut to the time limit, a read of a whole key, a command not checked against
 * the server's own list, a Stop the server may finish, a block with a failed command (`block-failed`).
 * The text holds numbers only, never a key or a value.
 */
export interface RedisNotice {
  code:
    | 'count-cut'
    | 'block-cut'
    | 'slow-read'
    | 'not-checked'
    | 'may-finish'
    | 'block-failed'
    | 'block-reply-cut';
  text: string;
}

export interface RedisResult {
  version: typeof REDIS_RESULT_VERSION;
  providerId: 'redis';
  operationId: string;
  requestDigest: string;
  status: 'success' | 'error' | 'cancelled' | 'unknown';
  executedAt: string;
  executionTimeMs: number;
  connectionTimeMs: number;
  /** The request's database index, as text. */
  database: string;
  /** The request revision the run read: the result is a `Previous result` while the tab's is above. */
  requestRevision?: number;
  /** The command's name for the header, such as HGETALL; never an argument. */
  command?: string;
  commandClass: 'read' | 'write';
  reply?: RedisReplyJson;
  table?: TabularPayload;
  completeness: { complete: boolean; reason: RedisCompletenessReason };
  writeOutcome?: RedisWriteOutcome;
  error?: RedisError;
  cancellation?: { reason: string; confirmation: string };
  /** The stored copy of a profile that keeps result data off disk: no reply, no rows. */
  rowsWithheld?: true;
  /** What the run changed or knows, said beside the reply. */
  notices?: RedisNotice[];
}
