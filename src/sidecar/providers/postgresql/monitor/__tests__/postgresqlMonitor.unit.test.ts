import { describe, expect, it } from 'bun:test';
import type { PostgresqlTarget } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import {
  PostgresqlMonitor,
  SLOW_FLOORS_MS,
  STATEMENTS_FLOOR_MS,
  TEXT_WAIT_HINT
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitor';
import {
  OTHER_SESSIONS_HINT,
  PG_MONITOR_HINT,
  SLOW_STOPPED_HINT,
  STATEMENTS_CREATE_HINT,
  STATEMENTS_DENIED_HINT,
  STATEMENTS_PRELOAD_HINT,
  STATEMENTS_STEPS_HINT
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorRows';
import {
  ACTIVITY_SQL,
  DATABASE_SIZES_SQL,
  DATABASE_SQL,
  MONITOR_DATABASES_SQL,
  MONITOR_PROBE_SQL,
  MONITOR_SESSION_LIMITS_SQL,
  MONITOR_STATEMENT_LIMIT_MS,
  MONITOR_STATEMENT_MARK,
  monitorSqlProfile,
  REPLICATION_SQL,
  SECTION_ROLLBACK_SQL,
  SECTION_SAVEPOINT_SQL,
  SERVER_SQL,
  SESSIONS_LIMIT,
  SESSIONS_SQL,
  STATEMENTS_PROBE_SQL,
  statementsReadySql,
  TABLES_SQL
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSql';
import {
  statementCountersSql,
  statementTextsSql
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorStatements';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';

/**
 * The PostgreSQL Cluster Monitor's sample with a fake metadata client: the sections, a denied or
 * missing view, the statement bound, the probe cache, the time limits, the slow sections and the
 * picked database.
 */

const OVERHEAD = new Set([
  MONITOR_SESSION_LIMITS_SQL,
  MONITOR_PROBE_SQL,
  SECTION_SAVEPOINT_SQL,
  SECTION_ROLLBACK_SQL
]);

function target(revision = 1): PostgresqlTarget {
  return {
    connectionId: 'pg-1',
    revision,
    config: { host: 'db.local', port: 5432, database: 'shop', queryTimeoutMs: 30_000 },
    password: 'pw',
    sshPassword: null
  } as unknown as PostgresqlTarget;
}

/** The rows of each statement, as text, the way `identityTypes` gives them. */
function answers(versionNum: string): Map<string, Record<string, unknown>[]> {
  const profile = monitorSqlProfile(Number(versionNum));
  return new Map<string, Record<string, unknown>[]>([
    [MONITOR_PROBE_SQL, [{ version_num: versionNum, reads_all_stats: 'f' }]],
    [
      SERVER_SQL,
      [
        {
          version: '18.6',
          started_at: '2026-10-27 09:09:03.646+00',
          uptime_seconds: '73920.84',
          in_recovery: 'f',
          database: 'shop',
          backend_pid: '4242',
          max_connections: '100',
          reserved_connections: '3',
          shared_buffers_bytes: '134217728',
          work_mem_bytes: '4194304',
          maintenance_work_mem_bytes: '67108864',
          effective_cache_size_bytes: '4294967296',
          max_wal_size_bytes: '1073741824',
          autovacuum_freeze_max_age: '200000000',
          track_io_timing: 'off'
        }
      ]
    ],
    [
      ACTIVITY_SQL,
      [
        {
          sessions: '4',
          hidden: '0',
          active: '1',
          idle: '2',
          idle_in_transaction: '1',
          longest_transaction_seconds: '12.5',
          longest_query_seconds: '3.25',
          longest_idle_in_transaction_seconds: '40',
          waiting: '1',
          longest_wait_seconds: '2',
          blocked:
            '[{"pid":7,"blocked_by":[8],"wait_seconds":2,"wait_event":"relation","database":"shop"}]'
        }
      ]
    ],
    [
      DATABASE_SQL,
      [
        {
          backends: '5',
          xact_commit: '100',
          xact_rollback: '2',
          blks_read: '10',
          blks_hit: '990',
          tup_returned: '1',
          tup_fetched: '2',
          tup_inserted: '3',
          tup_updated: '4',
          tup_deleted: '5',
          temp_files: '0',
          temp_bytes: '0',
          deadlocks: '0',
          conflicts: '0',
          stats_reset: null,
          oldest_xid_age: '17533'
        }
      ]
    ],
    [
      profile.checkpoint,
      [
        {
          timed: '229',
          requested: '34',
          done: profile.major >= 18 ? '119' : null,
          write_time_ms: '2771118',
          sync_time_ms: '99',
          buffers_written: '99592',
          buffers_clean: '0',
          maxwritten_clean: '0',
          buffers_alloc: '189389',
          buffers_backend: profile.major <= 16 ? '226246' : null,
          stats_reset: '2026-10-27 09:09:02.685+00'
        }
      ]
    ],
    [
      profile.wal,
      [
        {
          records: '32',
          fpi: '1',
          bytes: '3009',
          buffers_full: '2',
          writes: null,
          syncs: null,
          write_time_ms: null,
          sync_time_ms: null,
          stats_reset: null
        }
      ]
    ],
    [
      REPLICATION_SQL,
      [{ in_recovery: 'f', senders: '[]', receiver: null, slots: '[]', replay_delay_seconds: null }]
    ],
    [DATABASE_SIZES_SQL, [{ name: 'shop', bytes: '8000', xid_age: '10' }]],
    [STATEMENTS_PROBE_SQL, [{ version: null, schema: null, preload: null }]],
    [
      TABLES_SQL,
      [
        {
          tables: '2',
          seq_scans: '5',
          index_scans: '7',
          live_rows: '100',
          dead_rows: '3',
          top: '[{"schema":"public","name":"orders","seq_scan":5,"seq_tup_read":50,"idx_scan":7,"live_rows":100,"dead_rows":3,"modified_since_analyze":1,"last_vacuum":null,"last_analyze":"2026-10-27T23:10:55.831032+00:00"}]'
        }
      ]
    ],
    [MONITOR_DATABASES_SQL, [{ name: 'other' }, { name: 'shop' }]]
  ]);
}

interface FakeOptions {
  versionNum?: string;
  /** A statement's SQLSTATE: it fails with it. */
  fail?: Map<string, string>;
  /** A database's SQLSTATE at connect. */
  refuse?: Map<string, string>;
  rows?: Map<string, Record<string, unknown>[]>;
  /** Runs before the statement answers; a promise holds the answer until it settles. */
  before?: (sql: string) => void | Promise<void>;
}

function fake(options: FakeOptions = {}) {
  const calls: { database: string; sql: string; values?: unknown[] }[] = [];
  const opens: { database: string; limitMs: number | undefined }[] = [];
  let clock = 1_000_000;
  const rows = answers(options.versionNum ?? '180006');
  for (const [sql, value] of options.rows ?? []) rows.set(sql, value);
  const contexts = {
    withMetadataClient: async <T>(
      _target: PostgresqlTarget,
      database: string,
      signal: AbortSignal | undefined,
      read: (client: never) => Promise<T>,
      opts?: { limitMs?: number }
    ): Promise<T> => {
      signal?.throwIfAborted();
      opens.push({ database, limitMs: opts?.limitMs });
      const refused = options.refuse?.get(database);
      if (refused) throw Object.assign(new Error('refused'), { code: refused });
      const client = {
        query: async (marked: string, values?: unknown[]) => {
          // Every statement carries the monitor's mark; the cases name the bare SQL.
          expect(marked).toContain(` ${MONITOR_STATEMENT_MARK} `);
          const sql = marked.replace(` ${MONITOR_STATEMENT_MARK}`, '');
          calls.push(values ? { database, sql, values } : { database, sql });
          await options.before?.(sql);
          if (signal?.aborted) throw signal.reason;
          const code = options.fail?.get(sql);
          if (code) throw Object.assign(new Error('failed'), { code });
          clock += 2;
          return { rows: rows.get(sql) ?? [{}] };
        }
      };
      return read(client as never);
    }
  };
  const monitor = new PostgresqlMonitor({ contexts, now: () => clock, token: 't0k' });
  return {
    monitor,
    calls,
    opens,
    advance: (ms: number) => {
      clock += ms;
    }
  };
}

const tick = { sections: 'tick' } as const;
const slow = { sections: 'slow' } as const;
const reads = (calls: { sql: string }[]) => calls.filter(({ sql }) => !OVERHEAD.has(sql));

describe('the PostgreSQL monitor sample', () => {
  it('a tick fills every section from six statements, under the limits', async () => {
    const { monitor, calls, opens } = fake();
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(sample.provider).toBe('postgresql');
    expect(sample.server).toMatchObject({
      host: 'db.local:5432',
      versionNum: 180006,
      startedAt: '2026-10-27T09:09:03.646Z',
      backendPid: 4242,
      seesAllSessions: false
    });
    expect(sample.settings).toMatchObject({ maxConnections: 100, trackIoTiming: false });
    expect(sample.connections).toMatchObject({
      sessions: 4,
      active: 1,
      idleInTransaction: 1,
      longestIdleInTransactionSeconds: 40
    });
    expect(sample.locks).toEqual({
      waiting: 1,
      longestWaitSeconds: 2,
      blocked: [{ pid: 7, blockedBy: [8], waitSeconds: 2, waitEvent: 'relation', database: 'shop' }]
    });
    expect(sample.cache).toEqual({ blocksHit: 990, blocksRead: 10 });
    expect(sample.checkpoint).toMatchObject({ done: 119, buffersBackend: null });
    expect(sample.wal).toMatchObject({ bytes: 3009, writes: null });
    expect(sample.replication).toMatchObject({ role: 'primary', senders: [], hidden: 0 });
    expect(sample.unavailable).toEqual([]);
    expect('tables' in sample || 'databases' in sample || 'statements' in sample).toBe(false);
    // The limits come first, and the tick is at most six statements of its own.
    expect(calls[0]?.sql).toBe(MONITOR_SESSION_LIMITS_SQL);
    expect(reads(calls)).toHaveLength(6);
    expect(opens).toEqual([{ database: 'shop', limitMs: MONITOR_STATEMENT_LIMIT_MS }]);
    expect(sample.durationMs).toBeGreaterThan(0);
  });

  it('each statement runs after the section savepoint', async () => {
    const { monitor, calls } = fake();
    await monitor.snapshot(target(), tick, new AbortController().signal);
    const sqls = calls.map(({ sql }) => sql);
    for (const read of reads(calls)) {
      expect(sqls[sqls.indexOf(read.sql) - 1]).toBe(SECTION_SAVEPOINT_SQL);
    }
  });

  it('the probe runs once per revision, and again after a new revision or forget', async () => {
    const { monitor, calls } = fake();
    const signal = new AbortController().signal;
    const probes = () => calls.filter(({ sql }) => sql === MONITOR_PROBE_SQL).length;
    await monitor.snapshot(target(1), tick, signal);
    await monitor.snapshot(target(1), tick, signal);
    expect(probes()).toBe(1);
    await monitor.snapshot(target(2), tick, signal);
    expect(probes()).toBe(2);
    monitor.forget('pg-1');
    await monitor.snapshot(target(2), tick, signal);
    expect(probes()).toBe(3);
  });

  it('a version 15 server reads the checkpoint counters from pg_stat_bgwriter', async () => {
    const { monitor, calls } = fake({ versionNum: '150019' });
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(calls.some(({ sql }) => sql === monitorSqlProfile(150019).checkpoint)).toBe(true);
    expect(sample.checkpoint).toMatchObject({ done: null, buffersBackend: 226246 });
  });

  it('a denied view is unavailable with the pg_monitor hint; the other sections fill', async () => {
    const { monitor, calls } = fake({ fail: new Map([[ACTIVITY_SQL, '42501']]) });
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(sample.connections).toBeNull();
    expect(sample.locks).toBeNull();
    expect(sample.unavailable).toEqual([
      { section: 'connections', reason: 'privilege', hint: PG_MONITOR_HINT },
      { section: 'locks', reason: 'privilege', hint: PG_MONITOR_HINT }
    ]);
    expect(sample.database).not.toBeNull();
    expect(sample.replication).not.toBeNull();
    const sqls = calls.map(({ sql }) => sql);
    expect(sqls[sqls.indexOf(ACTIVITY_SQL) + 1]).toBe(SECTION_ROLLBACK_SQL);
  });

  it('a missing view or column is unavailable as version; a time limit as failed', async () => {
    const profile = monitorSqlProfile(180006);
    const { monitor } = fake({
      fail: new Map([
        [profile.checkpoint, '42P01'],
        [profile.wal, '42703'],
        [REPLICATION_SQL, '57014']
      ])
    });
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(sample.unavailable.map(({ section, reason }) => [section, reason])).toEqual([
      ['checkpoint', 'version'],
      ['wal', 'version'],
      ['replication', 'failed']
    ]);
    expect(sample.unavailable[2]?.hint).toBe('The read took longer than 3 seconds.');
    expect(sample.server).not.toBeNull();
  });

  it('rows the role cannot read add the other-sessions hint', async () => {
    const rows = answers('180006');
    const activity = { ...(rows.get(ACTIVITY_SQL)?.[0] ?? {}), hidden: '6' };
    const { monitor } = fake({ rows: new Map([[ACTIVITY_SQL, [activity]]]) });
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(sample.connections?.hidden).toBe(6);
    expect(sample.unavailable).toEqual([
      { section: 'otherSessions', reason: 'privilege', hint: OTHER_SESSIONS_HINT }
    ]);
  });

  it('an aborted signal rejects the sample and is not an unavailable section', async () => {
    const request = new AbortController();
    const { monitor } = fake({
      before: (sql) => {
        if (sql === DATABASE_SQL) request.abort(new Error('closed'));
      }
    });
    const error = await rejection<Error>(monitor.snapshot(target(), tick, request.signal));
    expect(error.message).toBe('closed');
  });

  it('the databases for the picker', async () => {
    const { monitor, opens } = fake();
    expect(await monitor.databases(target(), new AbortController().signal)).toEqual([
      'other',
      'shop'
    ]);
    expect(opens).toEqual([{ database: 'shop', limitMs: MONITOR_STATEMENT_LIMIT_MS }]);
  });
});

describe('the slow sections', () => {
  it('a slow sample adds the sizes, the statements probe and the profile database tables', async () => {
    const { monitor, opens, calls } = fake();
    const sample = await monitor.snapshot(target(), slow, new AbortController().signal);
    expect(sample.databases?.databases).toEqual([{ name: 'shop', bytes: 8000, xidAge: 10 }]);
    expect(sample.tables).toMatchObject({ database: 'shop', tables: 2, seqScans: 5 });
    expect(sample.tables?.top[0]).toMatchObject({
      name: 'orders',
      lastAnalyze: '2026-10-27T23:10:55.831Z'
    });
    expect(sample.statements).toBeNull();
    expect(sample.unavailable).toEqual([
      { section: 'statements', reason: 'missing', hint: STATEMENTS_STEPS_HINT }
    ]);
    expect(opens.map(({ database }) => database)).toEqual(['shop', 'shop']);
    // Six tick statements, two slow ones in the same transaction, the tables on their own.
    expect(reads(calls)).toHaveLength(9);
  });

  it('the picked database reads the tables on its own client', async () => {
    const { monitor, opens } = fake();
    const sample = await monitor.snapshot(
      target(),
      { sections: 'slow', database: 'other' },
      new AbortController().signal
    );
    expect(opens).toEqual([
      { database: 'shop', limitMs: MONITOR_STATEMENT_LIMIT_MS },
      { database: 'other', limitMs: MONITOR_STATEMENT_LIMIT_MS }
    ]);
    expect(sample.tables?.database).toBe('other');
  });

  it('an unknown or refused database makes the tables unavailable, and nothing else', async () => {
    const { monitor } = fake({
      refuse: new Map([
        ['gone', '3D000'],
        ['locked', '42501']
      ])
    });
    const signal = new AbortController().signal;
    const gone = await monitor.snapshot(target(), { sections: 'slow', database: 'gone' }, signal);
    expect(gone.tables).toBeNull();
    expect(gone.server).not.toBeNull();
    expect(gone.unavailable).toContainEqual({
      section: 'tables',
      reason: 'missing',
      hint: 'No database named gone.'
    });
    const locked = await monitor.snapshot(
      target(),
      { sections: 'slow', database: 'locked' },
      signal
    );
    expect(locked.unavailable).toContainEqual({
      section: 'tables',
      reason: 'privilege',
      hint: 'The connected role may not connect to the database locked.'
    });
  });

  it('a stale revision on the tables client reaches the caller', async () => {
    const failing = new PostgresqlMonitor({
      contexts: {
        withMetadataClient: async (_target, database, _signal, read) => {
          if (database === 'other') throw new StaleProfileRevisionError('pg-1');
          return read({ query: async () => ({ rows: [{}] }) } as never);
        }
      }
    });
    const error = await rejection(
      failing.snapshot(
        target(),
        { sections: 'slow', database: 'other' },
        new AbortController().signal
      )
    );
    expect(error).toBeInstanceOf(StaleProfileRevisionError);
  });

  it('a slow section is read again only after its floor', async () => {
    const { monitor, calls, advance } = fake();
    const signal = new AbortController().signal;
    const count = (sql: string) => calls.filter((call) => call.sql === sql).length;
    await monitor.snapshot(target(), slow, signal);
    await monitor.snapshot(target(), slow, signal);
    expect([count(DATABASE_SIZES_SQL), count(TABLES_SQL)]).toEqual([1, 1]);
    // The kept answer still says why the statements are missing.
    const kept = await monitor.snapshot(target(), slow, signal);
    expect(kept.unavailable.map(({ section }) => section)).toEqual(['statements']);
    advance(SLOW_FLOORS_MS.tables);
    await monitor.snapshot(target(), slow, signal);
    expect([count(DATABASE_SIZES_SQL), count(TABLES_SQL)]).toEqual([1, 2]);
    advance(SLOW_FLOORS_MS.databases);
    await monitor.snapshot(target(), slow, signal);
    expect([count(DATABASE_SIZES_SQL), count(TABLES_SQL)]).toEqual([2, 3]);
    // A tick reads none of them.
    await monitor.snapshot(target(), tick, signal);
    expect([count(DATABASE_SIZES_SQL), count(TABLES_SQL)]).toEqual([2, 3]);
  });

  const statementCases: Array<[string, Record<string, unknown>, string | null]> = [
    [
      'not created, preload unknown',
      { version: null, schema: null, preload: null },
      STATEMENTS_STEPS_HINT
    ],
    [
      'not created, not loaded',
      { version: null, schema: null, preload: 'auto_explain' },
      STATEMENTS_STEPS_HINT
    ],
    [
      'loaded, not created',
      { version: null, schema: null, preload: 'auto_explain, "pg_stat_statements"' },
      STATEMENTS_CREATE_HINT
    ],
    [
      'created, not loaded',
      { version: '1.11', schema: 'public', preload: '' },
      STATEMENTS_PRELOAD_HINT
    ],
    ['ready', { version: '1.11', schema: 'public', preload: 'pg_stat_statements' }, null],
    ['created, preload unknown', { version: '1.11', schema: 'public', preload: null }, null]
  ];
  for (const [name, row, hint] of statementCases) {
    it(`pg_stat_statements: ${name}`, async () => {
      const { monitor } = fake({ rows: new Map([[STATEMENTS_PROBE_SQL, [row]]]) });
      const sample = await monitor.snapshot(target(), slow, new AbortController().signal);
      if (hint === null) {
        expect(sample.statements).toMatchObject({ version: '1.11', schema: 'public' });
        expect(sample.unavailable).toEqual([]);
      } else {
        expect(sample.statements).toBeNull();
        expect(sample.unavailable).toEqual([{ section: 'statements', reason: 'missing', hint }]);
      }
    });
  }
});

describe('slow samples that share their reads', () => {
  /** A gate a statement waits on until the test opens it. */
  function gate() {
    let open: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { closed, open };
  }

  it('two slow samples at the same time read each slow section once', async () => {
    const sizes = gate();
    let started = 0;
    const { monitor, calls } = fake({
      before: (sql) => {
        if (sql !== DATABASE_SIZES_SQL) return;
        started++;
        return sizes.closed;
      }
    });
    const first = monitor.snapshot(target(), slow, new AbortController().signal);
    const second = monitor.snapshot(target(), slow, new AbortController().signal);
    await Bun.sleep(5);
    expect(started).toBe(1);
    sizes.open();
    const [a, b] = await Promise.all([first, second]);
    const count = (sql: string) => calls.filter((call) => call.sql === sql).length;
    expect([count(DATABASE_SIZES_SQL), count(STATEMENTS_PROBE_SQL), count(TABLES_SQL)]).toEqual([
      1, 1, 1
    ]);
    expect(b.databases).toEqual(a.databases);
    expect(b.tables).toEqual(a.tables);
    expect(b.unavailable).toEqual(a.unavailable);
  });

  it('a waiting sample stops on its own signal; the read goes on for the other', async () => {
    const sizes = gate();
    const { monitor, calls } = fake({
      before: (sql) => (sql === DATABASE_SIZES_SQL ? sizes.closed : undefined)
    });
    const first = monitor.snapshot(target(), slow, new AbortController().signal);
    const waiter = new AbortController();
    const second = monitor.snapshot(target(), slow, waiter.signal);
    await Bun.sleep(5);
    waiter.abort(new Error('closed'));
    expect((await rejection<Error>(second)).message).toBe('closed');
    sizes.open();
    expect((await first).databases?.databases).toEqual([{ name: 'shop', bytes: 8000, xidAge: 10 }]);
    expect(calls.filter((call) => call.sql === DATABASE_SIZES_SQL)).toHaveLength(1);
  });

  it('a read a cancel stopped is not tried again before its floor', async () => {
    const request = new AbortController();
    const { monitor, calls, advance } = fake({
      before: (sql) => {
        if (sql === DATABASE_SIZES_SQL && !request.signal.aborted) {
          request.abort(new Error('closed'));
        }
      }
    });
    expect((await rejection<Error>(monitor.snapshot(target(), slow, request.signal))).message).toBe(
      'closed'
    );
    const next = await monitor.snapshot(target(), slow, new AbortController().signal);
    expect(calls.filter((call) => call.sql === DATABASE_SIZES_SQL)).toHaveLength(1);
    expect(next.databases).toBeNull();
    expect(next.unavailable).toContainEqual({
      section: 'databases',
      reason: 'failed',
      hint: SLOW_STOPPED_HINT
    });
    advance(SLOW_FLOORS_MS.databases);
    const later = await monitor.snapshot(target(), slow, new AbortController().signal);
    expect(calls.filter((call) => call.sql === DATABASE_SIZES_SQL)).toHaveLength(2);
    expect(later.databases?.databases).toHaveLength(1);
  });

  const replication = (receiver: string | null) => ({
    in_recovery: 't',
    senders: '[]',
    receiver,
    slots: '[]',
    replay_delay_seconds: '0.5'
  });

  it('a WAL receiver the role cannot read gives the privilege notice', async () => {
    const masked = JSON.stringify({
      status: null,
      sender_host: null,
      sender_port: null,
      last_message_seconds: null
    });
    const { monitor } = fake({ rows: new Map([[REPLICATION_SQL, [replication(masked)]]]) });
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(sample.replication).toMatchObject({ role: 'standby', hidden: 1 });
    expect(sample.replication?.receiver).toEqual({
      status: null,
      senderHost: null,
      senderPort: null,
      lastMessageSeconds: null
    });
    expect(sample.unavailable).toEqual([
      { section: 'replicationDetails', reason: 'privilege', hint: OTHER_SESSIONS_HINT }
    ]);
  });

  it('no receiver and a readable receiver give no notice', async () => {
    const readable = JSON.stringify({
      status: 'streaming',
      sender_host: 'primary',
      sender_port: 5432,
      last_message_seconds: 0.2
    });
    for (const receiver of [null, readable]) {
      const { monitor } = fake({ rows: new Map([[REPLICATION_SQL, [replication(receiver)]]]) });
      const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
      expect(sample.replication?.hidden).toBe(0);
      expect(sample.replication?.receiver === null).toBe(receiver === null);
      expect(sample.unavailable).toEqual([]);
    }
  });

  it('a wait whose waitstart is not set yet has no length', async () => {
    const rows = answers('180006');
    const activity = {
      ...(rows.get(ACTIVITY_SQL)?.[0] ?? {}),
      longest_wait_seconds: null,
      blocked:
        '[{"pid":7,"blocked_by":[8],"wait_seconds":null,"wait_event":"relation","database":"shop"}]'
    };
    const { monitor } = fake({ rows: new Map([[ACTIVITY_SQL, [activity]]]) });
    const sample = await monitor.snapshot(target(), tick, new AbortController().signal);
    expect(sample.locks).toEqual({
      waiting: 1,
      longestWaitSeconds: null,
      blocked: [
        { pid: 7, blockedBy: [8], waitSeconds: null, waitEvent: 'relation', database: 'shop' }
      ]
    });
  });

  const installed = { version: '1.11', schema: 'public', preload: null };
  const readyCases: Array<[string, string | null, Record<string, unknown>[]]> = [
    ['not preloaded (55000)', '55000', []],
    ['denied (42501)', '42501', []],
    ['ready', null, [{ section: '' }]]
  ];
  for (const [name, code, expected] of readyCases) {
    it(`installed, preload unreadable, the function call: ${name}`, async () => {
      const ready = statementsReadySql('public');
      const { monitor, calls } = fake({
        rows: new Map([[STATEMENTS_PROBE_SQL, [installed]]]),
        ...(code ? { fail: new Map([[ready, code]]) } : {})
      });
      const sample = await monitor.snapshot(target(), slow, new AbortController().signal);
      const sqls = calls.map(({ sql }) => sql);
      expect(sqls[sqls.indexOf(ready) - 1]).toBe(SECTION_SAVEPOINT_SQL);
      if (code === null) {
        expect(sample.statements).toMatchObject({ version: '1.11', schema: 'public' });
        expect(sample.unavailable).toEqual([]);
        expect(expected).toHaveLength(1);
        return;
      }
      expect(sample.statements).toBeNull();
      expect(sqls[sqls.indexOf(ready) + 1]).toBe(SECTION_ROLLBACK_SQL);
      expect(sample.unavailable).toEqual([
        code === '55000'
          ? { section: 'statements', reason: 'missing', hint: STATEMENTS_PRELOAD_HINT }
          : { section: 'statements', reason: 'privilege', hint: STATEMENTS_DENIED_HINT }
      ]);
      // The sections after it still fill.
      expect(sample.tables).not.toBeNull();
    });
  }

  it('a preload list without it skips the function call', async () => {
    const { monitor, calls } = fake({
      rows: new Map([[STATEMENTS_PROBE_SQL, [{ ...installed, preload: 'auto_explain' }]]])
    });
    await monitor.snapshot(target(), slow, new AbortController().signal);
    expect(calls.some(({ sql }) => sql === statementsReadySql('public'))).toBe(false);
  });
});

describe("the Operations view's Live list", () => {
  const session = (pid: number, extra: Record<string, unknown> = {}) => ({
    pid,
    database: 'shop',
    user_name: 'app',
    application: 'api',
    client: '10.0.0.7',
    backend_start: '2026-10-28T08:00:00.123+00:00',
    xact_start: '2026-10-28T09:00:00+00:00',
    query_start: '2026-10-28T09:00:01+00:00',
    state: 'active',
    wait_event_type: null,
    wait_event: null,
    duration_seconds: 12.5,
    transaction_seconds: 13.5,
    blocked_by: null,
    query_text: 'SELECT pg_sleep(30)',
    ...extra
  });

  it('one statement after the limits, with the filters as parameters', async () => {
    const rows = new Map([
      [
        SESSIONS_SQL,
        [
          {
            sessions: JSON.stringify([
              session(7, { wait_event_type: 'Lock', wait_event: 'relation', blocked_by: [8] }),
              session(8, {
                state: 'idle in transaction',
                query_text: 'LOCK t',
                duration_seconds: 40
              })
            ]),
            hidden: '3'
          }
        ]
      ]
    ]);
    const { monitor, calls, opens } = fake({ rows });
    const list = await monitor.operations(
      target(),
      { minDurationSecs: 1, includeIdleInTransaction: false },
      new AbortController().signal
    );
    expect(opens).toEqual([{ database: 'shop', limitMs: MONITOR_STATEMENT_LIMIT_MS }]);
    expect(calls.map(({ sql }) => sql)).toEqual([
      MONITOR_SESSION_LIMITS_SQL,
      MONITOR_PROBE_SQL,
      SESSIONS_SQL
    ]);
    expect(calls[0]?.values).toEqual(['Monghoul Monitor t0k']);
    expect(calls[2]?.values).toEqual([1, false, 'Monghoul Monitor t0k']);
    expect(list).toMatchObject({
      provider: 'postgresql',
      truncated: false,
      hidden: 3,
      seesAllSessions: false
    });
    expect(list.sessions[0]).toEqual({
      pid: 7,
      database: 'shop',
      user: 'app',
      application: 'api',
      client: '10.0.0.7',
      backendStart: '2026-10-28T08:00:00.123Z',
      transactionStart: '2026-10-28T09:00:00.000Z',
      queryStart: '2026-10-28T09:00:01.000Z',
      state: 'active',
      waitEventType: 'Lock',
      waitEvent: 'relation',
      durationSeconds: 12.5,
      transactionSeconds: 13.5,
      blockedBy: [8],
      query: 'SELECT pg_sleep(30)'
    });
    expect(list.sessions[1]).toMatchObject({ state: 'idle in transaction', blockedBy: [] });
  });

  it('a negative duration reads as 0; the probe is read once; more than 500 is cut', async () => {
    const many = Array.from({ length: SESSIONS_LIMIT + 1 }, (_, i) => session(i + 1));
    const rows = new Map([[SESSIONS_SQL, [{ sessions: JSON.stringify(many), hidden: '0' }]]]);
    const { monitor, calls } = fake({ rows });
    const signal = new AbortController().signal;
    await monitor.snapshot(target(), tick, signal);
    const list = await monitor.operations(
      target(),
      { minDurationSecs: -4, includeIdleInTransaction: true },
      signal
    );
    expect(list.sessions).toHaveLength(SESSIONS_LIMIT);
    expect(list.truncated).toBe(true);
    expect(calls.filter(({ sql }) => sql === MONITOR_PROBE_SQL)).toHaveLength(1);
    expect(calls.find(({ sql }) => sql === SESSIONS_SQL)?.values).toEqual([
      0,
      true,
      'Monghoul Monitor t0k'
    ]);
  });

  it('a failed read fails the list', async () => {
    const { monitor } = fake({ fail: new Map([[SESSIONS_SQL, '42501']]) });
    const error = await rejection<Error & { code: string }>(
      monitor.operations(
        target(),
        { minDurationSecs: 0, includeIdleInTransaction: true },
        new AbortController().signal
      )
    );
    expect(error.code).toBe('42501');
  });
});

describe('the Statements mode', () => {
  const installed = { version: '1.12', schema: 'stats', preload: 'pg_stat_statements' };
  const countersSql = statementCountersSql('stats', '1.12', 'calls');
  const textsSql = statementTextsSql('stats', '1.12');
  const statement = (id: string | null, calls: number, toplevel = 't') => ({
    query_id: id,
    dbid: '16384',
    userid: '10',
    toplevel,
    database: 'shop',
    user_name: 'app',
    calls: String(calls),
    total_ms: '10',
    mean_ms: '1',
    min_ms: '0.5',
    max_ms: '2',
    rows: '1',
    shared_blks_hit: '1',
    shared_blks_read: '0',
    temp_blks_written: '0',
    block_read_ms: '0',
    block_write_ms: '0'
  });
  const text = (id: string, query: string, toplevel = 't') => ({
    query_id: id,
    dbid: '16384',
    userid: '10',
    toplevel,
    query_text: query
  });
  const signal = () => new AbortController().signal;

  it('the probe, the counters with no text, then the texts of new entries only', async () => {
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 9), statement('1', 5, 'f'), statement(null, 4)]],
      [textsSql, [text('1', 'SELECT $1'), text('1', 'SELECT $1 -- nested', 'f')]]
    ]);
    const { monitor, calls, opens, advance } = fake({ rows });
    const list = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(opens).toEqual([{ database: 'shop', limitMs: MONITOR_STATEMENT_LIMIT_MS }]);
    expect(reads(calls).map(({ sql }) => sql)).toEqual([
      STATEMENTS_PROBE_SQL,
      statementsReadySql('stats'),
      countersSql,
      textsSql
    ]);
    expect(calls.find(({ sql }) => sql === countersSql)?.values).toEqual([[]]);
    expect(calls.find(({ sql }) => sql === textsSql)?.values).toEqual([['1']]);
    expect(list).toMatchObject({
      provider: 'postgresql',
      extension: { version: '1.12', schema: 'stats' },
      truncated: false,
      hidden: 1,
      unavailable: null
    });
    // The same query ID at the top level and inside a function: two entries, each its text.
    expect(list.statements.map((s) => [s.queryId, s.toplevel, s.calls, s.query])).toEqual([
      ['1', true, 9, 'SELECT $1'],
      ['1', false, 5, 'SELECT $1 -- nested'],
      [null, true, 4, null]
    ]);
    // After the floor: the probe is kept (60 s) and the texts are known, so one statement.
    advance(10_000);
    calls.length = 0;
    await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(reads(calls).map(({ sql }) => sql)).toEqual([countersSql]);
  });

  it('one read serves every caller of an order within 10 seconds, Refresh too', async () => {
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 9)]],
      [textsSql, [text('1', 'SELECT 1')]]
    ]);
    const { monitor, calls, advance } = fake({ rows });
    const [a, b] = await Promise.all([
      monitor.statements(target(), { sort: 'calls' }, signal()),
      monitor.statements(target(), { sort: 'calls' }, signal())
    ]);
    expect(a).toBe(b);
    advance(STATEMENTS_FLOOR_MS - 100);
    expect(await monitor.statements(target(), { sort: 'calls' }, signal())).toBe(a);
    expect(calls.filter(({ sql }) => sql === countersSql)).toHaveLength(1);
    // Another order is another read.
    await monitor.statements(target(), { sort: 'totalTime' }, signal());
    expect(
      calls.filter(({ sql }) => sql === statementCountersSql('stats', '1.12', 'totalTime'))
    ).toHaveLength(1);
  });

  it("the monitor's marked entries leave the list, and later reads leave them out in SQL", async () => {
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 9), statement('2', 900)]],
      [textsSql, [text('1', 'SELECT $1'), text('2', `SELECT ${MONITOR_STATEMENT_MARK} 1`)]]
    ]);
    const { monitor, calls, advance } = fake({ rows });
    const first = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(first.statements.map((s) => s.queryId)).toEqual(['1']);
    advance(STATEMENTS_FLOOR_MS);
    await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(calls.filter(({ sql }) => sql === countersSql).at(-1)?.values).toEqual([
      ['2:16384:10:true']
    ]);
  });

  it('more than 200 rows: the first 200 and truncated', async () => {
    const many = Array.from({ length: 201 }, (_, i) => statement(String(i), 300 - i));
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, many]
    ]);
    const { monitor } = fake({ rows });
    const list = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect([list.statements.length, list.truncated]).toEqual([200, true]);
  });

  it('missing: the steps, and no list statement', async () => {
    const { monitor, calls } = fake();
    const list = await monitor.statements(target(), { sort: 'totalTime' }, signal());
    expect(list).toMatchObject({
      extension: null,
      statements: [],
      hidden: 0,
      unavailable: { section: 'statements', reason: 'missing', hint: STATEMENTS_STEPS_HINT }
    });
    expect(reads(calls).map(({ sql }) => sql)).toEqual([STATEMENTS_PROBE_SQL]);
  });

  it('not preloaded or denied: the hint of the function check', async () => {
    for (const [code, expected] of [
      ['55000', { reason: 'missing', hint: STATEMENTS_PRELOAD_HINT }],
      ['42501', { reason: 'privilege', hint: STATEMENTS_DENIED_HINT }]
    ] as const) {
      const { monitor, calls } = fake({
        rows: new Map([[STATEMENTS_PROBE_SQL, [installed]]]),
        fail: new Map([[statementsReadySql('stats'), code]])
      });
      const list = await monitor.statements(target(), { sort: 'calls' }, signal());
      expect(list.unavailable).toEqual({ section: 'statements', ...expected });
      expect(calls.some(({ sql }) => sql === countersSql)).toBe(false);
    }
  });

  it('a failed list read says why, with the statements empty', async () => {
    const { monitor } = fake({
      rows: new Map([[STATEMENTS_PROBE_SQL, [installed]]]),
      fail: new Map([[countersSql, '57014']])
    });
    const list = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(list.statements).toEqual([]);
    expect(list.extension).toMatchObject({ version: '1.12' });
    expect(list.unavailable).toMatchObject({ section: 'statements', reason: 'failed' });
  });

  it("one window's abort does not fail another window's shared read", async () => {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 3)]],
      [textsSql, [text('1', 'SELECT 1')]]
    ]);
    const { monitor } = fake({ rows, before: (sql) => (sql === countersSql ? hold : undefined) });
    const a = new AbortController();
    const first = monitor.statements(target(), { sort: 'calls' }, a.signal);
    first.catch(() => {});
    await Bun.sleep(5);
    const second = monitor.statements(target(), { sort: 'calls' }, signal());
    a.abort(new Error('window A closed'));
    release();
    expect((await second).statements.map((s) => s.queryId)).toEqual(['1']);
    expect(
      await first.then(
        () => 'ok',
        (e: Error) => e.message
      )
    ).toBe('window A closed');
  });

  it('the last window to leave ends the shared read, which is not kept', async () => {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 3)]],
      [textsSql, [text('1', 'SELECT 1')]]
    ]);
    const { monitor, calls } = fake({
      rows,
      before: (sql) => (sql === countersSql ? hold : undefined)
    });
    const a = new AbortController();
    const first = monitor.statements(target(), { sort: 'calls' }, a.signal);
    first.catch(() => {});
    await Bun.sleep(5);
    a.abort(new Error('closed'));
    release();
    await Bun.sleep(5);
    calls.length = 0;
    // A new read, not the aborted one.
    await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(calls.some(({ sql }) => sql === countersSql)).toBe(true);
  });

  it('a window that joins with an aborted signal leaves at once, so the last window still ends the read', async () => {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 3)]],
      [textsSql, [text('1', 'SELECT 1')]]
    ]);
    const { monitor, calls } = fake({
      rows,
      before: (sql) => (sql === countersSql ? hold : undefined)
    });
    const a = new AbortController();
    const first = monitor.statements(target(), { sort: 'calls' }, a.signal);
    first.catch(() => {});
    await Bun.sleep(5);
    const gone = new AbortController();
    gone.abort(new Error('window B closed'));
    let late: Promise<unknown> | null = null;
    let thrown: unknown = null;
    try {
      late = monitor.statements(target(), { sort: 'calls' }, gone.signal);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeNull();
    expect(((await rejection(late ?? Promise.resolve())) as Error).message).toBe('window B closed');
    a.abort(new Error('window A closed'));
    release();
    await Bun.sleep(5);
    calls.length = 0;
    // The read was ended and not kept, so this is a new read.
    await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(calls.some(({ sql }) => sql === countersSql)).toBe(true);
  });

  it('a failed text read is said, the rows are not called hidden, and it waits a minute', async () => {
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [countersSql, [statement('1', 3)]]
    ]);
    const { monitor, calls, advance } = fake({ rows, fail: new Map([[textsSql, '57014']]) });
    const list = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(list.unavailable).toBeNull();
    expect(list.textUnavailable).toMatchObject({ section: 'statementTexts', reason: 'failed' });
    expect([list.statements[0]?.queryId, list.statements[0]?.query, list.hidden]).toEqual([
      '1',
      null,
      0
    ]);
    advance(STATEMENTS_FLOOR_MS);
    const again = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(calls.filter(({ sql }) => sql === textsSql)).toHaveLength(1);
    expect(again.textUnavailable?.hint).toBe(TEXT_WAIT_HINT);
  });

  it("a marked entry hides only itself, not another role's entry of the same ID", async () => {
    const rows = new Map<string, Record<string, unknown>[]>([
      [STATEMENTS_PROBE_SQL, [installed]],
      [
        countersSql,
        [
          { ...statement('7', 50), userid: '10' },
          { ...statement('7', 40), userid: '20' }
        ]
      ],
      [
        textsSql,
        [
          { ...text('7', `SELECT ${MONITOR_STATEMENT_MARK} 1`), userid: '10' },
          { ...text('7', 'SELECT 1'), userid: '20' }
        ]
      ]
    ]);
    const { monitor } = fake({ rows });
    const list = await monitor.statements(target(), { sort: 'calls' }, signal());
    expect(list.statements.map((s) => [s.queryId, s.userId, s.query])).toEqual([
      ['7', '20', 'SELECT 1']
    ]);
  });
});
