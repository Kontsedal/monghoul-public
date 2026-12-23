import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { type AttemptScope, withAttemptScope } from '@sidecar/operations/attemptScope';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import {
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { PostgresqlLeases } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';

/**
 * The open rows and the clients of a PostgreSQL generation through its life, on the fixture: an
 * open that lands while its generation closes ends `cancelled`, a joined client that opened ends
 * the row `success`, and after the server ends the backends, no caller gets a dead idle metadata,
 * data or control client.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;
const log = createAttemptLog('postgresql-open-lifecycle');
afterAll(() => log.close());
const made: PostgresqlContexts[] = [];
afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
});
let profiles = 0;

function target(options: { ssh?: boolean } = {}): PostgresqlTarget {
  return {
    connectionId: `pg-life-${++profiles}`,
    revision: 1,
    name: 'Lifecycle',
    config: {
      version: 1,
      host: fixtureHost(),
      port: FIXTURE_SERVERS.pg18.port,
      database: FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write',
      ...(options.ssh
        ? { ssh: { host: 'bastion.example', port: 22, username: 'jumper', authMethod: 'password' } }
        : {})
    },
    password: READER.password,
    sshPassword: 'fake-ssh-pass'
  };
}

/** A tunnel to the fixture's port that opens when the case says. */
function gatedTunnel() {
  let open: () => void = () => {};
  const tunnels = {
    createTunnel(): Promise<TunnelInfo> {
      return new Promise((resolve) => {
        open = () =>
          resolve({ localPort: FIXTURE_SERVERS.pg18.port, close: async () => {} } as TunnelInfo);
      });
    }
  } as unknown as SSHTunnel;
  return { tunnels, open: () => open() };
}

/** No tunnel: the profiles of these cases have no SSH. */
const NO_TUNNEL = {} as unknown as SSHTunnel;

/** Ends every backend of the reader role that Monghoul holds, as an administrator would. */
async function terminateBackends(): Promise<number> {
  const admin = new pg.Client({
    host: fixtureHost(),
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    user: FIXTURE_ROLES.admin.user,
    password: FIXTURE_ROLES.admin.password
  });
  await admin.connect();
  try {
    const { rows } = await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE usename = $1 AND application_name = 'Monghoul' AND pid <> pg_backend_pid()`,
      [READER.user]
    );
    return rows.length;
  } finally {
    await admin.end();
  }
}

function contextsOf(tunnels: SSHTunnel): PostgresqlContexts {
  const contexts = new PostgresqlContexts(tunnels, () => {}, 60_000, log.attempts);
  made.push(contexts);
  return contexts;
}

const scope = (parentOperationId: string): AttemptScope => ({
  parentOperationId,
  origin: 'user',
  source: 'editor'
});

/** The connection rows of `connectionId`, with their steps. */
function rowsOf(connectionId: string) {
  return log
    .rowsOf('connection')
    .filter((operationId) => operationId.startsWith(`connect:${connectionId}:`))
    .map((operationId) => ({ ...log.activity(operationId), steps: log.steps(operationId) }));
}

describe.skipIf(!up)('PostgreSQL open rows through a generation', () => {
  it('an open that lands while its generation closes ends cancelled', async () => {
    const gate = gatedTunnel();
    const contexts = contextsOf(gate.tunnels);
    const at = target({ ssh: true });
    const opening = rejection(
      withAttemptScope(scope('q1'), () => contexts.openDataClient(at, FIXTURE_DATABASE, undefined))
    );
    await Bun.sleep(10);
    await contexts.close(at.connectionId);
    gate.open();
    expect((await opening).message).toBe('Connection cancelled');
    const [row, ...more] = rowsOf(at.connectionId);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ action: 'open', state: 'cancelled', parentOperationId: 'q1' });
    expect(row?.error).toBeUndefined();
    expect(row?.steps.map((step) => [step.phase, step.outcome])).toEqual([
      ['tunnel', 'success'],
      ['connect', 'success']
    ]);
  });

  it('an owner that fails while a joined caller connects: the row says the open worked', async () => {
    const contexts = contextsOf(NO_TUNNEL);
    const at = target();
    // The first caller owns the row and asks for a database that does not exist; the second
    // joins it and opens the real one. The generation is online, and so the row says success.
    const missing = rejection(
      withAttemptScope(scope('q1'), () => contexts.openDataClient(at, 'no_such_db', undefined))
    );
    const opened = withAttemptScope(scope('q2'), () =>
      contexts.openDataClient(at, FIXTURE_DATABASE, undefined)
    );
    expect((await missing).message).toContain('does not exist');
    (await opened).end();
    expect(
      rowsOf(at.connectionId).map((row) => [row.action, row.state, row.parentOperationId])
    ).toEqual([['open', 'success', 'q1']]);
  });

  it('after the backends end, a metadata read gets a new client and its reconnect row', async () => {
    const contexts = contextsOf(NO_TUNNEL);
    const at = target();
    const one = (client: pg.Client) => client.query("SELECT 'one' AS v").then((r) => r.rows[0]?.v);
    expect(await contexts.withMetadataClient(at, FIXTURE_DATABASE, undefined, one)).toBe('one');
    expect(await terminateBackends()).toBeGreaterThan(0);
    await Bun.sleep(300);
    const read = withAttemptScope(scope('q2'), () =>
      contexts.withMetadataClient(at, FIXTURE_DATABASE, undefined, one)
    );
    expect(await read).toBe('one');
    expect(rowsOf(at.connectionId).map((row) => [row.action, row.parentOperationId])).toEqual([
      ['open', null],
      ['reconnect', 'q2']
    ]);
  });

  it('after the backends end, a lease gets a new data client and a new control client', async () => {
    const leases = new PostgresqlLeases(contextsOf(NO_TUNNEL));
    const at = target();
    const first = await leases.acquire(at, FIXTURE_DATABASE);
    // The control client opens with the first lease; a command waits for it.
    expect(await first.control(async (control) => (await control.query('SELECT 1')).rowCount)).toBe(
      1
    );
    first.release(true);
    expect(await terminateBackends()).toBeGreaterThan(0);
    await Bun.sleep(300);
    const second = await leases.acquire(at, FIXTURE_DATABASE);
    try {
      expect((await second.client.query("SELECT 'two' AS v")).rows[0]?.v).toBe('two');
      // A Stop's command runs on a control client whose connection is alive.
      expect(
        await second.control(
          async (control) => (await control.query("SELECT 'three' AS v")).rows[0]
        )
      ).toEqual({ v: 'three' });
    } finally {
      second.release(true);
      leases.closeAll();
    }
  });
});
