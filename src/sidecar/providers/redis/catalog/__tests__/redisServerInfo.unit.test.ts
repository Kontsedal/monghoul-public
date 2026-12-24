import { describe, expect, it } from 'bun:test';
import type { RedisRead } from '@sidecar/providers/redis/catalog/redisCatalog';
import {
  infoRows,
  REDIS_INFO_SECTIONS,
  readRedisServerInfo
} from '@sidecar/providers/redis/catalog/redisServerInfo';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';

/**
 * The server information: one INFO command a section in one read, the rows of each, the refused
 * sections, and the cut of a long section.
 */

const enc = new TextEncoder();
const verbatim = (text: string): RedisReply => ({
  kind: 'verbatim',
  format: 'txt',
  bytes: enc.encode(text)
});
const bulk = (text: string): RedisReply => ({ kind: 'bulk', bytes: enc.encode(text) });
const NOPERM: RedisReply = {
  kind: 'error',
  bytes: enc.encode("NOPERM User monghoul_writer has no permissions to run the 'info' command")
};

const SERVER = '# Server\r\nredis_version:7.4.12\r\nredis_mode:standalone\r\nos:Linux 6.1\r\n\r\n';

describe('infoRows', () => {
  it('reads key:value lines, skips the header and blank lines, and keeps a colon in a value', () => {
    expect(infoRows(SERVER).cut).toBe(false);
    expect(infoRows(SERVER).rows).toEqual([
      ['redis_version', '7.4.12'],
      ['redis_mode', 'standalone'],
      ['os', 'Linux 6.1']
    ]);
    expect(infoRows('# Keyspace\ndb0:keys=24,expires=1\n').rows).toEqual([
      ['db0', 'keys=24,expires=1']
    ]);
  });

  it('stops at 4,096 characters of rows', () => {
    const text = Array.from({ length: 300 }, (_, i) => `key_${i}:${'v'.repeat(20)}`).join('\r\n');
    const { rows, cut } = infoRows(text);
    expect(cut).toBe(true);
    expect(rows.length).toBeLessThan(300);
    expect(
      rows.reduce((n, [key, value]) => n + key.length + value.length + 1, 0)
    ).toBeLessThanOrEqual(4096);
  });
});

describe('readRedisServerInfo', () => {
  it('sends one INFO a section in one read on the own database, verbatim or bulk', async () => {
    const calls: { database: number; commands: string[][] }[] = [];
    const read: RedisRead = async (database, commands) => {
      calls.push({ database, commands: commands.map((args) => args.map(String)) });
      return commands.map((_, i) =>
        i === 0 ? verbatim(SERVER) : bulk(`# Other\r\nfield_${i}:${i}\r\n`)
      );
    };
    const info = await readRedisServerInfo(read, 3, () => 42);
    expect(calls).toEqual([{ database: 3, commands: REDIS_INFO_SECTIONS.map((s) => ['INFO', s]) }]);
    expect(info.sections.map((section) => section.name)).toEqual([...REDIS_INFO_SECTIONS]);
    expect(info.sections[0]?.rows[0]).toEqual(['redis_version', '7.4.12']);
    expect(info.denied).toEqual([]);
    expect(info.observedAt).toBe(42);
  });

  it('a refused section is denied and the others still show; all refused is the no-INFO case', async () => {
    const some: RedisRead = async (_db, commands) =>
      commands.map((args) => (args[1] === 'clients' ? NOPERM : bulk(SERVER)));
    const partial = await readRedisServerInfo(some, 0);
    expect(partial.denied).toEqual(['clients']);
    expect(partial.sections.length).toBe(7);
    const none: RedisRead = async (_db, commands) => commands.map(() => NOPERM);
    const all = await readRedisServerInfo(none, 0);
    expect(all.sections).toEqual([]);
    expect(all.denied).toEqual([...REDIS_INFO_SECTIONS]);
  });

  it('another error fails its section only, with the server words', async () => {
    const odd: RedisRead = async (_db, commands) =>
      commands.map(() => ({ kind: 'error' as const, bytes: enc.encode('ERR unknown') }));
    const info = await readRedisServerInfo(odd, 0);
    expect(info.sections).toEqual([]);
    expect(info.failed.length).toBe(8);
    expect(info.failed[0]).toEqual({ name: 'server', error: 'ERR unknown' });
    const mixed: RedisRead = async (_db, commands) =>
      commands.map((args) =>
        args[1] === 'modules'
          ? { kind: 'error' as const, bytes: enc.encode('ERR no modules') }
          : bulk(SERVER)
      );
    const some = await readRedisServerInfo(mixed, 0);
    expect(some.sections.length).toBe(7);
    expect(some.failed.map((f) => f.name)).toEqual(['modules']);
  });
});
