import { afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:net';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { RedisServerError } from '@sidecar/providers/redis/client/redisErrors';
import {
  type RedisArgument,
  type RedisReply,
  RespReader,
  replyText
} from '@sidecar/providers/redis/client/redisReplies';
import {
  checkKeep,
  checkPlanParts,
  checkRedisPlan,
  conflictText,
  FIELD_TTL_UNREAD,
  KEY_CHANGED,
  KEY_GONE,
  PART_EXISTS,
  PART_EXISTS_CHECK_TEXT,
  WRITE_CONFLICT
} from '@sidecar/providers/redis/inspector/redisApplyCheck';
import { rejection } from '@tests/helpers/rejection';

/**
 * The check of an inspector change plan with our own client against a fake server that speaks RESP2
 * or RESP3: the reads of each type, their compares on both protocols, the stops, and a value past
 * the reader's bound, which is a conflict and not an error.
 */

const servers: Server[] = [];
const connections: RedisConnection[] = [];
afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  for (const server of servers.splice(0)) server.close();
});

type Protocol = 2 | 3;
/** The raw RESP reply of a command, by its words; undefined answers nothing. */
type Answer = (words: string[]) => string | undefined;

const bulk = (text: string) => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
const int = (n: number | string) => `:${n}\r\n`;
const arr = (...items: string[]) => `*${items.length}\r\n${items.join('')}`;
const nil = (p: Protocol) => (p === 2 ? '$-1\r\n' : '_\r\n');
const double = (p: Protocol, text: string) => (p === 2 ? bulk(text) : `,${text}\r\n`);
const map = (p: Protocol, ...pairs: string[]) =>
  p === 2 ? arr(...pairs) : `%${pairs.length / 2}\r\n${pairs.join('')}`;
/**
 * A value of 70,000,000 bytes, past the reader's 64 MiB bound: only its start is sent, a little
 * more than the check keeps, so the reader cuts it.
 */
const HUGE = `$70000000\r\n${'a'.repeat(70 * 1024)}`;

/** Our client on a fake server of `protocol`; WATCH answers OK, the rest `answer`. */
async function connect(protocol: Protocol, answer: Answer): Promise<RedisConnection> {
  const server = createServer((socket) => {
    const reader = new RespReader();
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      for (let command = reader.next(); command; command = reader.next()) {
        const words = command.kind === 'array' ? command.items.map(replyText) : [];
        const name = words[0] ?? '';
        let reply: string | undefined;
        if (name === 'HELLO') {
          reply =
            protocol === 3 ? '%1\r\n+server\r\n+redis\r\n' : "-ERR unknown command 'HELLO'\r\n";
        } else if (name === 'AUTH' || name === 'CLIENT' || name === 'WATCH') reply = '+OK\r\n';
        else reply = answer(words);
        if (reply !== undefined) socket.write(reply);
      }
    });
    socket.on('error', () => undefined);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const connection = await RedisConnection.open(
    {
      dialHost: '127.0.0.1',
      port,
      serverName: 'localhost',
      tls: null,
      username: 'app',
      password: 'fake-secret-pass-1'
    },
    { connectTimeoutMs: 2000 }
  );
  expect(connection.protocol).toBe(protocol);
  connections.push(connection);
  return connection;
}

/** An answer by command name, with TYPE answering `type`. */
const by =
  (type: string, replies: Record<string, string | ((words: string[]) => string)>): Answer =>
  (words) => {
    if (words[0] === 'TYPE') return `+${type}\r\n`;
    const reply = replies[words[0] ?? ''];
    return typeof reply === 'function' ? reply(words) : reply;
  };

const b64 = (text: string) => Buffer.from(text).toString('base64');
const KEY = b64('k');

const hashPlan: RedisChangePlan = {
  key: KEY,
  expect: 'hash',
  type: 'hash',
  fields: [
    { field: b64('a'), before: b64('1'), after: b64('10') },
    { field: b64('c'), before: null, after: b64('3') }
  ]
};

describe('the words of a conflict', () => {
  it('names the values the user edited, not parts of the key', () => {
    expect(conflictText(1, 1)).toBe(
      'Another client changed the value you edited. Nothing was written.'
    );
    expect(conflictText(3, 3)).toBe(
      'Another client changed all 3 values you edited. Nothing was written.'
    );
    expect(conflictText(1, 3)).toBe(
      'Another client changed 1 of the 3 values you edited. Nothing was written.'
    );
  });
});

for (const p of [2, 3] as const) {
  describe(`the compares of each type on RESP${p}`, () => {
    it('hash: HMGET, a changed field, a field that exists, and a field TTL kept', async () => {
      const same = by('hash', {
        HMGET: arr(bulk('1'), nil(p)),
        HPEXPIRETIME: arr(int(-1))
      });
      expect(await checkRedisPlan(await connect(p, same), hashPlan)).toBeNull();
      const changed = by('hash', { HMGET: arr(bulk('99'), nil(p)) });
      expect(await checkRedisPlan(await connect(p, changed), hashPlan)).toEqual({
        code: WRITE_CONFLICT,
        message: conflictText(1, 2)
      });
      const exists = by('hash', { HMGET: arr(bulk('1'), bulk('x')) });
      expect(await checkRedisPlan(await connect(p, exists), hashPlan)).toMatchObject({
        code: PART_EXISTS
      });
      const ttl = by('hash', {
        HMGET: arr(bulk('1'), nil(p)),
        HPEXPIRETIME: arr(int('1893456000000'))
      });
      const kept = await checkRedisPlan(await connect(p, ttl), hashPlan);
      const words = (args: RedisArgument[]) =>
        args.map((arg) => (typeof arg === 'string' ? arg : new TextDecoder().decode(arg)));
      expect(kept && 'more' in kept ? kept.more.map(words) : kept).toEqual([
        ['HPEXPIREAT', 'k', '1893456000000', 'FIELDS', '1', 'a']
      ]);
    });

    it('hash: only "unknown command" means no field TTLs; any other answer stops', async () => {
      const read = (ttl: string) =>
        by('hash', { HMGET: arr(bulk('1'), nil(p)), HPEXPIRETIME: ttl });
      const unknown = read("-ERR unknown command 'HPEXPIRETIME', with args beginning with: \r\n");
      expect(await checkRedisPlan(await connect(p, unknown), hashPlan)).toBeNull();
      const stops: Array<[string, string]> = [
        ["-NOPERM User app has no permissions to run the 'hpexpiretime' command\r\n", 'NOPERM'],
        ['-LOADING Redis is loading the dataset in memory\r\n', 'LOADING'],
        ['-ERR fake-secret-pass-1 is not a field\r\n', 'ERR'],
        [nil(p), 'not a list of times'],
        [bulk('-1'), 'not a list of times'],
        [arr(), 'not a list of times'],
        [arr(bulk('-1')), 'not a list of times']
      ];
      for (const [answer, reason] of stops) {
        const check = await checkRedisPlan(await connect(p, read(answer)), hashPlan);
        expect(check).toMatchObject({ code: FIELD_TTL_UNREAD });
        const message = check && 'message' in check ? check.message : '';
        expect(message).toContain(reason);
        expect(message).toEndWith('. Nothing was written.');
        expect(message).not.toContain('fake-secret-pass-1');
      }
    });

    it('list: LLEN first, then LINDEX; another length is a conflict of every item', async () => {
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'list',
        type: 'list',
        length: '3',
        items: [{ index: '1', before: b64('b'), after: b64('B') }]
      };
      const same = by('list', { LLEN: int(3), LINDEX: bulk('b') });
      expect(await checkRedisPlan(await connect(p, same), plan)).toBeNull();
      const moved = by('list', { LLEN: int(4), LINDEX: bulk('b') });
      expect(await checkRedisPlan(await connect(p, moved), plan)).toMatchObject({
        code: WRITE_CONFLICT
      });
      const gone = by('list', { LLEN: int(3), LINDEX: nil(p) });
      expect(await checkRedisPlan(await connect(p, gone), plan)).toMatchObject({
        code: WRITE_CONFLICT
      });
    });

    it('set: SISMEMBER against present', async () => {
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'set',
        type: 'set',
        members: [{ member: b64('m'), present: true, make: 'remove' }]
      };
      expect(
        await checkRedisPlan(await connect(p, by('set', { SISMEMBER: int(1) })), plan)
      ).toBeNull();
      expect(
        await checkRedisPlan(await connect(p, by('set', { SISMEMBER: int(0) })), plan)
      ).toMatchObject({ code: WRITE_CONFLICT });
    });

    it('zset: a score as text, a RESP3 double and a RESP2 bulk alike; 0.1 is not 0.10', async () => {
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'zset',
        type: 'zset',
        members: [{ member: b64('m'), before: '1.5', after: '2' }]
      };
      const same = by('zset', { ZSCORE: double(p, '1.5') });
      expect(await checkRedisPlan(await connect(p, same), plan)).toBeNull();
      const tenth = { ...plan, members: [{ member: b64('m'), before: '0.10', after: '2' }] };
      const shorter = by('zset', { ZSCORE: double(p, '0.1') });
      expect(await checkRedisPlan(await connect(p, shorter), tenth)).toMatchObject({
        code: WRITE_CONFLICT
      });
    });

    it('stream: XRANGE finds the entry with its fields as an array or a map', async () => {
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'stream',
        type: 'stream',
        add: [],
        del: [{ id: '1-0', before: [] }]
      };
      const entry = arr(arr(bulk('1-0'), map(p, bulk('f'), bulk('v'))));
      expect(
        await checkRedisPlan(await connect(p, by('stream', { XRANGE: entry })), plan)
      ).toBeNull();
      expect(
        await checkRedisPlan(await connect(p, by('stream', { XRANGE: arr() })), plan)
      ).toMatchObject({ code: WRITE_CONFLICT });
    });

    it('string: STRLEN first, and GET only when the length matches', async () => {
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'string',
        type: 'string',
        before: b64('hello'),
        after: b64('world')
      };
      const sent: string[] = [];
      const answer = by('string', {
        STRLEN: (words) => {
          sent.push(words[0] ?? '');
          return int(5);
        },
        GET: (words) => {
          sent.push(words[0] ?? '');
          return bulk('hello');
        }
      });
      expect(await checkRedisPlan(await connect(p, answer), plan)).toBeNull();
      expect(sent).toEqual(['STRLEN', 'GET']);
      sent.length = 0;
      const grew = by('string', {
        STRLEN: (words) => {
          sent.push(words[0] ?? '');
          return int(6);
        }
      });
      expect(await checkRedisPlan(await connect(p, grew), plan)).toMatchObject({
        code: WRITE_CONFLICT
      });
      expect(sent).toEqual(['STRLEN']);
    });

    it('json: JSON.GET of the whole document', async () => {
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'ReJSON-RL',
        type: 'json',
        before: b64('{"a":1}'),
        after: b64('{"a":2}')
      };
      const same = by('ReJSON-RL', { 'JSON.GET': bulk('{"a":1}') });
      expect(await checkRedisPlan(await connect(p, same), plan)).toBeNull();
      const changed = by('ReJSON-RL', { 'JSON.GET': bulk('{"a":5}') });
      expect(await checkRedisPlan(await connect(p, changed), plan)).toMatchObject({
        code: WRITE_CONFLICT
      });
    });

    it('a gone key, another type, and a read the server refused', async () => {
      const gone = by('none', { HMGET: arr(nil(p), nil(p)) });
      expect(await checkRedisPlan(await connect(p, gone), hashPlan)).toMatchObject({
        code: KEY_GONE
      });
      // The read of another type answers WRONGTYPE, and the type answers first.
      const other = by('string', {
        HMGET: '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n'
      });
      expect(await checkRedisPlan(await connect(p, other), hashPlan)).toEqual({
        code: KEY_CHANGED,
        message: 'This key is now of type string. Nothing was written.'
      });
      const denied = by('hash', { HMGET: '-NOPERM No permissions to access a key\r\n' });
      const error = await rejection(checkRedisPlan(await connect(p, denied), hashPlan));
      expect(error).toBeInstanceOf(RedisServerError);
      // The keep of a short value does not cut the error line.
      expect([(error as RedisServerError).prefix, error.message]).toEqual([
        'NOPERM',
        'NOPERM No permissions to access a key'
      ]);
    });
  });

  describe(`a value past the reader's bound on RESP${p}`, () => {
    it('a hash field, a list item, a JSON document and a string of 70 MB are a conflict, not an error', async () => {
      const hash = by('hash', { HMGET: `*2\r\n${HUGE}` });
      expect(await checkRedisPlan(await connect(p, hash), hashPlan)).toMatchObject({
        code: WRITE_CONFLICT
      });
      // The cut item ends the connection: the next item's read never answers, and still the
      // check answers a conflict.
      const list: RedisChangePlan = {
        key: KEY,
        expect: 'list',
        type: 'list',
        length: '2',
        items: [
          { index: '0', before: b64('a'), after: b64('A') },
          { index: '1', before: b64('b'), after: b64('B') }
        ]
      };
      const items = by('list', { LLEN: int(2), LINDEX: (words) => (words[2] === '0' ? HUGE : '') });
      expect(await checkRedisPlan(await connect(p, items), list)).toEqual({
        code: WRITE_CONFLICT,
        message: conflictText(2, 2)
      });
      const json: RedisChangePlan = {
        key: KEY,
        expect: 'ReJSON-RL',
        type: 'json',
        before: b64('{"a":1}'),
        after: b64('{"a":2}')
      };
      const document = by('ReJSON-RL', { 'JSON.GET': HUGE });
      expect(await checkRedisPlan(await connect(p, document), json)).toMatchObject({
        code: WRITE_CONFLICT
      });
      // STRLEN answers the old length, and another client set a 70 MB value before GET.
      const string: RedisChangePlan = {
        key: KEY,
        expect: 'string',
        type: 'string',
        before: b64('hello'),
        after: b64('world')
      };
      const replaced = by('string', { STRLEN: int(5), GET: HUGE });
      expect(await checkRedisPlan(await connect(p, replaced), string)).toMatchObject({
        code: WRITE_CONFLICT
      });
    });

    it('the keep is one byte past the longest value: equal is whole, longer by one is whole, by two is cut', async () => {
      // A value at the line bound, so the keep is its length plus 1.
      const before = 'v'.repeat(64 * 1024);
      const plan: RedisChangePlan = {
        key: KEY,
        expect: 'hash',
        type: 'hash',
        fields: [{ field: b64('a'), before: b64(before), after: b64('x') }]
      };
      const keep = checkKeep(plan);
      expect(keep.cellBytes).toBe(before.length + 1);
      // A short value keeps the reader's line bound, so an error line is whole.
      const short = { ...plan, fields: [{ field: b64('a'), before: b64('abc'), after: b64('x') }] };
      expect(checkKeep(short as RedisChangePlan).cellBytes).toBe(64 * 1024);
      for (const [extra, cut, answer] of [
        [0, false, null],
        [1, false, WRITE_CONFLICT],
        [2, true, WRITE_CONFLICT]
      ] as const) {
        const value = before + 'w'.repeat(extra);
        const answers = by('hash', {
          HMGET: arr(bulk(value)),
          HPEXPIRETIME: arr(int(-1)),
          PING: '+PONG\r\n'
        });
        // The reply as the check reads it: whole up to the keep, then cut with its full size.
        const raw = await connect(p, answers);
        const reply = await raw.send(['HMGET', 'k', 'a'], { keep });
        const item = reply.kind === 'array' ? reply.items[0] : undefined;
        expect(item?.kind === 'bulk' ? [item.bytes.length, item.size] : item).toEqual(
          cut ? [keep.cellBytes, value.length] : [value.length, undefined]
        );
        // A cut under the reader's bound skips the rest: the connection reads the next reply.
        expect(replyText(await raw.send(['PING']))).toBe('PONG');
        const checked = await checkRedisPlan(await connect(p, answers), plan);
        expect(checked === null ? null : 'code' in checked ? checked.code : checked).toBe(answer);
      }
    });
  });
}

describe('checkPlanParts: the staged parts read again, with no WATCH and no write', () => {
  const text = (value: string): RedisReply => ({
    kind: 'bulk',
    bytes: new TextEncoder().encode(value)
  });
  const status = (value: string): RedisReply => ({
    kind: 'simple',
    bytes: new TextEncoder().encode(value)
  });
  const nilReply: RedisReply = { kind: 'null' };
  const hash = (before: string | null): RedisChangePlan => ({
    type: 'hash',
    key: btoa('h'),
    expect: 'hash',
    fields: [{ field: btoa('f'), before: before === null ? null : btoa(before), after: btoa('x') }]
  });
  /** A read that answers each command by its name, and keeps what it was sent. */
  const readOf = (answers: Record<string, RedisReply>) => {
    const sent: string[][] = [];
    const read = async (commands: RedisArgument[][]) => {
      const words = commands.map((args) =>
        args.map((arg) => (typeof arg === 'string' ? arg : new TextDecoder().decode(arg)))
      );
      sent.push(...words);
      return words.map(([name]): RedisReply => answers[name ?? ''] ?? { kind: 'null' });
    };
    return { read, sent };
  };

  it('reads TYPE and the staged fields only, and answers same, a conflict, gone or changed', async () => {
    const same = readOf({ TYPE: status('hash'), HMGET: { kind: 'array', items: [text('v')] } });
    expect(await checkPlanParts(same.read, hash('v'))).toEqual({ state: 'same' });
    expect(same.sent).toEqual([
      ['TYPE', 'h'],
      ['HMGET', 'h', 'f']
    ]);
    const other = readOf({ TYPE: status('hash'), HMGET: { kind: 'array', items: [text('w')] } });
    expect(await checkPlanParts(other.read, hash('v'))).toEqual({
      state: 'conflict',
      message: 'Another client changed the value you edited.'
    });
    expect(await checkPlanParts(readOf({ TYPE: status('none') }).read, hash('v'))).toMatchObject({
      state: 'gone'
    });
    expect(await checkPlanParts(readOf({ TYPE: status('list') }).read, hash('v'))).toEqual({
      state: 'changed',
      message: 'This key is now of type list.'
    });
    // No WATCH and no write: the reads are all it sends.
    expect(same.sent.some(([name]) => name === 'WATCH' || name === 'HSET')).toBe(false);
  });

  it("a string reads its value only when its length matches; a refused read throws the server's words", async () => {
    const plan: RedisChangePlan = {
      type: 'string',
      key: btoa('s'),
      expect: 'string',
      before: btoa('abc'),
      after: btoa('x')
    };
    const longer = readOf({ TYPE: status('string'), STRLEN: { kind: 'integer', text: '9' } });
    expect((await checkPlanParts(longer.read, plan)).state).toBe('conflict');
    expect(longer.sent.map(([name]) => name)).toEqual(['TYPE', 'STRLEN']);
    const equal = readOf({
      TYPE: status('string'),
      STRLEN: { kind: 'integer', text: '3' },
      GET: text('abc')
    });
    expect(await checkPlanParts(equal.read, plan)).toEqual({ state: 'same' });
    const denied = readOf({
      TYPE: status('hash'),
      HMGET: { kind: 'error', bytes: new TextEncoder().encode('NOPERM no') }
    });
    expect((await rejection(checkPlanParts(denied.read, hash('v')))).message).toBe('NOPERM no');
  });

  it('an add whose field is in the key now is exists, with the PART_EXISTS words', async () => {
    const there = readOf({ TYPE: status('hash'), HMGET: { kind: 'array', items: [text('w')] } });
    expect(await checkPlanParts(there.read, hash(null))).toEqual({
      state: 'exists',
      message: PART_EXISTS_CHECK_TEXT
    });
    const absent = readOf({ TYPE: status('hash'), HMGET: { kind: 'array', items: [nilReply] } });
    expect(await checkPlanParts(absent.read, hash(null))).toEqual({ state: 'same' });
  });

  it("reads in the plan's keep mode, and a value the keep cut is a conflict", async () => {
    const keeps: unknown[] = [];
    const cut = async (commands: RedisArgument[][], keep: unknown) => {
      keeps.push(keep);
      return commands.map(
        ([name]): RedisReply =>
          name === 'TYPE'
            ? status('hash')
            : {
                kind: 'array',
                items: [{ kind: 'bulk', bytes: new TextEncoder().encode('v'), size: 104857600 }]
              }
      );
    };
    expect(await checkPlanParts(cut, hash('v'))).toEqual({
      state: 'conflict',
      message: 'Another client changed the value you edited.'
    });
    expect(keeps).toEqual([checkKeep(hash('v'))]);
  });
});
