/**
 * The profile of a finished ClickHouse run, as the server's `system.query_log` holds it:
 * what the run read, returned, wrote and used, and a chosen set of its
 * ProfileEvents. A run's `query_id` is its operation ID, so the sidecar finds the run's row by it
 * (`providerTabs.runProfile`). The sidecar reads the log only, so the query runs no second time.
 *
 * The server writes the log on an interval (7.5 seconds by default). The read tries for about ten
 * seconds and then answers `pending`. A user with no grant on the log gets `no-access`, a server
 * with no log `unavailable`; neither is an error of the route.
 */

/**
 * The ProfileEvents the profile keeps, by the names 26.3 and 26.8 give them. A run that did not
 * count an event has no entry for it, so an absent event reads as zero.
 */
export const CLICKHOUSE_PROFILE_EVENTS = [
  'SelectedParts',
  'SelectedPartsTotal',
  'SelectedRanges',
  'SelectedMarks',
  'SelectedMarksTotal',
  'SelectedRows',
  'SelectedBytes',
  'ExternalSortWritePart',
  'ExternalSortUncompressedBytes',
  'ExternalAggregationWritePart',
  'ExternalAggregationUncompressedBytes',
  'ExternalJoinWritePart',
  'ExternalJoinUncompressedBytes',
  'OSCPUVirtualTimeMicroseconds',
  'RealTimeMicroseconds',
  'UserTimeMicroseconds',
  'SystemTimeMicroseconds',
  'NetworkReceiveBytes',
  'NetworkSendBytes',
  'QueryConditionCacheHits',
  'QueryConditionCacheMisses',
  'ReadCompressedBytes'
] as const;

export type ClickhouseProfileEvent = (typeof CLICKHOUSE_PROFILE_EVENTS)[number];

/**
 * One run's row of the query log. Each count is a number: a value above 2^53 loses its last
 * digits. A field the server's log has no column for is absent.
 */
export interface ClickhouseQueryLogProfile {
  queryId: string;
  /** `finished` for `QueryFinish`, `exception` for `ExceptionWhileProcessing`. */
  outcome: 'finished' | 'exception';
  /** The error of an `exception` row; a Stop is code 394. */
  exception?: { code: number; message: string };
  queryDurationMs: number;
  readRows: number;
  readBytes: number;
  resultRows: number;
  resultBytes: number;
  writtenRows: number;
  writtenBytes: number;
  /** The query's peak memory, in bytes. */
  memoryUsage: number;
  peakThreadsUsage?: number;
  usedDataSkippingIndices?: string[];
  usedJoinAlgorithms?: string[];
  /** The projections the run used: `used_projections`, else 26.x's `projections` column. */
  usedProjections?: string[];
  events: Partial<Record<ClickhouseProfileEvent, number>>;
  /** The server that wrote the row (`hostname`). */
  host?: string;
  /** The run read other servers through a Distributed table or a remote table function. */
  distributed: boolean;
  /** What a reader of the numbers must know, such as the distributed case. */
  notes: string[];
}

/** The answer of a profile read. */
export type ClickhouseQueryLogProfileState =
  | { state: 'found'; profile: ClickhouseQueryLogProfile }
  /** The log has no row of the run yet: the server writes it on an interval. */
  | { state: 'pending'; text: string; tries: number }
  /** The connected user may not read `system.query_log`. */
  | { state: 'no-access'; text: string }
  /** The server keeps no query log, or has no column the read needs. */
  | { state: 'unavailable'; text: string }
  /** The read failed for another reason: a time limit, a lost connection. */
  | { state: 'failed'; text: string };

/** Whether a server has `EXPLAIN ANALYZE` (26.8 has it, 26.3 does not). */
export type ClickhouseExplainAnalyzeSupport = 'supported' | 'unsupported' | 'unknown';
