import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import {
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chAdmin,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import {
  clickhouseWriteWatcher,
  startCommitDropProxy
} from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * A connection that never opened against one that broke after the write went out, as an AI
 * client reads them through `query_execute`. A refused connect is `CONNECTION_REFUSED`, and a write
 * on it is a plain error that was not sent. A write whose answer is lost stays unknown. The refused
 * address is `127.0.0.1:1`, where nothing listens. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const SERVER = 'ch268';
const suite = chSuiteDatabase('neverconnected');
const DB = suite.name;
const REFUSED_PORT = 1;

beforeAll(async () => {
  if (!up) return;
  await suite.create();
  await chAdmin(SERVER, `CREATE TABLE ${DB}.items (id UInt64) ENGINE = MergeTree ORDER BY id`);
});
afterAll(async () => {
  if (up) await suite.drop();
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-nc-${Math.random().toString(36).slice(2, 8)}`);
  await app.caller.mcp.updateSettings({
    toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
  });
});
afterEach(() => app.cleanup());

async function profile(port: number): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-nc-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host: '127.0.0.1',
      port,
      database: DB,
      username: CH_FIXTURE_USERS.writer.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS.writer.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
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
      providerId: 'clickhouse',
      kind: 'sql',
      database: DB,
      schema: null,
      text,
      parameters: []
    },
    presentation: { mode: 'headless' },
    waitMs: 30_000
  });
  return { json: answer.json, operationId };
}

describe.skipIf(!up)('a ClickHouse connection that never opened', () => {
  it('a read on a refused connect is CONNECTION_REFUSED, not CONNECTION_LOST', async () => {
    const { json } = await execute(REFUSED_PORT, 'SELECT 1');
    expect(json).toMatchObject({ state: 'completed', outcome: 'error' });
    expect(json.result.result.error).toMatchObject({
      code: 'CONNECTION_REFUSED',
      retryable: true
    });
  });

  it('a write on a refused connect is a plain error that was not sent', async () => {
    const { json, operationId } = await execute(REFUSED_PORT, 'INSERT INTO items VALUES (1)');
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

  it('a write whose answer is lost stays unknown', async () => {
    const proxy = await startCommitDropProxy(
      { host, port: CH_SERVERS[SERVER].port },
      0,
      () => true,
      clickhouseWriteWatcher
    );
    try {
      const { json, operationId } = await execute(proxy.port, 'INSERT INTO items VALUES (2)');
      expect(proxy.dropped()).toBe(true);
      expect(json).toMatchObject({
        state: 'completed',
        outcome: 'unknown',
        result: { result: { status: 'unknown', writeOutcome: 'unknown' } }
      });
      expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
      // The server has the row: the outcome is unknown, never "not written".
      expect(await chAdmin(SERVER, `SELECT count() FROM ${DB}.items WHERE id = 2`)).toBe('1');
    } finally {
      await proxy.close();
    }
  });
});
