import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { NOT_WHOLE_TEXT } from '@sidecar/dataTransfer/import/redisKeysImportFile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { READ_ONLY_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * Import keys on each fixture server: keys of every type exported, deleted, imported in skip mode
 * and exported again read back the same, with their TTL; skip keeps a key that exists; replace asks
 * its review with the count and writes the file's value; a read-only profile and a file with no
 * summary are refused. Every key lives in database 9 under its own prefix and goes after each case.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 9;

let app: TestApp;
let dir: string;
const opened: RedisConnection[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-import-${Math.random().toString(36).slice(2, 8)}`);
  dir = mkdtempSync(join(tmpdir(), 'rd-import-'));
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
  rmSync(dir, { recursive: true, force: true });
});
afterAll(() => {
  for (const connection of opened) connection.close();
});

async function admin(server: RdFixtureServer): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  await connection.call(['SELECT', String(DB)]);
  opened.push(connection);
  return connection;
}

const text = (reply: RedisReply) => (reply.kind === 'null' ? null : replyText(reply));

function profile(
  server: RdFixtureServer,
  readOnly = false,
  user: Exclude<RdFixtureUser, 'default'> = 'admin'
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Import ${server} ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: readOnly ? 'read-only' : 'read-write',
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

async function settled(operationId: string, timeoutMs = 120_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = app.sqlite
      .query('SELECT status AS state FROM operation_logs WHERE operation_id = ?')
      .get(operationId) as { state: string } | null;
    if (row && row.state !== 'running') return row.state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`The operation ${operationId} did not end in ${timeoutMs} ms`);
}

const opId = (kind: string) => `${kind}-${Math.random().toString(36).slice(2, 10)}`;

async function exportKeys(connectionId: string, pattern: string): Promise<string> {
  const operationId = opId('exp');
  const filePath = join(dir, `${operationId}.jsonl`);
  await app.caller.redisExport.exportKeys({
    connectionId,
    database: DB,
    pattern,
    grant: app.grant(filePath, 'write'),
    operationId,
    source: 'sidebar'
  });
  expect(await settled(operationId)).toBe('success');
  return filePath;
}

/** The key lines of an export by key, with the TTL as there or not. */
function keysOf(filePath: string): Map<string, { type: string; ttl: boolean; value: unknown }> {
  const lines = readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));
  const map = new Map<string, { type: string; ttl: boolean; value: unknown }>();
  for (const line of lines.slice(1, -1)) {
    map.set(JSON.stringify(line.key), {
      type: line.type,
      ttl: line.ttlMs !== null,
      value: line.value
    });
  }
  return map;
}

const start = async (
  connectionId: string,
  filePath: string,
  mode: 'skip' | 'replace',
  token?: string
) => {
  const operationId = opId('imp');
  await app.caller.redisImport.start({
    connectionId,
    database: DB,
    grant: app.grant(filePath, 'read'),
    mode,
    operationId,
    ...(token === undefined ? {} : { writeReviewToken: token })
  });
  return operationId;
};

describe.skipIf(!up)('Import keys on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let prefix: string;
      let json = true;
      const key = (name: string) => `${prefix}${name}`;
      const unlinkAll = async () => {
        const page = await raw.call(['SCAN', '0', 'MATCH', `${prefix}*`, 'COUNT', '1000']);
        const keys =
          page.kind === 'array' && page.items[1]?.kind === 'array' ? page.items[1].items : [];
        const names = keys.map((one) => (one.kind === 'bulk' ? one.bytes : new Uint8Array()));
        if (names.length > 0) await raw.call(['UNLINK', ...names]);
      };
      beforeAll(async () => {
        raw = await admin(server);
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
        json = await raw.call(['JSON.GET', 'sq05:probe']).then(
          () => true,
          (error: unknown) => !String(error).includes('unknown command')
        );
      });
      beforeEach(() => {
        prefix = `sq05:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(unlinkAll);
      afterAll(async () => {
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });

      it('every type round-trips with its TTL; skip keeps a key that exists', async () => {
        await raw.call(['SET', key('s'), 'v', 'PX', '600000']);
        await raw.call([
          'SET',
          Buffer.concat([Buffer.from(prefix), Buffer.from([0x00, 0xff])]),
          Buffer.from([0x80, 0x01])
        ]);
        await raw.call(['HSET', key('h'), 'f', '1', 'g', '2']);
        await raw.call(['RPUSH', key('l'), 'a', 'b', 'a']);
        await raw.call(['SADD', key('t'), 'x', 'y']);
        await raw.call(['ZADD', key('z'), '0.10', 'm', '-inf', 'n']);
        await raw.call(['XADD', key('x'), '1-1', 'f', 'v']);
        await raw.call(['XADD', key('x'), '1-2', 'f', 'w']);
        if (json) await raw.call(['JSON.SET', key('j'), '$', '{"a":[1,2]}']);
        const { id } = await app.caller.providerProfiles.create({ profile: profile(server) });
        const before = keysOf(await exportKeys(id, `${prefix}*`));
        expect(before.size).toBe(json ? 8 : 7);
        const file = await exportKeys(id, `${prefix}*`);
        await unlinkAll();
        // Skip on a free database: no review asked.
        expect(await settled(await start(id, file, 'skip'))).toBe('success');
        const after = keysOf(await exportKeys(id, `${prefix}*`));
        expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
        for (const [name, line] of before) {
          expect([name, after.get(name)?.type, after.get(name)?.value]).toEqual([
            name,
            line.type,
            line.value
          ]);
          expect([name, after.get(name)?.ttl]).toEqual([name, line.ttl]);
        }
        // Skip keeps a key that exists: the file's value does not overwrite it.
        await raw.call(['SET', key('s'), 'kept']);
        expect(await settled(await start(id, file, 'skip'))).toBe('success');
        expect(text(await raw.call(['GET', key('s')]))).toBe('kept');
      });

      it('replace asks with the count, and writes the file over a key that exists', async () => {
        await raw.call(['SET', key('a'), 'one']);
        await raw.call(['RPUSH', key('b'), 'x']);
        const { id } = await app.caller.providerProfiles.create({ profile: profile(server) });
        const file = await exportKeys(id, `${prefix}*`);
        await raw.call(['SET', key('a'), 'changed']);
        await raw.call(['RPUSH', key('b'), 'y']);
        const bare = await rejection<TRPCError>(start(id, file, 'replace'));
        expect(bare.code).toBe('BAD_REQUEST');
        const review = await app.caller.redisImport.prepare({
          connectionId: id,
          database: DB,
          grant: app.grant(file, 'read'),
          mode: 'replace',
          operationId: opId('cnt')
        });
        expect(review).toMatchObject({
          keys: 2,
          existing: 2,
          unknown: 0,
          refusal: null,
          checked: 2,
          counted: 'all',
          reasons: ['import-replace'],
          reasonLabels: ['Import over keys that exist']
        });
        // A user whose keys are app:* only gets NOPERM on EXISTS: never absent.
        const scoped = await app.caller.providerProfiles.create({
          profile: profile(server, false, 'scoped')
        });
        const refused = await app.caller.redisImport.prepare({
          connectionId: scoped.id,
          database: DB,
          grant: app.grant(file, 'read'),
          mode: 'replace',
          operationId: opId('cnt')
        });
        expect(refused).toMatchObject({
          existing: 0,
          unknown: 2,
          refusal: 'NOPERM',
          checked: 2,
          counted: 'all'
        });
        expect(await settled(await start(id, file, 'replace', review.token))).toBe('success');
        expect(text(await raw.call(['GET', key('a')]))).toBe('one');
        expect(text(await raw.call(['LLEN', key('b')]))).toBe('1');
      });

      it('a read-only profile may preview and may not import; a file with no summary is refused', async () => {
        await raw.call(['SET', key('r'), 'v']);
        const writer = await app.caller.providerProfiles.create({ profile: profile(server) });
        const file = await exportKeys(writer.id, `${prefix}*`);
        const reader = await app.caller.providerProfiles.create({ profile: profile(server, true) });
        const preview = await app.caller.redisImport.preview({
          connectionId: reader.id,
          database: DB,
          grant: app.grant(file, 'read')
        });
        expect(preview).toMatchObject({ keys: 1, ended: 'complete', write: 'read-only' });
        expect(preview.sample[0]?.type).toBe('string');
        const refused = await rejection<TRPCError>(start(reader.id, file, 'skip'));
        expect([refused.code, refused.message]).toEqual(['FORBIDDEN', READ_ONLY_TEXT]);
        const cut = join(dir, 'cut.jsonl');
        writeFileSync(cut, readFileSync(file, 'utf8').split('\n').slice(0, 2).join('\n'));
        const notWhole = await rejection<TRPCError>(
          app.caller.redisImport.preview({
            connectionId: writer.id,
            database: DB,
            grant: app.grant(cut, 'read')
          })
        );
        expect(notWhole.message).toBe(NOT_WHOLE_TEXT);
      });
    });
  }
});

/** A value as text to compare: a hash's fields and a set's members have no order on the server. */
function valueText(type: string, value: unknown): string {
  const v = value as { fields?: unknown[]; members?: unknown[] };
  if (type === 'hash' && v.fields)
    return JSON.stringify(v.fields.map((one) => JSON.stringify(one)).sort());
  if (type === 'set' && v.members)
    return JSON.stringify(v.members.map((one) => JSON.stringify(one)).sort());
  return JSON.stringify(value);
}

describe.skipIf(!up)("the seed's export round-trips", () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: db0 exported, imported into db9 and exported again reads the same`, async () => {
      const raw = await admin(server);
      expect(text(await raw.call(['DBSIZE']))).toBe('0');
      const zero = await RedisConnection.open(rdEndpoint(server, 'admin'), {
        connectTimeoutMs: 5000,
        clientName: 'monghoul-test'
      });
      opened.push(zero);
      try {
        const { id } = await app.caller.providerProfiles.create({ profile: profile(server) });
        const fromFile = join(dir, 'seed0.jsonl');
        const exported = opId('exp');
        await app.caller.redisExport.exportKeys({
          connectionId: id,
          database: 0,
          pattern: '*',
          grant: app.grant(fromFile, 'write'),
          operationId: exported,
          source: 'sidebar'
        });
        expect(await settled(exported)).toBe('success');
        expect(await settled(await start(id, fromFile, 'skip'), 600_000)).toBe('success');
        const before = keysOf(fromFile);
        const after = keysOf(await exportKeys(id, '*'));
        expect(before.size).toBeGreaterThan(20);
        expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
        for (const [name, line] of before) {
          expect([name, after.get(name)?.type, after.get(name)?.ttl]).toEqual([
            name,
            line.type,
            line.ttl
          ]);
          expect([name, valueText(line.type, after.get(name)?.value)]).toEqual([
            name,
            valueText(line.type, line.value)
          ]);
        }
        // The three known losses, by name: the stream's groups, a field's TTL, a vector set.
        expect(text(await raw.call(['XLEN', 'stream:events']))).toBe('3');
        const groups = await raw.call(['XINFO', 'GROUPS', 'stream:events']);
        expect(groups.kind === 'array' ? groups.items.length : -1).toBe(0);
        if (text(await zero.call(['EXISTS', 'hash:fieldttl'])) === '1') {
          const field = await raw.call(['HPTTL', 'hash:fieldttl', 'FIELDS', '1', 'a']);
          expect(field.kind === 'array' && field.items[0] ? text(field.items[0]) : null).toBe('-1');
        }
        if (text(await zero.call(['EXISTS', 'vset:items'])) === '1') {
          expect(text(await raw.call(['EXISTS', 'vset:items']))).toBe('0');
        }
      } finally {
        // Database 9 belongs to this file: every key the import wrote goes.
        let cursor = '0';
        do {
          const page = await raw.call(['SCAN', cursor, 'COUNT', '1000']);
          if (page.kind !== 'array') break;
          cursor = text(page.items[0] as RedisReply) ?? '0';
          const keys = page.items[1];
          const names =
            keys?.kind === 'array'
              ? keys.items.map((one) => (one.kind === 'bulk' ? one.bytes : new Uint8Array()))
              : [];
          if (names.length > 0) await raw.call(['UNLINK', ...names]);
        } while (cursor !== '0');
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      }
    }, 900_000);
  }
});
