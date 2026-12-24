import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';
import { startCommitDropProxy } from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * A connection that never opened against one that broke after the write went out, as an AI
 * client reads them through `query_execute`. A refused connect is `CONNECTION_REFUSED`, and a write
 * on it is a plain error that was not sent. A COMMIT whose reply is lost stays unknown. The refused
 * address is `127.0.0.1:1`, where nothing listens.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const REFUSED_PORT = 1;

async function admin(sql: string): Promise<unknown[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  await admin(`
DROP SCHEMA IF EXISTS nc_pg CASCADE;
CREATE SCHEMA nc_pg;
CREATE TABLE nc_pg.items (id integer PRIMARY KEY);
GRANT USAGE ON SCHEMA nc_pg TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA nc_pg TO ${WRITER.user};
`);
});

afterAll(async () => {
  if (up) await admin('DROP SCHEMA IF EXISTS nc_pg CASCADE');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-nc-${Math.random().toString(36).slice(2, 8)}`);
  await app.caller.mcp.updateSettings({
    toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
  });
});
afterEach(() => app.cleanup());

async function profile(port: number): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `nc-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: '127.0.0.1',
        port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** One headless `query_execute` call; answers the tool's JSON and the operation ID. */
async function execute(port: number, text: string) {
  const connectionId = await profile(port);
  const mcp = await app.connectMCP();
  const operationId = await newOperationId(mcp);
  const answer = await callTool(mcp, 'query_execute', {
    operationId,
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: 'nc_pg',
      text,
      parameters: []
    },
    presentation: { mode: 'headless' },
    waitMs: 30_000
  });
  return { json: answer.json, operationId };
}

const countOf = async (where: string) =>
  ((await admin(`SELECT count(*)::int AS n FROM nc_pg.items WHERE ${where}`))[0] as { n: number })
    .n;

describe.skipIf(!up)('a PostgreSQL connection that never opened', () => {
  it('a read on a refused connect is CONNECTION_REFUSED, not CONNECTION_LOST', async () => {
    const { json } = await execute(REFUSED_PORT, 'SELECT 1');
    expect(json).toMatchObject({ state: 'completed', outcome: 'error' });
    expect(json.result.result.error).toMatchObject({
      code: 'CONNECTION_REFUSED',
      retryable: true
    });
    expect(json.result.result.error.message).toContain('ECONNREFUSED');
  });

  it('a write on a refused connect is a plain error that was not sent', async () => {
    const { json, operationId } = await execute(REFUSED_PORT, 'INSERT INTO items (id) VALUES (1)');
    expect(json).toMatchObject({
      state: 'completed',
      outcome: 'error',
      result: {
        result: {
          status: 'error',
          writeOutcome: 'not-dispatched',
          error: { code: 'CONNECTION_REFUSED' }
        }
      }
    });
    expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('not-dispatched');
  });

  it('a write whose COMMIT reply is lost stays unknown', async () => {
    const proxy = await startCommitDropProxy({
      host: '127.0.0.1',
      port: FIXTURE_SERVERS.pg18.port
    });
    try {
      const { json, operationId } = await execute(proxy.port, 'INSERT INTO items (id) VALUES (2)');
      expect(proxy.dropped()).toBe(true);
      expect(json).toMatchObject({
        state: 'completed',
        outcome: 'unknown',
        result: { result: { status: 'unknown', writeOutcome: 'unknown' } }
      });
      expect(json.result.result.error.code).not.toBe('CONNECTION_REFUSED');
      expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
      // The server has the row: the outcome is unknown, never "not written".
      expect(await countOf('id = 2')).toBe(1);
    } finally {
      await proxy.close();
    }
  });
});
