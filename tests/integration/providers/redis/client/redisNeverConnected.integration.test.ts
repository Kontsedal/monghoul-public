import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { replyText } from '@sidecar/providers/redis/client/redisReplies';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import {
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * A connection that never opened against one that broke after the write went out, as an AI
 * client reads them through `query_execute`. A refused connect is `CONNECTION_REFUSED`, and a write
 * on it is a plain error that was not sent. A write whose connection breaks after the send stays
 * unknown. The refused address is `127.0.0.1:1`, where nothing listens. The keys live in database 8
 * under `ncon:` and go after each case. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const SERVER = 'redis8';
const DB = 8;
const REFUSED_PORT = 1;

let raw: RedisConnection | undefined;
let app: TestApp;
const proxies: RedisLossyProxy[] = [];
let prefix = '';

beforeAll(async () => {
  if (!up) return;
  raw = await RedisConnection.open(rdEndpoint(SERVER, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  await raw.call(['SELECT', String(DB)]);
});
afterAll(() => raw?.close());

beforeEach(async () => {
  prefix = `ncon:${Math.random().toString(36).slice(2, 8)}:`;
  app = await createTestApp(`rd-nc-${Math.random().toString(36).slice(2, 8)}`);
  await app.caller.mcp.updateSettings({
    toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
  });
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  await app.cleanup();
  for (const proxy of proxies.splice(0)) await proxy.close();
  await raw?.call(['DEL', `${prefix}n`]);
});

function profile(port: number): RedisProfileInput {
  const user = RD_FIXTURE_USERS.admin;
  return {
    providerId: 'redis',
    name: `rd-nc-${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: false },
    savePassword: true,
    config: {
      version: 1,
      host: '127.0.0.1',
      port,
      database: 0,
      username: user.user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: user.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** One headless `query_execute` call on database 8; answers the tool's JSON and the ID. */
async function execute(port: number, code: string) {
  const { id: connectionId } = await app.caller.providerProfiles.create({
    profile: profile(port)
  });
  const mcp = await app.connectMCP();
  const operationId = await newOperationId(mcp);
  const answer = await callTool(mcp, 'query_execute', {
    operationId,
    connectionId,
    request: { version: 1, providerId: 'redis', kind: 'command', database: String(DB), text: code },
    presentation: { mode: 'headless' },
    waitMs: 30_000
  });
  return { json: answer.json, operationId };
}

describe.skipIf(!up)('a Redis connection that never opened', () => {
  it('a read on a refused connect is CONNECTION_REFUSED, not CONNECTION_LOST', async () => {
    const { json } = await execute(REFUSED_PORT, `GET ${prefix}n`);
    expect(json).toMatchObject({ state: 'completed', outcome: 'error' });
    expect(json.result.result.error).toMatchObject({
      code: 'CONNECTION_REFUSED',
      retryable: true
    });
  });

  it('a write on a refused connect is a plain error that was not sent', async () => {
    const { json, operationId } = await execute(REFUSED_PORT, `INCR ${prefix}n`);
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

  it('a write whose connection breaks after the send stays unknown', async () => {
    const proxy = await startRedisProxy(
      { host, port: RD_SERVERS[SERVER].port },
      { mode: 'lose-reply', lose: /\r\nINCR\r\n/ }
    );
    proxies.push(proxy);
    const { json, operationId } = await execute(proxy.port, `INCR ${prefix}n`);
    expect(proxy.lost()).toBe(1);
    expect(json).toMatchObject({
      state: 'completed',
      outcome: 'unknown',
      result: { result: { status: 'unknown', writeOutcome: 'unknown' } }
    });
    expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
    // The server ran it: the outcome is unknown, never "not written".
    const value = await raw?.call(['GET', `${prefix}n`]);
    expect(value && value.kind !== 'null' ? replyText(value) : null).toBe('1');
  });
});
