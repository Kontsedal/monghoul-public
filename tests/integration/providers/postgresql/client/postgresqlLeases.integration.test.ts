import { afterEach, describe, expect, it } from 'bun:test';
import { connect, createServer, type Server } from 'node:net';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { PostgresqlAdmission } from '@sidecar/providers/postgresql/client/postgresqlAdmission';
import {
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import {
  ControlDeadlineError,
  type LeaseTimings,
  PostgresqlLeases
} from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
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
 * The leases of PostgreSQL user queries over the fixture: a lease per server, the profile's bound,
 * reuse and the idle close, the control client and its deadline, a generation's close, a
 * disconnect, and the root's status.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;
const tunnels = new SSHTunnelService();
const made: PostgresqlContexts[] = [];
afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await Bun.sleep(50);
  await tunnels.closeAllTunnels();
});

const PID = async (client: pg.Client) =>
  Number((await client.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid);

function target(
  server: FixtureServer = 'pg18',
  over: Partial<PostgresqlConfig> = {},
  revision = 1
): PostgresqlTarget {
  return {
    connectionId: `pg-lease-${server}`,
    revision,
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

/**
 * The leases, with a control deadline the fixture meets on a loaded machine. A case about the
 * deadline sets its own.
 */
function setup(timings: Partial<LeaseTimings> = {}, statuses: Array<[string, boolean]> = []) {
  const contexts = new PostgresqlContexts(tunnels, (id, open) => statuses.push([id, open]));
  made.push(contexts);
  const admission = new PostgresqlAdmission();
  const leases = new PostgresqlLeases(contexts, admission, {
    controlDeadlineMs: FIXTURE_CONNECT_TIMEOUT_MS,
    ...timings
  });
  return { contexts, admission, leases };
}

/** Whether the backend with this PID is on pg18 now, seen by the admin role. */
async function backendAlive(pid: number, server: FixtureServer = 'pg18'): Promise<boolean> {
  const admin = new pg.Client(fixtureConfig(server === 'pgbouncer' ? 'pg18' : server, 'admin'));
  await admin.connect();
  try {
    const { rows } = await admin.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid]);
    return rows.length > 0;
  } finally {
    await admin.end();
  }
}

async function until(check: () => boolean | Promise<boolean>, ms = 5000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await Bun.sleep(25);
  }
  return check();
}

describe.skipIf(!up)('a lease on each server', () => {
  for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
    it(`${server}: a lease runs a query; a released client is the next lease's`, async () => {
      const { leases } = setup();
      const first = await leases.acquire(target(server), FIXTURE_DATABASE);
      expect((await first.client.query('SELECT 1 AS one')).rows).toEqual([{ one: '1' }]);
      const client = first.client;
      first.release(true);
      const second = await leases.acquire(target(server), FIXTURE_DATABASE);
      expect(second.client).toBe(client);
      second.release(true);
      expect(leases.openClients(target(server).connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
    });
  }

  it('a client released as not reusable ends, and the next lease opens a new one', async () => {
    const { leases } = setup();
    const first = await leases.acquire(target(), FIXTURE_DATABASE);
    const pid = await PID(first.client);
    first.release(false);
    expect(await until(async () => !(await backendAlive(pid)))).toBe(true);
    const second = await leases.acquire(target(), FIXTURE_DATABASE);
    expect(await PID(second.client)).not.toBe(pid);
    second.release(true);
  });

  it('a second release does nothing', async () => {
    const { leases, admission } = setup();
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    lease.release(true);
    lease.release(false);
    expect(admission.holding(target().connectionId)).toBe(0);
    expect(leases.openClients(target().connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
  });
});

describe.skipIf(!up)('the bounds', () => {
  it('four leases per profile across databases; the fifth waits for a release', async () => {
    const { leases } = setup();
    const held = await Promise.all(
      ['postgres', FIXTURE_DATABASE, FIXTURE_DATABASE, FIXTURE_DATABASE].map((db) =>
        leases.acquire(target(), db)
      )
    );
    let fifthIn = false;
    const fifth = leases.acquire(target(), 'postgres').then((lease) => {
      fifthIn = true;
      return lease;
    });
    await Bun.sleep(200);
    expect(fifthIn).toBe(false);
    held[0]!.release(true);
    const lease = await fifth;
    // The fifth took the released client of its database.
    expect(lease.client).toBe(held[0]!.client);
    for (const other of [...held.slice(1), lease]) other.release(true);
    expect(leases.openClients(target().connectionId)).toEqual({
      postgres: 1,
      [FIXTURE_DATABASE]: 3
    });
  });

  it('a lease that cannot connect gives its permit back', async () => {
    const { leases, admission } = setup();
    const wrong = { ...target(), password: 'not-the-password' };
    expect(await rejection(leases.acquire(wrong, FIXTURE_DATABASE))).toBeInstanceOf(Error);
    expect(admission.holding(wrong.connectionId)).toBe(0);
    expect(leases.openClients(wrong.connectionId)).toEqual({});
  });

  it('a cancel while connecting ends the connect and gives the permit back', async () => {
    // A server that accepts and never answers: the connect waits until the abort.
    const sockets: import('node:net').Socket[] = [];
    const silent: Server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const port = (silent.address() as { port: number }).port;
    try {
      const { leases, admission } = setup();
      const hung = target('pg18', { host: '127.0.0.1', port, connectTimeoutMs: 60_000 });
      const abort = new AbortController();
      const acquiring = leases.acquire(hung, FIXTURE_DATABASE, abort.signal);
      await Bun.sleep(100);
      const reason = new Error('stop');
      abort.abort(reason);
      expect(await rejection<unknown>(acquiring)).toBe(reason);
      expect(admission.holding(hung.connectionId)).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      silent.close();
    }
  });

  it('a lease waits idle clients out: each closes after its idle time', async () => {
    const { leases } = setup({ clientIdleMs: 100, controlIdleMs: 100 });
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const pid = await PID(lease.client);
    lease.release(true);
    expect(
      await until(() => Object.keys(leases.openClients(target().connectionId)).length === 0)
    ).toBe(true);
    expect(await until(async () => !(await backendAlive(pid)))).toBe(true);
  });
});

/** The reader's Monghoul sessions on pg18 that started at or after `since` (server time). */
async function sessionsSince(since: string): Promise<number[]> {
  const admin = new pg.Client(fixtureConfig('pg18', 'admin'));
  await admin.connect();
  try {
    const { rows } = await admin.query(
      "SELECT pid FROM pg_stat_activity WHERE usename = $1 AND application_name = 'Monghoul' AND backend_start >= $2::timestamptz",
      [READER.user, since]
    );
    return rows.map((row) => Number(row.pid));
  } finally {
    await admin.end();
  }
}

async function serverNow(): Promise<string> {
  const admin = new pg.Client(fixtureConfig('pg18', 'admin'));
  await admin.connect();
  try {
    return (await admin.query('SELECT now()::text AS now')).rows[0].now as string;
  } finally {
    await admin.end();
  }
}

describe.skipIf(!up)('the control client', () => {
  it('is open before the first command: it opens with the first lease', async () => {
    const { leases } = setup();
    const since = await serverNow();
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    // No control command ran, yet a second session of the context opens.
    // Another suite's sessions may start meanwhile, so at least the two of this context.
    expect(await until(async () => (await sessionsSince(since)).length >= 2)).toBe(true);
    lease.release(true);
  });

  it('opens with the first lease, on its own backend, and takes no permit', async () => {
    const { leases, admission } = setup();
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const dataPid = await PID(lease.client);
    const controlPid = await lease.control((control) => PID(control));
    expect(controlPid).not.toBe(dataPid);
    expect(admission.holding(target().connectionId)).toBe(1);
    // The same control client serves the next command.
    expect(await lease.control((control) => PID(control))).toBe(controlPid);
    lease.release(true);
  });

  it('runs one command at a time per context', async () => {
    const { leases } = setup();
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const events: string[] = [];
    const command = (name: string) =>
      lease.control(async (control) => {
        events.push(`${name}:start`);
        await control.query('SELECT pg_sleep(0.15)');
        events.push(`${name}:end`);
      });
    await Promise.all([command('a'), command('b')]);
    expect(events).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
    lease.release(true);
  });

  it('a command past the deadline fails, and the next command opens a new control client', async () => {
    const { leases } = setup({ controlDeadlineMs: 300 });
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const first = await lease.control((control) => PID(control));
    const startedAt = Date.now();
    const late = await rejection(lease.control((control) => control.query('SELECT pg_sleep(5)')));
    expect(late).toBeInstanceOf(ControlDeadlineError);
    // The command fails at the deadline; the server's pg_sleep goes on until its own end, so the
    // case does not wait for the backend (the control query has its own bound).
    expect(Date.now() - startedAt).toBeLessThan(1500);
    const next = await lease.control((control) => PID(control));
    expect(next).not.toBe(first);
    lease.release(true);
  });

  it('closes after the last lease and its idle time; a new lease opens a new one', async () => {
    const { leases } = setup({ controlIdleMs: 150 });
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const controlPid = await lease.control((control) => PID(control));
    lease.release(true);
    expect(await until(async () => !(await backendAlive(controlPid)))).toBe(true);
    // The data client stays for its own, longer idle time.
    expect(leases.openClients(target().connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
    const again = await leases.acquire(target(), FIXTURE_DATABASE);
    expect(await again.control((control) => PID(control))).not.toBe(controlPid);
    again.release(true);
  });
});

/** A proxy to pg18 that holds each connection `delayMs` before it forwards it. */
async function slowProxy(delayMs: number): Promise<{ port: number; close(): void }> {
  const proxy: Server = createServer((socket) => {
    socket.pause();
    setTimeout(() => {
      const upstream = connect(FIXTURE_SERVERS.pg18.port, fixtureHost());
      socket.pipe(upstream).pipe(socket);
      socket.resume();
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    }, delayMs);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return { port: (proxy.address() as { port: number }).port, close: () => proxy.close() };
}

describe.skipIf(!up)('lease floors and generations', () => {
  it('a floor raised or a delete started during the connect refuses the lease', async () => {
    const proxy = await slowProxy(300);
    try {
      for (const change of ['floor', 'refuse'] as const) {
        const { contexts, leases, admission } = setup();
        const slow = target('pg18', { host: '127.0.0.1', port: proxy.port });
        const acquiring = leases.acquire(slow, FIXTURE_DATABASE);
        await Bun.sleep(100);
        if (change === 'floor') contexts.raiseFloor(slow.connectionId, 2);
        else contexts.refuse(slow.connectionId);
        expect(await rejection(acquiring)).toBeInstanceOf(StaleProfileRevisionError);
        expect(admission.holding(slow.connectionId)).toBe(0);
        expect(leases.openClients(slow.connectionId)).toEqual({});
      }
    } finally {
      proxy.close();
    }
  });

  it('an idle client of a generation whose floor rose does not go to the next revision', async () => {
    const { contexts, leases } = setup();
    const old = target();
    const first = await leases.acquire(old, FIXTURE_DATABASE);
    const oldClient = first.client;
    first.release(true);
    // The edit raised the floor; its close has not run yet.
    contexts.raiseFloor(old.connectionId, 2);
    const fresh = await leases.acquire({ ...old, revision: 2 }, FIXTURE_DATABASE);
    expect(fresh.client).not.toBe(oldClient);
    fresh.release(true);
  });

  it('a policy edit keeps the generation, so its idle client serves the new revision', async () => {
    const { leases } = setup();
    const first = await leases.acquire(target(), FIXTURE_DATABASE);
    const client = first.client;
    first.release(true);
    const next = await leases.acquire({ ...target(), revision: 2 }, FIXTURE_DATABASE);
    expect(next.client).toBe(client);
    next.release(true);
  });

  it('a disconnect of a profile with no generation still rejects its queue', async () => {
    const { contexts, leases } = setup();
    const t = target();
    const held = await Promise.all([1, 2, 3, 4].map(() => leases.acquire(t, FIXTURE_DATABASE)));
    // An edit ends the generation; the queued request waits for a permit.
    contexts.raiseFloor(t.connectionId, 2);
    await contexts.close(t.connectionId, 2);
    const queued = leases.acquire({ ...t, revision: 2 }, FIXTURE_DATABASE);
    await contexts.close(t.connectionId);
    expect(((await rejection(queued)) as Error).message).toBe(CONNECTION_CANCELLED);
    for (const lease of held) lease.release(true);
    await Bun.sleep(100);
    expect(contexts.isOpen(t.connectionId)).toBe(false);
  });

  it('an edit keeps the queue: a queued request then meets the floor', async () => {
    const { contexts, leases } = setup();
    const t = target();
    const held = await Promise.all([1, 2, 3, 4].map(() => leases.acquire(t, FIXTURE_DATABASE)));
    const queued = leases.acquire(t, FIXTURE_DATABASE);
    contexts.raiseFloor(t.connectionId, 2);
    await contexts.close(t.connectionId, 2);
    held[0]!.release(true);
    expect(await rejection(queued)).toBeInstanceOf(StaleProfileRevisionError);
    for (const lease of held.slice(1)) lease.release(true);
  });

  it('a released lease has no control command', async () => {
    const { leases } = setup();
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    lease.release(true);
    expect(((await rejection(lease.control((control) => PID(control)))) as Error).message).toBe(
      'The PostgreSQL lease was released.'
    );
  });

  it('release(false) closes the socket: a query in flight fails at once', async () => {
    const { leases } = setup();
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    const running = lease.client.query('SELECT pg_sleep(5)');
    running.catch(() => {});
    await Bun.sleep(100);
    const startedAt = Date.now();
    lease.release(false);
    expect(await rejection(running)).toBeInstanceOf(Error);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('the deadline covers the control connect', async () => {
    const proxy = await slowProxy(1500);
    try {
      const { leases } = setup({ controlDeadlineMs: 300 });
      const slow = target('pg18', { host: '127.0.0.1', port: proxy.port });
      const lease = await leases.acquire(slow, FIXTURE_DATABASE);
      // The control client opened with the lease and still connects.
      const startedAt = Date.now();
      expect(await rejection(lease.control((control) => PID(control)))).toBeInstanceOf(
        ControlDeadlineError
      );
      expect(Date.now() - startedAt).toBeLessThan(1000);
      lease.release(true);
    } finally {
      proxy.close();
    }
  });

  it('a stop in the turn of the grant gives the permit back and opens nothing', async () => {
    const { leases, admission } = setup();
    const t = target();
    const held = await Promise.all([1, 2, 3, 4].map(() => leases.acquire(t, FIXTURE_DATABASE)));
    const abort = new AbortController();
    const queued = leases.acquire(t, FIXTURE_DATABASE, abort.signal);
    const reason = new Error('stopped at the grant');
    held[0]!.release(true);
    abort.abort(reason);
    expect(await rejection<unknown>(queued)).toBe(reason);
    expect(admission.holding(t.connectionId)).toBe(3);
    expect(leases.openClients(t.connectionId)).toEqual({ [FIXTURE_DATABASE]: 4 });
    for (const lease of held.slice(1)) lease.release(true);
  });

  it('after the shutdown no lease starts', async () => {
    const { leases } = setup();
    leases.closeAll();
    expect(((await rejection(leases.acquire(target(), FIXTURE_DATABASE))) as Error).message).toBe(
      CONNECTION_CANCELLED
    );
  });
});

describe.skipIf(!up)('a generation that closes', () => {
  it('a disconnect ends an idle client at once, not after its idle time', async () => {
    const { contexts, leases } = setup({ clientIdleMs: 60_000, controlIdleMs: 60_000 });
    const t = target();
    const lease = await leases.acquire(t, FIXTURE_DATABASE);
    const pid = await PID(lease.client);
    lease.release(true);
    await contexts.close(t.connectionId);
    expect(leases.openClients(t.connectionId)).toEqual({});
    expect(await until(async () => !(await backendAlive(pid)), 2000)).toBe(true);
  });

  it('a raised floor or a delete refuses a lease even with an idle client of the generation', async () => {
    const { contexts, leases } = setup();
    const t = target();
    (await leases.acquire(t, FIXTURE_DATABASE)).release(true);
    contexts.refuse(t.connectionId);
    expect(await rejection(leases.acquire(t, FIXTURE_DATABASE))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    contexts.allow(t.connectionId);
    // The floor rose, and the generation has not closed yet: the idle client is not handed out.
    contexts.raiseFloor(t.connectionId, 2);
    expect(await rejection(leases.acquire(t, FIXTURE_DATABASE))).toBeInstanceOf(
      StaleProfileRevisionError
    );
  });

  it('a client whose generation closes while it connects ends, and the lease is refused', async () => {
    // A proxy that holds each connection 300 ms before it reaches pg18.
    const proxy: Server = createServer((socket) => {
      socket.pause();
      setTimeout(() => {
        const upstream = connect(FIXTURE_SERVERS.pg18.port, fixtureHost());
        socket.pipe(upstream).pipe(socket);
        socket.resume();
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
      }, 300);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const port = (proxy.address() as { port: number }).port;
    const statuses: Array<[string, boolean]> = [];
    try {
      const { contexts, leases, admission } = setup({}, statuses);
      const slow = target('pg18', { host: '127.0.0.1', port });
      const acquiring = leases.acquire(slow, FIXTURE_DATABASE);
      await Bun.sleep(100);
      await contexts.close(slow.connectionId);
      expect(((await rejection(acquiring)) as Error).message).toBe(CONNECTION_CANCELLED);
      expect(admission.holding(slow.connectionId)).toBe(0);
      await Bun.sleep(100);
      expect(contexts.isOpen(slow.connectionId)).toBe(false);
    } finally {
      proxy.close();
    }
  });

  it('a disconnect ends idle clients at once, a client in use at its release, and rejects the queue', async () => {
    const statuses: Array<[string, boolean]> = [];
    const { contexts, leases } = setup({}, statuses);
    const t = target();
    const idle = await leases.acquire(t, FIXTURE_DATABASE);
    const idlePid = await PID(idle.client);
    const busy = await Promise.all([1, 2, 3].map(() => leases.acquire(t, FIXTURE_DATABASE)));
    idle.release(true);
    const fourth = await leases.acquire(t, FIXTURE_DATABASE);
    const queued = leases.acquire(t, FIXTURE_DATABASE);
    const controlPid = await fourth.control((control) => PID(control));
    const busyPid = await PID(busy[0]!.client);
    await contexts.close(t.connectionId);
    expect(((await rejection(queued)) as Error).message).toBe(CONNECTION_CANCELLED);
    // The leases in use keep their clients and the control client, so Stop still works.
    expect(await backendAlive(busyPid)).toBe(true);
    expect(await fourth.control((control) => PID(control))).toBe(controlPid);
    for (const lease of [...busy, fourth]) lease.release(true);
    expect(await until(async () => !(await backendAlive(busyPid)))).toBe(true);
    expect(await until(async () => !(await backendAlive(controlPid)))).toBe(true);
    expect(await until(async () => !(await backendAlive(idlePid)))).toBe(true);
    expect(leases.openClients(t.connectionId)).toEqual({});
    expect(statuses).toEqual([
      [t.connectionId, true],
      [t.connectionId, false]
    ]);
  });

  it('after a disconnect, a Stop of a held lease never opens a new generation', async () => {
    const statuses: Array<[string, boolean]> = [];
    const { contexts, leases } = setup({ controlDeadlineMs: 300 }, statuses);
    const t = target();
    const lease = await leases.acquire(t, FIXTURE_DATABASE);
    // The control client fails, so the next command would need a new one.
    await rejection(lease.control((control) => control.query('SELECT pg_sleep(5)')));
    await contexts.close(t.connectionId);
    expect(await rejection(lease.control((control) => PID(control)))).toBeInstanceOf(Error);
    lease.release(true);
    await Bun.sleep(100);
    expect(contexts.isOpen(t.connectionId)).toBe(false);
    expect(statuses.at(-1)).toEqual([t.connectionId, false]);
  });

  it('an edit refuses a lease of the old revision; the new revision leases on a new generation', async () => {
    const { contexts, leases } = setup();
    const old = target();
    const lease = await leases.acquire(old, FIXTURE_DATABASE);
    const oldClient = lease.client;
    lease.release(true);
    contexts.raiseFloor(old.connectionId, 2);
    await contexts.close(old.connectionId, 2);
    expect(await rejection(leases.acquire(old, FIXTURE_DATABASE))).toBeInstanceOf(
      StaleProfileRevisionError
    );
    const fresh = await leases.acquire({ ...old, revision: 2 }, FIXTURE_DATABASE);
    expect(fresh.client).not.toBe(oldClient);
    fresh.release(true);
  });

  it('the shutdown rejects every queued lease', async () => {
    const { leases } = setup();
    const t = target();
    const held = await Promise.all([1, 2, 3, 4].map(() => leases.acquire(t, FIXTURE_DATABASE)));
    const queued = leases.acquire(t, FIXTURE_DATABASE);
    leases.closeAll();
    expect(((await rejection(queued)) as Error).message).toBe(CONNECTION_CANCELLED);
    for (const lease of held) lease.release(true);
  });
});
