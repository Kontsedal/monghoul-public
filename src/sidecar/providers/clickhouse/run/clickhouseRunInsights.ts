/**
 * What the sidecar learns about a ClickHouse run past its result: the profile
 * of a finished run from `system.query_log`, and whether the server has `EXPLAIN ANALYZE`.
 *
 * Each request is a read on a lease of the profile, in its queue, with `readonly = 2` and a time
 * limit of the profile's limit or `INSIGHT_READ_LIMIT_MS`, whichever is less. A user with
 * `readonly = 1` sends only the format. The profile read sends `log_queries = 0`, so its own tries
 * do not fill the log; a settings constraint may drop it. Nothing sends `SYSTEM FLUSH LOGS`: it
 * needs a grant and adds load, so the read tries again until the server writes the row.
 */

import {
  CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX,
  parseClickhouseAnalyze
} from '@shared/providers/clickhouse/clickhouseAnalyze';
import type {
  ClickhouseExplainAnalyzeSupport,
  ClickhouseQueryLogProfileState
} from '@shared/providers/clickhouse/clickhouseQueryLog';
import type {
  ClickhouseContexts,
  ClickhouseLease,
  ClickhouseTarget
} from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  sendRequest
} from '../client/clickhouseHttp';
import { readRows } from '../client/clickhouseRows';
import {
  QUERY_LOG_COLUMNS_TEXT,
  QUERY_LOG_DESCRIBE_SQL,
  QUERY_LOG_PENDING_TEXT,
  QUERY_LOG_UNAVAILABLE_TEXT,
  queryLogColumnsOf,
  queryLogProfileOf,
  queryLogProfileSql,
  queryLogStateOfError,
  sinceDateOf
} from './clickhouseQueryLog';
import { openReadAnswer } from './clickhouseReads';

/** The longest one insight read may take on the server. */
const INSIGHT_READ_LIMIT_MS = 5_000;

/**
 * The waits before the second to the fifth try of a profile read: five tries over ten seconds,
 * past the log's default interval of 7.5 seconds.
 */
export const QUERY_LOG_RETRY_MS: readonly number[] = [1_000, 2_000, 3_000, 4_000];

/** The statement of the `EXPLAIN ANALYZE` probe: it runs and reads nothing. */
export const EXPLAIN_ANALYZE_PROBE_SQL = `${CLICKHOUSE_EXPLAIN_ANALYZE_PREFIX}SELECT 1`;

type Send = (
  endpoint: ClickhouseEndpoint,
  input: ClickhouseRequestInput
) => Promise<ClickhouseAnswer>;

export interface ClickhouseRunInsightsDeps {
  contexts: Pick<ClickhouseContexts, 'lease'>;
  /** The profile's target now; it throws for a profile that is gone. */
  targetOf(connectionId: string): Promise<ClickhouseTarget>;
  /** The request; `sendRequest` when absent. */
  send?: Send;
  /** The wait between tries; a test passes one that does not wait. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The waits between the tries; `QUERY_LOG_RETRY_MS` when absent. */
  retryMs?: readonly number[];
  now?: () => number;
  /** The longest one insight read may take; `INSIGHT_READ_LIMIT_MS` when absent (a test's). */
  limitMs?: number;
}

/** The error of an insight read that passed its deadline. */
const INSIGHT_DEADLINE_TEXT = 'The server did not answer in time.';

/**
 * A signal that aborts with `parent` or at the deadline, `ms` from now. The request, the
 * body's read and the lease all end with it, so a server that sends its headers and then stalls
 * keeps nothing.
 */
function deadlineSignal(parent: AbortSignal, ms: number) {
  const controller = new AbortController();
  const onParent = () => controller.abort(parent.reason);
  const timer = setTimeout(() => controller.abort(new Error(INSIGHT_DEADLINE_TEXT)), ms);
  if (parent.aborted) onParent();
  else parent.addEventListener('abort', onParent, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onParent);
    }
  };
}

/** The rows of an answer, read before `signal` aborts: an abort cancels the body and throws. */
async function rowsWithin(
  answer: ClickhouseAnswer,
  signal: AbortSignal
): Promise<Record<string, unknown>[]> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      void answer.body.cancel(signal.reason).catch(() => {});
      reject(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([namedRowsOf(answer), aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** A query ID of an insight read: its purpose and a random part, so two reads never share one. */
const insightQueryId = (purpose: string) =>
  `monghoul-insight-${purpose}-${crypto.randomUUID().slice(0, 12)}`;

/** The rows of a read's answer as cells by column name, in the JSON the answer holds. */
async function namedRowsOf(answer: ClickhouseAnswer): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let names: string[] = [];
  for await (const item of readRows(answer.body, answer.exceptionTag)) {
    if (item.kind === 'head') {
      names = item.names;
      continue;
    }
    const row: Record<string, unknown> = {};
    item.tokens.forEach((token, i) => {
      const name = names[i];
      if (name === undefined) return;
      if (token.t === 'number') row[name] = Number(token.text);
      else if (token.t === 'text') row[name] = token.text;
      else if (token.t === 'bool') row[name] = token.value;
      else if (token.t === 'json') row[name] = JSON.parse(token.text);
      else row[name] = null;
    });
    rows.push(row);
  }
  return rows;
}

/** A wait that ends early, with the signal's reason, when the signal aborts. */
function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Whether the server has `EXPLAIN ANALYZE`: `supported` when `EXPLAIN ANALYZE SELECT 1` answers
 * its text, `unsupported` for a syntax error (26.3) or "not implemented", `unknown` for any other
 * failure. It never throws, except for the caller's stop.
 */
export async function probeExplainAnalyze(
  send: Send,
  lease: ClickhouseLease,
  signal?: AbortSignal,
  limitMs = INSIGHT_READ_LIMIT_MS
): Promise<ClickhouseExplainAnalyzeSupport> {
  const deadlineAt = Date.now() + limitMs + 1_000;
  const bound = deadlineSignal(lease.signal, limitMs + 1_000);
  try {
    const { answer } = await openReadAnswer(send, lease, {
      text: EXPLAIN_ANALYZE_PROBE_SQL,
      queryId: insightQueryId('probe'),
      database: '',
      limitMs,
      deadlineAt,
      signal: bound.signal
    });
    const lines = (await rowsWithin(answer, bound.signal)).map((row) => row['explain']);
    const text = lines.filter((line): line is string => typeof line === 'string');
    return parseClickhouseAnalyze(text) ? 'supported' : 'unknown';
  } catch (error) {
    signal?.throwIfAborted();
    const code = error instanceof ClickhouseServerError ? error.code : null;
    return code === CLICKHOUSE_CODES.SYNTAX_ERROR || code === NOT_IMPLEMENTED
      ? 'unsupported'
      : 'unknown';
  } finally {
    bound.dispose();
  }
}

/** The server's code for a statement it parses and does not run, such as `EXPLAIN WHATIF`. */
const NOT_IMPLEMENTED = 48;

export class ClickhouseRunInsights {
  private readonly deps: ClickhouseRunInsightsDeps;
  /** The probe's answer by profile and revision: one probe per connection (`unknown` is not kept). */
  private readonly analyzeSupport = new Map<string, ClickhouseExplainAnalyzeSupport>();

  constructor(deps: ClickhouseRunInsightsDeps) {
    this.deps = deps;
  }

  /**
   * The profile of a finished run, by its query ID (a run's operation ID). It tries up to five
   * times over about ten seconds, then answers `pending`. It never throws, except for the
   * caller's stop and a profile that is gone.
   */
  async queryLogProfile(
    input: { connectionId: string; queryId: string; executedAt?: string },
    signal?: AbortSignal
  ): Promise<ClickhouseQueryLogProfileState> {
    const target = await this.deps.targetOf(input.connectionId);
    const retryMs = this.deps.retryMs ?? QUERY_LOG_RETRY_MS;
    const sleep = this.deps.sleep ?? sleepFor;
    const since = sinceDateOf(input.executedAt, (this.deps.now ?? Date.now)());
    let sql: string | null = null;
    let last: ClickhouseQueryLogProfileState = {
      state: 'unavailable',
      text: QUERY_LOG_UNAVAILABLE_TEXT
    };
    for (let attempt = 0; attempt <= retryMs.length; attempt++) {
      if (attempt > 0) await sleep(retryMs[attempt - 1]!, signal);
      try {
        // The log's table appears at its first write, so a missing table is tried again.
        sql ??= await this.profileSql(target, signal);
        if (sql === null) return { state: 'unavailable', text: QUERY_LOG_COLUMNS_TEXT };
        const rows = await this.read(target, sql, { id: input.queryId, since }, signal);
        const profile = rows[0] ? queryLogProfileOf(rows[0]) : null;
        if (profile) return { state: 'found', profile };
        last = { state: 'pending', text: QUERY_LOG_PENDING_TEXT, tries: attempt + 1 };
      } catch (error) {
        signal?.throwIfAborted();
        last = queryLogStateOfError(error);
        if (last.state !== 'unavailable') return last;
      }
    }
    return last;
  }

  /**
   * Whether the profile's server has `EXPLAIN ANALYZE`: one probe per profile and revision, then
   * the kept answer. An `unknown` answer is not kept, so the next call probes again.
   */
  async explainAnalyzeSupport(
    connectionId: string,
    signal?: AbortSignal
  ): Promise<ClickhouseExplainAnalyzeSupport> {
    const target = await this.deps.targetOf(connectionId);
    const key = `${connectionId}\u0000${target.revision}`;
    const kept = this.analyzeSupport.get(key);
    if (kept) return kept;
    const limitMs = this.deps.limitMs ?? INSIGHT_READ_LIMIT_MS;
    const waiting = deadlineSignal(signal ?? new AbortController().signal, limitMs + 1_000);
    let lease: ClickhouseLease;
    try {
      lease = await this.deps.contexts.lease(target, waiting.signal);
    } finally {
      waiting.dispose();
    }
    try {
      const support = await probeExplainAnalyze(
        this.deps.send ?? sendRequest,
        lease,
        signal,
        limitMs
      );
      if (support !== 'unknown') this.analyzeSupport.set(key, support);
      return support;
    } finally {
      lease.release();
    }
  }

  /** The SELECT of the server's log, from its columns; null when it lacks a needed one. */
  private async profileSql(target: ClickhouseTarget, signal?: AbortSignal): Promise<string | null> {
    const rows = await this.read(target, QUERY_LOG_DESCRIBE_SQL, undefined, signal);
    return queryLogProfileSql(queryLogColumnsOf(rows.map((row) => [row['name'], row['type']])));
  }

  /** One read on its own lease, with the insight limits; its rows by column name. */
  private async read(
    target: ClickhouseTarget,
    text: string,
    params: Record<string, string> | undefined,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>[]> {
    const limitMs = Math.min(
      target.config.queryTimeoutMs,
      this.deps.limitMs ?? INSIGHT_READ_LIMIT_MS
    );
    const deadlineAt = Date.now() + limitMs + 1_000;
    // The deadline bounds the wait for the lease, the request and the body, because a
    // `readonly = 1` user sends no server limit.
    const waiting = deadlineSignal(signal ?? new AbortController().signal, limitMs + 1_000);
    let lease: ClickhouseLease;
    try {
      lease = await this.deps.contexts.lease(target, waiting.signal);
    } finally {
      waiting.dispose();
    }
    // The lease's signal aborts with the caller's and with a disconnect.
    const bound = deadlineSignal(lease.signal, Math.max(1, deadlineAt - Date.now()));
    try {
      const { answer } = await openReadAnswer(this.deps.send ?? sendRequest, lease, {
        text,
        queryId: insightQueryId('profile'),
        database: '',
        limitMs,
        deadlineAt,
        signal: bound.signal,
        ...(params ? { params } : {}),
        ...(lease.userReadonly === 1 ? {} : { extra: { log_queries: 0 } })
      });
      return await rowsWithin(answer, bound.signal);
    } finally {
      bound.dispose();
      lease.release();
    }
  }
}
