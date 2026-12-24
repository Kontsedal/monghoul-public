/**
 * The PostgreSQL harness's driver cycle: connect, read, write, roll back and cancel through the
 * app's adapters, against a server that the environment names. It also commits a write through
 * the app's write executor (an INSERT of a row of its own and its DELETE, so no seeded row changes
 * or moves) and applies a grid change through the mutation executor (`gridChecks.ts`).
 *
 *   HARNESS_POSTGRESQL_HOST      default 127.0.0.1
 *   HARNESS_POSTGRESQL_PORT      default 25433 (the fixture's PostgreSQL 18)
 *   HARNESS_POSTGRESQL_DATABASE  default monghoul_provider_test
 *   HARNESS_POSTGRESQL_USER      required: the fixture's writer role, `monghoul_writer`
 *   HARNESS_POSTGRESQL_PASSWORD  required: that role's password. The binary holds no default
 *                                password, so the smoke's credential scan stays true for it too
 *   HARNESS_POSTGRESQL_CA        a CA file: the connection then uses verify-full TLS for HARNESS_POSTGRESQL_HOST
 *   HARNESS_POSTGRESQL_REQUIRED  1: a server that does not answer fails the run; else the cycle is skipped
 *
 * The server needs the fixture's seed (`tests/fixtures/postgresql/seed.sql`). The harness prints
 * no URL and no password.
 */
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { SSHTunnelService } from '../../../src/sidecar/platform/sshTunnelService';
import { PostgresqlContexts } from '../../../src/sidecar/providers/postgresql/client/postgresqlContexts';
import {
  openCursor,
  runWriteCollector
} from '../../../src/sidecar/providers/postgresql/client/postgresqlDriver';
import { PostgresqlLeases } from '../../../src/sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresTlsOptions } from '../../../src/sidecar/providers/postgresql/client/postgresqlTls';
import {
  beginRunSession,
  cancelRun,
  runLabelOf
} from '../../../src/sidecar/providers/postgresql/run/postgresqlRunIdentity';
import { PostgresqlWrites } from '../../../src/sidecar/providers/postgresql/writes/postgresqlWrites';
import { gridApplyCycle } from './gridChecks';

type Check = (group: string, name: string, body: () => Promise<unknown>) => Promise<void>;

function settings(env: Record<string, string | undefined>): pg.ClientConfig | string {
  if (!env['HARNESS_POSTGRESQL_USER'] || !env['HARNESS_POSTGRESQL_PASSWORD']) {
    return 'HARNESS_POSTGRESQL_USER and HARNESS_POSTGRESQL_PASSWORD are not set';
  }
  const host = env['HARNESS_POSTGRESQL_HOST'] ?? '127.0.0.1';
  const ca = env['HARNESS_POSTGRESQL_CA'];
  return {
    host,
    port: Number(env['HARNESS_POSTGRESQL_PORT'] ?? 25433),
    database: env['HARNESS_POSTGRESQL_DATABASE'] ?? 'monghoul_provider_test',
    user: env['HARNESS_POSTGRESQL_USER'],
    password: env['HARNESS_POSTGRESQL_PASSWORD'],
    ssl: ca
      ? postgresTlsOptions({
          mode: 'verify-full',
          savedHost: host,
          caPem: readFileSync(ca, 'utf8')
        })
      : false,
    connectionTimeoutMillis: 5000
  };
}

function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: ${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`);
  }
}

/** Runs the cycle. Answers false when the server was absent and not required. */
export async function driverChecks(
  check: Check,
  info: (line: string) => void,
  env: Record<string, string | undefined> = process.env
): Promise<boolean> {
  const config = settings(env);
  const client = typeof config === 'string' ? undefined : new pg.Client(config);
  const control = typeof config === 'string' ? undefined : new pg.Client(config);
  try {
    if (!client || !control) throw new Error(config as string);
    await client.connect();
    await control.connect();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const where = typeof config === 'string' ? 'the settings' : `${config.host}:${config.port}`;
    if (env['HARNESS_POSTGRESQL_REQUIRED'] === '1') {
      await check('driver', 'connect', () => Promise.reject(new Error(reason)));
    } else {
      info(`INFO [driver] skipped: no server at ${where} (${reason})`);
    }
    return false;
  }
  /** Runs `body` and rolls back whatever transaction it leaves open. */
  const inRun = (body: () => Promise<unknown>) => async () => {
    try {
      return await body();
    } finally {
      await client.query('ROLLBACK').catch(() => {});
    }
  };
  try {
    await check('driver', 'connect', async () => {
      const { rows } = await client.query(
        `SELECT current_setting('server_version') AS version,
                (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS tls`
      );
      return rows[0];
    });
    await check(
      'driver',
      'read exact values and the fields of zero rows',
      inRun(async () => {
        await client.query('BEGIN READ ONLY');
        await beginRunSession(client, runLabelOf('harness-read'));
        const cursor = openCursor(
          client,
          `SELECT 9223372036854775807::int8 AS a, 12345678901234567890.123456789012345678 AS a,
                '{"id": 12345678901234567890123}'::json AS j, '\\xdeadbeef00'::bytea AS b,
                '1 day'::interval AS i`
        );
        const { rows, fields } = await cursor.readBatch(5);
        await cursor.close();
        const empty = openCursor(client, 'SELECT 1::int8 AS id, 2 AS id WHERE false');
        const none = await empty.readBatch(5);
        await empty.close();
        await client.query('ROLLBACK');
        expectEqual(
          rows,
          [
            [
              '9223372036854775807',
              '12345678901234567890.123456789012345678',
              '{"id": 12345678901234567890123}',
              '\\xdeadbeef00',
              'P1D'
            ]
          ],
          'values'
        );
        expectEqual(
          fields.map((field) => field.name),
          ['a', 'a', 'j', 'b', 'i'],
          'fields'
        );
        expectEqual(
          [none.rows, none.fields.map((field) => field.name)],
          [[], ['id', 'id']],
          'zero rows'
        );
      })
    );
    await check(
      'driver',
      'write a bounded RETURNING, then roll back',
      inRun(async () => {
        const before = (await client.query('SELECT sum(v)::text AS s FROM write_target')).rows[0].s;
        await client.query('BEGIN');
        const update = await runWriteCollector(
          client,
          'UPDATE write_target SET v = v + 1 RETURNING id',
          [],
          10
        );
        await client.query('ROLLBACK');
        const after = (await client.query('SELECT sum(v)::text AS s FROM write_target')).rows[0].s;
        expectEqual(
          [
            update.command,
            update.rowCount,
            update.rows.length,
            update.returnedRows,
            update.driverRows
          ],
          ['UPDATE', 50000, 10, 50000, 0],
          'collector'
        );
        expectEqual(after, before, 'rolled back');
        return { returned: update.returnedRows, kept: update.rows.length };
      })
    );
    // The connect step above has thrown for settings that are a reason, not a configuration.
    const db = config as pg.ClientConfig;
    const contexts = new PostgresqlContexts(new SSHTunnelService());
    const writes = new PostgresqlWrites(new PostgresqlLeases(contexts));
    const ca = env['HARNESS_POSTGRESQL_CA'];
    const target = {
      connectionId: 'harness-write',
      revision: 1,
      config: {
        version: 1 as const,
        host: db.host ?? '127.0.0.1',
        port: db.port ?? 25433,
        database: db.database ?? 'monghoul_provider_test',
        username: db.user ?? '',
        tls: ca ? { mode: 'verify-full' as const, caPath: ca } : { mode: 'disable' as const },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write' as const
      },
      password: typeof db.password === 'string' ? db.password : undefined,
      sshPassword: undefined
    };
    try {
      await check('driver', 'commit a write once through the write executor', async () => {
        /** The receipt's phases, as the receipt store would record them. */
        const write = async (operationId: string, command: string, text: string) => {
          const phases: string[] = [];
          const result = await writes.run({
            operationId,
            requestDigest: 'harness',
            target,
            database: target.config.database,
            schema: 'public',
            text,
            statementClass: 'dml',
            command,
            resultLimit: 10,
            deadlineAt: Date.now() + 30_000,
            signal: new AbortController().signal,
            receipt: {
              markExecuting: () => phases.push('executing') > 0,
              markCommitPending: () => phases.push('commit-pending') > 0,
              settle: (outcome) => phases.push(outcome) > 0
            }
          });
          return { result, phases };
        };
        // A row of its own: an UPDATE of a seeded row moves it to the end of the heap, and the
        // driver contract reads the seed in its stored order.
        const count = async () =>
          (await client.query('SELECT count(*)::int AS n FROM write_target WHERE id = 999001'))
            .rows[0].n;
        const up = await write(
          'harness-write-up',
          'INSERT',
          "INSERT INTO write_target (id, v, pad) VALUES (999001, 1, 'harness') RETURNING id"
        );
        const after = await count();
        const down = await write(
          'harness-write-down',
          'DELETE',
          'DELETE FROM write_target WHERE id = 999001'
        );
        expectEqual(
          [up.result.writeOutcome, up.result.affectedRows, up.phases],
          ['committed', '1', ['executing', 'commit-pending', 'committed']],
          'commit'
        );
        expectEqual([after, await count()], [1, 0], 'committed once, then removed');
        expectEqual(down.result.writeOutcome, 'committed', 'inverse');
        return { outcome: up.result.writeOutcome, affected: up.result.affectedRows };
      });
      await check('driver', 'apply a grid change through the mutation executor', () =>
        gridApplyCycle(client, writes, target)
      );
    } finally {
      await contexts.closeAll();
    }
    await check(
      'driver',
      'cancel a sleeping run from a control client',
      inRun(async () => {
        await client.query('BEGIN');
        const identity = await beginRunSession(client, runLabelOf('harness-cancel'));
        const started = performance.now();
        const sleeping = client.query('SELECT pg_sleep(30)').then(
          () => 'finished',
          (error: pg.DatabaseError) => error.code
        );
        // A cancel that reaches an idle backend is dropped, so wait until it runs the sleep.
        for (let poll = 0; poll < 250; poll++) {
          const { rows } = await control.query(
            'SELECT state FROM pg_stat_activity WHERE pid = $1',
            [identity.pid]
          );
          if (rows[0]?.state === 'active') break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const signal = await cancelRun(control, identity);
        const code = await sleeping;
        await client.query('ROLLBACK');
        expectEqual([signal, code], ['signal-sent', '57014'], 'cancel');
        expectEqual((await client.query('SELECT 1 AS n')).rows, [{ n: 1 }], 'next query');
        return { ms: Math.round(performance.now() - started) };
      })
    );
    return true;
  } finally {
    await client.end().catch(() => {});
    await control.end().catch(() => {});
  }
}
