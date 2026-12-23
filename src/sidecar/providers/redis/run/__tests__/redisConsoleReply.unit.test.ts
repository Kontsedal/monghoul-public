import { describe, expect, it } from 'bun:test';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { type RedisReply, RespReader } from '@sidecar/providers/redis/client/redisReplies';
import { REDIS_SECRET_CONFIGS } from '@sidecar/providers/redis/run/redisRedaction';
import {
  type ConsoleReplyParts,
  consoleResultParts
} from '@sidecar/providers/redis/run/redisReplyJson';
import { redisResultSchema } from '@sidecar/providers/redis/run/redisResultSchema';

/**
 * What a console run stores of a reply: each RESP kind as typed JSON with exact numbers, a table
 * for a flat reply within the budget the reply leaves, the secret values of CONFIG GET hidden, each
 * error scrubbed, and a reply too deep for a stored result cut so that it validates.
 */

/** The reply of `wire`, read in the console's keep mode. */
function read(wire: string | Buffer): RedisReply {
  const reader = new RespReader();
  reader.push(typeof wire === 'string' ? Buffer.from(wire, 'latin1') : wire);
  return reader.next(RD_CONSOLE_REPLY) as RedisReply;
}

/** The commands of a console text, as the run sends them. */
const commandsOf = (text: string) =>
  tokenizeRedisText(text).flatMap((line) => (line.ok ? [line.args] : []));

const noScrub = (text: string) => text;

function parts(wire: string | Buffer, text = 'GET k', scrub = noScrub) {
  return consoleResultParts(read(wire), commandsOf(text), scrub);
}

function stored(found: ConsoleReplyParts) {
  if (found.kind !== 'reply') throw new Error('an error');
  return found;
}

const b64 = (text: string) => Buffer.from(text, 'latin1').toString('base64');
const bulk = (text: string): RedisReplyJson => ({
  kind: 'bulk',
  bytes: { base64: b64(text), size: Buffer.byteLength(text, 'latin1') }
});

/** The stored result of `found`, as the run will write it. */
function resultOf(found: ConsoleReplyParts): RedisResult {
  const reply = stored(found);
  return {
    version: 1,
    providerId: 'redis',
    operationId: 'op-1',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-11-01T12:00:00.000Z',
    executionTimeMs: 1,
    connectionTimeMs: 0,
    database: '0',
    commandClass: 'read',
    reply: reply.reply,
    ...(reply.table ? { table: reply.table } : {}),
    completeness: reply.completeness
  };
}

const valid = (found: ConsoleReplyParts) =>
  redisResultSchema.safeParse(JSON.parse(JSON.stringify(resultOf(found)))).error?.issues ?? [];

describe('consoleResultParts: the kinds', () => {
  it('stores each RESP3 kind with its exact text, and each RESP2 null as one null', () => {
    const wire =
      '*12\r\n+OK\r\n:9007199254740993\r\n$3\r\nabc\r\n_\r\n$-1\r\n*-1\r\n' +
      ',0.30000000000000004\r\n,inf\r\n,nan\r\n(3492890328409238509324850943850943825024385\r\n' +
      '#t\r\n=7\r\ntxt:abc\r\n';
    expect(stored(parts(wire)).reply).toEqual({
      kind: 'array',
      items: [
        { kind: 'simple', bytes: { base64: b64('OK'), size: 2 } },
        { kind: 'integer', text: '9007199254740993' },
        bulk('abc'),
        { kind: 'null' },
        { kind: 'null' },
        { kind: 'null' },
        { kind: 'double', text: '0.30000000000000004' },
        { kind: 'double', text: 'inf' },
        { kind: 'double', text: 'nan' },
        { kind: 'bignum', text: '3492890328409238509324850943850943825024385' },
        { kind: 'boolean', value: true },
        { kind: 'verbatim', format: 'txt', bytes: { base64: b64('abc'), size: 3 } }
      ]
    });
  });

  it('keeps the exact numbers in the table too', () => {
    const wire =
      '*5\r\n:9007199254740993\r\n,0.30000000000000004\r\n,-inf\r\n,nan\r\n' +
      '(3492890328409238509324850943850943825024385\r\n';
    const table = stored(parts(wire)).table;
    expect(table?.rows.map((row) => row[1])).toEqual([
      '9007199254740993',
      '0.30000000000000004',
      '-inf',
      'nan',
      '3492890328409238509324850943850943825024385'
    ]);
    expect(table?.columns.map((column) => [column.name, column.category, column.typeName])).toEqual(
      [
        ['entry', 'integer', 'position'],
        ['value', 'other', 'mixed']
      ]
    );
  });

  it('a top-level error is the run error with its prefix, and an EXEC item error is a node', () => {
    expect(parts('-WRONGTYPE Operation against a key\r\n')).toEqual({
      kind: 'error',
      prefix: 'WRONGTYPE',
      message: 'WRONGTYPE Operation against a key'
    });
    const block = stored(parts('*2\r\n$1\r\nv\r\n-ERR no\r\n', 'MULTI\nGET a\nINCR b\nEXEC'));
    expect(block.reply).toEqual({
      kind: 'array',
      items: [bulk('v'), { kind: 'error', bytes: { base64: b64('ERR no'), size: 6 } }]
    });
    expect(block.completeness).toEqual({ complete: true, reason: 'complete' });
  });

  it('keeps an attribute on its reply', () => {
    expect(stored(parts('|1\r\n+ttl\r\n:3\r\n$1\r\nv\r\n')).reply).toEqual({
      ...bulk('v'),
      attributes: [
        [
          { kind: 'simple', bytes: { base64: b64('ttl'), size: 3 } },
          { kind: 'integer', text: '3' }
        ]
      ]
    });
  });
});

describe('consoleResultParts: RESP2 and RESP3 forms of the common reads', () => {
  it('HGETALL: a RESP3 map has a key column; a RESP2 flat array is a list by position', () => {
    const map = stored(
      parts('%2\r\n$4\r\nname\r\n$3\r\nAda\r\n$6\r\nvisits\r\n$1\r\n9\r\n', 'HGETALL h')
    );
    expect(map.table?.rows).toEqual([
      ['name', 'Ada'],
      ['visits', '9']
    ]);
    expect(map.table?.columns.map((column) => column.typeName)).toEqual(['bulk', 'bulk']);
    const flat = stored(
      parts('*4\r\n$4\r\nname\r\n$3\r\nAda\r\n$6\r\nvisits\r\n$1\r\n9\r\n', 'HGETALL h')
    );
    expect(flat.table?.rows).toEqual([
      ['1', 'name'],
      ['2', 'Ada'],
      ['3', 'visits'],
      ['4', '9']
    ]);
  });

  it('ZRANGE WITHSCORES: RESP3 pairs are nested, with no table; RESP2 is a flat list', () => {
    const three = stored(
      parts('*2\r\n*2\r\n$1\r\na\r\n,1.5\r\n*2\r\n$1\r\nb\r\n,inf\r\n', 'ZRANGE z 0 -1 WITHSCORES')
    );
    expect(three.table).toBeUndefined();
    expect(three.reply).toMatchObject({
      kind: 'array',
      items: [{ items: [{}, { kind: 'double', text: '1.5' }] }, { items: [{}, { text: 'inf' }] }]
    });
    const two = stored(parts('*4\r\n$1\r\na\r\n$3\r\n1.5\r\n$1\r\nb\r\n$3\r\ninf\r\n'));
    expect(two.table?.rows.map((row) => row[1])).toEqual(['a', '1.5', 'b', 'inf']);
  });

  it('ZSCORE and EXISTS: a scalar has no table', () => {
    expect(stored(parts(',1.0000000000000002\r\n', 'ZSCORE z a'))).toEqual({
      kind: 'reply',
      reply: { kind: 'double', text: '1.0000000000000002' },
      completeness: { complete: true, reason: 'complete' }
    });
    expect(stored(parts('$18\r\n1.0000000000000002\r\n', 'ZSCORE z a')).reply).toEqual(
      bulk('1.0000000000000002')
    );
    expect(stored(parts(':1\r\n', 'EXISTS k')).table).toBeUndefined();
  });
});

describe('consoleResultParts: the table', () => {
  it('a set has a table by position, and a non-UTF-8 value is a bytes cell', () => {
    const set = stored(parts('~2\r\n$1\r\na\r\n$2\r\n\xff\x00\r\n', 'SMEMBERS s'));
    expect(set.table?.rows).toEqual([
      ['1', 'a'],
      ['2', { kind: 'bytes', hex: 'ff00', originalBytes: 2 }]
    ]);
    expect(set.table?.completeness).toMatchObject({ rowsComplete: true, reason: 'complete' });
  });

  it('a value the reader cut is a cut cell with its whole size, its start as text', () => {
    const size = 2 * 1024 * 1024;
    // 'é' is two bytes, so the reader's 1 MiB cut falls inside one when it starts at byte 1.
    const value = Buffer.concat([Buffer.from('a'), Buffer.from('é'.repeat(size / 2), 'utf8')]);
    const wire = Buffer.concat([
      Buffer.from(`*1\r\n$${value.length}\r\n`),
      value,
      Buffer.from('\r\n')
    ]);
    const found = stored(consoleResultParts(read(wire), commandsOf('LRANGE l 0 -1'), noScrub));
    const cell = found.table?.rows[0]?.[1] as {
      kind: string;
      prefix: string;
      originalBytes: number;
    };
    expect([cell.kind, cell.originalBytes, cell.prefix.startsWith('aé')]).toEqual([
      'truncated',
      value.length,
      true
    ]);
    expect(Buffer.byteLength(cell.prefix)).toBe(RD_CONSOLE_REPLY.cellBytes - 1);
    expect(found.completeness).toEqual({ complete: false, reason: 'value-limit' });
    expect(found.table?.completeness).toMatchObject({
      valuesComplete: false,
      reason: 'value-limit'
    });
  });

  it('a whole text list of 10,000 values of 500 bytes has every row', () => {
    // 10,000 values of 600 bytes pass 8 MiB of stored JSON, so the reader cuts that reply.
    const value = 'x'.repeat(500);
    const found = stored(parts(`*10000\r\n${`$500\r\n${value}\r\n`.repeat(10_000)}`));
    expect(found.completeness).toEqual({ complete: true, reason: 'complete' });
    expect(found.table?.rows).toHaveLength(10_000);
    expect(found.table?.completeness).toMatchObject({ rowsComplete: true, reason: 'complete' });
  });

  it("builds rows only within the table's own 8 MiB, and the reply stays whole", () => {
    // Binary values are hex in the table, so the table outgrows the reply's base64.
    const value = Buffer.alloc(1000, 0xff);
    const wire = Buffer.concat([
      Buffer.from('*5000\r\n'),
      ...Array.from({ length: 5000 }, () =>
        Buffer.concat([Buffer.from('$1000\r\n'), value, Buffer.from('\r\n')])
      )
    ]);
    const found = stored(parts(wire, 'LRANGE l 0 -1'));
    expect(found.completeness).toEqual({ complete: true, reason: 'complete' });
    expect(found.reply.kind === 'array' && found.reply.items.length).toBe(5000);
    const rows = found.table?.rows.length ?? 0;
    expect(rows).toBeGreaterThan(1000);
    expect(rows).toBeLessThan(5000);
    expect(found.table?.completeness).toMatchObject({ rowsComplete: false, reason: 'byte-limit' });
    const table = Buffer.byteLength(JSON.stringify(found.table?.rows));
    expect(table).toBeLessThanOrEqual(RD_CONSOLE_REPLY.payloadBytes + 64);
    expect(Buffer.byteLength(JSON.stringify(found.reply))).toBeLessThanOrEqual(
      RD_CONSOLE_REPLY.payloadBytes
    );
  });

  it('a list the reader cut at 10,000 items has a table of them, cut by rows', () => {
    const found = stored(parts(`*20000\r\n${':1\r\n'.repeat(20_000)}`, 'LRANGE l 0 -1'));
    expect(found.completeness).toEqual({ complete: false, reason: 'item-limit' });
    expect(found.table?.rows).toHaveLength(10_000);
    expect(found.table?.completeness).toMatchObject({ rowsComplete: false, reason: 'row-limit' });
    expect(valid(stored(found))).toEqual([]);
  });

  it('a nested reply, a scalar and an error have no table; an empty list has an empty one', () => {
    expect(stored(parts('*1\r\n*0\r\n')).table).toBeUndefined();
    expect(stored(parts('+OK\r\n')).table).toBeUndefined();
    expect(stored(parts('*0\r\n')).table?.rows).toEqual([]);
  });

  it('the worst stored row of many tiny nodes stays under 17 MiB', () => {
    const inner = `*1000\r\n${':1\r\n'.repeat(1000)}`;
    const found = stored(parts(`*1000\r\n${inner.repeat(1000)}`));
    expect(found.completeness.reason).toBe('byte-limit');
    expect(Buffer.byteLength(JSON.stringify(resultOf(found)))).toBeLessThan(17 * 1024 * 1024);
    // The reader's budget bounds the stored reply itself, near 8 MiB.
    expect(Buffer.byteLength(JSON.stringify(found.reply))).toBeLessThanOrEqual(
      RD_CONSOLE_REPLY.payloadBytes
    );
  });
});

describe('consoleResultParts: secrets', () => {
  const names = [...REDIS_SECRET_CONFIGS];
  const configWire = (map: boolean) => {
    const pairs = [...names, 'maxmemory'].map(
      (name) => `$${name.length}\r\n${name}\r\n$6\r\nvalue1\r\n`
    );
    return `${map ? '%' : '*'}${map ? pairs.length : pairs.length * 2}\r\n${pairs.join('')}`;
  };
  const shown = (found: ConsoleReplyParts) => JSON.stringify(stored(found));
  const hidden = b64('hidden by Monghoul');
  const value1 = b64('value1');
  const count = (text: string, part: string) => text.split(part).length - 1;

  it('hides the seven secret configurations of CONFIG GET * in a map and a flat array', () => {
    for (const map of [true, false]) {
      const found = shown(parts(configWire(map), 'CONFIG GET *'));
      // Only maxmemory keeps its value: once in the reply, once in the table.
      expect([count(found, hidden), count(found, value1)]).toEqual([names.length, 1]);
      expect([count(found, '"hidden by Monghoul"'), count(found, '"value1"')]).toEqual([
        names.length,
        1
      ]);
    }
  });

  it('hides them inside an EXEC reply too, and leaves the other items', () => {
    const wire = `*2\r\n${configWire(true)}$6\r\nvalue1\r\n`;
    const found = shown(parts(wire, 'MULTI\nCONFIG GET *\nGET k\nEXEC'));
    expect([count(found, hidden), count(found, value1)]).toEqual([names.length, 2]);
    // The same reply to commands with no CONFIG GET hides nothing.
    const plain = shown(parts(wire, 'MULTI\nGET a\nGET k\nEXEC'));
    expect([count(plain, hidden), count(plain, value1)]).toEqual([0, names.length + 2]);
  });

  it('scrubs the top-level error and an error node inside the reply', () => {
    const scrub = (text: string) => text.replaceAll('s3cret-pass', '<hidden>');
    expect(parts('-ERR bad s3cret-pass\r\n', 'AUTH s3cret-pass', scrub)).toEqual({
      kind: 'error',
      prefix: 'ERR',
      message: 'ERR bad <hidden>'
    });
    const found = parts('*1\r\n-ERR bad s3cret-pass\r\n', 'MULTI\nGET k\nEXEC', scrub);
    expect(stored(found).reply).toEqual({
      kind: 'array',
      items: [{ kind: 'error', bytes: { base64: b64('ERR bad <hidden>'), size: 16 } }]
    });
  });
});

describe('consoleResultParts: depth', () => {
  it('cuts a reply deeper than the keep mode, and the cut validates as a stored result', () => {
    let reply: RedisReply = { kind: 'integer', text: '7' };
    for (let level = 0; level < 200; level++) reply = { kind: 'array', items: [reply] };
    const found = consoleResultParts(reply, commandsOf('GET k'), noScrub);
    expect(stored(found).completeness).toEqual({ complete: false, reason: 'depth-limit' });
    expect(valid(found)).toEqual([]);
    let node = stored(found).reply;
    let levels = 0;
    while (node.kind === 'array' && node.items[0]) {
      node = node.items[0];
      levels++;
    }
    expect([levels, node]).toEqual([
      RD_CONSOLE_REPLY.depth,
      { kind: 'array', items: [], cut: { kept: 0, total: 1 } }
    ]);
  });

  it('the keep mode cut at depth 65 validates too, and says depth-limit', () => {
    const found = parts(`${'*1\r\n'.repeat(70)}:7\r\n`);
    expect(stored(found).completeness).toEqual({ complete: false, reason: 'depth-limit' });
    expect(valid(found)).toEqual([]);
  });
});

describe('consoleResultParts: the edges', () => {
  const array = (items: RedisReply[]): RedisReply => ({ kind: 'array', items });
  const errorNode = (bytes: Uint8Array, size?: number): RedisReply => ({
    kind: 'error',
    bytes,
    ...(size === undefined ? {} : { size })
  });

  it("keeps the reader's first bound before a backstop's cut", () => {
    let reply: RedisReply = { kind: 'integer', text: '7' };
    for (let level = 0; level < 100; level++) reply = array([reply]);
    reply.cutBy = 'value-limit';
    const found = stored(consoleResultParts(reply, commandsOf('GET k'), noScrub));
    expect(found.completeness).toEqual({ complete: false, reason: 'value-limit' });
  });

  it('a list of more than 10,000 items read with no keep is cut to 10,000, in the reply and the table', () => {
    const items = Array.from({ length: 10_001 }, () => ({ kind: 'integer', text: '1' }) as const);
    const found = stored(consoleResultParts(array(items), commandsOf('LRANGE l 0 -1'), noScrub));
    expect(found.completeness).toEqual({ complete: false, reason: 'item-limit' });
    expect(found.reply).toMatchObject({ cut: { kept: 10_000, total: 10_001 } });
    expect(found.table?.rows).toHaveLength(10_000);
    expect(found.table?.completeness).toMatchObject({ rowsComplete: false, reason: 'row-limit' });
  });

  it('an error the scrub leaves keeps its exact bytes; a cut one it changes keeps its size', () => {
    const raw = Uint8Array.from([0x45, 0x52, 0x52, 0x20, 0xff]);
    const exact = stored(
      consoleResultParts(array([errorNode(raw)]), commandsOf('MULTI\nGET k\nEXEC'), noScrub)
    );
    expect(exact.reply).toEqual({
      kind: 'array',
      items: [{ kind: 'error', bytes: { base64: Buffer.from(raw).toString('base64'), size: 5 } }]
    });
    const scrub = (text: string) => text.replaceAll('s3cret', '<hidden>');
    const cut = errorNode(new TextEncoder().encode('ERR s3cret'), 5000);
    const found = stored(consoleResultParts(array([cut]), commandsOf('MULTI\nGET k\nEXEC'), scrub));
    expect(found.reply).toEqual({
      kind: 'array',
      items: [{ kind: 'error', bytes: { base64: b64('ERR <hidden>'), size: 5000 } }]
    });
    // A scrubbed start longer than the size it had is whole, and the stored result validates.
    const short = errorNode(new TextEncoder().encode('ERR s3cret'), 11);
    const grown = consoleResultParts(array([short]), commandsOf('MULTI\nGET k\nEXEC'), scrub);
    expect(stored(grown).reply).toEqual({
      kind: 'array',
      items: [{ kind: 'error', bytes: { base64: b64('ERR <hidden>'), size: 12 } }]
    });
    expect(valid(grown)).toEqual([]);
  });

  it('hides only the items of CONFIG GET in a block, and nothing for another CONFIG command', () => {
    const named = array([
      { kind: 'bulk', bytes: new TextEncoder().encode('requirepass') },
      { kind: 'bulk', bytes: new TextEncoder().encode('value1') }
    ]);
    const block = JSON.stringify(
      stored(
        consoleResultParts(
          array([named, named]),
          commandsOf('MULTI\nCONFIG GET requirepass\nLRANGE l 0 -1\nEXEC'),
          noScrub
        )
      )
    );
    expect([
      block.split(b64('value1')).length - 1,
      block.split(b64('hidden by Monghoul')).length - 1
    ]).toEqual([1, 1]);
    const help = JSON.stringify(
      stored(consoleResultParts(named, commandsOf('CONFIG HELP'), noScrub))
    );
    expect(help).not.toContain(b64('hidden by Monghoul'));
  });
});

describe('consoleResultParts: ACL password hashes', () => {
  const hash = 'a'.repeat(64);
  const shown = (found: ConsoleReplyParts) => JSON.stringify(stored(found));
  const b64Of = (text: string) => Buffer.from(text).toString('base64');

  it('ACL LIST hides each hash in a rule line, and leaves the rest', () => {
    const line = `user app on #${hash} ~* +@read`;
    const found = parts(`*1\r\n$${line.length}\r\n${line}\r\n`, 'ACL LIST');
    expect(shown(found)).not.toContain(hash);
    expect(shown(found)).toContain(b64Of('user app on #<hidden> ~* +@read'));
  });

  it('ACL GETUSER hides the passwords field in a map and a flat array, also in a block', () => {
    const fields = `$5\r\nflags\r\n*1\r\n$2\r\non\r\n$9\r\npasswords\r\n*1\r\n$64\r\n${hash}\r\n`;
    for (const wire of [`%2\r\n${fields}`, `*4\r\n${fields}`]) {
      const found = parts(wire, 'ACL GETUSER app');
      expect(shown(found)).not.toContain(b64Of(hash).slice(0, 40));
      expect(shown(found)).toContain(b64Of('<hidden>'));
    }
    const block = parts(`*1\r\n%2\r\n${fields}`, 'MULTI\nACL GETUSER app\nEXEC');
    expect(shown(block)).not.toContain(b64Of(hash).slice(0, 40));
  });
});
