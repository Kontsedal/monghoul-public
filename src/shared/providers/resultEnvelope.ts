import type {
  ExactTypeMark,
  ExplainStats,
  QueryLogEntry,
  ResultSource,
  SerializedMongoValue
} from '../types';
import type { RedisResult } from './redis/redisResult';
import type { SqlResult } from './sql/sqlResult';

/**
 * The v2 result envelope. `result_get` answers it, and `query_execute`'s bounded wait carries the same payload.
 *
 * The API version (2) and the native payload version are separate: an MCP client reads `apiVersion`
 * to know the envelope, and `result.version` to know the provider's payload. A payload version a
 * client does not know fails at that client, never as another provider's shape.
 */

/** The MCP API version of the envelope. */
export const RESULT_API_VERSION = 2 as const;

/**
 * The largest answer an MCP response holds, as UTF-8 JSON of the whole envelope (1 MiB), for
 * MongoDB and PostgreSQL. The projection keeps whole items or rows under it and cuts no value, but
 * a Redis reply's one string that passes it alone keeps its start.
 */
export const MCP_RESULT_BUDGET_BYTES = 1024 * 1024;

/**
 * Where an operation's result can be read from now:
 * - `live`: this session holds it (a kept outcome, or the session's copy of a tab's documents);
 * - `stored`: the tab the operation wrote still holds it on disk;
 * - `suppressed`: the connection keeps result documents off disk and this session no longer
 *   holds them;
 * - `expired`: nothing holds it any more. Nothing is run again to answer.
 */
type PayloadAvailability = 'live' | 'stored' | 'suppressed' | 'expired';

/** What one answer holds of the payload. It describes this response, not another execution. */
interface ResultProjection {
  complete: boolean;
  /** Why the answer is incomplete; absent when it is complete. */
  reason?: 'output-limit';
  /** How many result items (MongoDB) or rows (PostgreSQL) the answer left out for the budget. */
  omittedItems?: number;
  /**
   * How many printed log entries the answer left out, which goes before any item:
   * printed output can outweigh the documents.
   */
  omittedLogs?: number;
  /** How many kept results of a SQL script the answer left out for the budget. */
  omittedResults?: number;
}

/**
 * MongoDB's native result payload, version 1: the stored result's own fields, as the tab holds
 * them. `value` is relaxed Extended JSON, and `exactTypes` names what its text loses.
 */
export interface MongoResultPayload {
  version: 1;
  providerId: 'mongodb';
  value?: SerializedMongoValue;
  exactTypes?: ExactTypeMark[];
  exactTypesTruncated?: boolean;
  error?: string;
  autoRunStopped?: boolean;
  executedAt?: string;
  executionTimeMs?: number;
  connectionTimeMs?: number;
  collectionName?: string;
  source?: ResultSource;
  /** The cursor had more documents than `resultLimit`. Not the same as `projection.complete`. */
  hasMore?: boolean;
  resultLimit?: number;
  explainStats?: ExplainStats;
  logs?: QueryLogEntry[];
}

/**
 * A native result payload: MongoDB's, a SQL engine's `SqlResult` version 1 as the tab holds it,
 * or Redis's `RedisResult` version 1. A reader tells them apart
 * by `providerId`.
 */
export type NativeResultPayload = MongoResultPayload | SqlResult | RedisResult;

export interface ResultEnvelope {
  apiVersion: typeof RESULT_API_VERSION;
  operationId: string;
  /** Absent only for an expired operation: nothing that named its provider is held any more. */
  providerId?: string;
  payloadAvailability: PayloadAvailability;
  /** Absent when nothing is available, or when even an empty answer would pass the budget. */
  result?: NativeResultPayload;
  projection: ResultProjection;
}
