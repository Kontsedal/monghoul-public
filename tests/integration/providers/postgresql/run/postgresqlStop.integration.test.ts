import { afterEach, describe, expect, it } from 'bun:test';
import { createServer, connect as netConnect } from 'node:net';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { connectClient } from '@sidecar/providers/postgresql/client/postgresqlConnect';
import {
  clientConfigOf,
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import {
  type LeaseTimings,
  PostgresqlLeases
} from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresqlResultSchema } from '@sidecar/providers/postgresql/contract/postgresqlResult';
import {
  type PostgresqlReadRun,
  PostgresqlReads,
  PostgresqlRunStopped
} from '@sidecar/providers/postgresql/run/postgresqlReads';
import { runLabelOf } from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import { QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureServer,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';

/**
 * The stop of a read over the fixture: the server cancel through the control client, the grace,
 * the confirmations, a cancel that races a completion, two runs on one profile, a failed control
 * client, a timeout, and an error event with no active query.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;
const tunnels = new SSHTunnelService();
const made: PostgresqlContexts[] = [];
afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await Bun.sleep(50);
  await tunnels.closeAllTunnels();
  await endLeftRuns();
});

/**
 * Ends what a case's runs left on the servers. A client that a stop disconnected leaves its
 * `pg_sleep(30)` and its transaction open there, and a later suite's CREATE INDEX CONCURRENTLY waits
 * for that transaction until its lock timeout.
 */
async function endLeftRuns(): Promise<void> {
  const labels = started.splice(0).map(runLabelOf);
  if (labels.length === 0) return;
  for (const server of ['pg15', 'pg18'] as const) {
    await admin(server, (client) =>
      client.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ANY($1)',
        [labels]
      )
    );
  }
}

function target(
  server: FixtureServer = 'pg18',
  over: Partial<PostgresqlConfig> = {}
): PostgresqlTarget {
  return {
    connectionId: `pg-stop-${server}`,
    revision: 1,
    config: {
      version: 1,
      host: fixtureHost(),
      port: FIXTURE_SERVERS[server].port,
      database: FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 60_000,
      resultCap: 1000,
      accessMode: 'read-only',
      ...over
    },
    password: READER.password,
    sshPassword: undefined
  };
}

function setup(timings: Partial<LeaseTimings> = {}) {
  const contexts = new PostgresqlContexts(tunnels);
  made.push(contexts);
  const leases = new PostgresqlLeases(contexts, undefined, timings);
  return { contexts, leases, reads: new PostgresqlReads(leases) };
}

// Unique in each process, so `untilActive` does not match the label of an earlier process's run.
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
/** The operation IDs of the case that runs now. */
const started: string[] = [];
let last: PostgresqlReadRun | undefined;
function readRun(text: string, over: Partial<PostgresqlReadRun> & { server?: FixtureServer } = {}) {
  const { server, ...rest } = over;
  const run = {
    operationId: `op-stop-${RUN}-${++operations}`,
    requestDigest: 'digest',
    target: target(server),
    database: FIXTURE_DATABASE,
    schema: null,
    text,
    mode: 'cursor',
    command: 'SELECT',
    resultLimit: 1000,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    ...rest
  } satisfies PostgresqlReadRun;
  last = run;
  started.push(run.operationId);
  return run;
}

/**
 * Waits until the run's statement is active on its server: its label is the run's
 * `application_name` inside its transaction. No case stops a run by elapsed time alone.
 */
async function untilActive(run: PostgresqlReadRun | undefined = last): Promise<void> {
  if (!run) throw new Error('no run');
  const server = run.target.config.port === FIXTURE_SERVERS.pg15.port ? 'pg15' : 'pg18';
  const label = runLabelOf(run.operationId);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const active = await admin(server, async (client) => {
      const { rows } = await client.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND state = 'active' AND query NOT LIKE 'SELECT set_config%' AND query NOT LIKE 'SAVEPOINT%'",
        [label]
      );
      return rows.length > 0;
    });
    if (active) return;
    await Bun.sleep(20);
  }
  throw new Error(`the run ${run.operationId} never became active`);
}

async function admin<T>(
  server: 'pg15' | 'pg18',
  run: (client: pg.Client) => Promise<T>
): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** The state of a backend in `pg_stat_activity`, or null when it is gone. */
async function backendState(server: 'pg15' | 'pg18', pid: number): Promise<string | null> {
  return admin(server, async (client) => {
    const { rows } = await client.query('SELECT state FROM pg_stat_activity WHERE pid = $1', [pid]);
    return (rows[0]?.state as string | undefined) ?? null;
  });
}

async function pidOf(reads: PostgresqlReads, server: FixtureServer): Promise<number> {
  const result = await reads.run(readRun('SELECT pg_backend_pid()', { server }));
  return Number(tabularOf(result)!.rows[0]![0]);
}

describe.skipIf(!up)('the server cancel', () => {
  for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
    it(`${server}: a stop cancels the statement on the server, within the grace, and the client goes back`, async () => {
      const { reads, leases } = setup();
      const abort = new AbortController();
      const running = reads.run(readRun('SELECT pg_sleep(30)', { server, signal: abort.signal }));
      await untilActive();
      const stoppedAt = Date.now();
      abort.abort(new PostgresqlRunStopped('user'));
      const result = await running;
      expect(Date.now() - stoppedAt).toBeLessThan(2500);
      expect(result).toMatchObject({
        status: 'cancelled',
        cancellation: { reason: 'user', confirmation: 'server-confirmed' }
      });
      expect(postgresqlResultSchema.safeParse(result).success).toBe(true);
      // The client went back: one client is open, and the next run works on it.
      expect(leases.openClients(target(server).connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
      const next = await reads.run(readRun('SELECT 1', { server }));
      expect(next.status).toBe('success');
    });
  }

  it('the backend is idle after the stop, not still sleeping (direct)', async () => {
    const { reads } = setup();
    const pid = await pidOf(reads, 'pg18');
    const abort = new AbortController();
    const running = reads.run(readRun('SELECT pg_sleep(30)', { signal: abort.signal }));
    await untilActive();
    abort.abort(new PostgresqlRunStopped('user'));
    await running;
    expect(await backendState('pg18', pid)).toBe('idle');
  });

  for (const server of ['pg18', 'pgbouncer'] as const) {
    it(`${server}: a stop mid-statement frees the run's advisory lock at once`, async () => {
      const { reads } = setup();
      const key = 636_000 + Math.floor(Math.random() * 1000);
      const abort = new AbortController();
      const running = reads.run(
        readRun(`SELECT pg_advisory_lock(${key}), pg_sleep(30)`, { server, signal: abort.signal })
      );
      await untilActive();
      abort.abort(new PostgresqlRunStopped('user'));
      expect((await running).cancellation?.confirmation).toBe('server-confirmed');
      const held = await admin('pg18', async (client) =>
        Number(
          (
            await client.query(
              "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = $1",
              [key]
            )
          ).rows[0].n
        )
      );
      expect(held).toBe(0);
    });
  }

  it('a timeout cancels on the server too and answers QUERY_TIMEOUT', async () => {
    const { reads } = setup();
    const pid = await pidOf(reads, 'pg18');
    const abort = new AbortController();
    const running = reads.run(readRun('SELECT pg_sleep(30)', { signal: abort.signal }));
    await untilActive();
    abort.abort(new QueryTimeoutError(300));
    const result = await running;
    expect(result.error?.code).toBe('QUERY_TIMEOUT');
    expect(await backendState('pg18', pid)).toBe('idle');
  });
});

/** A lease owner whose clients call `hook` before each plain query text they send. */
function hookedLeases(
  leases: PostgresqlLeases,
  hook: (text: string) => void | Promise<void>
): PostgresqlLeases {
  return {
    acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
      const lease = await leases.acquire(t, d, s);
      const client = lease.client as pg.Client & { hooked?: boolean };
      if (!client.hooked) {
        client.hooked = true;
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        (client as unknown as { query: unknown }).query = (...args: unknown[]) => {
          // A cursor is submitted, not awaited: it goes through as it is.
          if (typeof args[0] !== 'string') return query(...args);
          return Promise.resolve(hook(args[0])).then(() => query(...args));
        };
      }
      return lease;
    }
  } as unknown as PostgresqlLeases;
}

describe.skipIf(!up)('a stop during cleanup and the control query', () => {
  for (const reason of ['user', 'timeout'] as const) {
    it(`a ${reason} stop during the cleanup is the run's result, not its success`, async () => {
      const { leases } = setup();
      const abort = new AbortController();
      const reads = new PostgresqlReads(
        hookedLeases(leases, (text) => {
          if (text === 'ROLLBACK' && !abort.signal.aborted) {
            abort.abort(
              reason === 'timeout' ? new QueryTimeoutError(100) : new PostgresqlRunStopped('user')
            );
          }
        })
      );
      const result = await reads.run(readRun('SELECT 1', { signal: abort.signal }));
      if (reason === 'timeout') expect(result.error?.code).toBe('QUERY_TIMEOUT');
      else
        expect(result.cancellation).toEqual({ reason: 'user', confirmation: 'server-confirmed' });
      expect(postgresqlResultSchema.safeParse(result).success).toBe(true);
    });
  }

  it("a stop during a failed run's cleanup is the run's result, not its error", async () => {
    const { leases } = setup();
    const abort = new AbortController();
    const reads = new PostgresqlReads(
      hookedLeases(leases, (text) => {
        if (text === 'ROLLBACK TO SAVEPOINT monghoul_run' && !abort.signal.aborted) {
          abort.abort(new PostgresqlRunStopped('user'));
        }
      })
    );
    const result = await reads.run(readRun('SELECT 1 / 0', { signal: abort.signal }));
    expect(abort.signal.aborted).toBe(true);
    expect(result.status).toBe('cancelled');
    expect(result.cancellation).toEqual({ reason: 'user', confirmation: 'server-confirmed' });
  });

  it('the control query sets its statement timeout for its own transaction only', async () => {
    const { reads, leases } = setup();
    const run = readRun('SELECT pg_sleep(30)', { signal: new AbortController().signal });
    const abort = new AbortController();
    const running = reads.run({ ...run, signal: abort.signal });
    last = run;
    await untilActive(run);
    abort.abort(new PostgresqlRunStopped('user'));
    expect((await running).cancellation?.confirmation).toBe('server-confirmed');
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const shown = await lease.control(
      async (control) =>
        (await control.query('SHOW statement_timeout')).rows[0].statement_timeout as string
    );
    lease.release(true);
    expect(shown).toBe('0');
  });

  it('a timeout during a final portal close that stalls ends within the grace', async () => {
    const { leases } = setup();
    const abort = new AbortController();
    let stalledAt = 0;
    const reads = new PostgresqlReads({
      acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
        const lease = await leases.acquire(t, d, s);
        const client = lease.client;
        const query = client.query;
        client.query = ((...args: unknown[]) => {
          const cursor = args[0] as { read?: unknown; close?: () => Promise<void> };
          // The run's cursor: its close never settles, and the timeout comes while it waits.
          if (typeof cursor?.read === 'function') {
            cursor.close = () => {
              if (stalledAt === 0) {
                stalledAt = Date.now();
                abort.abort(new QueryTimeoutError(100));
              }
              return new Promise<void>(() => {});
            };
          }
          return (query as (...a: unknown[]) => unknown).apply(client, args);
        }) as typeof client.query;
        return {
          ...lease,
          release: (reuse: boolean) => {
            client.query = query;
            lease.release(reuse);
          }
        };
      }
    } as unknown as PostgresqlLeases);
    const result = await reads.run(readRun('SELECT 1', { signal: abort.signal }));
    expect(stalledAt).toBeGreaterThan(0);
    expect(Date.now() - stalledAt).toBeLessThan(2500);
    expect(result.error?.code).toBe('QUERY_TIMEOUT');
    expect(Object.values(leases.openClients(target().connectionId)).every((n) => n === 0)).toBe(
      true
    );
    expect((await new PostgresqlReads(leases).run(readRun('SELECT 1'))).status).toBe('success');
  });

  it('a control connect that passes the deadline ends with it, not at the connect timeout', async () => {
    // A proxy to pg18 that forwards the first connection (the data client) and holds every other
    // one (the control client) without an answer.
    const sockets: import('node:net').Socket[] = [];
    const closed = new Set<import('node:net').Socket>();
    let seen = 0;
    const proxy = createServer((socket) => {
      sockets.push(socket);
      socket.on('close', () => closed.add(socket));
      seen++;
      // A held socket reads and drops what comes, so its end and close events fire.
      if (seen > 1) {
        socket.on('error', () => {});
        socket.resume();
        return;
      }
      const upstream = netConnect(FIXTURE_SERVERS.pg18.port, fixtureHost());
      socket.pipe(upstream).pipe(socket);
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const port = (proxy.address() as { port: number }).port;
    try {
      const { reads } = setup();
      const abort = new AbortController();
      const run = readRun('SELECT pg_sleep(30)', {
        signal: abort.signal,
        target: {
          ...target('pg18', { host: '127.0.0.1', port, connectTimeoutMs: 30_000 }),
          connectionId: 'pg-stop-proxy'
        }
      });
      const running = reads.run(run);
      await untilActive({ ...run, target: target('pg18') });
      abort.abort(new PostgresqlRunStopped('user'));
      expect((await running).cancellation?.confirmation).toBe('client-disconnected');
      await Bun.sleep(300);
      // The held control socket is closed by Monghoul within the grace, long before 30 s.
      const held = sockets.slice(1);
      expect(held.length).toBeGreaterThan(0);
      expect(held.every((socket) => closed.has(socket))).toBe(true);
    } finally {
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  });
});

describe.skipIf(!up)('a portal left open by the stop', () => {
  it('a batch that returns before the cancel leaves its portal open; the settle closes it: server-confirmed', async () => {
    const { leases } = setup();
    // The cancel waits 1.5 s, so the batch in flight (64 rows, 10 ms each) returns first and its
    // portal stays open.
    const slowControl = {
      acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
        const lease = await leases.acquire(t, d, s);
        return {
          ...lease,
          client: lease.client,
          control: async <T>(command: (c: pg.Client, signal: AbortSignal) => Promise<T>) => {
            // Longer than a batch of 64 rows of 10 ms, well inside the 2 s grace.
            await Bun.sleep(1500);
            return lease.control(command);
          },
          release: (reuse: boolean) => lease.release(reuse)
        };
      }
    } as unknown as PostgresqlLeases;
    const reads = new PostgresqlReads(slowControl);
    const abort = new AbortController();
    const running = reads.run(
      readRun('SELECT g, pg_sleep(0.01) FROM generate_series(1, 1000) g', { signal: abort.signal })
    );
    await untilActive();
    abort.abort(new PostgresqlRunStopped('user'));
    const result = await running;
    expect(result.cancellation).toEqual({ reason: 'user', confirmation: 'server-confirmed' });
    expect(leases.openClients(target().connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
  });
});

describe.skipIf(!up)('races and other runs', () => {
  it('a stop of A while B runs on the same profile: A settles once, B succeeds', async () => {
    const { reads, leases } = setup();
    const abort = new AbortController();
    const runA = readRun('SELECT pg_sleep(30)', { signal: abort.signal });
    const a = reads.run(runA);
    const b = reads.run(readRun('SELECT pg_sleep(1), 2 AS b'));
    await untilActive(runA);
    abort.abort(new PostgresqlRunStopped('superseded'));
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.cancellation).toEqual({ reason: 'superseded', confirmation: 'server-confirmed' });
    expect(rb.status).toBe('success');
    expect(tabularOf(rb)!.rows[0]![1]).toBe('2');
    expect(leases.openClients(target().connectionId)).toEqual({ [FIXTURE_DATABASE]: 2 });
  });

  it('a stop that races the completion never reaches the next run on the same client', async () => {
    const { reads } = setup();
    for (let i = 0; i < 12; i++) {
      const abort = new AbortController();
      const running = reads.run(readRun('SELECT pg_sleep(0.2)', { signal: abort.signal }));
      setTimeout(() => abort.abort(new PostgresqlRunStopped('user')), 150 + i * 10);
      const first = await running;
      expect(['success', 'cancelled']).toContain(first.status);
      // The next run on the same client is not hit by a late cancel.
      const next = await reads.run(readRun('SELECT pg_sleep(0.3), 1'));
      expect(next.status).toBe('success');
    }
  });

  it('a stop gives an explicit new run its own result; nothing runs again by itself', async () => {
    const { reads } = setup();
    const abort = new AbortController();
    const running = reads.run(readRun('SELECT pg_sleep(30)', { signal: abort.signal }));
    await untilActive();
    abort.abort(new PostgresqlRunStopped('user'));
    const stopped = await running;
    const again = await reads.run(readRun('SELECT 1'));
    expect(again.operationId).not.toBe(stopped.operationId);
    expect(again.status).toBe('success');
  });
});

describe.skipIf(!up)('a control client that cannot help', () => {
  it('a control command that fails ends the data client after the grace: client-disconnected', async () => {
    // Every control command fails, as a lost control connection does.
    const { leases } = setup();
    const reads = new PostgresqlReads({
      acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
        const lease = await leases.acquire(t, d, s);
        return {
          ...lease,
          client: lease.client,
          control: async () => {
            throw new Error('the control connection was lost');
          },
          release: (reuse: boolean) => lease.release(reuse)
        };
      }
    } as unknown as PostgresqlLeases);
    const abort = new AbortController();
    const running = reads.run(readRun('SELECT pg_sleep(30)', { signal: abort.signal }));
    await untilActive();
    const stoppedAt = Date.now();
    abort.abort(new PostgresqlRunStopped('user'));
    const result = await running;
    expect(Date.now() - stoppedAt).toBeLessThan(2500);
    expect(result.cancellation).toEqual({ reason: 'user', confirmation: 'client-disconnected' });
    // No client stays open; the context itself may stay until its control state settles.
    expect(Object.values(leases.openClients(target().connectionId)).every((n) => n === 0)).toBe(
      true
    );
    // The profile still works: the next run opens a new client.
    expect((await reads.run(readRun('SELECT 1'))).status).toBe('success');
  });
});

describe.skipIf(!up)('an error event with no active query', () => {
  it('a client from connectClient survives the server ending it while idle', async () => {
    let uncaught = 0;
    const count = () => {
      uncaught++;
    };
    process.on('uncaughtException', count);
    try {
      const config = await clientConfigOf(target(), null, FIXTURE_DATABASE);
      const client = await connectClient(config);
      const pid = Number((await client.query('SELECT pg_backend_pid() AS p')).rows[0].p);
      await admin('pg18', (c) => c.query('SELECT pg_terminate_backend($1)', [pid]));
      await Bun.sleep(300);
      expect(uncaught).toBe(0);
      await client.end().catch(() => {});
    } finally {
      process.off('uncaughtException', count);
    }
  });
});
