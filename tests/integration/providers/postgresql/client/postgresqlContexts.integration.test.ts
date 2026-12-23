import { afterEach, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import {
  clientConfigOf,
  METADATA_CLIENTS_PER_DATABASE,
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  FIXTURE_SSH,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';
import pg from 'pg';

/**
 * The PostgreSQL contexts of a profile generation on the fixture: metadata clients, the shared
 * tunnel, the floor of an edit, and the limits.
 */

const up = await postgresFixtureUp();
const tunnels = new SSHTunnelService();
const opened: PostgresqlContexts[] = [];
afterEach(async () => {
  for (const contexts of opened.splice(0)) await contexts.closeAll();
  await tunnels.closeAllTunnels();
});

function contexts(statuses: Array<[string, boolean]> = [], idleMs?: number): PostgresqlContexts {
  const made = new PostgresqlContexts(tunnels, (id, open) => statuses.push([id, open]), idleMs);
  opened.push(made);
  return made;
}

function target(over: Partial<PostgresqlConfig> = {}, revision = 1): PostgresqlTarget {
  return {
    connectionId: 'pg-1',
    revision,
    config: {
      version: 1,
      host: fixtureHost(),
      port: FIXTURE_SERVERS.pg18.port,
      database: FIXTURE_DATABASE,
      username: FIXTURE_ROLES.reader.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 60_000,
      resultCap: 1000,
      accessMode: 'read-write',
      ...over
    },
    password: FIXTURE_ROLES.reader.password,
    sshPassword: undefined
  };
}

async function sshTarget(): Promise<PostgresqlTarget> {
  const base = target({
    host: 'postgres18',
    port: 5432,
    ssh: {
      host: fixtureHost(),
      port: FIXTURE_SSH.port,
      username: FIXTURE_SSH.username,
      authMethod: 'password',
      hostKey: await offeredHostKey(FIXTURE_SSH.port)
    }
  });
  return { ...base, sshPassword: FIXTURE_SSH.password };
}

const CA = join(REPO_ROOT, 'docker/postgresql/certs/ca.crt');

const SELECT_ONE = async (client: { query: (sql: string) => Promise<{ rows: unknown[] }> }) =>
  (await client.query('SELECT 1 AS one')).rows[0];

describe.skipIf(!up)('PostgresqlContexts', () => {
  it('opens a generation on a read, says so, and closes it', async () => {
    const statuses: Array<[string, boolean]> = [];
    const made = contexts(statuses);
    expect(
      await made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE)
    ).toEqual({ one: '1' });
    expect([made.isOpen('pg-1'), made.openIds()]).toEqual([true, ['pg-1']]);
    await made.close('pg-1');
    expect(made.isOpen('pg-1')).toBe(false);
    expect(statuses).toEqual([
      ['pg-1', true],
      ['pg-1', false]
    ]);
  });

  it('a metadata statement runs under the smaller of the query timeout and 30 s', async () => {
    const made = contexts();
    const long = await made.withMetadataClient(
      target(),
      FIXTURE_DATABASE,
      undefined,
      async (client) => (await client.query('SHOW statement_timeout')).rows[0]
    );
    expect(long).toEqual({ statement_timeout: '30s' });
    await made.close('pg-1');
    const short = await made.withMetadataClient(
      target({ queryTimeoutMs: 5000 }, 2),
      FIXTURE_DATABASE,
      undefined,
      async (client) => (await client.query('SHOW statement_timeout')).rows[0]
    );
    expect(short).toEqual({ statement_timeout: '5s' });
  });

  it('onClient runs once with the client in hand, before the transaction begins', async () => {
    const made = contexts();
    const seen: string[] = [];
    await made.withMetadataClient(
      target(),
      FIXTURE_DATABASE,
      undefined,
      async () => {
        seen.push('read');
      },
      {
        onClient: () => seen.push('client'),
        mark: (sql) => {
          seen.push(sql);
          return sql;
        }
      }
    );
    expect(seen.slice(0, 2)).toEqual(['client', 'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY']);
    expect(seen.filter((each) => each === 'client')).toHaveLength(1);
  });

  it('a metadata read cannot write, and the next read works', async () => {
    const made = contexts();
    const error = await rejection<{ code?: string }>(
      made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, (client) =>
        client.query('CREATE TEMP TABLE sa_s05_probe (id integer)')
      )
    );
    // read_only_sql_transaction
    expect(error.code).toBe('25006');
    expect(
      await made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE)
    ).toBeDefined();
  });

  it('runs at most two clients of a database at once; a third caller waits', async () => {
    const made = contexts();
    let running = 0;
    let most = 0;
    const read = async (client: { query: (sql: string) => Promise<unknown> }) => {
      running++;
      most = Math.max(most, running);
      await client.query('SELECT pg_sleep(0.2)');
      running--;
    };
    await Promise.all(
      Array.from({ length: 5 }, () =>
        made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, read)
      )
    );
    // The number itself, not the constant: a third client is the fault.
    expect([most, METADATA_CLIENTS_PER_DATABASE]).toEqual([2, 2]);
  });

  it('an edit refuses a caller of the old revision, and a late completion of it', async () => {
    const made = contexts();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const late = made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, async (client) => {
      await gate;
      return SELECT_ONE(client);
    });
    await Bun.sleep(100);
    made.raiseFloor('pg-1', 2);
    release();
    expect(await rejection(late)).toBeInstanceOf(StaleProfileRevisionError);
    expect(
      await rejection(made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE))
    ).toBeInstanceOf(StaleProfileRevisionError);
    // The new revision reads.
    expect(
      await made.withMetadataClient(target({}, 2), FIXTURE_DATABASE, undefined, SELECT_ONE)
    ).toEqual({ one: '1' });
  });

  it('a target of another client key opens a new generation before the floor rises', async () => {
    const made = contexts();
    const old = await made.openDataClient(target(), FIXTURE_DATABASE, undefined);
    // The edit committed another user at revision 2, and the floor has not risen yet.
    const admin: PostgresqlTarget = {
      ...target({ username: FIXTURE_ROLES.admin.user }, 2),
      password: FIXTURE_ROLES.admin.password
    };
    const fresh = await made.openDataClient(admin, FIXTURE_DATABASE, undefined);
    expect(fresh.generation).not.toBe(old.generation);
    expect(old.closing).toBe(true);
    const { rows } = await fresh.client.query('SELECT current_user AS who');
    expect(rows[0]?.who).toBe(FIXTURE_ROLES.admin.user);
    old.end();
    // A caller that read revision 1 does not replace the newer generation.
    expect(
      await rejection(made.openDataClient(target(), FIXTURE_DATABASE, undefined))
    ).toBeInstanceOf(StaleProfileRevisionError);
    // A policy edit (the same client key at a later revision) keeps the generation.
    const policy = await made.openDataClient(
      { ...admin, revision: 3, config: { ...admin.config, accessMode: 'read-only' } },
      FIXTURE_DATABASE,
      undefined
    );
    expect(policy.generation).toBe(fresh.generation);
    fresh.end();
    policy.end();
  });

  it('an edit closes an older generation only', async () => {
    const made = contexts();
    await made.withMetadataClient(target({}, 2), FIXTURE_DATABASE, undefined, SELECT_ONE);
    await made.close('pg-1', 2);
    expect(made.isOpen('pg-1')).toBe(true);
    await made.close('pg-1', 3);
    expect(made.isOpen('pg-1')).toBe(false);
  });

  it('a caller that waits while an edit closes its generation reads on a new one', async () => {
    const made = contexts();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hold = (client: Parameters<typeof SELECT_ONE>[0]) => gate.then(() => SELECT_ONE(client));
    const first = made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, hold);
    const second = made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, hold);
    await Bun.sleep(300);
    const third = made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE);
    await Bun.sleep(50);
    // An edit's close while the third caller waits for a slot. The floor stays, so the third
    // caller's revision is still current.
    await made.close('pg-1', 2);
    release();
    expect(await Promise.all([first, second, third])).toEqual([
      { one: '1' },
      { one: '1' },
      { one: '1' }
    ]);
    // The third read opened the profile's current generation.
    expect(made.isOpen('pg-1')).toBe(true);
  });

  it('a caller that waits while a disconnect closes its generation rejects', async () => {
    const made = contexts();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hold = (client: Parameters<typeof SELECT_ONE>[0]) => gate.then(() => SELECT_ONE(client));
    const first = made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, hold);
    const second = made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, hold);
    await Bun.sleep(300);
    const third = rejection<Error>(
      made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE)
    );
    await Bun.sleep(50);
    await made.close('pg-1');
    release();
    expect(await Promise.all([first, second])).toEqual([{ one: '1' }, { one: '1' }]);
    expect((await third).message).toBe(CONNECTION_CANCELLED);
    // No read opened the profile again after the disconnect.
    expect(made.isOpen('pg-1')).toBe(false);
  });

  it('a delete refuses the profile until allowed again', async () => {
    const made = contexts();
    made.refuse('pg-1');
    expect(
      await rejection(made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE))
    ).toBeInstanceOf(StaleProfileRevisionError);
    made.allow('pg-1');
    expect(
      await made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, SELECT_ONE)
    ).toEqual({ one: '1' });
  });

  it('one tunnel serves the generation; a cancelled read keeps it; it closes after the last release', async () => {
    const made = contexts();
    const ssh = await sshTarget();
    const controller = new AbortController();
    const cancelled = made.withMetadataClient(
      ssh,
      FIXTURE_DATABASE,
      controller.signal,
      async (client) => client.query('SELECT pg_sleep(5)')
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = made.withMetadataClient(ssh, FIXTURE_DATABASE, undefined, async (client) => {
      await gate;
      return SELECT_ONE(client);
    });
    await Bun.sleep(300);
    expect(tunnels.getActiveTunnelCount()).toBe(1);
    controller.abort(new Error('stopped'));
    expect((await rejection<Error>(cancelled)).message).toBe('stopped');
    expect(tunnels.getActiveTunnelCount()).toBe(1);
    // A close waits for the busy client before the tunnel goes.
    await made.close('pg-1');
    expect(tunnels.getActiveTunnelCount()).toBe(1);
    release();
    expect(await busy).toEqual({ one: '1' });
    await Bun.sleep(100);
    expect(tunnels.getActiveTunnelCount()).toBe(0);
  });

  it('an idle client closes after the idle time', async () => {
    const made = contexts([], 150);
    const pid = async (client: {
      query: (sql: string) => Promise<{ rows: Array<{ pid: number }> }>;
    }) => (await client.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    const first = await made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, pid);
    // At once: the same client.
    expect(await made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, pid)).toBe(first);
    await Bun.sleep(400);
    // After the idle time: a new client.
    expect(await made.withMetadataClient(target(), FIXTURE_DATABASE, undefined, pid)).not.toBe(
      first
    );
  });
});

describe.skipIf(!up)('channel binding', () => {
  /** The SASL mechanism a client of `clientConfigOf` chooses at its initial response. */
  async function mechanismOf(tls: PostgresqlConfig['tls']): Promise<string> {
    const client = new pg.Client(await clientConfigOf(target({ tls }), null, FIXTURE_DATABASE));
    const connection = (
      client as unknown as { connection: Record<string, (...args: unknown[]) => void> }
    ).connection;
    let chosen = '';
    const send = connection['sendSASLInitialResponseMessage']!.bind(connection);
    connection['sendSASLInitialResponseMessage'] = (mechanism: unknown, response: unknown) => {
      chosen = String(mechanism);
      send(mechanism, response);
    };
    try {
      await client.connect();
    } finally {
      await client.end().catch(() => {});
    }
    return chosen;
  }

  it('a client binds over TLS, and uses plain SCRAM over plain TCP', async () => {
    expect(await mechanismOf({ mode: 'verify-full', caPath: CA })).toBe('SCRAM-SHA-256-PLUS');
    expect(await mechanismOf({ mode: 'require' })).toBe('SCRAM-SHA-256-PLUS');
    expect(await mechanismOf({ mode: 'disable' })).toBe('SCRAM-SHA-256');
  });
});
