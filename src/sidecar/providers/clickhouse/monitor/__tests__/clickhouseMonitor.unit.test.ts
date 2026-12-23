import { describe, expect, it } from 'bun:test';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import type {
  ClickhouseAnswer,
  ClickhouseRequestInput
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import {
  CH_SLOW_FLOORS_MS,
  CLUSTER_RETRY_MS,
  ClickhouseMonitor,
  monitorSettings,
  QUERY_LOG_OFF_HINT
} from '@sidecar/providers/clickhouse/monitor/clickhouseMonitor';
import {
  clickhouseMonitoringFeature,
  DENIED_KILL_TEXT,
  OWN_QUERY_TEXT,
  READ_ONLY_KILL_TEXT,
  READONLY_USER_KILL_TEXT
} from '@sidecar/providers/clickhouse/monitor/clickhouseMonitoring';
import { elsewhereKillText } from '@sidecar/providers/clickhouse/monitor/clickhouseMonitorRows';
import {
  CLUSTER_SQL,
  clusterCheckSql,
  disksSql,
  everyMonitorSelect,
  KILL_SQL,
  MONITOR_QUERY_ID_PREFIX,
  mergesSql,
  mutationsSql,
  PROCESS_TARGET_SQL,
  partsSql,
  processesSql,
  queryLogSql,
  queryLogTextSql,
  quoteString,
  replicasSql,
  SETTINGS_SQL,
  samplePartSql,
  sampleSql
} from '@sidecar/providers/clickhouse/monitor/clickhouseMonitorSql';
import { rejection } from '@tests/helpers/rejection';

/**
 * The ClickHouse Cluster Monitor's server: the request count of a tick, the settings by the
 * user's `readonly`, the `query_id` prefix, a section that fails alone, the cluster read through
 * `clusterAllReplicas`, and Kill's rules. The live cases are in
 * `tests/integration/providers/clickhouse/clickhouseMonitor.integration.test.ts`.
 */

const HOST = 'ch-a';
const FACTS = 'SELECT hostName() AS host, timezone() AS timezone';

/** One answer of `rows` in `JSONCompactEachRowWithNamesAndTypes`. */
function answerOf(rows: Array<Record<string, unknown>>): ClickhouseAnswer {
  const names = Object.keys(rows[0] ?? { x: 0 });
  const lines = [
    JSON.stringify(names),
    JSON.stringify(names.map(() => 'String')),
    ...rows.map((row) =>
      JSON.stringify(names.map((name) => (row[name] === null ? null : String(row[name]))))
    )
  ];
  const bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
  return {
    status: 200,
    queryId: null,
    summary: null,
    exceptionCode: null,
    exceptionTag: null,
    format: 'JSONCompactEachRowWithNamesAndTypes',
    timezone: null,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      }
    })
  };
}

const serverError = (code: number) =>
  new ClickhouseServerError({ code, codeName: null, position: null, message: `Code ${code}` });

type Rows = Array<Record<string, unknown>>;
type Entry = [string, Rows];

interface FakeOptions {
  readonly?: 0 | 1 | 2;
  accessMode?: 'read-only' | 'read-write';
  cluster?: string | null;
  /** A statement's error code. */
  fail?: Map<string, number>;
  rows?: Map<string, Rows>;
  /** The statements that answer only when their request ends: a replica that is down. */
  hang?: Set<string>;
  /** The server that answers a statement: two names model a load balancer. */
  serverOf?: (query: string) => string;
  clock?: { now: number };
  /** The bound of a read of every replica; short in a test. */
  clusterReadMs?: number;
}

function target(accessMode: 'read-only' | 'read-write' = 'read-write'): ClickhouseTarget {
  return {
    connectionId: 'ch-1',
    revision: 1,
    config: { host: 'db.local', port: 8123, accessMode, queryTimeoutMs: 30_000 }
  } as unknown as ClickhouseTarget;
}

function fake(options: FakeOptions = {}) {
  const sent: Array<{
    query: string;
    settings: Record<string, unknown>;
    params: Record<string, unknown>;
    queryId?: string;
  }> = [];
  const leases: Array<{ outsideQueue?: boolean } | undefined> = [];
  const generation = {};
  const readonly = options.readonly ?? 0;
  const cluster = options.cluster === undefined ? null : options.cluster;
  const rows = new Map<string, Rows>([
    [FACTS, [{ host: HOST, timezone: 'UTC' }]],
    [CLUSTER_SQL, cluster ? [{ cluster, replicas: 2, hosts: JSON.stringify([HOST, 'ch-b']) }] : []],
    ...(cluster ? [[clusterCheckSql(cluster), [{ replicas: 2 }]] satisfies Entry] : []),
    [
      SETTINGS_SQL,
      [
        { kind: 'server', name: 'max_connections', value: '4096' },
        { kind: 'mergeTree', name: 'parts_to_delay_insert', value: '1000' },
        { kind: 'mergeTree', name: 'parts_to_throw_insert', value: '3000' }
      ]
    ],
    [
      sampleSql(cluster),
      [
        { host: HOST, kind: 'metric', name: 'Query', value: 2, text: '' },
        { host: HOST, kind: 'event', name: 'SelectQuery', value: 120, text: '' },
        { host: HOST, kind: 'async', name: 'MaxPartCountForPartition', value: 12, text: '' },
        { host: HOST, kind: 'fact', name: 'version', value: 3600, text: '26.8.34.13' },
        ...(cluster
          ? [
              { host: 'ch-b', kind: 'metric', name: 'Query', value: 1, text: '' },
              { host: 'ch-b', kind: 'fact', name: 'version', value: 60, text: '26.8.34.13' }
            ]
          : [])
      ]
    ],
    ...(options.rows ?? [])
  ]);
  const lease = (_t: ClickhouseTarget, _s?: AbortSignal, o?: { outsideQueue?: boolean }) => {
    leases.push(o);
    return Promise.resolve({
      endpoint: {} as never,
      userReadonly: readonly,
      settings: options.accessMode === 'read-only' && readonly !== 1 ? { readonly: 2 } : {},
      signal: new AbortController().signal,
      lifecycle: new AbortController().signal,
      generation,
      release: () => {}
    } as ClickhouseLease);
  };
  const send = async (_e: unknown, input: ClickhouseRequestInput) => {
    const query = input.query.replace(/\nFORMAT JSONCompactEachRowWithNamesAndTypes$/, '');
    sent.push({
      query,
      settings: { ...(input.settings ?? {}) },
      params: { ...(input.params ?? {}) },
      ...(input.queryId ? { queryId: input.queryId } : {})
    });
    if (options.hang?.has(query)) {
      await new Promise((_resolve, reject) => {
        input.signal?.addEventListener('abort', () => reject(input.signal?.reason), { once: true });
      });
    }
    const code = options.fail?.get(query);
    if (code) throw serverError(code);
    return { ...answerOf(rows.get(query) ?? []), serverName: options.serverOf?.(query) ?? HOST };
  };
  let id = 0;
  const clock = options.clock ?? { now: 1_000_000 };
  const monitor = new ClickhouseMonitor({
    contexts: { lease },
    send,
    nextId: () => `id${++id}`,
    now: () => clock.now,
    ...(options.clusterReadMs ? { clusterReadMs: options.clusterReadMs } : {})
  });
  return { monitor, sent, leases, lease, send };
}

const signal = () => new AbortController().signal;
const tick = { sections: 'tick' } as const;

describe('the SQL', () => {
  it('reads every replica through clusterAllReplicas, never ON CLUSTER', () => {
    expect(sampleSql(null)).toContain('FROM system.metrics');
    expect(sampleSql("mon'08")).toContain("clusterAllReplicas('mon\\'08', system.metrics)");
    for (const sql of everyMonitorSelect()) {
      expect([sql.slice(0, 40), /^SELECT\s/.test(sql)]).toEqual([sql.slice(0, 40), true]);
      expect(sql).not.toMatch(/ON\s+CLUSTER/i);
    }
    expect(KILL_SQL).toBe('KILL QUERY WHERE query_id = {id:String} ASYNC');
  });

  it("leaves out the monitor's own requests, cuts the text, and reads one more row", () => {
    for (const sql of [processesSql(null), queryLogSql(null, 'duration'), queryLogTextSql(null)]) {
      expect(sql).toContain(`NOT startsWith(initial_query_id, '${MONITOR_QUERY_ID_PREFIX}')`);
      expect(sql).toContain('is_initial_query');
    }
    expect(processesSql(null)).toContain('left(query, 4000)');
    // The 200 rows carry no text, and the window is one hour.
    expect(queryLogSql(null, 'duration')).not.toContain('left(query');
    expect(queryLogSql(null, 'duration')).toContain('INTERVAL 1 HOUR');
    expect(queryLogTextSql(null)).toContain('query_id IN {ids:Array(String)}');
    expect(processesSql(null)).toContain('LIMIT 501');
    expect(queryLogSql(null, 'memory')).toContain('ORDER BY memory_usage DESC LIMIT 201');
    expect(quoteString("a\\'b")).toBe("'a\\\\\\'b'");
  });
});

describe('the settings by readonly', () => {
  it('readonly = 1 sends no setting; another user sends the limits and log_queries = 0', () => {
    expect(monitorSettings({ userReadonly: 1, settings: {} }, true)).toEqual({});
    expect(monitorSettings({ userReadonly: 0, settings: { readonly: 2 } }, false)).toEqual({
      readonly: 2,
      max_execution_time: 3,
      timeout_overflow_mode: 'throw',
      // A row cap far above the tick's rows, and an error, never a silent cut.
      max_result_rows: 50_000,
      result_overflow_mode: 'throw',
      log_queries: 0,
      cancel_http_readonly_queries_on_client_close: 1
    });
    // A replica that is down costs 300 ms and one try, not the read's limit.
    expect(monitorSettings({ userReadonly: 2, settings: {} }, true)).toMatchObject({
      skip_unavailable_shards: 1,
      connect_timeout_with_failover_ms: 300,
      connections_with_failover_max_tries: 1
    });
  });

  it('a settings constraint (452) drops the one setting it names; the limits stay', async () => {
    const base = fake();
    let first = true;
    const send = async (e: unknown, input: ClickhouseRequestInput) => {
      if (first && input.query.startsWith("SELECT hostName() AS host, 'metric'")) {
        first = false;
        throw new ClickhouseServerError({
          code: 452,
          codeName: null,
          position: null,
          message: "Setting log_queries shouldn't be changed"
        });
      }
      return base.send(e, input);
    };
    const monitor = new ClickhouseMonitor({ contexts: { lease: base.lease }, send, now: () => 1 });
    await monitor.snapshot(target(), tick, signal());
    const retried = base.sent.find(({ query }) => query === sampleSql(null));
    expect(retried?.settings).toMatchObject({ max_execution_time: 3, max_result_rows: 50_000 });
    expect('log_queries' in (retried?.settings ?? {})).toBe(false);
  });
});

describe('the tick', () => {
  it('a single node: three probe requests once, then one request a tick, all outside the queue', async () => {
    const { monitor, sent, leases } = fake();
    const first = await monitor.snapshot(target(), tick, signal());
    const second = await monitor.snapshot(target(), tick, signal());
    expect(sent.map(({ query }) => query)).toEqual([
      FACTS,
      CLUSTER_SQL,
      SETTINGS_SQL,
      sampleSql(null),
      sampleSql(null)
    ]);
    expect(leases.every((options) => options?.outsideQueue === true)).toBe(true);
    expect(sent.every(({ queryId }) => queryId?.startsWith(MONITOR_QUERY_ID_PREFIX))).toBe(true);
    expect(first.server).toMatchObject({
      endpoint: 'db.local:8123',
      hostName: HOST,
      version: '26.8.34.13',
      timezone: 'UTC',
      uptimeSeconds: 3600,
      cluster: null,
      readonly: 0
    });
    expect(first.settings).toEqual({
      maxConnections: 4096,
      maxServerMemoryUsage: null,
      partsToDelayInsert: 1000,
      partsToThrowInsert: 3000
    });
    expect(first.nodes).toEqual([
      {
        host: HOST,
        version: '26.8.34.13',
        uptimeSeconds: 3600,
        metrics: { Query: 2 },
        events: { SelectQuery: 120 },
        asyncMetrics: { MaxPartCountForPartition: 12 }
      }
    ]);
    expect(second.unavailable).toEqual([]);
    expect('disks' in first).toBe(false);
  });

  it('a cluster: every replica is a node, and the requests skip a lost replica', async () => {
    const { monitor, sent } = fake({ cluster: 'mon08' });
    const sample = await monitor.snapshot(target(), tick, signal());
    expect(sample.server?.cluster).toBe('mon08');
    expect(sample.nodes.map((node) => [node.host, node.uptimeSeconds])).toEqual([
      [HOST, 3600],
      ['ch-b', 60]
    ]);
    expect(sent.slice(0, 3).map(({ query }) => query)).toEqual([
      FACTS,
      CLUSTER_SQL,
      clusterCheckSql('mon08')
    ]);
    const tickRequest = sent.find(({ query }) => query === sampleSql('mon08'));
    expect(tickRequest?.settings).toMatchObject({ skip_unavailable_shards: 1, log_queries: 0 });
  });

  it('a user with no READ ON REMOTE: the connected replica only, and the grant named', async () => {
    const { monitor, sent } = fake({
      cluster: 'mon08',
      fail: new Map([[clusterCheckSql('mon08'), 497]]),
      rows: new Map([
        [sampleSql(null), [{ host: HOST, kind: 'metric', name: 'Query', value: 3, text: '' }]]
      ])
    });
    const sample = await monitor.snapshot(target(), tick, signal());
    expect(sample.server?.cluster).toBeNull();
    expect(sample.nodes.map((node) => node.host)).toEqual([HOST]);
    expect(sample.unavailable[0]).toMatchObject({ section: 'cluster', reason: 'privilege' });
    expect(sample.unavailable[0]?.hint).toContain('READ ON REMOTE');
    expect(sent.some(({ query }) => query === sampleSql('mon08'))).toBe(false);
  });

  it('readonly = 1: no request sends a setting', async () => {
    const { monitor, sent } = fake({ readonly: 1 });
    const sample = await monitor.snapshot(target(), { sections: 'slow' }, signal());
    expect(sample.server?.readonly).toBe(1);
    expect(sent.length).toBeGreaterThan(4);
    expect(sent.every(({ settings }) => Object.keys(settings).length === 0)).toBe(true);
  });

  it('a part the user may not read fails alone; the others still fill', async () => {
    const { monitor, sent } = fake({
      fail: new Map([
        [sampleSql(null), 497],
        [samplePartSql('asyncMetrics', null), 497],
        [CLUSTER_SQL, 497],
        [SETTINGS_SQL, 497]
      ]),
      rows: new Map([
        [
          samplePartSql('metrics', null),
          [{ host: HOST, kind: 'metric', name: 'Query', value: 1, text: '' }]
        ],
        [
          samplePartSql('facts', null),
          [{ host: HOST, kind: 'fact', name: 'version', value: 9, text: '26.3' }]
        ]
      ])
    });
    const sample = await monitor.snapshot(target(), tick, signal());
    expect(sample.nodes[0]).toMatchObject({ metrics: { Query: 1 }, version: '26.3' });
    expect(sample.settings).toBeNull();
    expect(sample.server?.cluster).toBeNull();
    expect(sample.unavailable.map(({ section, reason }) => [section, reason])).toEqual([
      ['cluster', 'privilege'],
      ['settings', 'privilege'],
      ['asyncMetrics', 'privilege']
    ]);
    expect(sample.unavailable[2]?.hint).toContain('Grant it SELECT on system.asynchronous_metrics');
    // One try of the whole tick, then the four parts.
    const tickReads = sent.filter(
      ({ query }) => query !== FACTS && query.startsWith('SELECT hostName() AS host, ')
    );
    expect(tickReads.length).toBe(5);
  });

  it('the slow sections read once per floor, with their own requests', async () => {
    let clock = 1_000_000;
    const base = fake();
    const monitor = new ClickhouseMonitor({
      contexts: { lease: base.lease },
      send: base.send,
      now: () => clock
    });
    const first = await monitor.snapshot(target(), { sections: 'slow' }, signal());
    // The sample does not wait for the slow reads; they run in the background.
    expect(first.disks).toBeNull();
    await Bun.sleep(0);
    const slowSql = [
      disksSql(null),
      partsSql(null),
      replicasSql(null),
      mergesSql(null),
      mutationsSql(null)
    ];
    const count = () => base.sent.filter(({ query }) => slowSql.includes(query)).length;
    expect(count()).toBe(5);
    clock += CH_SLOW_FLOORS_MS.replicas;
    const second = await monitor.snapshot(target(), { sections: 'slow' }, signal());
    expect(second.disks).toEqual([]);
    await Bun.sleep(0);
    // Replicas and merges (30 s) again; disks and parts (60 s) not yet.
    expect(count()).toBe(8);
  });

  it('each slow section lands on its own: a sample can carry the disks and not yet the parts', async () => {
    const base = fake();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const monitor = new ClickhouseMonitor({
      contexts: { lease: base.lease },
      send: async (endpoint, input) => {
        if (input.query.startsWith(partsSql(null))) await held;
        return base.send(endpoint, input);
      },
      now: () => 1_000_000
    });
    const first = await monitor.snapshot(target(), { sections: 'slow' }, signal());
    expect([first.disks, first.parts, first.replicas, first.merges]).toEqual([
      null,
      null,
      null,
      null
    ]);
    await Bun.sleep(0);
    // The disks read landed and the parts read still runs.
    const second = await monitor.snapshot(target(), { sections: 'slow' }, signal());
    expect(second.disks).toEqual([]);
    expect(second.parts).toBeNull();
    expect(second.unavailable).toEqual([]);
    // The parts read in flight is not started again.
    expect(base.sent.filter(({ query }) => query === partsSql(null))).toHaveLength(0);
    release();
    await Bun.sleep(0);
    const third = await monitor.snapshot(target(), { sections: 'slow' }, signal());
    expect(third.parts).toEqual([]);
    expect(base.sent.filter(({ query }) => query === partsSql(null))).toHaveLength(1);
  });
});

describe('the Live list and the query log', () => {
  it('the processes of every replica, the connected replica named', async () => {
    const { monitor, sent } = fake({
      cluster: 'mon08',
      rows: new Map([
        [
          processesSql('mon08'),
          [
            {
              host: 'ch-b',
              query_id: 'q-1',
              user: 'app',
              current_database: 'shop',
              query_kind: 'Select',
              elapsed: 12.5,
              read_rows: 100,
              read_bytes: 800,
              memory_usage: 4096,
              address: '::ffff:10.0.0.7',
              is_cancelled: 0,
              query_text: 'SELECT sleepEachRow(1) FROM numbers(30)'
            }
          ]
        ]
      ])
    });
    const list = await monitor.operations(
      target(),
      { minDurationSecs: 2, includeIdleInTransaction: true },
      signal()
    );
    expect(list).toMatchObject({
      provider: 'clickhouse',
      hostName: HOST,
      cluster: 'mon08',
      truncated: false
    });
    expect(list.processes[0]).toMatchObject({
      host: 'ch-b',
      queryId: 'q-1',
      elapsedSeconds: 12.5,
      isCancelled: false
    });
    const read = sent.find(({ query }) => query === processesSql('mon08'));
    expect(read?.params).toEqual({ min: '2' });
  });

  it('the query log is off: the step, and no entries', async () => {
    const { monitor } = fake({ fail: new Map([[queryLogSql(null, 'duration'), 60]]) });
    const log = await monitor.queryLog(target(), 'totalTime', signal());
    expect(log.entries).toEqual([]);
    expect(log.unavailable).toEqual({
      section: 'queryLog',
      reason: 'missing',
      hint: QUERY_LOG_OFF_HINT
    });
  });
});

describe('Kill', () => {
  const runProfile = (accessMode: 'read-only' | 'read-write', writeProtection = false) => ({
    name: 'Events',
    target: target(accessMode),
    writeProtection
  });
  function feature(options: FakeOptions & { writeProtection?: boolean } = {}) {
    const base = fake(options);
    const f = clickhouseMonitoringFeature({
      contexts: { lease: base.lease },
      send: base.send,
      targetOf: async () => target(),
      runProfileOf: async () =>
        runProfile(options.accessMode ?? 'read-write', options.writeProtection)
    });
    return { f, sent: base.sent };
  }
  const found = (database = 'shop', initial = 'q-1') =>
    new Map<string, Rows>([
      [
        PROCESS_TARGET_SQL,
        [{ host: HOST, found: 1, current_database: database, initial_query_id: initial }]
      ]
    ]);

  it('a read-only profile is refused before any request', async () => {
    const { f, sent } = feature({ accessMode: 'read-only' });
    const error = await rejection<Error>(
      f.cancelOperation('ch-1', { queryId: 'q-1', action: 'kill' }, signal())
    );
    expect(error.message).toBe(READ_ONLY_KILL_TEXT);
    expect(sent).toEqual([]);
  });

  it("the monitor's own requests are never killed", async () => {
    const { f, sent } = feature();
    const error = await rejection<Error>(
      f.cancelOperation(
        'ch-1',
        { queryId: `${MONITOR_QUERY_ID_PREFIX}x`, action: 'kill' },
        signal()
      )
    );
    expect(error.message).toBe(OWN_QUERY_TEXT);
    expect(sent).toEqual([]);
  });

  it('a PostgreSQL input is refused', async () => {
    const { f } = feature();
    const error = await rejection<Error>(
      f.cancelOperation('ch-1', { pid: 1, backendStart: 'x', action: 'cancel' }, signal())
    );
    expect(error.message).toContain('query ID');
  });

  it('a query that is gone has ended; a found one is killed, and the answer names it', async () => {
    const gone = feature();
    expect(
      await gone.f.cancelOperation('ch-1', { queryId: 'q-1', action: 'kill' }, signal())
    ).toEqual({ outcome: 'ended' });
    const killReads = (sent: typeof gone.sent) =>
      sent.filter(({ query }) => query === PROCESS_TARGET_SQL || query === KILL_SQL);
    expect(killReads(gone.sent).map(({ query }) => query)).toEqual([PROCESS_TARGET_SQL]);
    const live = feature({
      rows: new Map<string, Rows>([
        ...found(),
        [KILL_SQL, [{ kill_status: 'waiting', query_id: 'q-1' }]]
      ])
    });
    expect(
      await live.f.cancelOperation('ch-1', { queryId: 'q-1', action: 'kill' }, signal())
    ).toEqual({ outcome: 'requested' });
    expect(killReads(live.sent).map(({ query, params }) => [query, params])).toEqual([
      [PROCESS_TARGET_SQL, { id: 'q-1' }],
      [KILL_SQL, { id: 'q-1' }]
    ]);
  });

  it('a part of a monitor request on the server is the monitor own', async () => {
    const { f, sent } = feature({ rows: found('shop', `${MONITOR_QUERY_ID_PREFIX}y`) });
    const error = await rejection<Error>(
      f.cancelOperation('ch-1', { queryId: 'q-2', action: 'kill' }, signal())
    );
    expect(error.message).toBe(OWN_QUERY_TEXT);
    expect(sent.some(({ query }) => query === KILL_SQL)).toBe(false);
  });

  it('write protection: refused on the query own database, then killed with the flag', async () => {
    const rows = new Map<string, Rows>([...found('events'), [KILL_SQL, [{ query_id: 'q-1' }]]]);
    const refused = feature({ writeProtection: true, rows });
    const error = await rejection<Error>(
      refused.f.cancelOperation('ch-1', { queryId: 'q-1', action: 'kill' }, signal())
    );
    expect(error.message).toBe(
      'Write protection blocked: kill query on "events". Connection "Events" is write-protected.'
    );
    expect(refused.sent.some(({ query }) => query === KILL_SQL)).toBe(false);
    const confirmed = feature({ writeProtection: true, rows });
    expect(
      await confirmed.f.cancelOperation(
        'ch-1',
        { queryId: 'q-1', action: 'kill', bypassWriteProtection: true },
        signal()
      )
    ).toEqual({ outcome: 'requested' });
  });

  it('a readonly = 1 user refused with 497 is told its readonly lets it kill its own only', async () => {
    const { f } = feature({ readonly: 1, rows: found(), fail: new Map([[KILL_SQL, 497]]) });
    const error = await rejection<Error>(
      f.cancelOperation('ch-1', { queryId: 'q-1', action: 'kill' }, signal())
    );
    expect(error.message).toBe(READONLY_USER_KILL_TEXT);
  });

  it('the server refuses: no KILL right (497) and readonly (164) in plain words', async () => {
    for (const [code, text] of [
      [497, DENIED_KILL_TEXT],
      [164, READONLY_USER_KILL_TEXT]
    ] as const) {
      const { f } = feature({ rows: found(), fail: new Map([[KILL_SQL, code]]) });
      const error = await rejection<Error>(
        f.cancelOperation('ch-1', { queryId: 'q-1', action: 'kill' }, signal())
      );
      expect(error.message).toBe(text);
    }
  });

  it('behind a load balancer the KILL reached another replica: it says so, not ended', async () => {
    const { f } = feature({
      rows: new Map<string, Rows>([...found(), [KILL_SQL, []]]),
      serverOf: (query) => (query === KILL_SQL ? 'ch-b' : HOST)
    });
    const error = await rejection<Error>(
      f.cancelOperation('ch-1', { queryId: 'q-1', host: HOST, action: 'kill' }, signal())
    );
    expect(error.message).toBe(elsewhereKillText(HOST, 'ch-b'));
  });

  it('the read reached another replica than the query: it says so, not ended', async () => {
    const { f, sent } = feature({
      rows: new Map<string, Rows>([[PROCESS_TARGET_SQL, [{ host: 'ch-b', found: 0 }]]])
    });
    const error = await rejection<Error>(
      f.cancelOperation('ch-1', { queryId: 'q-1', host: HOST, action: 'kill' }, signal())
    );
    expect(error.message).toBe(elsewhereKillText(HOST, 'ch-b'));
    expect(sent.some(({ query }) => query === KILL_SQL)).toBe(false);
    // On the replica the query ran on, a query that is not there has ended.
    const { f: same } = feature({
      rows: new Map<string, Rows>([[PROCESS_TARGET_SQL, [{ host: HOST, found: 0 }]]])
    });
    expect(
      await same.cancelOperation('ch-1', { queryId: 'q-1', host: HOST, action: 'kill' }, signal())
    ).toEqual({ outcome: 'ended' });
  });
});

describe('a replica that is down, a part the user may not read', () => {
  it('a late read of every replica reads the connected one, says so, and backs off 30 s', async () => {
    const clock = { now: 1_000_000 };
    const { monitor, sent } = fake({
      cluster: 'mon08',
      clock,
      clusterReadMs: 50,
      hang: new Set([sampleSql('mon08')]),
      rows: new Map([
        [sampleSql(null), [{ host: HOST, kind: 'metric', name: 'Query', value: 1, text: '' }]]
      ])
    });
    const sample = await monitor.snapshot(target(), tick, signal());
    expect(sample.nodes.map((node) => node.host)).toEqual([HOST]);
    expect(sample.server?.downReplicas).toEqual(['ch-b']);
    expect(sample.unavailable.map(({ section }) => section)).toContain('replicasDown');
    // For 30 seconds the tick reads the connected replica only.
    const before = sent.filter(({ query }) => query === sampleSql('mon08')).length;
    await monitor.snapshot(target(), tick, signal());
    expect(sent.filter(({ query }) => query === sampleSql('mon08')).length).toBe(before);
    clock.now += CLUSTER_RETRY_MS;
    await monitor.snapshot(target(), tick, signal());
    expect(sent.filter(({ query }) => query === sampleSql('mon08')).length).toBe(before + 1);
  });

  it('a replica down at the first probe keeps the cluster, backs off and reads every replica again', async () => {
    const clock = { now: 1_000_000 };
    const hang = new Set([clusterCheckSql('mon08')]);
    const { monitor, sent } = fake({
      cluster: 'mon08',
      clock,
      clusterReadMs: 50,
      hang,
      rows: new Map([
        [sampleSql(null), [{ host: HOST, kind: 'metric', name: 'Query', value: 1, text: '' }]]
      ])
    });
    const first = await monitor.snapshot(target(), tick, signal());
    expect(first.server?.cluster).toBe('mon08');
    expect(first.nodes.map((node) => node.host)).toEqual([HOST]);
    expect(first.server?.downReplicas).toEqual(['ch-b']);
    expect(first.unavailable.map(({ section }) => section)).toEqual(['replicasDown']);
    // The replica comes back; for 30 seconds the tick still reads the connected one only.
    hang.clear();
    await monitor.snapshot(target(), tick, signal());
    expect(sent.filter(({ query }) => query === sampleSql('mon08'))).toHaveLength(0);
    clock.now += CLUSTER_RETRY_MS;
    const back = await monitor.snapshot(target(), tick, signal());
    expect(sent.filter(({ query }) => query === sampleSql('mon08'))).toHaveLength(1);
    expect(back.nodes.map((node) => node.host).sort()).toEqual([HOST, 'ch-b'].sort());
    expect(back.server?.downReplicas).toEqual([]);
    expect(back.unavailable).toEqual([]);
    // The probe ran once: the generation stays.
    expect(sent.filter(({ query }) => query === clusterCheckSql('mon08'))).toHaveLength(1);
  });

  it('a replica the read skipped is a replica that is down', async () => {
    const { monitor } = fake({
      cluster: 'mon08',
      rows: new Map([
        [sampleSql('mon08'), [{ host: HOST, kind: 'metric', name: 'Query', value: 1, text: '' }]]
      ])
    });
    const sample = await monitor.snapshot(target(), tick, signal());
    expect(sample.server?.cluster).toBe('mon08');
    expect(sample.server?.downReplicas).toEqual(['ch-b']);
  });

  it('the Live list and the query log read the connected replica when a replica is down', async () => {
    const { monitor } = fake({
      cluster: 'mon08',
      clusterReadMs: 50,
      hang: new Set([processesSql('mon08'), queryLogSql('mon08', 'duration')]),
      rows: new Map([[processesSql(null), [{ host: HOST, query_id: 'q-1', elapsed: 1 }]]])
    });
    const list = await monitor.operations(
      target(),
      { minDurationSecs: 0, includeIdleInTransaction: true },
      signal()
    );
    expect([list.cluster, list.processes.map((p) => p.queryId)]).toEqual([null, ['q-1']]);
    const log = await monitor.queryLog(target(), 'duration', signal());
    expect(log.unavailable).toBeNull();
  });

  it('a part the user may not read is kept out of the next ticks', async () => {
    const { monitor, sent } = fake({
      fail: new Map([
        [sampleSql(null), 497],
        [samplePartSql('asyncMetrics', null), 497]
      ])
    });
    await monitor.snapshot(target(), tick, signal());
    sent.length = 0;
    const second = await monitor.snapshot(target(), tick, signal());
    // One request of the three other parts, and the part is still named as missing.
    expect(sent.map(({ query }) => query)).toEqual([
      sampleSql(null, ['metrics', 'events', 'facts'])
    ]);
    expect(second.unavailable.map(({ section }) => section)).toContain('asyncMetrics');
  });

  it('the query log reads the text of its 200 rows only, by their IDs', async () => {
    const { monitor, sent } = fake({
      rows: new Map<string, Rows>([
        [
          queryLogSql(null, 'duration'),
          [
            {
              host: HOST,
              query_id: 'q-1',
              log_type: 'QueryFinish',
              logged_at: '2026-10-29 10:00:00',
              logged_at_us: '2026-10-29 10:00:00.120000',
              query_duration_ms: 5
            }
          ]
        ],
        [
          queryLogTextSql(null),
          [
            {
              host: HOST,
              query_id: 'q-1',
              log_type: 'QueryFinish',
              logged_at_us: '2026-10-29 10:00:00.120000',
              query_text: 'SELECT 1'
            }
          ]
        ]
      ])
    });
    const log = await monitor.queryLog(target(), 'duration', signal());
    expect(log.entries.map((e) => [e.queryId, e.query])).toEqual([['q-1', 'SELECT 1']]);
    expect(sent.find(({ query }) => query === queryLogTextSql(null))?.params).toEqual({
      ids: "['q-1']"
    });
  });

  it('a query ID that ran twice in one second keeps the text of each run', async () => {
    const run = (us: string) => ({
      host: HOST,
      query_id: 'job',
      log_type: 'QueryFinish',
      logged_at: '2026-10-29 12:00:00',
      logged_at_us: `2026-10-29 12:00:00.${us}`
    });
    const { monitor } = fake({
      rows: new Map<string, Rows>([
        [
          queryLogSql(null, 'duration'),
          [
            { ...run('900000'), query_duration_ms: 10 },
            { ...run('100000'), query_duration_ms: 1 }
          ]
        ],
        [
          queryLogTextSql(null),
          [
            { ...run('100000'), query_text: 'SELECT 1' },
            { ...run('900000'), query_text: 'SELECT 2' }
          ]
        ]
      ])
    });
    const log = await monitor.queryLog(target(), 'duration', signal());
    expect(log.entries.map((e) => [e.durationMs, e.query])).toEqual([
      [10, 'SELECT 2'],
      [1, 'SELECT 1']
    ]);
    expect(queryLogSql(null, 'duration')).toContain('event_time_microseconds');
    expect(queryLogTextSql(null)).toContain('event_time_microseconds');
  });
});
