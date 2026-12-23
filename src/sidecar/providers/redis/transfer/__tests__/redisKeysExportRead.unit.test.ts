import { describe, expect, it } from 'bun:test';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import type { RedisArgument, RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  ExportDeadline,
  type ExportSend,
  exportTypeOf,
  readExportFacts,
  readExportKey
} from '@sidecar/providers/redis/transfer/redisKeysExportRead';
import { rejection } from '@tests/helpers/rejection';

/**
 * The read of one key for Export keys, on a scripted server: each type's pages join, a short page
 * ends the walk, a scan's repeat is written once, the closing TYPE finds a key that is gone or
 * changed, and a key's state never throws.
 */

const enc = (text: string) => new TextEncoder().encode(text);
const bulk = (value: string | Uint8Array): RedisReply => ({
  kind: 'bulk',
  bytes: typeof value === 'string' ? enc(value) : value
});
const int = (value: number): RedisReply => ({ kind: 'integer', text: String(value) });
const arr = (items: RedisReply[]): RedisReply => ({ kind: 'array', items });
const simple = (text: string): RedisReply => ({ kind: 'simple', bytes: enc(text) });
const err = (text: string): RedisReply => ({ kind: 'error', bytes: enc(text) });
const word = (arg: RedisArgument | undefined) =>
  arg === undefined ? '' : typeof arg === 'string' ? arg : Buffer.from(arg).toString('latin1');

type Value =
  | { type: 'string'; value: Uint8Array }
  | { type: 'hash'; pairs: [string, string][] }
  | { type: 'set'; members: string[] }
  | { type: 'list'; items: string[] }
  | { type: 'zset'; members: [string, string][] }
  | { type: 'stream'; entries: [string, [string, string][]][] }
  | { type: 'ReJSON-RL'; text: string }
  | { type: 'vectorset' };

/** A server of one key, `k`, with a log of the commands and hooks for each round. */
function server(
  start: Value | null,
  opts: {
    /** Runs before each round: it may change the key. */
    beforeRound?: (round: number, key: { current: Value | null }) => void;
    deny?: string[];
    fail?: string;
    repeatFirst?: boolean;
    noJson?: boolean;
    /** The server takes WATCH, MULTI and EXEC; EXEC answers null when the key changed since. */
    watch?: boolean;
  } = {}
) {
  const key = { current: start };
  const log: string[] = [];
  let rounds = 0;
  let watched: { at: Value | null } | undefined;
  const answer = (args: readonly RedisArgument[]): RedisReply => {
    const name = word(args[0]).toUpperCase();
    log.push([name, ...args.slice(2).map(word)].join(' '));
    const v = key.current;
    if (opts.deny?.includes(name)) return err(`NOPERM User may not run ${name}`);
    if (opts.fail === name) return err('ERR something broke');
    if (['WATCH', 'UNWATCH', 'MULTI', 'EXEC', 'DISCARD'].includes(name)) {
      if (!opts.watch) return err(`ERR unknown command '${name}'`);
      if (name === 'WATCH') watched = { at: key.current };
      if (name !== 'EXEC') {
        if (name !== 'MULTI') watched = name === 'WATCH' ? watched : undefined;
        return simple('OK');
      }
      // A key written since the WATCH is a new value here: EXEC answers null.
      const changed = watched !== undefined && watched.at !== key.current;
      watched = undefined;
      return changed ? { kind: 'null' } : arr([]);
    }
    if (name === 'TYPE') return simple(v ? v.type : 'none');
    if (name === 'PTTL') return int(v ? -1 : -2);
    if (name === 'OBJECT') return bulk('raw');
    if (!v) return name === 'GET' ? { kind: 'null' } : arr([]);
    if (name === 'JSON.GET') {
      if (opts.noJson) return err("ERR unknown command 'JSON.GET'");
      return v.type === 'ReJSON-RL' ? bulk(v.text) : err('WRONGTYPE Operation against a key');
    }
    if (name === 'STRLEN' || name === 'GET') {
      if (v.type !== 'string') return err('WRONGTYPE Operation against a key');
      return name === 'STRLEN' ? int(v.value.length) : bulk(v.value);
    }
    if (name === 'HSCAN' || name === 'SSCAN') {
      const flat =
        v.type === 'hash' ? v.pairs : v.type === 'set' ? v.members.map((m) => [m]) : null;
      if (!flat) return err('WRONGTYPE Operation against a key');
      const at = Number(word(args[2]));
      const count = Number(word(args[4]));
      const page = flat.slice(at, at + count);
      // A rehash can send an item again in a later batch.
      if (opts.repeatFirst && at > 0 && flat[0]) page.push(flat[0]);
      const next = at + count >= flat.length ? '0' : String(at + count);
      return arr([bulk(next), arr(page.flat().map((item) => bulk(item)))]);
    }
    const start = Number(word(args[2]));
    const stop = Number(word(args[3]));
    if (name === 'LRANGE') {
      if (v.type !== 'list') return err('WRONGTYPE Operation against a key');
      return arr(v.items.slice(start, stop + 1).map((item) => bulk(item)));
    }
    if (name === 'ZRANGE') {
      if (v.type !== 'zset') return err('WRONGTYPE Operation against a key');
      return arr(v.members.slice(start, stop + 1).flatMap(([m, s]) => [bulk(m), bulk(s)]));
    }
    if (name === 'XRANGE') {
      if (v.type !== 'stream') return err('WRONGTYPE Operation against a key');
      const from = word(args[2]);
      const count = Number(word(args[5]));
      const after = from === '-' ? -1 : v.entries.findIndex(([id]) => `(${id}` === from);
      return arr(
        v.entries
          .slice(after + 1, after + 1 + count)
          .map(([id, fields]) => arr([bulk(id), arr(fields.flat().map((f) => bulk(f)))]))
      );
    }
    return err(`ERR unknown command '${name}'`);
  };
  const send: ExportSend = async (commands) => {
    opts.beforeRound?.(rounds++, key);
    return commands.map(answer);
  };
  return { send, log, key, watching: () => watched !== undefined };
}

const K = enc('k');
const page2 = { keyBytes: 1024, page: 2 };

describe('exportTypeOf', () => {
  it('names the seven types, json by its TYPE word only', () => {
    for (const type of ['string', 'hash', 'list', 'set', 'zset', 'stream']) {
      expect(exportTypeOf(type)).toBe(type as never);
    }
    expect(exportTypeOf('ReJSON-RL')).toBe('json');
    for (const other of ['json', 'vectorset', 'MBbloom--', 'none'])
      expect(exportTypeOf(other)).toBeNull();
  });
});

describe('readExportKey', () => {
  it('a string keeps its exact bytes, and a value over the cap is never sent', async () => {
    const binary = Uint8Array.from([0x00, 0xff, 0x41]);
    const s = server({ type: 'string', value: binary });
    expect(await readExportKey(s.send, K, 'string', page2)).toEqual({
      kind: 'key',
      type: 'string',
      value: { base64: Buffer.from(binary).toString('base64') }
    });
    const big = server({ type: 'string', value: new Uint8Array(1025) });
    expect(await readExportKey(big.send, K, 'string', page2)).toEqual({
      kind: 'skipped',
      why: 'tooLarge'
    });
    expect(big.log).not.toContain('GET');
    // At the cap exactly, the value is written.
    const edge = server({ type: 'string', value: new Uint8Array(1024) });
    expect((await readExportKey(edge.send, K, 'string', page2)).kind).toBe('key');
  });

  it('a hash and a set join their scan pages, and a repeated item is written once', async () => {
    const pairs: [string, string][] = [
      ['f1', 'a'],
      ['f2', 'b'],
      ['f3', 'c']
    ];
    const hash = server({ type: 'hash', pairs }, { repeatFirst: true });
    expect(await readExportKey(hash.send, K, 'hash', page2)).toEqual({
      kind: 'key',
      type: 'hash',
      value: { fields: pairs.map(([f, v]) => [{ text: f }, { text: v }]) }
    });
    expect(hash.log.filter((line) => line.startsWith('HSCAN'))).toEqual([
      'HSCAN 0 COUNT 2',
      'HSCAN 2 COUNT 2'
    ]);
    const set = server({ type: 'set', members: ['x', 'y', 'z'] }, { repeatFirst: true });
    expect(await readExportKey(set.send, K, 'set', page2)).toEqual({
      kind: 'key',
      type: 'set',
      value: { members: [{ text: 'x' }, { text: 'y' }, { text: 'z' }] }
    });
  });

  it('a list, a zset and a stream walk until a short page; scores and IDs stay text', async () => {
    const list = server({ type: 'list', items: ['a', 'b', 'c', 'd'] });
    expect(await readExportKey(list.send, K, 'list', page2)).toMatchObject({
      value: { items: [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }] }
    });
    // Two full pages, then an empty one.
    expect(list.log.filter((line) => line.startsWith('LRANGE'))).toEqual([
      'LRANGE 0 1',
      'LRANGE 2 3',
      'LRANGE 4 5'
    ]);
    const zset = server({
      type: 'zset',
      members: [
        ['low', '-inf'],
        ['big', '12345678901234567'],
        ['top', 'inf']
      ]
    });
    expect(await readExportKey(zset.send, K, 'zset', page2)).toEqual({
      kind: 'key',
      type: 'zset',
      value: {
        members: [
          [{ text: 'low' }, '-inf'],
          [{ text: 'big' }, '12345678901234567'],
          [{ text: 'top' }, 'inf']
        ]
      }
    });
    const stream = server({
      type: 'stream',
      entries: [
        ['1-1', [['kind', 'a']]],
        [
          '1-2',
          [
            ['kind', 'b'],
            ['kind', 'c']
          ]
        ],
        ['1-3', [['n', '1']]]
      ]
    });
    expect(await readExportKey(stream.send, K, 'stream', page2)).toEqual({
      kind: 'key',
      type: 'stream',
      value: {
        entries: [
          { id: '1-1', fields: [[{ text: 'kind' }, { text: 'a' }]] },
          {
            id: '1-2',
            // A field name can repeat in one entry: both pairs stay.
            fields: [
              [{ text: 'kind' }, { text: 'b' }],
              [{ text: 'kind' }, { text: 'c' }]
            ]
          },
          { id: '1-3', fields: [[{ text: 'n' }, { text: '1' }]] }
        ]
      }
    });
    expect(stream.log.filter((line) => line.startsWith('XRANGE'))).toEqual([
      'XRANGE - + COUNT 2',
      'XRANGE (1-2 + COUNT 2'
    ]);
  });

  it('the bytes of a whole key count against the cap', async () => {
    const list = server({ type: 'list', items: ['a'.repeat(600), 'b'.repeat(600)] });
    expect(await readExportKey(list.send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'tooLarge'
    });
  });

  it('a key gone at the closing TYPE is gone; a type change reads once more, then is changed', async () => {
    const gone = server(
      { type: 'list', items: ['a', 'b', 'c'] },
      {
        beforeRound: (round, key) => {
          if (round === 1) key.current = null;
        }
      }
    );
    expect(await readExportKey(gone.send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'gone'
    });
    // The key became a string after the first round: it is read again as a string.
    const once = server(
      { type: 'list', items: ['a', 'b', 'c'] },
      {
        beforeRound: (round, key) => {
          if (round === 1) key.current = { type: 'string', value: enc('now') };
        }
      }
    );
    expect(await readExportKey(once.send, K, 'list', page2)).toEqual({
      kind: 'key',
      type: 'string',
      value: { text: 'now' }
    });
    // It changes again during the second read: changed.
    const twice = server(
      { type: 'list', items: ['a', 'b', 'c'] },
      {
        beforeRound: (round, key) => {
          if (round === 1) key.current = { type: 'set', members: ['x', 'y', 'z'] };
          if (round === 3) key.current = { type: 'string', value: enc('v') };
        }
      }
    );
    expect(await readExportKey(twice.send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'changed'
    });
    // A change to a type the export does not write.
    const other = server(
      { type: 'list', items: ['a', 'b', 'c'] },
      {
        beforeRound: (round, key) => {
          if (round === 1) key.current = { type: 'vectorset' };
        }
      }
    );
    expect(await readExportKey(other.send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'otherType'
    });
  });

  it('a change between the value command and the closing TYPE of one round is a change', async () => {
    const s = server({ type: 'list', items: ['a'] });
    let first = true;
    // The list's only page reads, then another client makes the key a set before the TYPE.
    const send: ExportSend = async (commands) => {
      const replies = await s.send(commands);
      if (first) {
        first = false;
        s.key.current = { type: 'set', members: ['x'] };
        replies[replies.length - 1] = simple('set');
      }
      return replies;
    };
    expect(await readExportKey(send, K, 'list', page2)).toEqual({
      kind: 'key',
      type: 'set',
      value: { members: [{ text: 'x' }] }
    });
  });

  it('a list or a zset whose items change during the read reads again once, then is changed', async () => {
    // The list's first item changes between its two pages: same type, same length.
    const once = server(
      { type: 'list', items: ['a', 'b', 'c', 'd'] },
      {
        watch: true,
        beforeRound: (round, key) => {
          if (round === 1) key.current = { type: 'list', items: ['x', 'b', 'c', 'd'] };
        }
      }
    );
    expect(await readExportKey(once.send, K, 'list', page2)).toEqual({
      kind: 'key',
      type: 'list',
      value: { items: [{ text: 'x' }, { text: 'b' }, { text: 'c' }, { text: 'd' }] }
    });
    expect(once.log.filter((line) => line === 'WATCH' || line === 'EXEC')).toEqual([
      'WATCH',
      'EXEC',
      'WATCH',
      'EXEC'
    ]);
    expect(once.watching()).toBe(false);
    // A zset written to in every round: changed, and the connection does not stay watching.
    const always = server(
      { type: 'zset', members: [['m', '1']] },
      {
        watch: true,
        beforeRound: (_round, key) => {
          key.current = { type: 'zset', members: [['m', '2']] };
        }
      }
    );
    expect(await readExportKey(always.send, K, 'zset', page2)).toEqual({
      kind: 'skipped',
      why: 'changed'
    });
    expect(always.watching()).toBe(false);
    // An unchanged list sends one WATCH and one EXEC, and keeps its items.
    const still = server({ type: 'list', items: ['a'] }, { watch: true });
    expect(await readExportKey(still.send, K, 'list', page2)).toMatchObject({ kind: 'key' });
    expect(still.log).toEqual(['WATCH', 'LRANGE 0 1', 'TYPE', 'MULTI', 'EXEC']);
  });

  it('a refused WATCH reads as before; a read that stops ends its WATCH; a refused EXEC is discarded and not written', async () => {
    const refused = server({ type: 'list', items: ['a'] }, { watch: true, deny: ['WATCH'] });
    expect(await readExportKey(refused.send, K, 'list', page2)).toMatchObject({ kind: 'key' });
    expect(refused.log).toEqual(['WATCH', 'LRANGE 0 1', 'TYPE']);
    const large = server(
      { type: 'list', items: ['a'.repeat(600), 'b'.repeat(600)] },
      { watch: true }
    );
    expect(await readExportKey(large.send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'tooLarge'
    });
    expect(large.log.at(-1)).toBe('UNWATCH');
    expect(large.watching()).toBe(false);
    // After a WATCH that holds, a refused EXEC checked nothing: the key is not written, as a key
    // the user may not read.
    const noExec = server({ type: 'list', items: ['a'] }, { watch: true, deny: ['EXEC'] });
    expect(await readExportKey(noExec.send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'denied'
    });
    expect(noExec.log.slice(-3)).toEqual(['MULTI', 'EXEC', 'DISCARD']);
    expect(noExec.watching()).toBe(false);
    // A refused MULTI too, and the walk ends its WATCH.
    const noMulti = server(
      { type: 'zset', members: [['m', '1']] },
      { watch: true, deny: ['MULTI'] }
    );
    expect(await readExportKey(noMulti.send, K, 'zset', page2)).toEqual({
      kind: 'skipped',
      why: 'denied'
    });
    expect(noMulti.log.slice(-3)).toEqual(['MULTI', 'EXEC', 'UNWATCH']);
    expect(noMulti.watching()).toBe(false);
    // Another refusal of the check fails the export: nothing says the value is right.
    const broken = server({ type: 'list', items: ['a'] }, { watch: true, fail: 'EXEC' });
    expect(await rejection(readExportKey(broken.send, K, 'list', page2))).toBeInstanceOf(
      RedisServerError
    );
    // With no DISCARD the block stays open, so each later command would be queued: it throws.
    const stuck = server(
      { type: 'list', items: ['a'] },
      { watch: true, deny: ['EXEC', 'DISCARD'] }
    );
    expect(await rejection(readExportKey(stuck.send, K, 'list', page2))).toBeInstanceOf(
      RedisServerError
    );
  });

  it('a refused UNWATCH fails the export, and a Stop sends no UNWATCH', async () => {
    // The list passes the cap, so the walk stops while its WATCH holds and must end it.
    const big = { type: 'list' as const, items: ['a'.repeat(600), 'b'.repeat(600)] };
    const denied = server(big, { watch: true, deny: ['UNWATCH'] });
    const refused = await rejection(readExportKey(denied.send, K, 'list', page2));
    expect(refused).toBeInstanceOf(RedisServerError);
    expect(refused.message).toContain('UNWATCH');
    expect(denied.log.at(-1)).toBe('UNWATCH');
    // A real Stop during the walk: the stop ends the read, and no UNWATCH goes after it.
    const stop = new AbortController();
    const stopped = server(
      {
        type: 'zset',
        members: [
          ['a', '1'],
          ['b', '2'],
          ['c', '3']
        ]
      },
      {
        watch: true,
        beforeRound: (round) => {
          if (round === 1) stop.abort(new Error('stopped by the user'));
        }
      }
    );
    const reason = await rejection(readExportKey(stopped.send, K, 'zset', page2, stop.signal));
    expect(reason.message).toBe('stopped by the user');
    expect(stopped.log).toEqual([
      'WATCH',
      'ZRANGE 0 1 WITHSCORES',
      'TYPE',
      'ZRANGE 2 3 WITHSCORES',
      'TYPE'
    ]);
    // A closed connection ends its WATCH: no UNWATCH goes on it.
    const closing = server({ type: 'list', items: ['a', 'b', 'c'] }, { watch: true });
    const send: ExportSend = async (commands) => {
      if (commands.some((command) => word(command[0]) === 'LRANGE' && word(command[2]) === '2')) {
        throw new RedisConnectionError('limit', 'The reply passed the bound.');
      }
      return closing.send(commands);
    };
    expect(await readExportKey(send, K, 'list', page2)).toEqual({
      kind: 'skipped',
      why: 'tooLarge',
      connectionClosed: true
    });
    expect(closing.log).not.toContain('UNWATCH');
  });

  it('NOPERM is denied, another type is skipped with no command, and JSON reads as text', async () => {
    const denied = server({ type: 'hash', pairs: [['f', 'v']] }, { deny: ['HSCAN'] });
    expect(await readExportKey(denied.send, K, 'hash', page2)).toEqual({
      kind: 'skipped',
      why: 'denied'
    });
    const vector = server({ type: 'vectorset' });
    expect(await readExportKey(vector.send, K, 'vectorset', page2)).toEqual({
      kind: 'skipped',
      why: 'otherType'
    });
    expect(vector.log).toEqual([]);
    const json = server({ type: 'ReJSON-RL', text: '[{"n":12345678901234567890}]' });
    expect(await readExportKey(json.send, K, 'ReJSON-RL', page2)).toEqual({
      kind: 'key',
      type: 'json',
      value: { text: '[{"n":12345678901234567890}]' }
    });
    const noModule = server({ type: 'ReJSON-RL', text: '[]' }, { noJson: true });
    expect(await readExportKey(noModule.send, K, 'ReJSON-RL', page2)).toEqual({
      kind: 'skipped',
      why: 'otherType'
    });
  });

  it('a reply over the reader bound is too large and says the connection closed; another error throws', async () => {
    const limit: ExportSend = async () => {
      throw new RedisConnectionError('limit', 'The reply passed the bound.');
    };
    expect(await readExportKey(limit, K, 'string', page2)).toEqual({
      kind: 'skipped',
      why: 'tooLarge',
      connectionClosed: true
    });
    const failing = server({ type: 'list', items: ['a'] }, { fail: 'LRANGE' });
    expect(await rejection(readExportKey(failing.send, K, 'list', page2))).toBeInstanceOf(
      RedisServerError
    );
    const closed: ExportSend = async () => {
      throw new RedisConnectionError('closed', 'The connection closed.');
    };
    expect(await rejection(readExportKey(closed, K, 'string', page2))).toBeInstanceOf(
      RedisConnectionError
    );
  });

  it('a hash, a set or a list over the cap stops at the page that passes it', async () => {
    const big = 'x'.repeat(600);
    const items = Array.from({ length: 2000 }, (_, at) => `${at}-${big}`);
    const keys = {
      hash: { type: 'hash', pairs: items.map((item) => [item, 'v'] as [string, string]) },
      set: { type: 'set', members: items },
      list: { type: 'list', items }
    } as const;
    for (const [type, value] of Object.entries(keys)) {
      const s = server(value as Value);
      expect(await readExportKey(s.send, K, type, page2), type).toEqual({
        kind: 'skipped',
        why: 'tooLarge'
      });
      // 1 KiB of 600-byte items is passed in the first page: one value call, not 1,000.
      const calls = s.log.filter((line) => !line.startsWith('TYPE') && line !== 'WATCH');
      expect(calls, type).toHaveLength(1);
    }
  });

  it('the deadline ends a walk between two rounds and throws ExportDeadline', async () => {
    let clock = 0;
    const list = server(
      { type: 'list', items: ['a', 'b', 'c', 'd', 'e'] },
      {
        beforeRound: (round) => {
          if (round === 0) clock = 2_000;
        }
      }
    );
    const bounds = { ...page2, deadlineAt: 1_000, now: () => clock };
    expect(await rejection(readExportKey(list.send, K, 'list', bounds))).toBeInstanceOf(
      ExportDeadline
    );
    expect(list.log.filter((line) => line.startsWith('LRANGE'))).toEqual(['LRANGE 0 1']);
    // A JSON key checks it too, before its one round.
    const json = server({ type: 'ReJSON-RL', text: '{}' });
    expect(
      await rejection(readExportKey(json.send, K, 'ReJSON-RL', { ...bounds, now: () => 5_000 }))
    ).toBeInstanceOf(ExportDeadline);
    expect(json.log).toEqual([]);
  });

  it('a Stop ends the read before the next round', async () => {
    const stop = new AbortController();
    const list = server(
      { type: 'list', items: ['a', 'b', 'c'] },
      {
        beforeRound: (round) => {
          if (round === 0) stop.abort();
        }
      }
    );
    expect((await rejection(readExportKey(list.send, K, 'list', page2, stop.signal))).message).toBe(
      'The operation was aborted.'
    );
    expect(list.log.filter((line) => line.startsWith('LRANGE'))).toEqual(['LRANGE 0 1']);
  });
});

describe('readExportFacts', () => {
  it('reads TYPE and PTTL of a page of keys before any value command', async () => {
    const s = server({ type: 'hash', pairs: [['f', 'v']] });
    const facts = await readExportFacts(s.send, [Buffer.from('k').toString('base64')]);
    expect(facts).toEqual([
      {
        key: Buffer.from('k').toString('base64'),
        state: 'ok',
        type: 'hash',
        pttl: '-1',
        encoding: 'raw'
      }
    ]);
    expect(s.log.map((line) => line.split(' ')[0])).toEqual(['TYPE', 'PTTL', 'OBJECT']);
  });
});
