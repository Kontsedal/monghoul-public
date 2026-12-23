import { describe, expect, it } from 'bun:test';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import type {
  ClickhouseAnswer,
  ClickhouseRequestInput
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import {
  QUERY_LOG_COLUMNS_TEXT,
  QUERY_LOG_DESCRIBE_SQL,
  QUERY_LOG_NO_ACCESS_TEXT,
  QUERY_LOG_PENDING_TEXT
} from '@sidecar/providers/clickhouse/run/clickhouseQueryLog';
import { CLICKHOUSE_READ_FORMAT } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import {
  ClickhouseRunInsights,
  EXPLAIN_ANALYZE_PROBE_SQL,
  QUERY_LOG_RETRY_MS
} from '@sidecar/providers/clickhouse/run/clickhouseRunInsights';

/**
 * The reads of a run's insights: the profile's tries until the log has the row, the states of no
 * access and of no log, the settings, and the `EXPLAIN ANALYZE` probe kept per profile and
 * revision. The server is a list of answers.
 */

const TARGET = {
  connectionId: 'ch1',
  revision: 3,
  config: { queryTimeoutMs: 30_000 }
} as unknown as ClickhouseTarget;

const enc = new TextEncoder();

function answerOf(
  lines: string[],
  fields: Partial<Omit<ClickhouseAnswer, 'body'>> = {}
): ClickhouseAnswer {
  let i = 0;
  return {
    status: 200,
    queryId: null,
    summary: null,
    exceptionCode: null,
    exceptionTag: null,
    format: CLICKHOUSE_READ_FORMAT,
    timezone: 'UTC',
    ...fields,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i >= lines.length) controller.close();
        else controller.enqueue(enc.encode(lines[i++]));
      }
    })
  } as ClickhouseAnswer;
}

const failed = (code: number, name: string) =>
  answerOf(
    [`Code: ${code}. DB::Exception: refused. (${name}) (version 26.8.34.13 (official build))`],
    {
      status: code === 62 ? 400 : 500,
      exceptionCode: code
    }
  );

/** The `DESCRIBE TABLE system.query_log` answer of 26.8, cut to the columns the read needs. */
const describe268 = () =>
  answerOf([
    '["name", "type"]\n',
    '["String", "String"]\n',
    ...[
      'type',
      'event_date',
      'event_time',
      'query_id',
      'query_duration_ms',
      'read_rows',
      'read_bytes',
      'written_rows',
      'written_bytes',
      'result_rows',
      'result_bytes',
      'memory_usage',
      'exception_code',
      'exception'
    ].map((name) => `["${name}", "UInt64"]\n`),
    '["ProfileEvents", "Map(LowCardinality(String), UInt64)"]\n'
  ]);

const HEAD = [
  '["log_type", "query_id", "query_duration_ms", "read_rows", "read_bytes", "result_rows", "result_bytes", "written_rows", "written_bytes", "memory_usage", "exception_code", "exception_text", "profile_events"]\n',
  '["String", "String", "UInt64", "UInt64", "UInt64", "UInt64", "UInt64", "UInt64", "UInt64", "UInt64", "Int32", "String", "Map(LowCardinality(String), UInt64)"]\n'
];
const empty = () => answerOf(HEAD);
const row = () =>
  answerOf([
    ...HEAD,
    '["QueryFinish", "op-1", 3, 1000000, 8000000, 1, 136, 0, 0, 10081634, 0, "", {"SelectedRows":1000000}]\n'
  ]);

function setup(
  answers: ClickhouseAnswer[],
  options: { userReadonly?: 0 | 1 | 2; realWait?: true; limitMs?: number } = {}
) {
  const sent: ClickhouseRequestInput[] = [];
  const waits: number[] = [];
  let leases = 0;
  let released = 0;
  const insights = new ClickhouseRunInsights({
    contexts: {
      lease: async () => {
        leases++;
        return {
          endpoint: {} as never,
          userReadonly: options.userReadonly ?? 0,
          settings: {},
          signal: new AbortController().signal,
          lifecycle: new AbortController().signal,
          generation: {},
          release: () => {
            released++;
          }
        } satisfies ClickhouseLease;
      }
    },
    targetOf: async () => TARGET,
    send: async (_endpoint, input) => {
      sent.push(input);
      const next = answers.shift();
      if (!next) throw new Error('no answer left');
      return next;
    },
    ...(options.realWait
      ? {}
      : {
          sleep: async (ms: number) => {
            waits.push(ms);
          }
        }),
    now: () => Date.parse('2026-11-30T12:00:00Z'),
    ...(options.limitMs === undefined ? {} : { limitMs: options.limitMs })
  });
  return { insights, sent, waits, counts: () => ({ leases, released }) };
}

const input = { connectionId: 'ch1', queryId: 'op-1', executedAt: '2026-11-30T11:59:58.000Z' };

describe("a run's profile from the query log", () => {
  it('describes the log once, reads the row by its query ID, and answers the profile', async () => {
    const { insights, sent, waits, counts } = setup([describe268(), empty(), row()]);
    const state = await insights.queryLogProfile(input);
    expect(state.state).toBe('found');
    if (state.state !== 'found') return;
    expect(state.profile).toMatchObject({
      queryId: 'op-1',
      readRows: 1000000,
      events: { SelectedRows: 1000000 }
    });
    expect(sent[0]!.query).toBe(QUERY_LOG_DESCRIBE_SQL);
    for (const request of sent.slice(1)) {
      expect(request.query).toStartWith('SELECT toString(type) AS log_type');
    }
    expect(sent[1]!.params).toEqual({ id: 'op-1', since: '2026-11-29' });
    // Read-only, the insight's limit, not logged, and a query ID of its own.
    expect(sent[1]!.settings).toMatchObject({ readonly: 2, max_execution_time: 5, log_queries: 0 });
    expect(sent[1]!.queryId).toStartWith('monghoul-insight-profile-');
    expect(sent[1]!.queryId).not.toBe(sent[2]!.queryId);
    expect(waits).toEqual([QUERY_LOG_RETRY_MS[0]!]);
    expect(counts()).toEqual({ leases: 3, released: 3 });
  });

  it('tries five times over about ten seconds, then answers pending', async () => {
    const { insights, waits } = setup([describe268(), empty(), empty(), empty(), empty(), empty()]);
    expect(await insights.queryLogProfile(input)).toEqual({
      state: 'pending',
      text: QUERY_LOG_PENDING_TEXT,
      tries: 5
    });
    expect(waits).toEqual([...QUERY_LOG_RETRY_MS]);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(10_000);
  });

  it('answers no access at once for a user with no grant on the log', async () => {
    const { insights, sent } = setup([failed(497, 'ACCESS_DENIED')]);
    expect(await insights.queryLogProfile(input)).toEqual({
      state: 'no-access',
      text: QUERY_LOG_NO_ACCESS_TEXT
    });
    expect(sent).toHaveLength(1);
  });

  it('tries again while the log has no table, which the first write makes', async () => {
    const { insights } = setup([failed(60, 'UNKNOWN_TABLE'), describe268(), row()]);
    expect((await insights.queryLogProfile(input)).state).toBe('found');
    const none = setup(Array.from({ length: 5 }, () => failed(60, 'UNKNOWN_TABLE')));
    expect((await none.insights.queryLogProfile(input)).state).toBe('unavailable');
    expect(none.sent).toHaveLength(5);
  });

  it('answers unavailable for a log without a needed column, and failed for another error', async () => {
    const bare = answerOf([
      '["name", "type"]\n',
      '["String", "String"]\n',
      '["query_id", "String"]\n'
    ]);
    expect(await setup([bare]).insights.queryLogProfile(input)).toEqual({
      state: 'unavailable',
      text: QUERY_LOG_COLUMNS_TEXT
    });
    const timeout = await setup([
      describe268(),
      failed(159, 'TIMEOUT_EXCEEDED')
    ]).insights.queryLogProfile(input);
    expect(timeout.state).toBe('failed');
  });

  it('sends only the format for a user with readonly = 1', async () => {
    const { insights, sent } = setup([describe268(), row()], { userReadonly: 1 });
    expect((await insights.queryLogProfile(input)).state).toBe('found');
    expect(sent[1]!.settings).toEqual({ default_format: CLICKHOUSE_READ_FORMAT });
  });

  it('ends its real wait when the caller stops', async () => {
    const control = new AbortController();
    const { insights, sent } = setup([describe268(), empty()], { realWait: true });
    const started = Date.now();
    const pending = insights.queryLogProfile(input, control.signal);
    setTimeout(() => control.abort(new Error('stopped')), 50);
    expect(await pending.catch((error: Error) => error.message)).toBe('stopped');
    // The stop came in the first wait of a second, and nothing more went out.
    expect(Date.now() - started).toBeLessThan(900);
    expect(sent).toHaveLength(2);
  });
});

describe('the EXPLAIN ANALYZE probe', () => {
  const analyze = () =>
    answerOf([
      '["explain"]\n',
      '["String"]\n',
      ...[
        'Query summary:',
        '  Time:        435.93 us (planning 290.38 us · execution 145.55 us)',
        '',
        'Output: 1',
        '',
        'Expression (Project names)',
        '└──ReadFromSystemOne',
        '      I/O: rows 0 → 1 · 0 B → 1 B'
      ].map((line) => `${JSON.stringify([line])}\n`)
    ]);

  it('probes once per profile and revision, and keeps the answer', async () => {
    const { insights, sent } = setup([analyze()]);
    expect(await insights.explainAnalyzeSupport('ch1')).toBe('supported');
    expect(await insights.explainAnalyzeSupport('ch1')).toBe('supported');
    expect(sent.map((request) => request.query)).toEqual([EXPLAIN_ANALYZE_PROBE_SQL]);
    expect(sent[0]!.settings).toMatchObject({ readonly: 2 });
  });

  it("reads 26.3's syntax error as unsupported, and does not keep an unknown answer", async () => {
    expect(await setup([failed(62, 'SYNTAX_ERROR')]).insights.explainAnalyzeSupport('ch1')).toBe(
      'unsupported'
    );
    const flaky = setup([failed(497, 'ACCESS_DENIED'), analyze()]);
    expect(await flaky.insights.explainAnalyzeSupport('ch1')).toBe('unknown');
    expect(await flaky.insights.explainAnalyzeSupport('ch1')).toBe('supported');
    expect(flaky.counts()).toEqual({ leases: 2, released: 2 });
  });
});

describe('an answer that stalls after its headers', () => {
  /** Headers, then a body that never sends a byte. */
  const stalled = (): ClickhouseAnswer => {
    const answer = answerOf([]);
    return {
      ...answer,
      body: new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) })
    };
  };

  it('the profile read ends at its deadline, body included, and gives its lease back', async () => {
    for (const userReadonly of [0, 1] as const) {
      const { insights, counts } = setup([stalled()], { userReadonly, limitMs: 20 });
      const started = Date.now();
      const state = await insights.queryLogProfile(input);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(state.state).not.toBe('found');
      expect(counts()).toEqual({ leases: 1, released: 1 });
    }
  });

  it('the Analyze probe ends at its deadline as unknown, and gives its lease back', async () => {
    const { insights, counts } = setup([stalled()], { limitMs: 20 });
    expect(await insights.explainAnalyzeSupport('ch1')).toBe('unknown');
    expect(counts()).toEqual({ leases: 1, released: 1 });
  });
});
