import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { RedisBytes } from '@shared/providers/redis/redisReply';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * MCP discovers Redis on the fixture: `server_info` names the catalog, `profile_list` holds the row
 * and no password, `resource_list` lists the numbered databases with their counts and fills the
 * cache the AI Access picker reads, `resource_describe` reads that cache with no server, the scope
 * keeps an index out, a MongoDB tool refuses a Redis connection, and `tab_search` finds a console
 * by its text and its index. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
const proxies: RedisLossyProxy[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
  for (const proxy of proxies.splice(0)) await proxy.close();
});

function input(
  server: RdFixtureServer,
  user: RdFixtureUser,
  port?: number,
  accessMode: 'read-only' | 'read-write' = 'read-write'
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `mcp ${server} ${user} ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: port ?? RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode,
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: RD_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

const create = async (server: RdFixtureServer, user: RdFixtureUser) =>
  (await app.caller.providerProfiles.create({ profile: input(server, user) })).id;

/**
 * A profile of `server` behind a loopback proxy, which counts the commands of this profile only.
 * The server's INFO commandstats counts every client of the shared fixture, so a gate run on the
 * same server at the same time broke a count of it.
 */
async function proxied(server: RdFixtureServer, user: RdFixtureUser) {
  const proxy = await startRedisProxy({ host, port: RD_SERVERS[server].port });
  proxies.push(proxy);
  const base = input(server, user, proxy.port);
  const profile = { ...base, config: { ...base.config, host: '127.0.0.1' } };
  const { id } = await app.caller.providerProfiles.create({ profile });
  return { connectionId: id, proxy };
}

type Item = { name: string; keys: number | null; countSource: string };

describe.skipIf(!up)('MCP discovers Redis', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: the provider, the profile, the databases and the cache`, async () => {
      const connectionId = await create(server, 'admin');
      const mcp = await app.connectMCP();
      const info = await callTool(mcp, 'server_info');
      expect(info.json.providers).toContainEqual({
        id: 'redis',
        features: ['catalog'],
        // query_execute takes Redis's command request.
        requestVersions: [1],
        resultVersions: [1]
      });
      const profiles = await callTool(mcp, 'profile_list');
      const row = (profiles.json as Array<Record<string, unknown>>).find(
        (each) => each['id'] === connectionId
      );
      expect(row).toMatchObject({ providerId: 'redis' });
      expect(profiles.text).not.toContain(RD_FIXTURE_USERS.admin.password);

      const listed = await callTool(mcp, 'resource_list', { connectionId });
      expect(listed.isError).toBeFalsy();
      const items = listed.json.items as Item[];
      // The seed's db 0 holds keys, counted by INFO keyspace for the admin.
      const db0 = items.find((each) => each.name === '0');
      expect(db0?.countSource).toBe('info');
      expect(db0?.keys).toBeGreaterThan(0);
      expect(listed.json).not.toHaveProperty('own');
      // The listing filled the cache the AI Access picker reads.
      expect(
        await app.caller.providerCatalog.listCachedDatabases({ providerId: 'redis' })
      ).toContainEqual({ connectionId, name: '0' });

      const described = await callTool(mcp, 'resource_describe', { connectionId, dbName: '0' });
      expect(described.json).toMatchObject({
        kind: 'database',
        providerId: 'redis',
        database: '0',
        cached: true,
        countSource: 'info'
      });
      const under = await callTool(mcp, 'resource_list', { connectionId, dbName: '0' });
      expect(under.isError).toBe(true);
      expect(under.text).toContain('keys are not resources');
      const mongo = await callTool(mcp, 'mongodb_index_list', {
        connectionId,
        dbName: '0',
        collectionName: 'x'
      });
      expect(mongo.isError).toBe(true);
      expect(mongo.text).toContain('CAPABILITY_UNAVAILABLE');
    });
  }

  /** Every key of a scan, call by call, until the cursor is `0` (at most 50 calls). */
  async function scanAll(
    mcp: Awaited<ReturnType<TestApp['connectMCP']>>,
    args: Record<string, unknown>
  ): Promise<{ keys: Record<string, unknown>[]; answers: Record<string, unknown>[] }> {
    const keys: Record<string, unknown>[] = [];
    const answers: Record<string, unknown>[] = [];
    let cursor = '0';
    for (let call = 0; call < 50; call++) {
      const answer = await callTool(mcp, 'redis_scan_keys', { ...args, cursor });
      expect(answer.isError).toBeFalsy();
      answers.push(answer.json);
      keys.push(...(answer.json.keys as Record<string, unknown>[]));
      cursor = answer.json.cursor as string;
      if (answer.json.done) break;
    }
    expect(cursor).toBe('0');
    return { keys, answers };
  }

  it('redis_scan_keys walks db 0 to its end with each key as text or base64, never KEYS', async () => {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    const { keys } = await scanAll(mcp, { connectionId, dbName: '0', limit: 1000 });
    const forms = keys.map((key) => JSON.stringify(key));
    expect(forms).toContain(JSON.stringify({ key: 'str:plain' }));
    expect(forms).toContain(JSON.stringify({ key: 'emoji:😀' }));
    expect(forms).toContain(
      JSON.stringify({
        keyBase64: Buffer.from([...Buffer.from('bin:'), 0x00, 0xff]).toString('base64')
      })
    );
    const hashes = await scanAll(mcp, { connectionId, dbName: '0', type: 'hash' });
    expect(hashes.keys.map((key) => key['key'])).toContain('hash:user');
    expect(hashes.keys.map((key) => key['key'])).not.toContain('str:plain');
    const apps = await scanAll(mcp, { connectionId, dbName: '0', pattern: 'app:*' });
    expect(apps.keys.every((key) => String(key['key']).startsWith('app:'))).toBe(true);
    const refused = await callTool(mcp, 'redis_scan_keys', {
      connectionId,
      dbName: '0',
      limit: 5000
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('limit must be from 1 to 1000');
  });

  it('redis_scan_keys holds a batch to its limit and goes on from its cursor', async () => {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    // db 1 holds 200,000 keys: one batch is cut at its limit with a live cursor.
    const first = await callTool(mcp, 'redis_scan_keys', { connectionId, dbName: '1', limit: 300 });
    expect(first.json.done).toBe(false);
    expect(first.json.count).toBeLessThanOrEqual(400);
    // A small limit sends a small COUNT, so the batch stays near it.
    const small = await callTool(mcp, 'redis_scan_keys', { connectionId, dbName: '1', limit: 5 });
    expect(small.json.count).toBeLessThanOrEqual(20);
    expect(['keys', 'bytes', 'calls', 'time']).toContain(first.json.ended);
    const next = await callTool(mcp, 'redis_scan_keys', {
      connectionId,
      dbName: '1',
      limit: 300,
      cursor: first.json.cursor
    });
    expect(next.isError).toBeFalsy();
    expect(next.json.cursor).not.toBe(first.json.cursor);
  });

  it('redis_scan_keys keeps to the scope and to Redis connections', async () => {
    const connectionId = await create('valkey8', 'admin');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['0'] }] }
    });
    const mcp = await app.connectMCP();
    const outside = await callTool(mcp, 'redis_scan_keys', { connectionId, dbName: '1' });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('Out of MCP scope');
    const inside = await callTool(mcp, 'redis_scan_keys', { connectionId, dbName: '0', limit: 10 });
    expect(inside.isError).toBeFalsy();
  });

  it('redis_read_key reads a string as text, its digits as text and a binary key as base64', async () => {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    const plain = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'str:plain'
    });
    expect(plain.json).toMatchObject({
      state: 'ok',
      key: 'str:plain',
      type: 'string',
      ttl: { pttl: '-1' },
      value: { shape: 'string', text: 'hello' },
      page: { next: null },
      projection: { complete: true, rereads: 0 }
    });
    // 2^53 + 1 stays exact: the value is the server's text, never a JSON number.
    const counter = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'str:counter'
    });
    expect(counter.json).toMatchObject({ value: { text: '9007199254740993' } });
    const keyBase64 = Buffer.from([...Buffer.from('bin:'), 0x00, 0xff]).toString('base64');
    const binary = await callTool(mcp, 'redis_read_key', { connectionId, dbName: '0', keyBase64 });
    expect(binary.json).toMatchObject({
      keyBase64,
      value: {
        shape: 'string',
        base64: Buffer.from([0xff, 0xfe, 0x00, ...Buffer.from('bytes')]).toString('base64'),
        bytes: 8
      }
    });
  });

  it('redis_read_key pages str:big to its exact bytes, cursor by cursor', async () => {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    let text = '';
    let cursor = '0';
    let pages = 0;
    for (; pages < 20; pages++) {
      const page = await callTool(mcp, 'redis_read_key', {
        connectionId,
        dbName: '0',
        key: 'str:big',
        cursor,
        ...(cursor === '0' ? {} : { expect: 'string' })
      });
      expect(page.isError).toBeFalsy();
      expect(page.text.length).toBeLessThan(1024 * 1024);
      text += (page.json.value as { text: string }).text;
      const next = (page.json.page as { next: string | null }).next;
      if (next === null) break;
      cursor = next;
    }
    expect(pages).toBeGreaterThan(1);
    expect(text).toBe('x'.repeat(1_100_000));
  });

  it('redis_read_key reads a hash, a list, a sorted set, a stream and a JSON document', async () => {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    const read = async (key: string) =>
      (await callTool(mcp, 'redis_read_key', { connectionId, dbName: '0', key })).json as {
        type: string;
        value: { shape: string; columns?: string[]; rows?: unknown[][]; text?: string };
        extra?: Record<string, unknown>;
      };
    const hash = await read('hash:user');
    expect(hash).toMatchObject({ type: 'hash', value: { shape: 'table' } });
    expect(hash.value.rows).toContainEqual(['visits', '42']);
    const list = await read('list:small');
    expect(list.value.rows?.map((row) => row.at(-1))).toEqual(['a', 'b', 'c']);
    const zset = await read('zset:scores');
    expect(JSON.stringify(zset.value.rows)).toContain('"inf"');
    const stream = await read('stream:events');
    expect(stream).toMatchObject({ type: 'stream', value: { shape: 'table' } });
    expect(JSON.stringify(stream.value.rows)).toContain('1-3');
    expect(stream.extra ?? {}).not.toHaveProperty('info');
    const json = await read('json:doc');
    expect(json).toMatchObject({ type: 'ReJSON-RL', value: { shape: 'string' } });
    // The big number stays exact in the document's text.
    expect(json.value.text).toContain('12345678901234567890');
  });

  it('redis_read_key answers gone, changed, a cursor with no expect and a denied key', async () => {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    const gone = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'nope:missing'
    });
    expect(gone.json).toMatchObject({ state: 'gone' });
    const changed = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'str:plain',
      cursor: '2',
      expect: 'hash'
    });
    expect(changed.json).toMatchObject({ state: 'changed', was: 'hash', type: 'string' });
    const cursorOnly = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'str:big',
      cursor: '2'
    });
    expect(cursorOnly.isError).toBe(true);
    expect(cursorOnly.text).toContain('needs expect');

    const scopedId = await create('valkey8', 'scoped');
    const denied = await callTool(mcp, 'redis_read_key', {
      connectionId: scopedId,
      dbName: '0',
      key: 'str:plain'
    });
    expect(denied.json).toMatchObject({ state: 'denied' });
    expect(String(denied.json.error ?? '')).not.toContain('str:plain');
    expect(String(denied.json.factError ?? '')).not.toContain('str:plain');
    const allowed = await callTool(mcp, 'redis_read_key', {
      connectionId: scopedId,
      dbName: '0',
      key: 'app:allowed'
    });
    expect(allowed.json).toMatchObject({ value: { text: 'the scoped user reads this' } });
  });

  it('a read-only profile scans and reads, because both tools send only reads', async () => {
    const { id: connectionId } = await app.caller.providerProfiles.create({
      profile: input('valkey8', 'admin', undefined, 'read-only')
    });
    const mcp = await app.connectMCP();
    const scan = await callTool(mcp, 'redis_scan_keys', { connectionId, dbName: '0', limit: 10 });
    expect(scan.isError).toBeFalsy();
    const read = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'hash:user'
    });
    expect(read.json).toMatchObject({ state: 'ok', type: 'hash' });
  });

  it('redis_read_key keeps to the scope', async () => {
    const connectionId = await create('valkey8', 'admin');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['1'] }] }
    });
    const mcp = await app.connectMCP();
    const outside = await callTool(mcp, 'redis_read_key', {
      connectionId,
      dbName: '0',
      key: 'str:plain'
    });
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('Out of MCP scope');
  });

  it('a scan walk and a read of each type send no KEYS, HGETALL, SMEMBERS or HVALS', async () => {
    const { connectionId, proxy } = await proxied('valkey8', 'admin');
    const mcp = await app.connectMCP();
    await scanAll(mcp, { connectionId, dbName: '0', limit: 1000 });
    for (const key of ['str:plain', 'hash:user', 'hash:big', 'set:tags', 'list:big', 'json:doc']) {
      const answer = await callTool(mcp, 'redis_read_key', { connectionId, dbName: '0', key });
      expect(answer.json.state).toBe('ok');
    }
    // The proxy saw the walk and the reads, and none of the commands that read a whole key.
    expect(proxy.commands).toContain('SCAN');
    expect(proxy.commands).toContain('HSCAN');
    expect(
      proxy.commands.filter((name) => ['KEYS', 'HGETALL', 'SMEMBERS', 'HVALS'].includes(name))
    ).toEqual([]);
  });

  it('a user that may not run INFO is counted by DBSIZE', async () => {
    const connectionId = await create('valkey8', 'scoped');
    const mcp = await app.connectMCP();
    const listed = await callTool(mcp, 'resource_list', { connectionId });
    expect(listed.isError).toBeFalsy();
    const sources = new Set((listed.json.items as Item[]).map((each) => each.countSource));
    expect(sources.has('info')).toBe(false);
  });

  it('resource_describe reads the cache only: a server nothing listens on still answers', async () => {
    const { id: connectionId } = await app.caller.providerProfiles.create({
      profile: input('valkey8', 'admin', 1)
    });
    const mcp = await app.connectMCP();
    const described = await callTool(mcp, 'resource_describe', { connectionId, dbName: '0' });
    expect(described.isError).toBeFalsy();
    expect(described.json).toMatchObject({ database: '0', cached: false });
    const listed = await callTool(mcp, 'resource_list', { connectionId });
    expect(listed.isError).toBe(true);
    // Another engine's arguments get Redis's words, before any read.
    const schema = await callTool(mcp, 'resource_list', { connectionId, schema: 'public' });
    expect(schema.text).toContain('are not Redis arguments');
    for (const args of [
      { dbName: '0', collectionName: 'x' },
      { dbName: '0', locator: { database: '0' } },
      { locator: { database: '0' } }
    ]) {
      const refused = await callTool(mcp, 'resource_describe', { connectionId, ...args });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('It has no collection and no locator');
    }
  });

  it('keeps an index out of scope out of the listing and the describe', async () => {
    const connectionId = await create('valkey8', 'admin');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['1'] }] }
    });
    const mcp = await app.connectMCP();
    const listed = await callTool(mcp, 'resource_list', { connectionId });
    expect((listed.json.items as Item[]).map((each) => each.name)).toEqual(['1']);
    const described = await callTool(mcp, 'resource_describe', { connectionId, dbName: '0' });
    expect(described.isError).toBe(true);
    expect(described.text).toContain('Out of MCP scope');
  });

  it('tab_search finds a console by its text and its index, and a scope hides it', async () => {
    const connectionId = await create('valkey8', 'admin');
    const { tab } = await app.caller.redisTabs.openConsole({ connectionId, database: 0 });
    await app.caller.redisTabs.saveConsole({
      tabId: tab.id,
      expectedRequestRevision: 1,
      text: 'HGETALL hash:user'
    });
    const mcp = await app.connectMCP();
    const byText = await callTool(mcp, 'tab_search', { query: 'hash:user' });
    expect(byText.text).toContain(tab.id);
    const byType = await callTool(mcp, 'tab_search', { type: 'redis' });
    expect(byType.text).toContain(tab.id);
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['1'] }] }
    });
    const hidden = await callTool(await app.connectMCP(), 'tab_search', { query: 'hash:user' });
    expect(hidden.text).not.toContain(tab.id);
  });
});

describe.skipIf(!up)('MCP runs Redis commands', () => {
  const allowReads = () =>
    app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
  const command = async (
    mcp: Awaited<ReturnType<TestApp['connectMCP']>>,
    connectionId: string,
    text: string,
    more: Record<string, unknown> = {}
  ) =>
    callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: { version: 1, providerId: 'redis', kind: 'command', database: '0', text },
      presentation: { mode: 'headless' },
      ...more
    });
  const b64 = (text: string) => Buffer.from(text).toString('base64');

  for (const server of RD_SERVER_NAMES) {
    it(`${server}: a read and a block of reads complete with typed replies`, async () => {
      const connectionId = await create(server, 'admin');
      await allowReads();
      const mcp = await app.connectMCP();
      const hash = await command(mcp, connectionId, 'HGETALL hash:user');
      expect(hash.json).toMatchObject({ state: 'completed', outcome: 'success' });
      // A value is its bytes as base64 with its size; a number stays text.
      expect(hash.text).toContain(b64('Ada'));
      const block = await command(mcp, connectionId, 'MULTI\nGET str:plain\nGET str:counter\nEXEC');
      expect(block.json).toMatchObject({ state: 'completed', outcome: 'success' });
      expect(block.text).toContain(b64('hello'));
      expect(block.text).toContain(b64('9007199254740993'));
    });
  }

  it('in tab mode opens one console of origin mcp that holds the text', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    const mcp = await app.connectMCP();
    const answer = await command(mcp, connectionId, 'GET str:plain', {
      presentation: { mode: 'tab', title: 'A read' }
    });
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    const tabId = answer.json.tabId as string;
    const tab = await app.workspaceRepo.getTab(tabId);
    expect(tab).toMatchObject({
      type: 'redis',
      view: 'console',
      origin: 'mcp',
      title: 'A read',
      console: { text: 'GET str:plain', requestRevision: 1 }
    });
  });

  it('refuses a command that leaves the database, and the server never sees it', async () => {
    const { connectionId, proxy } = await proxied('valkey8', 'admin');
    await allowReads();
    const mcp = await app.connectMCP();
    for (const text of [
      'SELECT 1',
      'MOVE str:plain 1',
      'SWAPDB 0 1',
      'COPY str:plain x DB 1',
      'MIGRATE h 1 k 0 5 AUTH hunter2',
      'FLUSHALL',
      'FLUSHDB',
      'AUTH admin hunter2'
    ]) {
      const answer = await command(mcp, connectionId, text);
      expect(answer.json, text).toMatchObject({
        state: 'rejected',
        error: { code: 'STATEMENT_NOT_SUPPORTED' }
      });
      expect(answer.text, text).not.toContain('hunter2');
    }
    // The refusal comes before any command of this profile reaches the server.
    expect(proxy.commands).toEqual([]);
  });

  it('refuses a read of the whole server under an allowlist of some databases', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['0'] }] }
    });
    const mcp = await app.connectMCP();
    for (const text of ['INFO keyspace', 'SLOWLOG GET 10', 'ACL LOG', 'MEMORY STATS']) {
      const answer = await command(mcp, connectionId, text);
      expect(answer.json, text).toMatchObject({
        state: 'rejected',
        error: { code: 'OUT_OF_SCOPE' }
      });
      expect(answer.text, text).toContain('reads the whole server');
    }
    // A read of the index itself still runs.
    expect((await command(mcp, connectionId, 'DBSIZE')).json).toMatchObject({
      state: 'completed'
    });
  });

  it('keeps to the scope, and an operationId runs one text only', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['1'] }] }
    });
    const mcp = await app.connectMCP();
    const outside = await command(mcp, connectionId, 'GET str:plain');
    expect(outside.isError).toBe(true);
    expect(outside.text).toContain('Out of MCP scope');
    const operationId = await newOperationId(mcp);
    const one = (text: string) =>
      callTool(mcp, 'query_execute', {
        operationId,
        connectionId,
        request: { version: 1, providerId: 'redis', kind: 'command', database: '1', text },
        presentation: { mode: 'headless' }
      });
    expect((await one('DBSIZE')).json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect((await one('DBSIZE')).json).toMatchObject({ state: 'completed' });
    expect((await one('RANDOMKEY')).json).toMatchObject({
      state: 'rejected',
      error: { code: 'REQUEST_CONFLICT' }
    });
  });

  /** A read under the default policy (`ask`): its review, with the console it opened. */
  async function reviewed(text: string) {
    const connectionId = await create('valkey8', 'admin');
    const mcp = await app.connectMCP();
    const operationId = await newOperationId(mcp);
    const answer = await callTool(mcp, 'query_execute', {
      operationId,
      connectionId,
      request: { version: 1, providerId: 'redis', kind: 'command', database: '0', text },
      waitMs: 0
    });
    expect(answer.json).toMatchObject({ state: 'review-required', operationId });
    const tabId = answer.json.tabId as string;
    const [approval] = await app.caller.mcp.listPendingApprovals();
    if (!approval) throw new Error('no review');
    const profile = await app.caller.providerProfiles.get({ connectionId });
    const digestOf = (code: string) =>
      writeConfirmationDigest({
        connectionId,
        configRevision: profile.configRevision,
        database: '0',
        code
      });
    return { mcp, connectionId, operationId, tabId, approval, digestOf };
  }

  it('a pending review keeps no value in its activity row, and an unknown word is no secret leak', async () => {
    const { mcp, connectionId } = await reviewed('HGET hash:user hunter2');
    const rows = app.sqlite
      .query("SELECT args_summary, args_full FROM mcp_activity WHERE tool_name = 'query_execute'")
      .all() as Record<string, string | null>[];
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('hunter2');
    expect(JSON.stringify(rows)).toContain('HGET hash:user <7 bytes>');
    // A command whose name is a secret is unknown to the table: refused, and named nowhere.
    const unknown = await callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: {
        version: 1,
        providerId: 'redis',
        kind: 'command',
        database: '0',
        text: 's3cr3t-pass x'
      },
      presentation: { mode: 'headless' }
    });
    expect(unknown.json).toMatchObject({ state: 'rejected' });
    expect(unknown.text).not.toContain('s3cr3t-pass');
    const after = app.sqlite.query('SELECT args_summary, error FROM mcp_activity').all();
    expect(JSON.stringify(after)).not.toContain('s3cr3t-pass');
  });

  it('under the default policy a read opens a review in a console of origin mcp', async () => {
    const { tabId, approval } = await reviewed('HGET hash:user email');
    expect(await app.workspaceRepo.getTab(tabId)).toMatchObject({
      type: 'redis',
      view: 'console',
      origin: 'mcp',
      title: 'MCP Command (Review)',
      console: { text: 'HGET hash:user email', requestRevision: 1 }
    });
    // The card names the command and shows the log's line: the key, and a value as its size.
    expect(approval.summary).toContain('a read (HGET)');
    expect(JSON.stringify(approval.argsPreview)).toContain('HGET hash:user <5 bytes>');
    expect(JSON.stringify(approval)).not.toContain('email');
  });

  it("the user's approval runs the console's text, and the assistant reads the result", async () => {
    const { mcp, operationId, tabId, approval, digestOf } = await reviewed('GET str:plain');
    expect(
      await app.caller.providerApprovals.approveAndExecute({
        tabId,
        approvalId: approval.id,
        operationId,
        expectedDigest: await digestOf('GET str:plain'),
        overrideWriteProtection: false,
        expectedRequestRevision: 1
      })
    ).toEqual({ state: 'accepted', operationId });
    let done: Record<string, unknown> = {};
    for (let poll = 0; poll < 50; poll++) {
      done = (await callTool(mcp, 'operation_get', { operationId })).json;
      if (done['state'] === 'completed') break;
      await Bun.sleep(100);
    }
    expect(done).toMatchObject({ state: 'completed', outcome: 'success' });
    const result = await callTool(mcp, 'result_get', { operationId });
    expect(result.text).toContain(Buffer.from('hello').toString('base64'));
  });

  it('an edit to a read of the whole server is refused under an allowlist of some databases', async () => {
    const { connectionId, operationId, tabId, approval, digestOf } =
      await reviewed('GET str:plain');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['0'] }] }
    });
    await app.caller.redisTabs.saveConsole({ tabId, expectedRequestRevision: 1, text: 'INFO' });
    const refused = await rejection(
      app.caller.providerApprovals.approveAndExecute({
        tabId,
        approvalId: approval.id,
        operationId,
        expectedDigest: await digestOf('INFO'),
        overrideWriteProtection: false,
        expectedRequestRevision: 2
      })
    );
    expect((refused as { code?: string }).code).toBe('FORBIDDEN');
    expect(refused.message).toContain('INFO reads the whole server');
  });

  it('an edit to a destructive write is refused and the review stays; a reject ends it', async () => {
    const { mcp, operationId, tabId, approval, digestOf } = await reviewed('GET str:plain');
    // A read card does not cover a DEL of two keys.
    await app.caller.redisTabs.saveConsole({
      tabId,
      expectedRequestRevision: 1,
      text: 'DEL str:plain str:other'
    });
    const refused = await rejection(
      app.caller.providerApprovals.approveAndExecute({
        tabId,
        approvalId: approval.id,
        operationId,
        expectedDigest: await digestOf('DEL str:plain str:other'),
        overrideWriteProtection: false,
        expectedRequestRevision: 2
      })
    );
    expect((refused as { code?: string }).code).toBe('BAD_REQUEST');
    expect((await app.caller.mcp.listPendingApprovals()).map((each) => each.id)).toEqual([
      approval.id
    ]);
    await app.caller.mcp.resolveApproval({ approvalId: approval.id, decision: 'rejected' });
    const after = await callTool(mcp, 'operation_get', { operationId });
    expect(after.text).toContain('REVIEW_REJECTED');
  });
});

describe.skipIf(!up)("MCP's Redis answers, trail and log", () => {
  const allowReads = () =>
    app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
  const command = async (
    mcp: Awaited<ReturnType<TestApp['connectMCP']>>,
    connectionId: string,
    text: string,
    database = '0'
  ) =>
    callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: { version: 1, providerId: 'redis', kind: 'command', database, text },
      presentation: { mode: 'headless' }
    });
  /** Every byte string of a reply, decoded, so a check reads what an assistant would decode. */
  const decoded = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.flatMap(decoded);
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const own =
        typeof record['base64'] === 'string'
          ? [Buffer.from(record['base64'], 'base64').toString('latin1')]
          : [];
      return [...own, ...Object.values(record).flatMap(decoded)];
    }
    return [];
  };

  it('a string longer than the answer keeps its start and its whole size', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    const mcp = await app.connectMCP();
    const answer = await command(mcp, connectionId, 'GET str:big');
    expect(answer.json).toMatchObject({
      state: 'completed',
      outcome: 'success',
      result: { projection: { complete: false, reason: 'output-limit' } }
    });
    expect(answer.text.length).toBeLessThan(1024 * 1024);
    const bytes = (answer.json.result as { result: { reply: { bytes: RedisBytes } } }).result.reply
      .bytes;
    expect(bytes.size).toBe(1_100_000);
    expect(Buffer.from(bytes.base64, 'base64').toString()).toMatch(/^x+$/);
  });

  for (const server of ['redis8', 'valkey8'] as const) {
    it(`${server}: ACL LIST and ACL GETUSER show no password hash to an assistant`, async () => {
      const connectionId = await create(server, 'admin');
      await allowReads();
      const mcp = await app.connectMCP();
      const list = await command(mcp, connectionId, 'ACL LIST');
      expect(list.json).toMatchObject({ state: 'completed', outcome: 'success' });
      const rules = decoded(list.json.result).join('\n');
      expect(rules).toContain('#<hidden>');
      expect(rules).not.toMatch(/#[0-9a-f]{64}/);
      const user = await command(
        mcp,
        connectionId,
        `ACL GETUSER ${RD_FIXTURE_USERS.admin.user ?? 'default'}`
      );
      const facts = decoded(user.json.result).join('\n');
      // The stored reply hides the hashes by the command that gave them (rd18 S1).
      expect(facts).toContain('<hidden>');
      expect(facts).not.toMatch(/[0-9a-f]{64}/);
    });
  }

  it('the activity row names the command with its key quoted and no value, and no secret', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    const mcp = await app.connectMCP();
    await command(mcp, connectionId, 'HGETALL hash:user');
    await command(mcp, connectionId, 'AUTH admin hunter2');
    await command(mcp, connectionId, 'HGET hash:user email');
    const rows = app.sqlite
      .query(
        "SELECT tool_name, db_name, args_summary, args_full, outcome, error FROM mcp_activity WHERE tool_name = 'query_execute' ORDER BY created_at"
      )
      .all() as Record<string, string | null>[];
    expect(rows).toHaveLength(3);
    // An argument that is no key is its size only.
    expect(rows[2]?.['args_summary']).toContain('"code":"HGET hash:user <5 bytes>"');
    expect(rows[0]).toMatchObject({ db_name: '0', outcome: 'success' });
    // redis-cli quoting quotes a key only when it needs quotes.
    expect(rows[0]?.['args_summary']).toContain('"code":"HGETALL hash:user"');
    expect(JSON.stringify(rows)).not.toContain('hunter2');
    const logs = app.sqlite
      .query('SELECT provider_request FROM operation_logs WHERE provider_request IS NOT NULL')
      .all() as { provider_request: string }[];
    expect(JSON.stringify(logs)).not.toContain('hunter2');
  });

  it('the database filter finds a Redis row by its request, and the facet lists it', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    const mcp = await app.connectMCP();
    await command(mcp, connectionId, 'GET str:plain', '0');
    await command(mcp, connectionId, 'DBSIZE', '1');
    const page = await app.caller.operationLogs.listActivities({
      filter: { providers: ['redis'], target: { database: '1' }, mode: 'all' },
      pageSize: 50
    });
    expect(page.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(page.rows)).toContain('DBSIZE');
    expect(JSON.stringify(page.rows)).not.toContain('str:plain');
    const facets = await app.caller.operationLogs.activityFacets({
      filter: { providers: ['redis'], mode: 'all' }
    });
    expect(JSON.stringify(facets)).toContain('"1"');
  });

  it('activity_list under an allowlist shows the Redis rows of its index only', async () => {
    const connectionId = await create('valkey8', 'admin');
    await allowReads();
    const mcp = await app.connectMCP();
    await command(mcp, connectionId, 'GET str:plain', '0');
    await command(mcp, connectionId, 'DBSIZE', '1');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['1'] }] }
    });
    const scoped = await app.connectMCP();
    const listed = await callTool(scoped, 'activity_list', {
      filter: { providers: ['redis'], mode: 'all' }
    });
    expect(listed.isError).toBeFalsy();
    expect(listed.text).toContain('DBSIZE');
    expect(listed.text).not.toContain('str:plain');
  });
});

describe.skipIf(!up)("An assistant's view of a console", () => {
  async function consoleWith(connectionId: string, text: string) {
    const { tab } = await app.caller.redisTabs.openConsole({ connectionId, database: 0 });
    await app.caller.redisTabs.saveConsole({ tabId: tab.id, expectedRequestRevision: 1, text });
    return tab.id;
  }

  it('tab_get, workspace_get, tab_search and tab_clone mask a credential line; the row keeps it', async () => {
    const connectionId = await create('valkey8', 'admin');
    const tabId = await consoleWith(connectionId, 'GET str:plain\nAUTH admin hunter2');
    const mcp = await app.connectMCP();
    const answers = [
      await callTool(mcp, 'tab_get', { tabId }),
      await callTool(mcp, 'workspace_get'),
      await callTool(mcp, 'tab_search', { query: 'str:plain' }),
      await callTool(mcp, 'tab_clone', { tabId })
    ];
    for (const answer of answers) {
      expect(answer.text).not.toContain('hunter2');
      expect(answer.text).toContain('AUTH <hidden> <hidden>');
      expect(answer.text).toContain('GET str:plain');
    }
    const stored = (await app.workspaceRepo.getTab(tabId)) as RedisTab;
    expect(stored.console?.text).toBe('GET str:plain\nAUTH admin hunter2');
    // A search finds the console by its shown text only.
    const ids = async (query: string) =>
      ((await callTool(mcp, 'tab_search', { query })).json as { id: string }[]).map(
        (found) => found.id
      );
    expect(await ids('AUTH admin h')).not.toContain(tabId);
    expect(await ids('hunter2')).not.toContain(tabId);
    expect(await ids('str:plain')).toContain(tabId);
  });

  it('an edit of the masked text keeps the typed credential line, and a text over 1 MiB writes nothing', async () => {
    const connectionId = await create('valkey8', 'admin');
    const tabId = await consoleWith(connectionId, 'AUTH admin hunter2\nGET str:plain');
    const mcp = await app.connectMCP();
    const read = (await callTool(mcp, 'tab_get', { tabId })).json as {
      console: { text: string; requestRevision: number };
    };
    expect(read.console.text).toBe('AUTH <hidden> <hidden>\nGET str:plain');
    const updated = await callTool(mcp, 'workspace_update', {
      tabId,
      code: `${read.console.text}\nTTL str:plain`,
      expectedRevision: read.console.requestRevision
    });
    expect(updated.json).toEqual({ updated: true, revision: 3 });
    const stored = (await app.workspaceRepo.getTab(tabId)) as RedisTab;
    expect(stored.console?.text).toBe('AUTH admin hunter2\nGET str:plain\nTTL str:plain');
    const big = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'x'.repeat(1024 * 1024 + 1),
      expectedRevision: 3
    });
    expect(big.isError).toBe(true);
    expect(big.text).toContain('at most 1 MiB');
    const after = (await app.workspaceRepo.getTab(tabId)) as RedisTab;
    expect(after.console?.requestRevision).toBe(3);
  });

  it('workspace_update edits a console by its revision, and a stale one answers the masked text', async () => {
    const connectionId = await create('valkey8', 'admin');
    const tabId = await consoleWith(connectionId, 'AUTH admin hunter2');
    const mcp = await app.connectMCP();
    const updated = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'GET str:plain',
      expectedRevision: 2
    });
    expect(updated.json).toEqual({ updated: true, revision: 3 });
    await app.caller.redisTabs.saveConsole({
      tabId,
      expectedRequestRevision: 3,
      text: 'AUTH admin hunter2'
    });
    const stale = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'TTL str:plain',
      expectedRevision: 3
    });
    expect(stale.isError).toBe(true);
    expect(stale.json).toMatchObject({ code: 'REQUEST_CONFLICT', revision: 4 });
    expect(stale.text).toContain('AUTH <hidden> <hidden>');
    expect(stale.text).not.toContain('hunter2');
    // The trail holds the log's form of the text, never the password.
    await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'AUTH admin hunter2',
      expectedRevision: 4
    });
    const rows = JSON.stringify(
      app.sqlite.query('SELECT args_summary, args_full FROM mcp_activity').all()
    );
    expect(rows).not.toContain('hunter2');
    // A key browser has no text.
    const { tab: keys } = await app.caller.redisTabs.open({ connectionId, database: 0 });
    const refused = await callTool(mcp, 'workspace_update', { tabId: keys.id, code: 'GET a' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('A key browser has no text');
    // A key browser row that holds a console's text is still a key browser.
    const row = app.sqlite.query('SELECT data FROM tabs WHERE id = ?').get(keys.id) as {
      data: string;
    };
    app.sqlite
      .query('UPDATE tabs SET data = ? WHERE id = ?')
      .run(
        JSON.stringify({ ...JSON.parse(row.data), console: { text: 'GET a', requestRevision: 1 } }),
        keys.id
      );
    const stillRefused = await callTool(mcp, 'workspace_update', {
      tabId: keys.id,
      code: 'GET b',
      expectedRevision: 1
    });
    expect(stillRefused.text).toContain('A key browser has no text');
  });

  it("a console's run is its latestOperationId, and result_get reads the reply", async () => {
    const connectionId = await create('valkey8', 'admin');
    const tabId = await consoleWith(connectionId, 'GET str:plain');
    const operationId = app.runtime.queryRunCoordinator.newOperationId();
    await app.caller.redisTabs.execute({
      tabId,
      expectedRequestRevision: 2,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    const mcp = await app.connectMCP();
    const tab = await callTool(mcp, 'tab_get', { tabId });
    expect(tab.json).toMatchObject({ latestOperationId: operationId });
    const workspace = await callTool(mcp, 'workspace_get');
    expect(
      (workspace.json as { tabs: Record<string, { latestOperationId?: string }> }).tabs[tabId]
    ).toMatchObject({ latestOperationId: operationId });
    const read = await callTool(mcp, 'result_get', { operationId });
    expect(read.text).toContain(Buffer.from('hello').toString('base64'));
    expect(read.json).toMatchObject({ providerId: 'redis' });
    expect(
      JSON.stringify(
        (read.json as { result?: { requestDigest?: string } }).result?.requestDigest ?? ''
      )
    ).toBe('""');
  });
});
