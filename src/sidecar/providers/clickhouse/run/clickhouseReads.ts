/**
 * The ClickHouse read executor: one request per run, with the operation id as `query_id` and
 * `readonly = 2`. Nothing is appended to the text; the format goes as `default_format`. The reader
 * takes the limit plus one row, then ends the request, which stops the server's read.
 */
import { performance } from 'node:perf_hooks';
import { legacyExplainText } from '@shared/providers/clickhouse/clickhousePlan';
import {
  CONNECTION_REFUSED,
  PROFILE_CONFLICT,
  PROVIDER_BUSY,
  RESULT_METADATA_LIMIT
} from '@shared/providers/providerErrors';
import {
  SQL_MAX_COLUMNS,
  SQL_PAGE_SKIP_MAX_ROWS,
  SQL_RESULT_PAYLOAD_BYTES
} from '@shared/providers/sql/sqlLimits';
import {
  type ProviderError,
  SQL_RESULT_VERSION,
  type SqlColumn,
  type SqlNotice,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { refusedConnect } from '../../../operations/connectionFailure';
import { QueryCancelledError, QueryTimeoutError } from '../../run/abortReasons';
import {
  fitResultBudget,
  ResultMetadataLimitError,
  TabularCollector
} from '../../sql/run/sqlResultSchema';
import type {
  ClickhouseLease,
  ClickhouseReadonly,
  ClickhouseTarget
} from '../client/clickhouseContexts';
import {
  CLICKHOUSE_CODES,
  ClickhouseServerError,
  ClickhouseStreamError
} from '../client/clickhouseErrors';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  ClickhouseTransportError,
  sendRequest,
  serverErrorOf,
  withoutCredentials
} from '../client/clickhouseHttp';
import { killClickhouseQuery } from '../client/clickhouseKill';
import { ClickhouseRowTooLongError, readRows } from '../client/clickhouseRows';
import {
  type ClickhouseEditOutcome,
  type ClickhouseEditQuery,
  captureClickhouseEdit
} from '../writes/clickhouseEditCapture';
import type { ClickhouseEditableSelect } from '../writes/clickhouseEditShape';
import type { ClickhouseEditSnapshots } from '../writes/clickhouseEditSnapshots';
import { clickhouseEstimateOf } from './clickhouseEstimate';
import { offsetBySetting, skipBoundError } from './clickhouseReadWindow';
import { clickhouseCell, clickhouseCellText, clickhouseColumnsOf } from './clickhouseResult';
import { parseSummary } from './clickhouseSummary';

/** The format of every read: the head's names and types, then one JSON array a row. */
export const CLICKHOUSE_READ_FORMAT = 'JSONCompactEachRowWithNamesAndTypes';

/** A read whose answer names another format: a server or proxy that ignored `default_format`. */
export const FORMAT_MISMATCH_TEXT =
  'The server answered in another format than Monghoul asked for, so the result cannot be read.';

/**
 * Read settings. A `readonly = 1` user may set none and is read-only already. Numbers are not
 * quoted: the readers keep every digit, and a quoted number in an Array would read as a string.
 */
export function readSettings(
  userReadonly: ClickhouseReadonly,
  queryTimeoutMs: number
): Record<string, string | number> {
  const format = { default_format: CLICKHOUSE_READ_FORMAT };
  if (userReadonly === 1) return format;
  return {
    ...format,
    readonly: 2,
    max_execution_time: queryTimeoutMs / 1000,
    timeout_overflow_mode: 'throw',
    output_format_decimal_trailing_zeros: 1,
    output_format_json_quote_denormals: 1,
    output_format_json_quote_64bit_integers: 0,
    output_format_json_quote_decimals: 0,
    cancel_http_readonly_queries_on_client_close: 1
  };
}

/** Stops a server profile from cutting or filtering the edit capture's probe. */
export const CAPTURE_SETTINGS: Readonly<Record<string, string | number>> = {
  limit: 0,
  offset: 0,
  additional_table_filters: '{}',
  additional_result_filter: '',
  read_overflow_mode: 'throw',
  result_overflow_mode: 'throw',
  group_by_overflow_mode: 'throw'
};

/**
 * A `readonly = 1` user cannot set output settings, so NaN reads as null and decimals lose zeros.
 */
export const READONLY_VALUES_NOTICE =
  'This user cannot change settings, so the server sent NaN and infinity as NULL and decimals without their trailing zeros.';

/** The notice of a result with a nested value whose bytes are not UTF-8. */
export const NESTED_BYTES_NOTICE =
  'A nested value held bytes that are not UTF-8. They show as the replacement character U+FFFD, so that value is not exact.';
/** A Dynamic or Variant value of bytes that are not UTF-8. */
export const JSON_BYTES_NOTICE =
  'A Dynamic or Variant value held bytes that are not UTF-8. It shows as the text \\x and its hex, which a text value can also be.';

/** The output settings whose loss changes a value, and what the server then sends. */
const VALUE_SETTINGS: Record<string, string> = {
  output_format_json_quote_denormals: 'NaN and infinity as NULL',
  output_format_decimal_trailing_zeros: 'decimals without their trailing zeros'
};

/**
 * The notice of a read whose output settings a settings constraint refused, or null
 * when the read dropped none of them.
 */
export function constrainedValuesNotice(dropped: readonly string[]): string | null {
  const lost = dropped.filter((name) => name in VALUE_SETTINGS);
  if (lost.length === 0) return null;
  const effects = lost.map((name) => VALUE_SETTINGS[name]).join(' and ');
  return `The server's settings profile does not allow ${lost.join(' and ')}, so the server sent ${effects}.`;
}

/** The quote settings a read sends as 0: a profile can hold them at 1. */
const QUOTE_SETTINGS = [
  'output_format_json_quote_64bit_integers',
  'output_format_json_quote_decimals'
] as const;

/** The server then quotes nested 64-bit integers and decimals as strings. */
export function constrainedQuoteNotice(dropped: readonly string[]): string | null {
  const lost = QUOTE_SETTINGS.filter((name) => dropped.includes(name));
  if (lost.length === 0) return null;
  return `The server's settings profile does not allow ${lost.join(' and ')} = 0, so numbers inside nested values can show as strings.`;
}

/** The settings a read never drops: the format the reader needs and the read-only guard. */
const KEPT_SETTINGS = new Set(['default_format', 'readonly']);

/** The setting a Code 452 constraint refused, when the read may go without it; else null. */
export function constrainedSetting(
  error: ClickhouseServerError,
  settings: Record<string, string | number>
): string | null {
  if (error.code !== CLICKHOUSE_CODES.SETTING_CONSTRAINT_VIOLATION) return null;
  const name = /\bSetting (\w+)/.exec(error.message)?.[1];
  if (name === undefined || KEPT_SETTINGS.has(name) || !Object.hasOwn(settings, name)) return null;
  return name;
}

/** A column that can hold a float or a decimal: its own type, or one in a nested type. */
export function holdsFloatOrDecimal(column: SqlColumn): boolean {
  if (column.category === 'float' || column.category === 'decimal') return true;
  return (
    column.category === 'json' && /Float|Decimal|Dynamic|Variant|JSON|Object/.test(column.typeName)
  );
}

/** One read run, as the executor builds it. */
export interface ClickhouseReadRun {
  operationId: string;
  requestDigest: string;
  target: ClickhouseTarget;
  database: string;
  /** The exact text the run sends: one statement, never another text appended. */
  text: string;
  /** The statement's query parameters, as `param_` entries by name. */
  params?: Readonly<Record<string, string>>;
  command: string;
  resultLimit: number;
  /** The window's first row: an `offset` setting, or a client skip for a `readonly = 1` user. */
  rowOffset?: number;
  /** The run's client deadline: the server's limit plus `CH_CLIENT_DEADLINE_EXTRA_MS`. */
  deadlineAt: number;
  requestRevision?: number;
  /** The part of the tab's text the run sends (`SqlResult.statement`). */
  statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
  /** An Explain's statement: the read adds `EXPLAIN ESTIMATE` of it to the result. */
  estimate?: string;
  /**
   * A tab's read of one table that the grid may edit: after the rows, the read captures
   * the edit facts on its own lease and keeps them in the store (`ClickhouseEditSnapshots`).
   */
  edit?: { select: ClickhouseEditableSelect };
  signal: AbortSignal;
}

/** The lease and the request a read needs; a test passes fakes. */
export interface ClickhouseReadsDeps {
  lease(target: ClickhouseTarget, signal?: AbortSignal): Promise<ClickhouseLease>;
  send?(endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput): Promise<ClickhouseAnswer>;
  /** The grid's edit snapshots; absent: no read captures. */
  edits?: Pick<ClickhouseEditSnapshots, 'put' | 'refuse'>;
}

/**
 * The UTF-16 offset of a 1-based UTF-8 byte position in `text`, or undefined when it is outside
 * the text. A position one past the end is the end, which an editor still marks.
 */
export function utf16OfBytePosition(text: string, position: number): number | undefined {
  if (!Number.isInteger(position) || position < 1) return undefined;
  const target = position - 1;
  let bytes = 0;
  let index = 0;
  while (index < text.length && bytes < target) {
    const point = text.codePointAt(index) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    index += point > 0xffff ? 2 : 1;
  }
  return bytes === target ? index : undefined;
}

/** The shared code of a server error (PostgreSQL's names), by ClickHouse's number. */
function codeOfServer(code: number, deadlinePassed: boolean): string {
  switch (code) {
    case CLICKHOUSE_CODES.SYNTAX_ERROR:
      return 'QUERY_SYNTAX';
    case CLICKHOUSE_CODES.ACCESS_DENIED:
    case CLICKHOUSE_CODES.READONLY:
      return 'PERMISSION_DENIED';
    case CLICKHOUSE_CODES.UNKNOWN_TABLE:
      return 'RESOURCE_NOT_FOUND';
    case CLICKHOUSE_CODES.UNKNOWN_DATABASE:
      return 'DATABASE_NOT_FOUND';
    case CLICKHOUSE_CODES.AUTHENTICATION_FAILED:
      return 'AUTHENTICATION_FAILED';
    case CLICKHOUSE_CODES.TIMEOUT_EXCEEDED:
      return 'QUERY_TIMEOUT';
    case CLICKHOUSE_CODES.QUERY_WAS_CANCELLED:
      return deadlinePassed ? 'QUERY_TIMEOUT' : 'QUERY_CANCELLED';
    default:
      return 'DATABASE_ERROR';
  }
}

const RETRYABLE = new Set(['CONNECTION_LOST', 'QUERY_TIMEOUT', PROVIDER_BUSY]);
const APPLICATION_CODES = new Set([PROVIDER_BUSY, PROFILE_CONFLICT]);

/**
 * A read's error as a `ProviderError`: the shared code, the server's number in
 * `serverCode` and its message, and a syntax error's position in the executed text's UTF-16 units.
 */
export function clickhouseProviderError(
  error: unknown,
  executedText: string,
  deadlinePassed: boolean
): ProviderError {
  if (error instanceof ClickhouseServerError) {
    const code = codeOfServer(error.code, deadlinePassed);
    const result: ProviderError = {
      code,
      message: error.message,
      retryable: RETRYABLE.has(code),
      ...(error.code > 0 ? { serverCode: error.code } : {}),
      ...(error.code > 0 && error.codeName && error.codeName.length <= 64
        ? { serverCodeName: error.codeName }
        : {})
    };
    const position =
      error.position === null ? undefined : utf16OfBytePosition(executedText, error.position);
    if (position !== undefined) result.position = position;
    return result;
  }
  if (error instanceof ResultMetadataLimitError) {
    return { code: RESULT_METADATA_LIMIT, message: error.message, retryable: false };
  }
  const message = error instanceof Error && error.message !== '' ? error.message : String(error);
  const appCode = (error as { code?: unknown } | null)?.code;
  if (typeof appCode === 'string' && APPLICATION_CODES.has(appCode)) {
    return { code: appCode, message, retryable: RETRYABLE.has(appCode) };
  }
  if (error instanceof ClickhouseTransportError && error.reason === 'timeout' && deadlinePassed) {
    return { code: 'QUERY_TIMEOUT', message: timeoutText(), retryable: true };
  }
  // A refused connect never reached the server: nothing was sent, and a new run may help.
  if (error instanceof ClickhouseTransportError && refusedConnect('clickhouse', error)) {
    return { code: CONNECTION_REFUSED, message, retryable: true };
  }
  // A broken connection, a tunnel that did not open, a body that broke.
  if (error instanceof ClickhouseTransportError || error instanceof ClickhouseStreamError) {
    return { code: 'CONNECTION_LOST', message, retryable: true };
  }
  return { code: 'DATABASE_ERROR', message, retryable: false };
}

const timeoutText = (limitMs?: number) =>
  limitMs === undefined
    ? 'The query passed its time limit.'
    : `The query passed its time limit of ${limitMs} ms.`;

function baseResult(run: ClickhouseReadRun, executionTimeMs: number, connectionTimeMs: number) {
  return {
    version: SQL_RESULT_VERSION as typeof SQL_RESULT_VERSION,
    providerId: 'clickhouse' as const,
    operationId: run.operationId,
    requestDigest: run.requestDigest,
    executedAt: new Date().toISOString(),
    // The whole run, as MongoDB's: the result header shows it less the connection time.
    executionTimeMs: executionTimeMs + connectionTimeMs,
    connectionTimeMs,
    resultLimit: run.resultLimit,
    ...(run.rowOffset ? { rowOffset: run.rowOffset } : {}),
    statementClass: 'read' as const,
    ...(run.requestRevision === undefined ? {} : { requestRevision: run.requestRevision }),
    ...(run.statement === undefined ? {} : { statement: run.statement })
  };
}

/** The JSON size of the envelope with no row: the columns, the worst flags and the stats. */
function reservedBytesOf(run: ClickhouseReadRun, columns: SqlColumn[]): number {
  const skeleton: SqlResult = {
    ...baseResult(run, 0, 0),
    status: 'success',
    command: run.command,
    payload: {
      kind: 'tabular',
      columns,
      rows: [],
      completeness: {
        rowsComplete: false,
        valuesComplete: false,
        reason: 'value-limit',
        continuation: null,
        rerunRequired: true
      }
    },
    serverStats: { readRows: '9'.repeat(20), readBytes: '9'.repeat(20) },
    notices: [
      { severity: 'NOTICE', message: READONLY_VALUES_NOTICE },
      { severity: 'NOTICE', message: constrainedValuesNotice(Object.keys(VALUE_SETTINGS)) ?? '' },
      { severity: 'NOTICE', message: NESTED_BYTES_NOTICE }
    ]
  };
  return Buffer.byteLength(JSON.stringify(skeleton), 'utf8');
}

type Times = { execution: number; connection: number };

/** `server-confirmed` when the KILL names the query; otherwise the closed request ends the read. */
type StopConfirmation = 'not-dispatched' | 'server-confirmed' | 'client-disconnected';

/** A stop as a cancelled result, or the client deadline as `QUERY_TIMEOUT`. */
function stoppedResult(
  run: ClickhouseReadRun,
  confirmation: StopConfirmation,
  times: Times
): SqlResult {
  const base = baseResult(run, times.execution, times.connection);
  if (run.signal.reason instanceof QueryTimeoutError) {
    return {
      ...base,
      status: 'error',
      error: {
        code: 'QUERY_TIMEOUT',
        message: timeoutText(run.target.config.queryTimeoutMs),
        retryable: true
      }
    };
  }
  // The coordinator's stop names its reason: the user, a newer run, a profile edit, the shutdown.
  const reason =
    run.signal.reason instanceof QueryCancelledError ? run.signal.reason.stopReason : 'user';
  return { ...base, status: 'cancelled', cancellation: { reason, confirmation } };
}

function errorResult(run: ClickhouseReadRun, error: ProviderError, times: Times): SqlResult {
  const timeout = error.code === 'QUERY_TIMEOUT';
  return {
    ...baseResult(run, times.execution, times.connection),
    status: 'error',
    // The server's own timeout text names its seconds; the app's names the profile's limit.
    error: timeout ? { ...error, message: timeoutText(run.target.config.queryTimeoutMs) } : error
  };
}

/** The server's read rows and bytes, when its summary gives both. */
function statsOf(answer: ClickhouseAnswer): SqlResult['serverStats'] {
  const summary = parseSummary(answer.summary);
  if (!summary || summary.readRows === null || summary.readBytes === null) return undefined;
  return { readRows: summary.readRows, readBytes: summary.readBytes };
}

/** A read's answer, the settings it went out with, and the ones a settings constraint dropped. */
export interface ReadAnswer {
  answer: ClickhouseAnswer;
  settings: Record<string, string | number>;
  dropped: string[];
}

/**
 * Open a read. A Code 452 drops the one setting it names and retries, so each try sends one setting
 * less. Proxy-echoed credentials are cut from the error.
 */
export async function openReadAnswer(
  send: NonNullable<ClickhouseReadsDeps['send']>,
  lease: ClickhouseLease,
  read: {
    text: string;
    queryId: string;
    database: string;
    /** The server's time limit of the read. */
    limitMs: number;
    deadlineAt: number;
    signal: AbortSignal;
    /** Settings the request must keep: a constraint that refuses one ends it with the error. */
    pinned?: Readonly<Record<string, string | number>>;
    /** More settings the request may go without, as a constraint drops a read's own. */
    extra?: Readonly<Record<string, string | number>>;
    /** The statement's query parameters; no constraint drops them. */
    params?: Readonly<Record<string, string>>;
  }
): Promise<ReadAnswer> {
  let settings = {
    ...readSettings(lease.userReadonly, read.limitMs),
    ...read.extra,
    ...read.pinned
  };
  const dropped: string[] = [];
  for (;;) {
    const answer = await send(lease.endpoint, {
      query: read.text,
      queryId: read.queryId,
      database: read.database,
      settings,
      ...(read.params ? { params: read.params } : {}),
      signal: read.signal,
      headerTimeoutMs: Math.max(1, read.deadlineAt - Date.now())
    });
    if (answer.status === 200) {
      if (answer.format !== CLICKHOUSE_READ_FORMAT) {
        await answer.body.cancel().catch(() => {});
        throw new Error(FORMAT_MISMATCH_TEXT);
      }
      return { answer, settings, dropped };
    }
    const error = withoutCredentials(await serverErrorOf(answer, lease.endpoint), lease.endpoint);
    const name = constrainedSetting(error, settings);
    if (name === null || (read.pinned !== undefined && name in read.pinned)) throw error;
    settings = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== name));
    dropped.push(name);
  }
}

/** The edit requests on a lease, with `CAPTURE_SETTINGS`, answering cell texts. */
export function editQueryOn(
  send: NonNullable<ClickhouseReadsDeps['send']>,
  lease: ClickhouseLease,
  base: { database: string; queryIdOf(step: number): string; signal: AbortSignal }
): ClickhouseEditQuery {
  return async (text, step, options) => {
    const left = Math.max(1, options.deadlineAt - Date.now());
    const { answer } = await openReadAnswer(send, lease, {
      text,
      queryId: base.queryIdOf(step),
      database: base.database,
      // Whole seconds: the server's limit of the request.
      limitMs: Math.ceil(left / 1000) * 1000,
      deadlineAt: options.deadlineAt,
      signal: base.signal,
      pinned: options.pinned ? { ...CAPTURE_SETTINGS, ...options.pinned } : CAPTURE_SETTINGS
    });
    const rows: (string | null)[][] = [];
    for await (const item of readRows(answer.body, answer.exceptionTag)) {
      if (item.kind !== 'row') continue;
      rows.push(item.tokens.map((token, i) => clickhouseCellText(token, options.categories?.[i])));
    }
    return rows;
  };
}

export class ClickhouseReads {
  private readonly deps: ClickhouseReadsDeps;

  constructor(deps: ClickhouseReadsDeps) {
    this.deps = deps;
  }

  /** Runs one read and answers its result; it never throws for a server or transport error. */
  async run(run: ClickhouseReadRun): Promise<SqlResult> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const deadlinePassed = () => Date.now() >= run.deadlineAt;
    let lease: ClickhouseLease;
    try {
      lease = await this.deps.lease(run.target, run.signal);
    } catch (error) {
      // A stop while the run waits for a permit: nothing went out.
      if (run.signal.aborted) {
        return stoppedResult(run, 'not-dispatched', { execution: 0, connection: elapsed() });
      }
      const providerError = clickhouseProviderError(error, run.text, deadlinePassed());
      return errorResult(run, providerError, { execution: 0, connection: elapsed() });
    }
    const connection = elapsed();
    const executionStart = performance.now();
    const times = () => ({ execution: Math.round(performance.now() - executionStart), connection });
    // A stop sends a KILL outside the permits; the data request ends only after the KILL answers,
    // or the KILL finds nothing to confirm. A close ends it at once.
    const request = new AbortController();
    let kill: Promise<boolean> | null = null;
    const onStop = () => {
      kill = this.kill(lease, run.operationId);
      void kill.finally(() => request.abort(run.signal.reason));
    };
    const onLifecycleStop = () => request.abort(lease.lifecycle.reason);
    try {
      if (lease.signal.aborted) return stoppedResult(run, 'not-dispatched', times());
      // A window the setting cannot page is skipped on the client, so its depth has a bound:
      // a `readonly = 1` user, or a statement that ignores the setting.
      const offset = run.rowOffset ?? 0;
      const bySetting =
        offset > 0 && lease.userReadonly !== 1 && offsetBySetting(run.command, run.text);
      if (offset > 0 && !bySetting && offset > SQL_PAGE_SKIP_MAX_ROWS) {
        return errorResult(run, skipBoundError(), times());
      }
      run.signal.addEventListener('abort', onStop, { once: true });
      lease.lifecycle.addEventListener('abort', onLifecycleStop, { once: true });
      const read = await this.answer(run, lease, request.signal, bySetting);
      if (read === 'skip-bound') return errorResult(run, skipBoundError(), times());
      const { answer, settings, dropped } = read;
      const result = await this.collect(run, answer, times, {
        userReadonly: lease.userReadonly,
        dropped,
        skip: offset > 0 && !read.bySetting ? offset : 0
      });
      const estimate =
        run.estimate !== undefined && result.status === 'success'
          ? await clickhouseEstimateOf(
              this.deps.send ?? sendRequest,
              lease,
              {
                statement: run.estimate,
                database: run.database,
                ...(run.params ? { params: run.params } : {}),
                deadlineAt: run.deadlineAt,
                format: CLICKHOUSE_READ_FORMAT
              },
              request.signal,
              settings
            )
          : undefined;
      const edit = await this.captureEdit(run, lease, result, answer.timezone, request.signal);
      // A read that ended while its KILL was on the way is still a stopped run.
      run.signal.throwIfAborted();
      // Only a read that answers its rows keeps edit facts, as PostgreSQL's does.
      if (edit && run.edit && this.deps.edits) {
        const scope = {
          operationId: run.operationId,
          connectionId: run.target.connectionId,
          revision: run.target.revision,
          // The table's own database, so a write to it ends the snapshot.
          database: run.edit.select.database
        };
        if (edit.ok) this.deps.edits.put(scope, edit.capture);
        else this.deps.edits.refuse(scope, edit.refusal);
      }
      return estimate ? { ...result, estimate } : result;
    } catch (error) {
      if (run.signal.aborted) {
        const killed = lease.lifecycle.aborted
          ? false
          : await (kill ?? this.kill(lease, run.operationId));
        return stoppedResult(run, killed ? 'server-confirmed' : 'client-disconnected', times());
      }
      return errorResult(run, clickhouseProviderError(error, run.text, deadlinePassed()), times());
    } finally {
      run.signal.removeEventListener('abort', onStop);
      lease.lifecycle.removeEventListener('abort', onLifecycleStop);
      request.abort();
      lease.release();
    }
  }

  /** Runs on the read's lease and stops with it; never throws except for a stop. */
  private async captureEdit(
    run: ClickhouseReadRun,
    lease: ClickhouseLease,
    result: SqlResult,
    timezone: string | null,
    signal: AbortSignal
  ): Promise<ClickhouseEditOutcome | null> {
    const payload = tabularOf(result);
    if (!run.edit || !this.deps.edits || result.status !== 'success' || !payload) return null;
    const query = editQueryOn(this.deps.send ?? sendRequest, lease, {
      database: run.database,
      queryIdOf: (step) => `${run.operationId}:edit${step}`,
      signal
    });
    return captureClickhouseEdit({
      query,
      userReadonly: lease.userReadonly,
      select: run.edit.select,
      columns: payload.columns,
      rows: payload.rows,
      timezone,
      deadlineAt: run.deadlineAt,
      signal: run.signal
    });
  }

  /** The KILL of the run's query (`killClickhouseQuery`) through the executor's transport. */
  private kill(lease: ClickhouseLease, queryId: string): Promise<boolean> {
    return killClickhouseQuery(lease.endpoint, queryId, this.deps.send ?? sendRequest);
  }

  /** `offset` is pinned; if a constraint refuses it, read once more with the client skip. */
  private async answer(
    run: ClickhouseReadRun,
    lease: ClickhouseLease,
    signal: AbortSignal,
    bySetting: boolean
  ): Promise<(ReadAnswer & { bySetting: boolean }) | 'skip-bound'> {
    // An Explain on a server that does not know an option of the prefix sends the old prefix one
    // time, of the same length, so an error's position holds (`legacyExplainText`).
    const open = (pinned: boolean, text = run.text): Promise<ReadAnswer> =>
      openReadAnswer(this.deps.send ?? sendRequest, lease, {
        text,
        queryId: run.operationId,
        database: run.database,
        limitMs: run.target.config.queryTimeoutMs,
        deadlineAt: run.deadlineAt,
        ...(run.params ? { params: run.params } : {}),
        // The setting applies to the outer result only, after the statement's own LIMIT.
        ...(pinned ? { pinned: { offset: run.rowOffset ?? 0 } } : {}),
        signal
      }).catch((error: unknown) => {
        const legacy =
          text === run.text && error instanceof ClickhouseServerError
            ? legacyExplainText(error, text)
            : null;
        if (legacy === null) throw error;
        return open(pinned, legacy);
      });
    if (!bySetting) return { ...(await open(false)), bySetting: false };
    try {
      return { ...(await open(true)), bySetting: true };
    } catch (error) {
      const refused =
        error instanceof ClickhouseServerError &&
        constrainedSetting(error, { offset: run.rowOffset ?? 0 }) === 'offset';
      if (!refused) throw error;
      if ((run.rowOffset ?? 0) > SQL_PAGE_SKIP_MAX_ROWS) return 'skip-bound';
      return { ...(await open(false)), bySetting: false };
    }
  }

  /**
   * The rows of the answer, up to the row limit plus one and the byte budget; then the request ends. The
   * notices say which values are not exact.
   */
  private async collect(
    run: ClickhouseReadRun,
    answer: ClickhouseAnswer,
    times: () => Times,
    how: { userReadonly: ClickhouseReadonly; dropped: readonly string[]; skip?: number }
  ): Promise<SqlResult> {
    let collector: TabularCollector | null = null;
    let columns: SqlColumn[] = [];
    let nestedBytes = false;
    let jsonBytes = false;
    try {
      for await (const item of readRows(answer.body, answer.exceptionTag, {
        maxLineBytes: SQL_RESULT_PAYLOAD_BYTES,
        ...(how.skip ? { skip: how.skip } : {})
      })) {
        if (item.kind === 'head') {
          if (item.names.length > SQL_MAX_COLUMNS) throw new ResultMetadataLimitError('columns');
          columns = clickhouseColumnsOf(item.names, item.types, answer.timezone);
          collector = new TabularCollector(columns, {
            rowLimit: run.resultLimit,
            reservedBytes: reservedBytesOf(run, columns)
          });
          continue;
        }
        // Leaving the loop ends the body, so the server stops the read.
        const cells = item.tokens.map((token, i) => {
          const category = columns[i]?.category;
          // Bytes in a json column stay JSON text, which cannot mark them.
          if (token.t === 'json' && token.lossy) nestedBytes = true;
          // A Dynamic or Variant value of bytes is JSON text, which cannot mark them.
          if (token.t === 'bytes' && category === 'json') jsonBytes = true;
          return clickhouseCell(token, category);
        });
        if (!collector?.accept(cells)) break;
      }
    } catch (error) {
      if (!(error instanceof ClickhouseRowTooLongError) || !collector) throw error;
      collector.stopAtBudget();
    }
    const payload = (
      collector ?? new TabularCollector([], { rowLimit: run.resultLimit, reservedBytes: 0 })
    ).payload();
    const serverStats = statsOf(answer);
    const notices: SqlNotice[] = [];
    const floats = columns.some(holdsFloatOrDecimal);
    if (floats && how.userReadonly === 1) {
      notices.push({ severity: 'NOTICE', message: READONLY_VALUES_NOTICE });
    }
    const constrained = floats ? constrainedValuesNotice(how.dropped) : null;
    if (constrained !== null) notices.push({ severity: 'NOTICE', message: constrained });
    const quoted = columns.some((column) => column.category === 'json')
      ? constrainedQuoteNotice(how.dropped)
      : null;
    if (quoted !== null) notices.push({ severity: 'NOTICE', message: quoted });
    if (nestedBytes) notices.push({ severity: 'NOTICE', message: NESTED_BYTES_NOTICE });
    if (jsonBytes) notices.push({ severity: 'NOTICE', message: JSON_BYTES_NOTICE });
    return fitResultBudget(
      {
        ...baseResult(run, times().execution, times().connection),
        status: 'success',
        command: run.command,
        payload,
        ...(serverStats ? { serverStats } : {}),
        ...(notices.length > 0 ? { notices } : {})
      },
      SQL_RESULT_PAYLOAD_BYTES
    );
  }
}
