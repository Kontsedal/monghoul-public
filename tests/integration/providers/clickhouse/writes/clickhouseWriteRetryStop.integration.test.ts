import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  sendRequest
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { ClickhouseWrites } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import { QueryCancelledError } from '@sidecar/providers/run/abortReasons';
import {
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chAdmin,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';

/**
 * A write whose first attempt a settings constraint refuses is sent again without that setting.
 * A Stop, a close, the time limit or a changed profile that lands between the two attempts must
 * send nothing more. Each case reads the table and `system.query_log` on the server. The suite
 * makes one database, one settings profile and one user that caps `max_execution_time` at 10, and
 * drops them. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const suite = chSuiteDatabase('retry_stop');
const RUN = crypto.randomUUID().slice(0, 8);
const USER = `monghoul_capped_${RUN}`;
const PASSWORD = `capped-${RUN}`;
const TARGET = {
  connectionId: 'ch-retry',
  revision: 1,
  config: { queryTimeoutMs: 30_000, accessMode: 'read-write' }
} as unknown as ClickhouseTarget;

beforeAll(async () => {
  if (!up) return;
  await suite.create();
  for (const server of CH_SERVER_NAMES) {
    await chAdmin(
      server,
      `CREATE TABLE ${suite.name}.t (id UInt32) ENGINE = MergeTree ORDER BY id`
    );
    await chAdmin(
      server,
      `CREATE SETTINGS PROFILE OR REPLACE ${USER} SETTINGS max_execution_time = 10 MAX 10`
    );
    await chAdmin(
      server,
      `CREATE USER OR REPLACE ${USER} IDENTIFIED WITH sha256_password BY '${PASSWORD}' SETTINGS PROFILE '${USER}'`
    );
    await chAdmin(server, `GRANT SELECT, INSERT ON ${suite.name}.* TO ${USER}`);
  }
});

afterAll(async () => {
  if (!up) return;
  for (const server of CH_SERVER_NAMES) {
    await chAdmin(server, `DROP USER IF EXISTS ${USER}`).catch(() => '');
    await chAdmin(server, `DROP SETTINGS PROFILE IF EXISTS ${USER}`).catch(() => '');
  }
  await suite.drop();
});

function endpointOf(server: ChFixtureServer): ClickhouseEndpoint {
  return {
    protocol: 'http',
    dialHost: host,
    port: CH_SERVERS[server].port,
    identityHost: host,
    username: USER,
    password: PASSWORD,
    caPem: null,
    connectTimeoutMs: 5000
  };
}

type Between = 'stop' | 'close' | 'time limit' | 'profile';

/** One INSERT whose refused first attempt is followed by `between`, before the retry. */
async function insertWith(server: ChFixtureServer, between: Between, operationId: string) {
  const control = new AbortController();
  const lifecycle = new AbortController();
  let attempted = false;
  const deadline = { at: Date.now() + 30_000 };
  const writes = new ClickhouseWrites({
    lease: async () =>
      ({
        endpoint: endpointOf(server),
        userReadonly: 0,
        settings: {},
        signal: control.signal,
        lifecycle: lifecycle.signal,
        generation: {},
        release() {}
      }) as unknown as ClickhouseLease,
    send: async (endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput) => {
      const answer: ClickhouseAnswer = await sendRequest(endpoint, input);
      if (!input.query.startsWith('INSERT') || attempted) return answer;
      attempted = true;
      expect(answer.status).not.toBe(200);
      if (between === 'stop') control.abort(new QueryCancelledError('user'));
      if (between === 'close') lifecycle.abort(new Error('The connection was closed.'));
      if (between === 'time limit') {
        deadline.at = Date.now() + 5;
        await Bun.sleep(20);
      }
      return answer;
    }
  });
  const steps: string[] = [];
  const result = await writes.run({
    operationId,
    requestDigest: 'digest',
    target: TARGET,
    database: suite.name,
    text: `INSERT INTO ${suite.name}.t VALUES (1)`,
    statementClass: 'dml',
    command: 'INSERT',
    resultLimit: 100,
    get deadlineAt() {
      return deadline.at;
    },
    signal: control.signal,
    beforeSend: () =>
      between === 'profile' && attempted ? 'The connection settings changed.' : null,
    receipt: {
      markExecuting: () => steps.push('executing') > 0,
      markCommitPending: () => steps.push('commit-pending') > 0,
      settle: (outcome) => steps.push(`settle ${outcome}`) > 0
    }
  });
  return { result, steps };
}

describe.skipIf(!up)('a change between a refused attempt and its retry', () => {
  for (const server of CH_SERVER_NAMES) {
    for (const between of ['stop', 'close', 'time limit', 'profile'] as const) {
      it(`${server}: ${between} sends no retry, and the table stays empty`, async () => {
        const operationId = `ch-retry-${RUN}-${server}-${between.replace(' ', '-')}`;

        const { result, steps } = await insertWith(server, between, operationId);

        expect(result.writeOutcome).toBe('rolled-back');
        expect(steps).toContain('settle rolled-back');
        expect(await chAdmin(server, `SELECT count() FROM ${suite.name}.t`)).toBe('0');
        await chAdmin(server, 'SYSTEM FLUSH LOGS');
        // No attempt of this run started on the server: the constraint refused the first before
        // it started, and no retry went out.
        const started = await chAdmin(
          server,
          `SELECT count() FROM system.query_log WHERE query_id = '${operationId}' AND type = 'QueryStart'`
        );
        expect(started).toBe('0');
      });
    }
  }
});
