import { describe, expect, it } from 'bun:test';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  DISTRIBUTED_NOTE,
  QUERY_LOG_DESCRIBE_SQL,
  QUERY_LOG_NO_ACCESS_TEXT,
  QUERY_LOG_UNAVAILABLE_TEXT,
  queryLogColumnsOf,
  queryLogProfileOf,
  queryLogProfileSql,
  queryLogStateOfError,
  SECONDARY_NOTE,
  sinceDateOf
} from '@sidecar/providers/clickhouse/run/clickhouseQueryLog';
import { classifyClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseClassify';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';

/**
 * The pure parts of a run's profile from `system.query_log`: the SELECT built from the columns the
 * server's log has, a row as a profile with absent columns and an exception row, and an error as a
 * state. The rows are the shapes 26.3 and 26.8 answer.
 */

/** 26.8's log columns that the read looks at, with their types. */
const COLUMNS_268: [string, string][] = [
  ['type', "Enum8('QueryStart' = 1, 'QueryFinish' = 2)"],
  ['event_date', 'Date'],
  ['event_time', 'DateTime'],
  ['query_duration_ms', 'UInt64'],
  ['read_rows', 'UInt64'],
  ['read_bytes', 'UInt64'],
  ['written_rows', 'UInt64'],
  ['written_bytes', 'UInt64'],
  ['result_rows', 'UInt64'],
  ['result_bytes', 'UInt64'],
  ['memory_usage', 'UInt64'],
  ['exception_code', 'Int32'],
  ['exception', 'String'],
  ['is_initial_query', 'UInt8'],
  ['query_id', 'String'],
  ['hostname', 'LowCardinality(String)'],
  ['peak_threads_usage', 'UInt64'],
  ['ProfileEvents', 'Map(LowCardinality(String), UInt64)'],
  ['projections', 'Array(LowCardinality(String))'],
  ['used_storages', 'Array(LowCardinality(String))'],
  ['used_table_functions', 'Array(LowCardinality(String))']
];

const classOf = (text: string) => {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) throw new Error(lexed.message);
  return classifyClickhouse(lexed.tokens);
};

/** A finished run's row as 26.8 answers it. */
const finished = {
  log_type: 'QueryFinish',
  query_id: 'op-1',
  query_duration_ms: 3,
  read_rows: 1000000,
  read_bytes: 8000000,
  result_rows: 1,
  result_bytes: 136,
  written_rows: 0,
  written_bytes: 0,
  memory_usage: 10081634,
  exception_code: 0,
  exception_text: '',
  is_initial_query: 1,
  hostname: 'db2d0df36c7c',
  peak_threads_usage: 6,
  projections: [],
  used_storages: [],
  used_table_functions: ['numbers'],
  profile_events: {
    NetworkSendBytes: 886,
    SelectedRows: 1000000,
    RealTimeMicroseconds: 6490,
    OSCPUVirtualTimeMicroseconds: 4145,
    // An event the profile does not keep.
    ContextLock: 12
  }
};

describe("the SELECT of a run's row", () => {
  it('names only the columns the log has, and every statement is a read', () => {
    const columns = queryLogColumnsOf(COLUMNS_268);
    const sql = queryLogProfileSql(columns)!;
    expect(sql).toContain('hostname');
    expect(sql).toContain('projections');
    expect(sql).not.toContain('used_join_algorithms');
    expect(sql).toContain("has(['SelectedParts',");
    expect(sql).toContain('query_id = {id:String}');
    expect(sql).toContain('event_date >= {since:Date}');
    expect(sql).toContain("type IN ('QueryFinish', 'ExceptionWhileProcessing')");
    expect(sql).toContain('LIMIT 1');
    // The write protection classifies each statement the profile sends as a read.
    for (const text of [sql, QUERY_LOG_DESCRIBE_SQL]) {
      expect(classOf(text)).toMatchObject({ allowed: true, statementClass: 'read' });
    }
  });

  it('takes the optional columns a newer log has, and leaves out events a log keeps otherwise', () => {
    const newer = queryLogColumnsOf([
      ...COLUMNS_268.filter(([name]) => name !== 'ProfileEvents'),
      ['ProfileEvents.Names', 'Array(String)'],
      ['used_data_skipping_indices', 'Array(String)'],
      ['used_join_algorithms', 'Array(String)']
    ]);
    const sql = queryLogProfileSql(newer)!;
    expect(sql).toContain('used_data_skipping_indices');
    expect(sql).toContain('used_join_algorithms');
    expect(sql).not.toContain('profile_events');
  });

  it('answers null for a log without a column the read needs', () => {
    const columns = queryLogColumnsOf(COLUMNS_268.filter(([name]) => name !== 'read_bytes'));
    expect(queryLogProfileSql(columns)).toBeNull();
    expect(queryLogProfileSql(new Map())).toBeNull();
  });
});

describe('a row as a profile', () => {
  it('reads a finished run with its events and the projections column', () => {
    expect(queryLogProfileOf(finished)).toEqual({
      queryId: 'op-1',
      outcome: 'finished',
      queryDurationMs: 3,
      readRows: 1000000,
      readBytes: 8000000,
      resultRows: 1,
      resultBytes: 136,
      writtenRows: 0,
      writtenBytes: 0,
      memoryUsage: 10081634,
      peakThreadsUsage: 6,
      usedProjections: [],
      events: {
        SelectedRows: 1000000,
        OSCPUVirtualTimeMicroseconds: 4145,
        RealTimeMicroseconds: 6490,
        NetworkSendBytes: 886
      },
      host: 'db2d0df36c7c',
      distributed: false,
      notes: []
    });
  });

  it('reads a row with no optional column, and the counts a readonly = 1 user gets as text', () => {
    const {
      hostname: _host,
      peak_threads_usage: _threads,
      projections: _projections,
      used_storages: _storages,
      used_table_functions: _functions,
      profile_events: _events,
      is_initial_query: _initial,
      ...bare
    } = finished;
    const profile = queryLogProfileOf({ ...bare, read_bytes: '9007199254740991' })!;
    expect(profile.readBytes).toBe(Number.MAX_SAFE_INTEGER);
    expect(profile.events).toEqual({});
    for (const key of ['host', 'peakThreadsUsage', 'usedProjections', 'usedJoinAlgorithms']) {
      expect(profile).not.toHaveProperty(key);
    }
    expect(profile.notes).toEqual([]);
  });

  it("reads a failed run's error, also a Stop", () => {
    const profile = queryLogProfileOf({
      ...finished,
      log_type: 'ExceptionWhileProcessing',
      exception_code: 394,
      exception_text: 'Code: 394. DB::Exception: Query was cancelled. (QUERY_WAS_CANCELLED)'
    })!;
    expect(profile.outcome).toBe('exception');
    expect(profile.exception).toEqual({
      code: 394,
      message: 'Code: 394. DB::Exception: Query was cancelled. (QUERY_WAS_CANCELLED)'
    });
  });

  it('notes a distributed read and a row another server started', () => {
    const distributed = queryLogProfileOf({ ...finished, used_storages: ['Distributed'] })!;
    expect(distributed).toMatchObject({ distributed: true, notes: [DISTRIBUTED_NOTE] });
    const remote = queryLogProfileOf({
      ...finished,
      used_table_functions: ['clusterAllReplicas']
    })!;
    expect(remote.distributed).toBe(true);
    const secondary = queryLogProfileOf({ ...finished, is_initial_query: 0 })!;
    expect(secondary.notes).toEqual([SECONDARY_NOTE]);
  });

  it('answers null for a row that is not the end of a run, or lacks a count', () => {
    expect(queryLogProfileOf({ ...finished, log_type: 'QueryStart' })).toBeNull();
    expect(queryLogProfileOf({ ...finished, read_rows: null })).toBeNull();
  });
});

describe('an error as a state, and the first day', () => {
  const serverError = (code: number) =>
    new ClickhouseServerError({ code, codeName: null, message: `Code: ${code}.`, position: null });

  it('gives no access, no log, or the failure, and never throws', () => {
    expect(queryLogStateOfError(serverError(497))).toEqual({
      state: 'no-access',
      text: QUERY_LOG_NO_ACCESS_TEXT
    });
    expect(queryLogStateOfError(serverError(60))).toEqual({
      state: 'unavailable',
      text: QUERY_LOG_UNAVAILABLE_TEXT
    });
    expect(queryLogStateOfError(new Error('lost'))).toEqual({ state: 'failed', text: 'lost' });
    expect(queryLogStateOfError('x'.repeat(600)).text).toHaveLength(500);
  });

  it('starts a day before the run, or a day before now', () => {
    expect(sinceDateOf('2026-11-30T00:30:00.000Z', 0)).toBe('2026-11-29');
    expect(sinceDateOf(undefined, Date.parse('2026-03-01T12:00:00Z'))).toBe('2026-02-28');
    expect(sinceDateOf('not a date', Date.parse('2026-03-01T12:00:00Z'))).toBe('2026-02-28');
  });
});
