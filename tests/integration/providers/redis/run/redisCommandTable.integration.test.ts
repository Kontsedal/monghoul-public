import { afterAll, describe, expect, it } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redisKeyPositions } from '@shared/providers/redis/redisCommandKeys';
import { lookupRedisCommand } from '@shared/providers/redis/redisCommandTable';
import { tokenizeRedisLine } from '@shared/providers/redis/redisTokens';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import { checkPlanAgainstServer } from '@sidecar/providers/redis/run/redisCommandPlan';
import { hideConfigSecrets } from '@sidecar/providers/redis/run/redisRedaction';
import {
  parseServerCommands,
  redisServerKeys
} from '@sidecar/providers/redis/run/redisServerCommands';
import {
  RD_ROOT,
  RD_SERVER_NAMES,
  type RdFixtureServer,
  rdEndpoint,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';

/**
 * Each fixture server's own list of commands against its recorded snapshot. A bare `COMMAND` lists
 * every command and subcommand with its flags, ACL categories and key range. The unit test of the
 * command table reads the snapshots, so it runs where no Redis does; this test fails when a server
 * no longer matches its snapshot, so an image bump shows in review. `MONGHOUL_RD_RECORD=1` writes
 * the snapshots again; then run `bunx biome format --write tests/fixtures/redis`, as the test
 * compares the parsed JSON.
 *
 * The live halves: `COMMAND GETKEYS` gives the keys each movable-key rule of the table gives; the
 * server check passes the card's reads and refuses a command the server lacks; and a `CONFIG GET`
 * of a secret configuration is hidden.
 */

const up = await redisFixtureUp();
const opened: RedisConnection[] = [];
afterAll(() => {
  for (const connection of opened) connection.close();
});

/** One command of a snapshot: the server's lower-case name, sorted flags and categories. */
export interface RedisCommandSnapshotEntry {
  name: string;
  flags: string[];
  categories: string[];
  keys: [number, number, number];
}

const decoder = new TextDecoder();

function textOf(reply: RedisReply | undefined): string {
  if (!reply) return '';
  if (reply.kind === 'simple' || reply.kind === 'bulk' || reply.kind === 'verbatim') {
    return decoder.decode(reply.bytes);
  }
  if (reply.kind === 'integer' || reply.kind === 'double' || reply.kind === 'bignum') {
    return reply.text;
  }
  return '';
}

const itemsOf = (reply: RedisReply | undefined): RedisReply[] =>
  reply && (reply.kind === 'array' || reply.kind === 'set') ? reply.items : [];

/** The entries of one `COMMAND` reply row and its subcommands. */
function entriesOf(row: RedisReply): RedisCommandSnapshotEntry[] {
  const items = itemsOf(row);
  const entry: RedisCommandSnapshotEntry = {
    name: textOf(items[0]).toLowerCase(),
    flags: itemsOf(items[2]).map(textOf).sort(),
    categories: itemsOf(items[6]).map(textOf).sort(),
    keys: [Number(textOf(items[3])), Number(textOf(items[4])), Number(textOf(items[5]))]
  };
  return [entry, ...itemsOf(items[9]).flatMap(entriesOf)];
}

const snapshotPath = (server: RdFixtureServer) =>
  join(RD_ROOT, 'tests', 'fixtures', 'redis', `command-snapshot-${server}.json`);

const argsOf = (line: string) => {
  const read = tokenizeRedisLine(line);
  if ('error' in read) throw new Error(read.error.message);
  return read.args;
};
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/** One sample of each command with movable keys, and the servers that know it. */
const MOVABLE_SAMPLES = [
  'SORT k BY w_* LIMIT 0 1 GET # STORE d',
  'SORT_RO k BY w_*',
  'XREAD COUNT 1 STREAMS s t 0 0',
  'XREADGROUP GROUP g c COUNT 1 STREAMS s >',
  'ZUNIONSTORE d 2 a b WEIGHTS 1 2',
  'ZINTERSTORE d 2 a b',
  'ZDIFFSTORE d 2 a b',
  'ZUNION 2 a b',
  'ZINTER 2 a b',
  'ZDIFF 2 a b',
  'ZINTERCARD 2 a b',
  'SINTERCARD 2 a b',
  'LMPOP 2 a b LEFT',
  'ZMPOP 2 a b MIN',
  'BLMPOP 1 2 a b LEFT',
  'BZMPOP 1 2 a b MIN',
  'GEORADIUS g 1 2 5 km STORE d',
  'GEORADIUSBYMEMBER g m 5 km STOREDIST d'
];

describe.skipIf(!up)("each fixture server's COMMAND", () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server} lists the commands of its snapshot`, async () => {
      const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
        connectTimeoutMs: 5000,
        clientName: 'monghoul-test'
      });
      opened.push(connection);
      const reply = await connection.call(['COMMAND']);
      const entries = itemsOf(reply)
        .flatMap(entriesOf)
        .sort((a, b) => a.name.localeCompare(b.name));
      expect(entries.length).toBeGreaterThan(200);
      if (process.env['MONGHOUL_RD_RECORD'] === '1') {
        writeFileSync(snapshotPath(server), `${JSON.stringify(entries)}\n`);
      }
      expect(entries).toEqual(JSON.parse(readFileSync(snapshotPath(server), 'utf8')));
    }, 60_000);
  }

  for (const server of RD_SERVER_NAMES) {
    it(`${server}: COMMAND GETKEYS gives the keys of each movable-key rule`, async () => {
      const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
        connectTimeoutMs: 5000,
        clientName: 'monghoul-test'
      });
      opened.push(connection);
      // CLAIM is Redis 8.4's.
      const samples =
        server === 'redis8'
          ? [...MOVABLE_SAMPLES, 'XREADGROUP GROUP g c CLAIM 100 BLOCK 0 STREAMS s >']
          : MOVABLE_SAMPLES;
      for (const line of samples) {
        const args = argsOf(line);
        const found = lookupRedisCommand(args);
        if (!('entry' in found)) throw new Error(line);
        const table = redisKeyPositions(found.entry.name, found.entry.keys, args)
          .map((at) => hex(args[at] as Uint8Array))
          .sort();
        const answer = await redisServerKeys((sent) => connection.call(sent), args);
        const own = 'keys' in answer ? answer.keys.map(hex).sort() : answer;
        expect(own, `${server} ${line}`).toEqual(table);
      }
    }, 60_000);

    it(`${server}: the server check passes the card's reads and refuses what the server lacks`, async () => {
      const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
        connectTimeoutMs: 5000,
        clientName: 'monghoul-test'
      });
      opened.push(connection);
      const commands = parseServerCommands(await connection.call(['COMMAND']));
      for (const line of [
        'GET k',
        'HGETALL h',
        'CONFIG GET maxmemory',
        'CLIENT LIST',
        'SCAN 0',
        'XINFO STREAM s',
        'MULTI\nGET a\nEXEC',
        // A write allowed by name, and XREAD with no BLOCK in a block.
        'SORT k',
        'SORT_RO k',
        'RESTORE k 0 x',
        'MULTI\nXREAD STREAMS s 0\nEXEC'
      ]) {
        expect(checkPlanAgainstServer(line, commands), `${server} ${line}`).toBeNull();
      }
      const lacking =
        server === 'redis74'
          ? ['VCARD k', 'HGETDEL h FIELDS 1 f']
          : server === 'valkey8'
            ? ['VCARD k']
            : [];
      for (const line of lacking) {
        expect(checkPlanAgainstServer(line, commands)?.reason, `${server} ${line}`).toBe(
          'server-unknown'
        );
      }
    }, 60_000);

    it(`${server}: CONFIG GET of a secret configuration is hidden`, async () => {
      const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
        connectTimeoutMs: 5000,
        clientName: 'monghoul-test'
      });
      opened.push(connection);
      const name = server === 'valkey8' ? 'primaryuser' : 'masteruser';
      // The value read first is the one restored.
      const before = await connection.call(['CONFIG', 'GET', name]);
      const items =
        before.kind === 'map' ? before.entries.flat() : before.kind === 'array' ? before.items : [];
      const first = items[1];
      const value =
        first && (first.kind === 'bulk' || first.kind === 'simple')
          ? new TextDecoder().decode(first.bytes)
          : '';
      try {
        await connection.call(['CONFIG', 'SET', name, 'fixture-secret-user']);
        const reply = hideConfigSecrets(await connection.call(['CONFIG', 'GET', '*user*']));
        const text = JSON.stringify(reply, (_key, value) =>
          value instanceof Uint8Array ? new TextDecoder().decode(value) : value
        );
        expect(text).toContain(name);
        expect(text).toContain('hidden by Monghoul');
        expect(text).not.toContain('fixture-secret-user');
      } finally {
        await connection.call(['CONFIG', 'SET', name, value]);
      }
      if (server === 'valkey8') {
        const names = await connection.call(['CONFIG', 'GET', 'primary*']);
        const text = JSON.stringify(names, (_key, value) =>
          value instanceof Uint8Array ? new TextDecoder().decode(value) : value
        );
        expect(text).toContain('primaryauth');
        expect(text).toContain('primaryuser');
      }
    }, 60_000);
  }
});
