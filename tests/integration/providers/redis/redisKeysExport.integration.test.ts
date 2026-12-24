import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import {
  RD_FIXTURE_USERS,
  RD_SEED_TTL_MS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Export keys on the fixture servers: exact bytes, scores and stream IDs as the server's text, the
 * big keys whole, a type the export does not write counted, the filter and the key limit, Stop
 * removing the part file, a scoped user's keys counted as denied, and a log row with no key,
 * pattern or value.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
let dir: string;
beforeEach(async () => {
  app = await createTestApp(`rd-export-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'rd-export-'));
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

function input(server: RdFixtureServer, user: RdFixtureUser): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `export ${server} ${user} ${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-only',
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

const create = async (server: RdFixtureServer, user: RdFixtureUser = 'admin') =>
  (await app.caller.providerProfiles.create({ profile: input(server, user) })).id;

// A parsed line of the file; the cases read it by its known members.
type Line = any;

/** The operation's end: its row while it lingers, and the log row. */
async function settled(operationId: string, timeoutMs = 120_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = app.sqlite
      .query('SELECT status AS state FROM operation_logs WHERE operation_id = ?')
      .get(operationId) as { state: string } | null;
    if (row && row.state !== 'running') return row.state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`The export ${operationId} did not end in ${timeoutMs} ms`);
}

async function exportKeys(
  connectionId: string,
  options: { pattern?: string; type?: string; maxKeys?: number; database?: number } = {}
) {
  const operationId = `exp-${Math.random().toString(36).slice(2, 10)}`;
  const filePath = join(dir, `${operationId}.jsonl`);
  await app.caller.redisExport.exportKeys({
    connectionId,
    database: options.database ?? 0,
    pattern: options.pattern ?? '*',
    ...(options.type ? { type: options.type } : {}),
    ...(options.maxKeys ? { maxKeys: options.maxKeys } : {}),
    grant: app.grant(filePath, 'write'),
    operationId,
    source: 'sidebar'
  });
  return { operationId, filePath };
}

function linesOf(filePath: string): { header: Line; keys: Map<string, Line>; summary: Line } {
  const lines = readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Line);
  const header = lines[0] as Line;
  const summary = (lines.at(-1) as Line).summary as Line;
  const keys = new Map<string, Line>();
  for (const line of lines.slice(1, -1)) {
    keys.set(line.key.text ?? `base64:${line.key.base64}`, line);
  }
  return { header, keys, summary };
}

describe.skipIf(!up)('Export keys on a live server', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: every key of db0 with exact bytes, text scores and IDs, whole big keys`, async () => {
      const connectionId = await create(server);
      const { operationId, filePath } = await exportKeys(connectionId);
      expect(await settled(operationId)).toBe('success');
      const { header, keys, summary } = linesOf(filePath);
      expect(header).toMatchObject({
        monghoulRedisKeys: 1,
        server: server === 'valkey8' ? 'valkey' : 'redis',
        database: 0,
        pattern: '*',
        type: null
      });
      expect(JSON.stringify(header)).not.toContain(host);
      expect(summary).toMatchObject({ keys: keys.size, ended: 'complete' });
      expect(keys.get('str:plain')).toEqual({
        key: { text: 'str:plain' },
        type: 'string',
        ttlMs: null,
        value: { text: 'hello' }
      });
      expect(keys.get('str:counter')?.value).toEqual({ text: '9007199254740993' });
      const binKey = Buffer.from([0x62, 0x69, 0x6e, 0x3a, 0x00, 0xff]).toString('base64');
      expect(keys.get(`base64:${binKey}`)?.value).toEqual({
        base64: Buffer.concat([Buffer.from([0xff, 0xfe, 0x00]), Buffer.from('bytes')]).toString(
          'base64'
        )
      });
      expect(keys.get('str:big')?.value.text).toHaveLength(1_100_000);
      const hashBig = keys.get('hash:big')?.value.fields as [Line, Line][];
      expect(hashBig).toHaveLength(100_000);
      expect(new Set(hashBig.map(([field]) => field.text)).size).toBe(100_000);
      const listBig = keys.get('list:big')?.value.items as Line[];
      expect(listBig).toHaveLength(100_000);
      expect([listBig[0]?.text, listBig.at(-1)?.text]).toEqual(['item1', 'item100000']);
      const scores = keys.get('zset:scores')?.value.members as [Line, string][];
      expect(scores.map(([member]) => member.text)).toEqual([
        'bottom',
        'tenth',
        'one',
        'big',
        'top'
      ]);
      const [low, tenth, one, big, top] = scores.map(([, score]) => score);
      expect([low, tenth, one, top]).toEqual(['-inf', '0.1', '1.5', 'inf']);
      // The score is the server's own text of the double, every digit kept.
      expect(big).toMatch(/^1234567890123456[0-9]$/);
      expect(keys.get('stream:events')?.value).toEqual({
        entries: ['created', 'paid', 'shipped'].map((kind, at) => ({
          id: `1-${at + 1}`,
          fields: [
            [{ text: 'kind' }, { text: kind }],
            [{ text: 'order' }, { text: '1' }]
          ]
        }))
      });
      const ttl = keys.get('ttl:session')?.ttlMs as number;
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(RD_SEED_TTL_MS);
      if (server === 'redis8') {
        expect(keys.has('vset:items')).toBe(false);
        expect(summary.skipped.otherType).toBeGreaterThanOrEqual(1);
        expect(keys.get('json:doc')?.type).toBe('json');
        // The document itself, not a JSONPath array: JSON.SET key $ <text> restores it (rd20 S1).
        expect(keys.get('json:doc')?.value).toEqual({
          text: '{"name":"Ada","big":12345678901234567890,"tags":["a","b"]}'
        });
      }
      // The log row holds no key, pattern or value; the part file is gone.
      const row = JSON.stringify(
        app.sqlite.query('SELECT * FROM operation_logs WHERE operation_id = ?').get(operationId)
      );
      for (const word of ['str:plain', 'hello', 'hash:big']) expect(row).not.toContain(word);
      expect(row).toContain('returned');
      expect(readdirSync(dir).filter((name) => name.endsWith('.part'))).toEqual([]);
    }, 180_000);
  }

  it('the pattern and the type filter the keys; no match gives a header and a summary', async () => {
    const connectionId = await create('valkey8');
    const hashes = await exportKeys(connectionId, { pattern: 'hash:*', type: 'hash' });
    expect(await settled(hashes.operationId)).toBe('success');
    const { header, keys } = linesOf(hashes.filePath);
    expect(header).toMatchObject({ pattern: 'hash:*', type: 'hash' });
    expect([...keys.keys()].sort()).toEqual(['hash:big', 'hash:user']);
    const none = await exportKeys(connectionId, { pattern: 'no-such-key:*' });
    expect(await settled(none.operationId)).toBe('success');
    expect(linesOf(none.filePath).summary).toMatchObject({ keys: 0, ended: 'complete' });
  }, 60_000);

  it('export:completed holds the buckets and no key, pattern or host', async () => {
    const telemetry = spyTelemetry();
    try {
      const connectionId = await create('valkey8');
      const { operationId } = await exportKeys(connectionId, { pattern: 'str:*' });
      expect(await settled(operationId)).toBe('success');
      const sent = await telemetry.next('export:completed');
      expect(sent).toEqual({
        provider: 'redis',
        format: 'jsonl',
        doc_count_bucket: '<100',
        duration_bucket: expect.any(String),
        skipped_bucket: '<100'
      });
      const text = JSON.stringify(telemetry.tracked);
      for (const word of ['str:', host, 'hello']) expect(text).not.toContain(word);
    } finally {
      telemetry.restore();
    }
  }, 60_000);

  it('the key limit ends the file at that many keys and says so', async () => {
    const connectionId = await create('valkey8');
    const { operationId, filePath } = await exportKeys(connectionId, {
      pattern: 'str:*',
      maxKeys: 2
    });
    expect(await settled(operationId)).toBe('success');
    const { keys, summary } = linesOf(filePath);
    expect(keys.size).toBe(2);
    expect(summary).toMatchObject({ keys: 2, ended: 'keyLimit' });
  }, 60_000);

  it('Stop removes the part file and leaves no file at the chosen name', async () => {
    const connectionId = await create('valkey8');
    // Database 1 holds 200,000 keys: the export runs long enough to stop.
    const { operationId, filePath } = await exportKeys(connectionId, { database: 1 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await app.caller.operations.cancelTask({ operationId });
    expect(await settled(operationId)).toBe('cancelled');
    const deadline = Date.now() + 5_000;
    while (readdirSync(dir).length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(existsSync(filePath)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  }, 60_000);

  it('a scoped user exports the keys it may read and counts the rest as denied', async () => {
    const connectionId = await create('valkey8', 'scoped');
    const { operationId, filePath } = await exportKeys(connectionId);
    expect(await settled(operationId)).toBe('success');
    const { keys, summary } = linesOf(filePath);
    expect(keys.get('app:allowed')?.value).toEqual({ text: 'the scoped user reads this' });
    expect(summary.skipped.denied).toBeGreaterThan(0);
  }, 60_000);
});
