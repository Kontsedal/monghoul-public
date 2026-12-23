import { describe, expect, it } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  lookupRedisCommand,
  REDIS_REFUSAL_WORDS,
  redisCommandEntries,
  redisCommandName,
  redisRefusedCommands
} from '@shared/providers/redis/redisCommandTable';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The console's command table: its shape, the lookup as the server reads a name, and the honesty
 * checks against the recorded `COMMAND` of each fixture server, which run where no Redis does. The
 * live test (`tests/integration/providers/redis/run/redisCommandTable.integration.test.ts`) checks each snapshot
 * against its server. The commands a server lists and the table does not hold are recorded in
 * `command-gaps.json`, so a new command shows in the diff; `MONGHOUL_RD_RECORD=1` writes it again.
 */

interface SnapshotEntry {
  name: string;
  flags: string[];
  categories: string[];
  keys: [number, number, number];
}

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/redis');
const SERVERS = ['redis74', 'redis8', 'valkey8'] as const;
const snapshots = Object.fromEntries(
  SERVERS.map((server) => [
    server,
    new Map(
      (
        JSON.parse(
          readFileSync(join(FIXTURES, `command-snapshot-${server}.json`), 'utf8')
        ) as SnapshotEntry[]
      ).map((entry) => [entry.name, entry])
    )
  ])
) as Record<(typeof SERVERS)[number], Map<string, SnapshotEntry>>;

/** A table name as the server writes it: `CONFIG GET` is `config|get`. */
const serverName = (name: string) => name.toLowerCase().replace(' ', '|');
const bytes = (text: string) => new TextEncoder().encode(text);
const lookup = (...args: string[]) => lookupRedisCommand(args.map(bytes));
const entries = redisCommandEntries();

/**
 * Where a server's key range differs from the table's and the table is right: RedisJSON on Redis 8
 * reports JSON.MGET's first key only, and JSON.MSET with a range that gives the same keys.
 */
const KNOWN_RANGES: Readonly<Record<string, Partial<Record<string, string>>>> = {
  'JSON.MGET': { redis8: '1,1,1' },
  'JSON.MSET': { redis8: '1,-1,3' }
};

describe('the table: its shape', () => {
  it('names are unique, upper case, and each refusal has words', () => {
    const names = [...entries.map((entry) => entry.name), ...redisRefusedCommands().keys()];
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toBe(name.toUpperCase());
    for (const code of redisRefusedCommands().values()) {
      expect(REDIS_REFUSAL_WORDS[code]).toBeTruthy();
    }
    expect(entries.length).toBeGreaterThan(250);
  });

  it('every container the table holds has a HELP read', () => {
    const containers = new Set(
      entries.filter((entry) => entry.name.includes(' ')).map((entry) => entry.name.split(' ')[0])
    );
    for (const container of containers) {
      expect(lookup(container as string, 'help')).toMatchObject({
        entry: { commandClass: 'read' },
        words: 2
      });
    }
  });
});

describe('the lookup reads a name as the server does', () => {
  it('folds ASCII only, and a byte past 0x7F is no command', () => {
    for (const name of ['get', 'GeT', 'GET']) {
      expect(lookup(name, 'k')).toMatchObject({ entry: { name: 'GET' }, words: 1 });
    }
    // JavaScript would fold ı and ſ to I and S; the server does not.
    expect(lookup('pıng')).toEqual({ refusal: 'unknown', words: 1 });
    expect(lookup('ſcan', '0')).toEqual({ refusal: 'unknown', words: 1 });
    expect(redisCommandName(Uint8Array.from([0x67, 0xe9]))).toBeNull();
    expect(lookupRedisCommand([])).toEqual({ refusal: 'unknown', words: 1 });
    expect(lookup('')).toEqual({ refusal: 'unknown', words: 1 });
  });

  it('reads a container with its subcommand, and refuses one with none', () => {
    expect(lookup('config', 'get', 'maxmemory')).toMatchObject({
      entry: { name: 'CONFIG GET', marks: { allowAdmin: true } },
      words: 2
    });
    expect(lookup('config|get', 'x')).toEqual({ refusal: 'unknown', words: 1 });
    expect(lookup('CONFIG')).toEqual({ refusal: 'no-subcommand', words: 1 });
    expect(lookup('OBJECT')).toEqual({ refusal: 'no-subcommand', words: 1 });
    expect(lookup('COMMAND')).toMatchObject({ entry: { name: 'COMMAND' }, words: 1 });
    expect(lookup('CONFIG', 'set', 'a', 'b')).toEqual({ refusal: 'admin', words: 2 });
    // A container that the table refuses whole keeps its reason for any subcommand, HELP aside.
    expect(lookup('client', 'kill', 'id', '7')).toEqual({ refusal: 'client', words: 2 });
    expect(lookup('client', 'no-such')).toEqual({ refusal: 'client', words: 2 });
    expect(lookup('CLIENT', 'HELP')).toMatchObject({ entry: { name: 'CLIENT HELP' } });
    expect(lookup('script', 'flush')).toEqual({ refusal: 'script', words: 2 });
    expect(lookup('xinfo', 'nothing')).toEqual({ refusal: 'unknown', words: 2 });
  });

  it('reads a module command by its flat name; an unknown module is unknown', () => {
    expect(lookup('json.get', 'k')).toMatchObject({ entry: { name: 'JSON.GET' } });
    expect(lookup('JSON.DEBUG', 'memory', 'k')).toMatchObject({
      entry: { name: 'JSON.DEBUG MEMORY' }
    });
    expect(lookup('FT.SEARCH', 'i', '*')).toEqual({ refusal: 'unknown', words: 1 });
    expect(lookup('TS.ADD', 'k', '*', '1')).toEqual({ refusal: 'unknown', words: 1 });
  });

  it('gives each refused command of the card its reason', () => {
    expect(lookup('KEYS', '*')).toEqual({ refusal: 'keys-blocks', words: 1 });
    expect(lookup('select', '1')).toEqual({ refusal: 'database', words: 1 });
    expect(lookup('FLUSHDB')).toEqual({ refusal: 'flush', words: 1 });
    expect(lookup('auth', 'hunter2')).toEqual({ refusal: 'session', words: 1 });
    expect(lookup('subscribe', 'c')).toEqual({ refusal: 'pubsub', words: 1 });
    expect(lookup('eval', 'return 1', '0')).toEqual({ refusal: 'script', words: 1 });
    expect(lookup('WAIT', '1', '0')).toEqual({ refusal: 'blocking-wait', words: 1 });
  });
});

describe('the honesty checks against each server', () => {
  for (const server of SERVERS) {
    it(`${server}: names, classes, admin marks, key ranges and blocking marks`, () => {
      const commands = snapshots[server];
      for (const entry of entries) {
        const own = commands.get(serverName(entry.name));
        if (!own) continue;
        const where = `${server} ${entry.name}`;
        // A read the server flags write is a write, unless its arguments decide.
        if (entry.commandClass === 'read' && !entry.marks.byArgs) {
          expect(own.flags.includes('write'), where).toBe(false);
        }
        // A command the server flags admin or puts in @dangerous is allowed by name only, a
        // write such as SORT or RESTORE too.
        if (own.flags.includes('admin') || own.categories.includes('@dangerous')) {
          expect(entry.marks.allowAdmin, where).toBe(true);
        }
        // A command with movable keys has its own rule; another has the server's range.
        if (own.flags.includes('movablekeys')) {
          expect(Array.isArray(entry.keys), where).toBe(false);
        } else {
          const known = KNOWN_RANGES[entry.name]?.[server];
          const range = own.keys.join(',');
          const table =
            entry.keys === 'none' ? '0,0,0' : (entry.keys as readonly number[]).join(',');
          expect(known ?? table, where).toBe(range);
        }
        if (own.flags.includes('blocking')) expect(entry.marks.blocking, where).toBeDefined();
      }
    });
  }

  it('every name the table holds is a command of a fixture server', () => {
    const names = [...entries.map((entry) => entry.name), ...redisRefusedCommands().keys()];
    const missing = names.filter(
      (name) => !SERVERS.some((server) => snapshots[server].has(serverName(name)))
    );
    expect(missing).toEqual([]);
  });

  it('records the commands each server lists and the table does not hold', () => {
    const gaps = Object.fromEntries(
      SERVERS.map((server) => [
        server,
        [...snapshots[server].keys()]
          .filter((name) => {
            const read = lookup(...name.split('|'));
            return 'refusal' in read && read.refusal === 'unknown';
          })
          .sort()
      ])
    );
    const path = join(FIXTURES, 'command-gaps.json');
    // The file is Biome's format; the test compares the parsed lists.
    if (process.env['MONGHOUL_RD_RECORD'] === '1') writeFileSync(path, `${JSON.stringify(gaps)}\n`);
    expect(gaps).toEqual(JSON.parse(readFileSync(path, 'utf8')));
  });
});
