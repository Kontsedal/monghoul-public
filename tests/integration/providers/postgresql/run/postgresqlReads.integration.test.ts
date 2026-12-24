import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import {
  actualRowsOf,
  EXPLAIN_ANALYZE_PREFIX,
  isAnalyzed,
  planNodes,
  planScan,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import {
  isCutCell,
  type SqlResult,
  sqlValueBytes,
  type TabularPayload,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import {
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { PostgresqlLeases } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresqlResultSchema } from '@sidecar/providers/postgresql/contract/postgresqlResult';
import {
  type PostgresqlReadRun,
  PostgresqlReads,
  PostgresqlRunStopped
} from '@sidecar/providers/postgresql/run/postgresqlReads';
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
 * The read executor over the fixture. The values come from SQL literals and generated series. The
 * two functions the cases need (a notice and a write in a SELECT) are made here by the admin role
 * in the schema `sb_reads`, so the fixture keeps its seed.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;
const tunnels = new SSHTunnelService();
const made: PostgresqlContexts[] = [];
/** A database whose default turns `standard_conforming_strings` off. */
const SCS_OFF = 'monghoul_scs_off';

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

beforeAll(async () => {
  if (!up) return;
  for (const server of ['pg15', 'pg18'] as const) {
    await admin(server, async (client) => {
      await client.query('CREATE SCHEMA IF NOT EXISTS sb_reads');
      await client.query(`CREATE OR REPLACE FUNCTION sb_reads.noisy() RETURNS integer LANGUAGE plpgsql
        AS $$ BEGIN RAISE NOTICE 'hello %', 1; RAISE WARNING 'careful'; RETURN 1; END $$`);
      await client.query(`CREATE OR REPLACE FUNCTION sb_reads.writes() RETURNS integer LANGUAGE sql
        SECURITY DEFINER AS $$ INSERT INTO public.commit_log (id) VALUES ('sb-reads-never') RETURNING 1 $$`);
      await client.query(`CREATE OR REPLACE FUNCTION sb_reads.loud() RETURNS integer LANGUAGE plpgsql
        AS $$ BEGIN FOR i IN 1..100 LOOP RAISE NOTICE '%', repeat('n', 4000); END LOOP; RETURN 1; END $$`);
      await client.query(`CREATE OR REPLACE FUNCTION sb_reads.prep() RETURNS integer LANGUAGE plpgsql
        AS $$ BEGIN EXECUTE 'PREPARE sb_reads_p AS SELECT 1'; RETURN 1; END $$`);
      await client.query(`CREATE OR REPLACE FUNCTION sb_reads.flood(n integer, size integer)
        RETURNS integer LANGUAGE plpgsql
        AS $$ BEGIN FOR i IN 1..n LOOP RAISE NOTICE '%', repeat('f', size); END LOOP; RETURN n; END $$`);
      await client.query('GRANT USAGE ON SCHEMA sb_reads TO PUBLIC');
      await client.query(`CREATE OR REPLACE FUNCTION sb_reads.planted_eq(oid, oid) RETURNS boolean
        LANGUAGE plpgsql AS $$ BEGIN RAISE NOTICE 'planted operator ran'; RETURN $1 OPERATOR(pg_catalog.=) $2; END $$`);
      await client.query(`DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_operator o JOIN pg_namespace n ON n.oid = o.oprnamespace
                          WHERE n.nspname = 'sb_reads' AND o.oprname = '=') THEN
            CREATE OPERATOR sb_reads.= (LEFTARG = oid, RIGHTARG = oid, FUNCTION = sb_reads.planted_eq);
          END IF;
        END $$`);
      await client.query('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sb_reads TO PUBLIC');
      const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        SCS_OFF
      ]);
      if (rows.length === 0) await client.query(`CREATE DATABASE ${SCS_OFF}`);
      await client.query(`ALTER DATABASE ${SCS_OFF} SET standard_conforming_strings = off`);
    });
  }
});

afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await Bun.sleep(50);
  await tunnels.closeAllTunnels();
});

afterAll(async () => {
  await tunnels.closeAllTunnels();
  if (!up) return;
  // The fixture is shared: the catalog cases list its schemas and databases exactly.
  for (const server of ['pg15', 'pg18'] as const) {
    await admin(server, async (client) => {
      await client.query('DROP SCHEMA IF EXISTS sb_reads CASCADE');
      await client.query(`DROP DATABASE IF EXISTS ${SCS_OFF} WITH (FORCE)`);
    });
  }
});

function target(
  server: FixtureServer = 'pg18',
  over: Partial<PostgresqlConfig> = {}
): PostgresqlTarget {
  return {
    connectionId: `pg-reads-${server}`,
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

function setup() {
  const contexts = new PostgresqlContexts(tunnels);
  made.push(contexts);
  const leases = new PostgresqlLeases(contexts);
  return { contexts, leases, reads: new PostgresqlReads(leases) };
}

let operations = 0;

function readRun(
  text: string,
  over: Partial<PostgresqlReadRun> & { server?: FixtureServer } = {}
): PostgresqlReadRun {
  const { server, ...rest } = over;
  return {
    operationId: `op-reads-${++operations}`,
    requestDigest: 'digest',
    target: target(server),
    database: FIXTURE_DATABASE,
    schema: null,
    text,
    mode: /^\s*SHOW\b/i.test(text) ? 'show' : 'cursor',
    command: /^\s*SHOW\b/i.test(text) ? 'SHOW' : /^\s*EXPLAIN\b/i.test(text) ? 'EXPLAIN' : 'SELECT',
    resultLimit: 1000,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    ...rest
  };
}

function rowsOf(result: SqlResult): TabularPayload {
  expect(result.status).toBe('success');
  expect(postgresqlResultSchema.safeParse(result).success).toBe(true);
  return tabularOf(result)!;
}

/** The advisory locks of `key` on the server, seen by the admin role. */
async function advisoryHeld(server: 'pg15' | 'pg18', key: number): Promise<number> {
  return admin(server, async (client) => {
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = $1",
      [key]
    );
    return rows[0].n as number;
  });
}

describe.skipIf(!up)('values and columns', () => {
  for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
    it(`${server}: every value is the server's exact text, and NULL is null`, async () => {
      const { reads } = setup();
      const result = await reads.run(
        readRun(
          `SELECT 9223372036854775807::int8 AS a, (-9223372036854775808)::int8 AS b,
                  1234567890.123456789012345678901234567890::numeric AS c, 'NaN'::float8 AS d,
                  '-Infinity'::float8 AS e, NULL::text AS f, ''::text AS g, 'null'::text AS h,
                  true AS i, '00000000-0000-0000-0000-00000000002a'::uuid AS j,
                  '{"big": 123456789012345678901234567890}'::json AS k,
                  '{{1,NULL},{3,4}}'::int[] AS l, '\\x00ff'::bytea AS m, 'infinity'::timestamp AS n,
                  '0044-03-15 BC'::date AS o, interval '1 day 02:03:04.5' AS p,
                  '2026-10-21 12:34:56.123456+03'::timestamptz AS q, ROW(1, 'a b') AS r`,
          { server }
        )
      );
      const payload = rowsOf(result);
      expect(payload.rows).toEqual([
        [
          '9223372036854775807',
          '-9223372036854775808',
          '1234567890.123456789012345678901234567890',
          'NaN',
          '-Infinity',
          null,
          '',
          'null',
          't',
          '00000000-0000-0000-0000-00000000002a',
          '{"big": 123456789012345678901234567890}',
          '{{1,NULL},{3,4}}',
          '\\x00ff',
          'infinity',
          '0044-03-15 BC',
          'P1DT2H3M4.5S',
          '2026-10-21 09:34:56.123456+00',
          '(1,"a b")'
        ]
      ]);
      expect(payload.columns.map((c) => [c.typeName, c.category])).toEqual([
        ['int8', 'integer'],
        ['int8', 'integer'],
        ['numeric', 'decimal'],
        ['float8', 'float'],
        ['float8', 'float'],
        ['text', 'text'],
        ['text', 'text'],
        ['text', 'text'],
        ['bool', 'boolean'],
        ['uuid', 'other'],
        ['json', 'json'],
        ['_int4', 'array'],
        ['bytea', 'binary'],
        ['timestamp', 'timestamp'],
        ['date', 'date'],
        ['interval', 'interval'],
        ['timestamptz', 'timestamp'],
        ['record', 'other']
      ]);
    });
  }

  it('a zero-row result keeps its columns, and two columns named id stay two', async () => {
    const { reads } = setup();
    const payload = rowsOf(await reads.run(readRun('SELECT 1 AS id, 2::int8 AS id WHERE false')));
    expect(payload.rows).toEqual([]);
    expect(payload.columns.map((c) => [c.id, c.name, c.typeName])).toEqual([
      ['c0', 'id', 'int4'],
      ['c1', 'id', 'int8']
    ]);
    expect(payload.completeness.reason).toBe('complete');
  });

  it('a column of a table has its source; a computed one has none', async () => {
    const { reads } = setup();
    const payload = rowsOf(
      await reads.run(readRun('SELECT id, id + 1 AS next FROM public.orders LIMIT 1'))
    );
    expect(payload.columns[0]!.source?.attributeNumber).toBe(1);
    expect(payload.columns[1]!.source).toBeUndefined();
  });
});

describe.skipIf(!up)('windows past the first row', () => {
  for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
    it(`${server}: windows of 25,000 rows are contiguous, the last one is complete`, async () => {
      const { reads } = setup();
      const text = 'SELECT g FROM generate_series(1, 25000) g ORDER BY g';
      for (const rowOffset of [1000, 2000]) {
        const result = await reads.run(readRun(text, { server, rowOffset }));
        const payload = rowsOf(result);
        expect(result.rowOffset).toBe(rowOffset);
        expect(payload.rows[0]).toEqual([String(rowOffset + 1)]);
        expect([payload.rows.length, payload.completeness.reason]).toEqual([1000, 'row-limit']);
      }
      const last = rowsOf(await reads.run(readRun(text, { server, rowOffset: 24_000 })));
      expect([last.rows.length, last.completeness.reason, last.rows.at(-1)]).toEqual([
        1000,
        'complete',
        ['25000']
      ]);
      const past = rowsOf(await reads.run(readRun(text, { server, rowOffset: 30_000 })));
      expect([past.rows.length, past.completeness.reason]).toEqual([0, 'complete']);
      // The connection went back to the pool: the next read runs.
      expect(rowsOf(await reads.run(readRun('SELECT 1', { server }))).rows).toEqual([['1']]);
    });
  }

  it('a window keeps $n values, a column source and a trailing semicolon', async () => {
    const { reads } = setup();
    const bound = rowsOf(
      await reads.run(
        readRun('SELECT g FROM generate_series(1, $1::int) g ORDER BY g;', {
          values: ['5000'],
          rowOffset: 4990
        })
      )
    );
    expect(bound.rows.map((row) => row[0])).toEqual(
      Array.from({ length: 10 }, (_, i) => String(4991 + i))
    );
    const sourced = rowsOf(
      await reads.run(readRun('SELECT id FROM public.orders ORDER BY id', { rowOffset: 1 }))
    );
    expect(sourced.columns[0]!.source?.attributeNumber).toBe(1);
  });

  it("an error of the DECLARE text points into the user's text", async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun('SELECT nosuchcolumn FROM public.orders', { rowOffset: 5 })
    );
    expect(result.status).toBe('error');
    // 0-based UTF-16: the column's first character, as the first window's error says.
    const first = await reads.run(readRun('SELECT nosuchcolumn FROM public.orders'));
    expect(result.error?.position).toBe(first.error?.position);
    expect(result.error?.position).toBe(7);
  });

  it('sends the setting, DECLARE, MOVE, the deadline left, then FETCH, in that order', async () => {
    const { leases } = setup();
    const sent: string[] = [];
    const recording = {
      acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
        const lease = await leases.acquire(t, d, s);
        const client = lease.client as pg.Client & { recorded?: boolean };
        if (!client.recorded) {
          client.recorded = true;
          const query = client.query.bind(client) as (...args: unknown[]) => unknown;
          (client as unknown as { query: (...args: unknown[]) => unknown }).query = (
            ...args: unknown[]
          ) => {
            const first = args[0];
            sent.push(
              typeof first === 'string' ? first : String((first as { text?: string }).text)
            );
            return query(...args);
          };
        }
        return lease;
      }
    } as unknown as PostgresqlLeases;
    const reads = new PostgresqlReads(recording);
    rowsOf(
      await reads.run(
        readRun('SELECT g FROM generate_series(1, 5000) g ORDER BY g', { rowOffset: 1000 })
      )
    );
    const at = (pattern: RegExp) => sent.findIndex((text) => pattern.test(text));
    const order = [
      at(/^SET LOCAL cursor_tuple_fraction = 1$/),
      at(/^DECLARE monghoul_page_\w+ NO SCROLL CURSOR FOR SELECT g/),
      at(/^MOVE FORWARD 1000 IN monghoul_page_/),
      at(/set_config\('statement_timeout', \$1, true\)$/),
      at(/^FETCH FORWARD 1001 FROM monghoul_page_/)
    ];
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it('a second statement in the text is refused in the DECLARE too', async () => {
    const { reads } = setup();
    const result = await reads.run(readRun('SELECT 1; SELECT 2', { rowOffset: 1 }));
    expect(result.status).toBe('error');
    expect(result.error?.message).toMatch(/multiple commands|prepared statement/i);
  });

  it('a window that does not start at a whole row is refused before any statement', async () => {
    const { reads } = setup();
    const result = await reads.run(readRun('SELECT 1', { rowOffset: 1.5 }));
    expect(result.status).toBe('error');
  });

  it('SHOW cuts its window in memory', async () => {
    const { reads } = setup();
    const all = rowsOf(await reads.run(readRun('SHOW ALL')));
    const later = rowsOf(await reads.run(readRun('SHOW ALL', { rowOffset: 3 })));
    // The names: a setting's value, such as application_name, can differ between runs.
    expect(later.rows[0]?.[0]).toEqual(all.rows[3]?.[0]);
    expect(later.rows.length).toBe(Math.min(all.rows.length - 3, 1000));
  });
});

describe.skipIf(!up)('caps and budgets', () => {
  it('1 000 rows of a cap of 1 000 are complete; 1 001 are row-limit with 1 000 kept', async () => {
    const { reads } = setup();
    const complete = rowsOf(await reads.run(readRun('SELECT g FROM generate_series(1, 1000) g')));
    expect([complete.rows.length, complete.completeness.reason]).toEqual([1000, 'complete']);
    const capped = rowsOf(await reads.run(readRun('SELECT g FROM generate_series(1, 1001) g')));
    expect([capped.rows.length, capped.completeness.reason]).toEqual([1000, 'row-limit']);
    expect(capped.rows.at(-1)).toEqual(['1000']);
    const big = rowsOf(
      await reads.run(readRun('SELECT g FROM generate_series(1, 10001) g', { resultLimit: 10_000 }))
    );
    expect([big.rows.length, big.completeness.reason]).toEqual([10_000, 'row-limit']);
  });

  it('a value over 1 MiB keeps its prefix at a character boundary', async () => {
    const { reads } = setup();
    const payload = rowsOf(await reads.run(readRun("SELECT repeat('é', 600000) AS v")));
    const cell = payload.rows[0]![0] as { kind: string; prefix: string; originalBytes: number };
    expect(cell.kind).toBe('truncated');
    expect(cell.originalBytes).toBe(1_200_000);
    expect(Buffer.byteLength(cell.prefix, 'utf8')).toBe(1024 * 1024);
    expect(cell.prefix).toBe('é'.repeat(524_288));
    expect(payload.completeness).toMatchObject({ valuesComplete: false, reason: 'value-limit' });
  });

  it("a bytea's size is its bytes, also when it is cut", async () => {
    const { reads } = setup();
    const payload = rowsOf(
      await reads.run(
        readRun("SELECT '\\x00ff'::bytea AS small, decode(repeat('ab', 600000), 'hex') AS big")
      )
    );
    const [small, big] = payload.columns;
    const [smallCell, bigCell] = payload.rows[0]!;
    expect(sqlValueBytes(small!, smallCell ?? null)).toBe(2);
    // The hex text of 600 000 bytes is over 1 MiB: the cell is cut.
    expect(isCutCell(bigCell)).toBe(true);
    expect(sqlValueBytes(big!, bigCell ?? null)).toBe(600_000);
  });

  it('a result over 8 MiB keeps the rows that fit and says byte-limit', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun("SELECT g, repeat('x', 100000) AS pad FROM generate_series(1, 100) g")
    );
    const payload = rowsOf(result);
    expect(payload.rows.length).toBeGreaterThan(70);
    expect(payload.rows.length).toBeLessThan(100);
    expect(payload.completeness.reason).toBe('byte-limit');
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(
      SQL_RESULT_PAYLOAD_BYTES
    );
  });
});

describe.skipIf(!up)('the whole envelope within 8 MiB', () => {
  it('rows near the budget and 100 notices of 4 KiB still fit: the fit counts the notices', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun(
        "SELECT g, repeat('x', 100000) AS pad, CASE WHEN g = 1 THEN sb_reads.loud() END AS l FROM generate_series(1, 100) g"
      )
    );
    const payload = rowsOf(result);
    expect(result.notices).toHaveLength(100);
    expect(payload.completeness.reason).toBe('byte-limit');
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(
      SQL_RESULT_PAYLOAD_BYTES
    );
  });
});

describe.skipIf(!up)('session state: PREPARE and locks', () => {
  it('a PREPARE inside a function does not reach the next run: DISCARD ALL clears it', async () => {
    const { reads } = setup();
    rowsOf(await reads.run(readRun('SELECT sb_reads.prep()')));
    const left = rowsOf(
      await reads.run(
        readRun("SELECT count(*)::text FROM pg_prepared_statements WHERE name = 'sb_reads_p'")
      )
    );
    expect(left.rows).toEqual([['0']]);
    rowsOf(await reads.run(readRun('SELECT sb_reads.prep()')));
  });

  it('through the pooler, the unlock inside the transaction frees a lock that DISCARD ALL cannot reach', async () => {
    // Another client takes the run's backend between its ROLLBACK and its DISCARD ALL, so the
    // DISCARD ALL runs on another backend.
    const other = new pg.Client(fixtureConfig('pgbouncer', 'reader'));
    await other.connect();
    other.on('error', () => {});
    try {
      const { leases } = setup();
      const hooked = {
        acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
          const lease = await leases.acquire(t, d, s);
          const client = lease.client as pg.Client & { hooked?: boolean };
          if (!client.hooked) {
            client.hooked = true;
            const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
            (client as unknown as { query: unknown }).query = (...args: unknown[]) => {
              const first = args[0] as { text?: string } | string;
              const text = typeof first === 'string' ? first : (first?.text ?? '');
              if (/^DISCARD ALL/.test(text.trim())) {
                return (async () => {
                  await other.query('BEGIN');
                  await other.query('SELECT 1');
                  const answer = await query(...args);
                  setTimeout(() => other.query('COMMIT').catch(() => {}), 100);
                  return answer;
                })();
              }
              return query(...args);
            };
          }
          return lease;
        }
      } as unknown as PostgresqlLeases;
      const reads = new PostgresqlReads(hooked);
      const key = 626_000 + Math.floor(Math.random() * 1000);
      rowsOf(
        await reads.run(
          readRun(`SELECT pg_advisory_lock(${key})`, {
            target: { ...target('pgbouncer'), connectionId: 'pg-reads-hooked' }
          })
        )
      );
      await Bun.sleep(300);
      expect(await advisoryHeld('pg18', key)).toBe(0);
    } finally {
      await other.end().catch(() => {});
    }
  });

  it('notices are bounded as they come: 2 000 of 100 KB keep 100 of 4 KiB', async () => {
    const { reads } = setup();
    const result = await reads.run(readRun('SELECT sb_reads.flood(2000, 100000)'));
    expect(rowsOf(result).rows).toEqual([['2000']]);
    expect(result.notices).toHaveLength(100);
    expect(result.noticesTruncated).toBe(true);
    for (const notice of result.notices!) {
      expect(Buffer.byteLength(notice.message, 'utf8')).toBe(4096);
    }
  });

  it('a lease error keeps its code: a server that refuses the connect is CONNECTION_REFUSED', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun('SELECT 1', { target: target('pg18', { host: '127.0.0.1', port: 1 }) })
    );
    expect(result.error).toMatchObject({ code: 'CONNECTION_REFUSED', retryable: true });
  });

  it('a run past its deadline before it starts is QUERY_TIMEOUT', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun('SELECT pg_sleep(1)', { deadlineAt: Date.now() - 1000 })
    );
    expect(result.error?.code).toBe('QUERY_TIMEOUT');
  });

  it('the idle-in-transaction timeout is 30 s inside a run', async () => {
    const { reads } = setup();
    const payload = rowsOf(
      await reads.run(readRun("SELECT current_setting('idle_in_transaction_session_timeout')"))
    );
    expect(payload.rows).toEqual([['30s']]);
  });

  it('a run leaves no notice listener on its client', async () => {
    const { reads, leases } = setup();
    await reads.run(readRun('SELECT sb_reads.noisy()'));
    await reads.run(readRun('SELECT 1'));
    const lease = await leases.acquire(target(), FIXTURE_DATABASE);
    expect(lease.client.listenerCount('notice')).toBe(0);
    lease.release(true);
  });

  it('a planted operator on the search path does not run inside the type lookup', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun("SELECT set_config('search_path', 'sb_reads, pg_catalog', true), 1::oid AS o")
    );
    rowsOf(result);
    expect((result.notices ?? []).some((n) => n.message === 'planted operator ran')).toBe(false);
  });

  it('a statement that changes client_encoding is refused, not read wrong', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun("SELECT set_config('client_encoding', 'LATIN1', true), 'é'")
    );
    expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', sqlState: '22021' });
    rowsOf(await reads.run(readRun("SELECT 'é'")));
  });
});

describe.skipIf(!up)('the transaction', () => {
  it('READ ONLY refuses a write inside a SELECT function', async () => {
    const { reads } = setup();
    const result = await reads.run(readRun('SELECT sb_reads.writes()'));
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', sqlState: '25006' });
    const left = await admin(
      'pg18',
      async (client) =>
        (
          await client.query(
            "SELECT count(*)::int AS n FROM public.commit_log WHERE id = 'sb-reads-never'"
          )
        ).rows[0].n
    );
    expect(left).toBe(0);
  });

  it('READ ONLY refuses the same write on a later window', async () => {
    const { reads } = setup();
    const result = await reads.run(
      readRun('SELECT sb_reads.writes() FROM generate_series(1,5)', { rowOffset: 2 })
    );
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', sqlState: '25006' });
    const left = await admin(
      'pg18',
      async (client) =>
        (
          await client.query(
            "SELECT count(*)::int AS n FROM public.commit_log WHERE id = 'sb-reads-never'"
          )
        ).rows[0].n
    );
    expect(left).toBe(0);
  });

  for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
    it(`${server}: a session advisory lock goes with the run, on success, on an error and on a timeout`, async () => {
      const { reads } = setup();
      const lockServer = server === 'pgbouncer' ? 'pg18' : server;
      const key = 424_240 + Math.floor(Math.random() * 1000);
      rowsOf(await reads.run(readRun(`SELECT pg_advisory_lock(${key})`, { server })));
      expect(await advisoryHeld(lockServer, key)).toBe(0);
      const failed = await reads.run(
        readRun(`SELECT pg_advisory_lock(${key + 1}), 1 / 0`, { server })
      );
      expect(failed.error?.sqlState).toBe('22012');
      expect(await advisoryHeld(lockServer, key + 1)).toBe(0);
      const slow = await reads.run(
        readRun(`SELECT pg_advisory_lock(${key + 2}), pg_sleep(5)`, {
          server,
          deadlineAt: Date.now() + 700
        })
      );
      expect(slow.error?.code).toBe('QUERY_TIMEOUT');
      expect(await advisoryHeld(lockServer, key + 2)).toBe(0);
    });
  }

  it('a session setting a SELECT changes is gone before the next lease (direct connection)', async () => {
    const { reads } = setup();
    rowsOf(await reads.run(readRun("SELECT set_config('work_mem', '77kB', false)")));
    const shown = rowsOf(await reads.run(readRun('SHOW work_mem')));
    expect(shown.rows[0]![0]).not.toBe('77kB');
  });

  for (const server of ['pg18', 'pgbouncer'] as const) {
    it(`${server}: every run has its own formats, whatever an earlier run set`, async () => {
      const { reads } = setup();
      rowsOf(
        await reads.run(
          readRun(
            "SELECT set_config('bytea_output', 'escape', false), set_config('TimeZone', 'Asia/Tokyo', false)",
            { server }
          )
        )
      );
      const payload = rowsOf(
        await reads.run(
          readRun(
            "SELECT '\\x01'::bytea, current_setting('TimeZone'), interval '90 minutes', current_setting('standard_conforming_strings')",
            { server }
          )
        )
      );
      expect(payload.rows).toEqual([['\\x01', 'UTC', 'PT1H30M', 'on']]);
    });
  }

  it('a database with standard_conforming_strings off still runs with it on', async () => {
    const { reads } = setup();
    const payload = rowsOf(
      await reads.run(
        readRun("SELECT current_setting('standard_conforming_strings'), 'a\\b' AS v", {
          database: SCS_OFF
        })
      )
    );
    expect(payload.rows).toEqual([['on', 'a\\b']]);
  });
});

describe.skipIf(!up)('SHOW, EXPLAIN and the search path', () => {
  it('SHOW answers one row through the extended protocol', async () => {
    const { reads } = setup();
    const payload = rowsOf(await reads.run(readRun('SHOW search_path')));
    expect(payload.columns.map((c) => c.name)).toEqual(['search_path']);
    expect(payload.rows).toHaveLength(1);
  });

  it('EXPLAIN answers its plan as rows, and EXPLAIN of a DELETE deletes nothing', async () => {
    const { reads } = setup();
    const plan = rowsOf(await reads.run(readRun('EXPLAIN SELECT * FROM public.orders')));
    expect(plan.columns.map((c) => c.name)).toEqual(['QUERY PLAN']);
    expect(plan.rows.length).toBeGreaterThan(0);
    const before = await admin(
      'pg18',
      async (c) => (await c.query('SELECT count(*)::int AS n FROM public.write_target')).rows[0].n
    );
    // EXPLAIN checks the rights of the statement it plans, so the writer role plans the DELETE.
    const writer = {
      ...target(),
      connectionId: 'pg-reads-writer',
      config: { ...target().config, username: FIXTURE_ROLES.writer.user },
      password: FIXTURE_ROLES.writer.password
    };
    rowsOf(await reads.run(readRun('EXPLAIN DELETE FROM public.write_target', { target: writer })));
    const after = await admin(
      'pg18',
      async (c) => (await c.query('SELECT count(*)::int AS n FROM public.write_target')).rows[0].n
    );
    expect(after).toBe(before);
  });

  it('a schema sets the search path: orders is sales.orders', async () => {
    const { reads } = setup();
    const sales = rowsOf(
      await reads.run(readRun('SELECT region FROM orders LIMIT 1', { schema: 'sales' }))
    );
    expect(sales.columns.map((c) => c.name)).toEqual(['region']);
    const quoted = rowsOf(await reads.run(readRun('SELECT * FROM "Orders"', { schema: 'MiXeD' })));
    expect(quoted.columns.map((c) => c.name)).toEqual(['id']);
  });
});

describe.skipIf(!up)('notices and errors', () => {
  it('keeps the notices a statement raises', async () => {
    const { reads } = setup();
    const result = await reads.run(readRun('SELECT sb_reads.noisy()'));
    expect(rowsOf(result).rows).toEqual([['1']]);
    expect(result.notices).toEqual([
      { severity: 'NOTICE', code: '00000', message: 'hello 1' },
      { severity: 'WARNING', code: '01000', message: 'careful' }
    ]);
  });

  it('a server error has its code, its SQLSTATE and its place as a UTF-16 offset', async () => {
    const { reads } = setup();
    const text = "SELECT '😀' AS e, x FROM no_such_table";
    const result = await reads.run(readRun(text));
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      sqlState: '42P01',
      retryable: false
    });
    expect(text.slice(result.error!.position!)).toStartWith('no_such_table');
    expect(postgresqlResultSchema.safeParse(result).success).toBe(true);
  });

  it('a failed run cleans up and gives its client back: the next run is on the same backend', async () => {
    const { reads, leases } = setup();
    const before = rowsOf(await reads.run(readRun('SELECT pg_backend_pid()'))).rows[0]![0];
    expect((await reads.run(readRun('SELECT 1 / 0'))).error?.sqlState).toBe('22012');
    const after = rowsOf(await reads.run(readRun('SELECT pg_backend_pid()'))).rows[0]![0];
    expect(after).toBe(before);
    expect(leases.openClients(target().connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
  });

  it('an idle client the server ended leaves its list, so the next run works on a new backend', async () => {
    const { reads } = setup();
    const pid = rowsOf(await reads.run(readRun('SELECT pg_backend_pid()'))).rows[0]![0];
    await admin('pg18', (client) => client.query('SELECT pg_terminate_backend($1)', [Number(pid)]));
    await Bun.sleep(200);
    const next = await reads.run(readRun('SELECT pg_backend_pid()'));
    expect(next.error).toBeUndefined();
    expect(rowsOf(next).rows[0]![0]).not.toBe(pid);
  });

  it('a lock wait stops at the lock timeout', async () => {
    const { reads } = setup();
    const holder = new pg.Client(fixtureConfig('pg18', 'admin'));
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE public.orders IN ACCESS EXCLUSIVE MODE');
      const started = Date.now();
      const result = await reads.run(readRun('SELECT * FROM public.orders'));
      expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', sqlState: '55P03' });
      expect(Date.now() - started).toBeLessThan(9000);
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end();
    }
  });
});

describe.skipIf(!up)('stops and timeouts', () => {
  it('a stop before the run settles not-dispatched and holds nothing', async () => {
    const { reads, leases } = setup();
    const abort = new AbortController();
    abort.abort(new PostgresqlRunStopped('user'));
    const result = await reads.run(readRun('SELECT 1', { signal: abort.signal }));
    expect(result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'not-dispatched' }
    });
    expect(leases.openClients(target().connectionId)).toEqual({});
  });

  it('a stop while the statement runs cancels it on the server; the next run works', async () => {
    const { reads, leases } = setup();
    const abort = new AbortController();
    const running = reads.run(readRun('SELECT pg_sleep(30)', { signal: abort.signal }));
    await Bun.sleep(300);
    abort.abort(new PostgresqlRunStopped('superseded'));
    const result = await running;
    expect(result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'superseded', confirmation: 'server-confirmed' }
    });
    expect(postgresqlResultSchema.safeParse(result).success).toBe(true);
    rowsOf(await reads.run(readRun('SELECT 1')));
    expect(leases.openClients(target().connectionId)).toEqual({ [FIXTURE_DATABASE]: 1 });
  });

  it('the deadline counts queued time: a run that waits past it is QUERY_TIMEOUT and holds no permit', async () => {
    const { reads, leases } = setup();
    const held = await Promise.all(
      [1, 2, 3, 4].map(() => leases.acquire(target(), FIXTURE_DATABASE))
    );
    const abort = new AbortController();
    const waiting = reads.run(
      readRun('SELECT 1', { signal: abort.signal, deadlineAt: Date.now() + 200 })
    );
    setTimeout(() => abort.abort(new QueryTimeoutError(200)), 200);
    const result = await waiting;
    expect(result.error?.code).toBe('QUERY_TIMEOUT');
    for (const lease of held) lease.release(true);
    // The control: a new run gets a permit at once.
    rowsOf(await reads.run(readRun('SELECT 1')));
  });

  it('the server ends a statement at the remaining deadline (QUERY_TIMEOUT)', async () => {
    const { reads } = setup();
    const started = Date.now();
    const result = await reads.run(
      readRun('SELECT pg_sleep(10)', { deadlineAt: Date.now() + 600 })
    );
    expect(result.error).toMatchObject({
      code: 'QUERY_TIMEOUT',
      sqlState: '57014',
      retryable: true
    });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe.skipIf(!up)('the JSON plan reads as a plan on 15 and 18', () => {
  /** The plan of `EXPLAIN (FORMAT JSON) <sql>` through the read executor and the reader. */
  async function planOf(server: 'pg15' | 'pg18', sql: string) {
    const { reads } = setup();
    const result = await reads.run(readRun(`EXPLAIN (FORMAT JSON) ${sql}`, { server }));
    rowsOf(result);
    const plan = readPostgresqlPlan(result);
    if (!plan) throw new Error(`no plan for ${sql}`);
    return plan;
  }

  for (const server of ['pg15', 'pg18'] as const) {
    it(`${server}: a join, a sort, an index scan and a CTE`, async () => {
      const join = await planOf(
        server,
        // Two tables: PostgreSQL 18 removes a self join on a unique key.
        'SELECT o.id FROM public.orders o JOIN catalog.plain p ON p.id = o.id'
      );
      expect(planNodes(join).some((n) => /Join|Nested Loop/.test(n.nodeType))).toBe(true);
      expect(planNodes(join).filter((n) => n.relation === 'orders').length).toBeGreaterThan(0);

      const sort = await planOf(server, 'SELECT * FROM public.orders ORDER BY total');
      const sortNode = planNodes(sort).find((n) => n.nodeType === 'Sort');
      expect(sortNode?.sortKey?.join(',')).toContain('total');
      expect(sort.totalCost).toBeGreaterThan(0);
      expect(sort.rows).toBeGreaterThan(0);

      // pg_class is large and analyzed, so its OID lookup takes its index.
      const indexed = await planOf(
        server,
        'SELECT relname FROM pg_catalog.pg_class WHERE oid = 1259'
      );
      expect(planScan(indexed)).toEqual({
        nodeType: expect.stringMatching(/^Index (Only )?Scan$/),
        index: 'pg_class_oid_index'
      });
      expect(planNodes(indexed).find((n) => n.index)?.indexCond).toContain('1259');

      const cte = await planOf(
        server,
        'WITH t AS MATERIALIZED (SELECT id FROM public.orders) SELECT * FROM t'
      );
      expect(planNodes(cte).find((n) => n.nodeType === 'CTE Scan')?.cteName).toBe('t');
      expect(planScan(cte).nodeType).toBe('Seq Scan');
    });
  }
});

/**
 * Explain of a read runs `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` in the read executor, so the
 * read runs in its own REPEATABLE READ READ ONLY transaction under the read's time limit. The plan
 * has the actual rows, loops, times and buffers, and a Seq Scan whose filter removed most of many
 * rows is a filtered scan.
 */
describe.skipIf(!up)('EXPLAIN ANALYZE of a read on 15 and 18', () => {
  const SERVERS = ['pg15', 'pg18'] as const;

  async function analyzedPlanOf(server: FixtureServer, sql: string) {
    const { reads } = setup();
    const result = await reads.run(readRun(`${EXPLAIN_ANALYZE_PREFIX}${sql}`, { server }));
    rowsOf(result);
    const plan = readPostgresqlPlan(result);
    if (!plan) throw new Error(`no plan for ${sql}`);
    return plan;
  }

  /** The writer role on `server`: EXPLAIN checks the rights of the statement it wraps. */
  const writer = (server: FixtureServer): PostgresqlTarget => ({
    ...target(server),
    connectionId: `pg-reads-writer-${server}`,
    config: { ...target(server).config, username: FIXTURE_ROLES.writer.user },
    password: FIXTURE_ROLES.writer.password
  });

  for (const server of SERVERS) {
    it(`${server}: the plan of a join has each node's actual numbers and the times beside "Plan"`, async () => {
      const sql = 'SELECT o.id FROM public.orders o JOIN catalog.plain p ON p.id = o.id';
      const plan = await analyzedPlanOf(server, sql);
      expect(isAnalyzed(plan)).toBe(true);
      expect(planNodes(plan).some((n) => /Join|Nested Loop/.test(n.nodeType))).toBe(true);
      for (const node of planNodes(plan)) {
        expect([node.nodeType, typeof node.actualLoops]).toEqual([node.nodeType, 'number']);
        expect(typeof node.actualTotalTime).toBe('number');
      }
      expect(plan.executionTime).toBeGreaterThanOrEqual(0);
      expect(plan.planningTime).toBeGreaterThanOrEqual(0);
      // BUFFERS gives each node its blocks.
      for (const node of planNodes(plan)) expect(node.buffers).toBeDefined();
      // The root's actual rows are the rows the read returns.
      const { reads } = setup();
      const ran = rowsOf(await reads.run(readRun(sql, { server })));
      expect(actualRowsOf(plan)).toBe(ran.rows.length);
    });

    it(`${server}: a Seq Scan whose filter removed 99% of 50,000 rows is a filtered scan`, async () => {
      const filtered = await analyzedPlanOf(
        server,
        'SELECT id FROM public.write_target WHERE v % 100 = 0'
      );
      const rules = (plan: typeof filtered) =>
        (postgresqlPlanModel(plan).findings ?? []).map((finding) => finding.ruleId);
      expect(rules(filtered)).toContain('pg.filtered-scan');
      expect(actualRowsOf(filtered)).toBe(500);
      // A Seq Scan of a small table is no filtered scan.
      const small = await analyzedPlanOf(server, 'SELECT * FROM public.orders WHERE total > 15');
      expect(rules(small)).not.toContain('pg.filtered-scan');
    });

    it(`${server}: ANALYZE runs in the read's READ ONLY transaction, so a wrapped write fails and changes nothing`, async () => {
      const count = () =>
        admin(
          server,
          async (c) =>
            (await c.query('SELECT count(*)::int AS n FROM public.write_target')).rows[0].n
        );
      const before = await count();
      const { reads } = setup();
      // The classifier refuses this text (`explain-analyze`); the executor's transaction is the
      // second guard, so the case sends it to the executor directly.
      const result = await reads.run(
        readRun(
          `${EXPLAIN_ANALYZE_PREFIX}WITH d AS (DELETE FROM public.write_target WHERE id = 1 RETURNING id) SELECT * FROM d`,
          { server, target: writer(server) }
        )
      );
      expect(result.status).toBe('error');
      expect(result.error?.sqlState).toBe('25006');
      expect(await count()).toBe(before);
    });

    it(`${server}: the read's time limit ends an EXPLAIN ANALYZE (QUERY_TIMEOUT)`, async () => {
      const { reads } = setup();
      const started = Date.now();
      const result = await reads.run(
        readRun(`${EXPLAIN_ANALYZE_PREFIX}SELECT pg_sleep(10)`, {
          server,
          deadlineAt: Date.now() + 600
        })
      );
      expect(result.error).toMatchObject({ code: 'QUERY_TIMEOUT', sqlState: '57014' });
      expect(Date.now() - started).toBeLessThan(5000);
    });
  }
});

describe.skipIf(!up)('the run times', () => {
  it('the total holds the connection time, so the query time is never negative', async () => {
    const { leases } = setup();
    // A slow acquire stands for a slow connect.
    const slow = {
      acquire: async (t: PostgresqlTarget, d: string, s?: AbortSignal) => {
        await Bun.sleep(60);
        return leases.acquire(t, d, s);
      }
    } as unknown as PostgresqlLeases;
    const result = await new PostgresqlReads(slow).run(readRun('SELECT 1 AS n'));
    expect(result.connectionTimeMs).toBeGreaterThanOrEqual(50);
    // The result header shows the total less the connection time as the query's time.
    expect(result.executionTimeMs).toBeGreaterThanOrEqual(result.connectionTimeMs);
  });
});
