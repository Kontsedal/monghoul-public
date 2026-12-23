import { describe, expect, it } from 'bun:test';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import {
  encodeCommand,
  NODE_COST,
  type RedisReply,
  type RespKeep,
  RespLimitError,
  RespProtocolError,
  RespReader,
  replyText
} from '@sidecar/providers/redis/client/redisReplies';

/**
 * The RESP codec of our own Redis client: every RESP2 and RESP3 type, bytes kept as bytes, numbers
 * kept as text, and a reply read whole however the socket cuts it.
 */

const bytes = (text: string) => Uint8Array.from(Buffer.from(text, 'latin1'));

/** Every reply in `wire`, fed in chunks of `size` bytes. */
function readAll(wire: Buffer | string, size = Number.POSITIVE_INFINITY): RedisReply[] {
  const data = typeof wire === 'string' ? Buffer.from(wire, 'latin1') : wire;
  const reader = new RespReader();
  const out: RedisReply[] = [];
  for (let at = 0; at < data.length; at += Math.min(size, data.length)) {
    reader.push(data.subarray(at, at + Math.min(size, data.length)));
    for (let reply = reader.next(); reply; reply = reader.next()) out.push(reply);
  }
  return out;
}

describe('the RESP reader', () => {
  it('reads every RESP2 type, with RESP2 nulls as one null', () => {
    expect(readAll('+OK\r\n-ERR no\r\n:42\r\n$5\r\nhello\r\n$-1\r\n*-1\r\n*0\r\n')).toEqual([
      { kind: 'simple', bytes: bytes('OK') },
      { kind: 'error', bytes: bytes('ERR no') },
      { kind: 'integer', text: '42' },
      { kind: 'bulk', bytes: bytes('hello') },
      { kind: 'null' },
      { kind: 'null' },
      { kind: 'array', items: [] }
    ]);
  });

  it('reads every RESP3 type, with numbers as their text', () => {
    const wire =
      '_\r\n,1.5\r\n,inf\r\n,-inf\r\n,nan\r\n,1e+300\r\n#t\r\n#f\r\n' +
      '(3492890328409238509324850943850943825024385\r\n' +
      '!8\r\nSYNTAX x\r\n=15\r\ntxt:Some string\r\n' +
      '~2\r\n:1\r\n:2\r\n%1\r\n+key\r\n:9007199254740993\r\n>2\r\n+message\r\n+hi\r\n';
    expect(readAll(wire)).toEqual([
      { kind: 'null' },
      { kind: 'double', text: '1.5' },
      { kind: 'double', text: 'inf' },
      { kind: 'double', text: '-inf' },
      { kind: 'double', text: 'nan' },
      { kind: 'double', text: '1e+300' },
      { kind: 'boolean', value: true },
      { kind: 'boolean', value: false },
      { kind: 'bignum', text: '3492890328409238509324850943850943825024385' },
      { kind: 'error', bytes: bytes('SYNTAX x') },
      { kind: 'verbatim', format: 'txt', bytes: bytes('Some string') },
      {
        kind: 'set',
        items: [
          { kind: 'integer', text: '1' },
          { kind: 'integer', text: '2' }
        ]
      },
      {
        kind: 'map',
        entries: [
          [
            { kind: 'simple', bytes: bytes('key') },
            { kind: 'integer', text: '9007199254740993' }
          ]
        ]
      },
      {
        kind: 'push',
        items: [
          { kind: 'simple', bytes: bytes('message') },
          { kind: 'simple', bytes: bytes('hi') }
        ]
      }
    ]);
  });

  it('keeps bytes that are not UTF-8, a NUL and a CRLF inside a blob string', () => {
    const value = Buffer.from([0x00, 0xff, 0xc3, 0x28, 0x0d, 0x0a, 0x41]);
    const wire = Buffer.concat([Buffer.from(`$${value.length}\r\n`), value, Buffer.from('\r\n')]);
    const [reply] = readAll(wire);
    expect(reply).toEqual({ kind: 'bulk', bytes: Uint8Array.from(value) });
    // A message's text has U+FFFD for each byte that is not UTF-8.
    expect(replyText(reply as RedisReply)).toBe('\u0000��(\r\nA');
  });

  it('reads a nested reply the same when it comes one byte at a time', () => {
    const wire = '*3\r\n$3\r\nabc\r\n*2\r\n:1\r\n%1\r\n+a\r\n$0\r\n\r\n,0.1\r\n+next\r\n';
    const whole = readAll(wire);
    expect(readAll(wire, 1)).toEqual(whole);
    expect(whole).toHaveLength(2);
    expect(whole[0]).toMatchObject({
      kind: 'array',
      items: [{}, { kind: 'array' }, { kind: 'double' }]
    });
  });

  it('reads a large reply in chunks once: 100,000 items and a 1 MiB string', () => {
    const items = Array.from({ length: 100_000 }, (_, i) => `$${String(i).length}\r\n${i}\r\n`);
    const big = 'x'.repeat(1 << 20);
    const wire = `*100000\r\n${items.join('')}$${big.length}\r\n${big}\r\n`;
    const replies = readAll(wire, 65_536);
    expect(replies).toHaveLength(2);
    const array = replies[0] as Extract<RedisReply, { kind: 'array' }>;
    expect(array.items).toHaveLength(100_000);
    expect(array.items[99_999]).toEqual({ kind: 'bulk', bytes: bytes('99999') });
    expect((replies[1] as Extract<RedisReply, { kind: 'bulk' }>).bytes.length).toBe(1 << 20);
  });

  it('keeps an attribute on the reply after it, a container too', () => {
    const [plain, container] = readAll(
      '|1\r\n+ttl\r\n:3\r\n+value\r\n|1\r\n+a\r\n:1\r\n*1\r\n:7\r\n'
    );
    expect(plain).toEqual({
      kind: 'simple',
      bytes: bytes('value'),
      attributes: [
        [
          { kind: 'simple', bytes: bytes('ttl') },
          { kind: 'integer', text: '3' }
        ]
      ]
    });
    expect(container).toEqual({
      kind: 'array',
      items: [{ kind: 'integer', text: '7' }],
      attributes: [
        [
          { kind: 'simple', bytes: bytes('a') },
          { kind: 'integer', text: '1' }
        ]
      ]
    });
  });

  it('refuses bytes that are not RESP', () => {
    expect(() => readAll('?what\r\n')).toThrow(RespProtocolError);
    expect(() => readAll(':4x\r\n')).toThrow(RespProtocolError);
    expect(() => readAll('$3\r\nabcd\r\n')).toThrow(RespProtocolError);
    expect(() => readAll('#x\r\n')).toThrow(RespProtocolError);
    expect(() => readAll('$600000000\r\n')).toThrow(RespProtocolError);
  });
});

describe('encodeCommand', () => {
  it('writes an array of blob strings, text as UTF-8 and bytes as they are', () => {
    expect(encodeCommand(['SET', 'k😀', Uint8Array.from([0, 255])]).toString('latin1')).toBe(
      `*3\r\n$3\r\nSET\r\n$5\r\n${Buffer.from('k😀', 'utf8').toString('latin1')}\r\n$2\r\n\u0000ÿ\r\n`
    );
  });
});

describe("the reader's bounds and shape", () => {
  const limitOf = (wire: string, limits: ConstructorParameters<typeof RespReader>[0]) => {
    const reader = new RespReader(limits);
    reader.push(Buffer.from(wire, 'latin1'));
    try {
      reader.next();
    } catch (error) {
      return error instanceof RespLimitError ? error.limit : 'other';
    }
    return 'none';
  };

  it('refuses a reply past its bytes, its values or the line length, before it keeps the bytes', () => {
    // A blob header alone is refused: the reader does not wait for its bytes.
    expect(limitOf('$70000000\r\n', {})).toBe('bytes');
    expect(limitOf('*2000000\r\n', {})).toBe('items');
    expect(limitOf(`+${'x'.repeat(70_000)}`, {})).toBe('line');
    expect(limitOf('*3\r\n:1\r\n:2\r\n:3\r\n', { maxReplyItems: 3 })).toBe('items');
    expect(limitOf('*3\r\n:1\r\n:2\r\n:3\r\n', { maxReplyItems: 4 })).toBe('none');
    expect(limitOf('$10\r\n0123456789\r\n', { maxReplyBytes: 16 })).toBe('bytes');
    expect(limitOf('$10\r\n0123456789\r\n', { maxReplyBytes: 17 })).toBe('none');
  });

  it('counts the bounds per top-level reply: many small replies pass', () => {
    const wire = ':1\r\n'.repeat(1000);
    expect(readAllWith(wire, { maxReplyItems: 2 })).toHaveLength(1000);
  });

  it('closes 200,000 nested arrays with no deep stack', () => {
    const depth = 200_000;
    const reply = readAll(`${'*1\r\n'.repeat(depth)}:7\r\n`)[0];
    let level = 0;
    let node = reply;
    while (node?.kind === 'array') {
      node = node.items[0];
      level++;
    }
    expect(level).toBe(depth);
    expect(node).toEqual({ kind: 'integer', text: '7' });
  });

  it('merges two attributes in a row onto the reply after them', () => {
    const [reply] = readAll('|1\r\n+a\r\n:1\r\n|1\r\n+b\r\n:2\r\n+value\r\n');
    expect(reply?.attributes?.map(([key]) => replyText(key))).toEqual(['a', 'b']);
    expect(reply).toMatchObject({ kind: 'simple' });
  });

  it('reads a 32 MiB blob that comes in 64 KiB chunks', () => {
    const size = 32 * 1024 * 1024;
    const wire = Buffer.concat([
      Buffer.from(`$${size}\r\n`),
      Buffer.alloc(size, 0x61),
      Buffer.from('\r\n')
    ]);
    // Each chunk is copied once, not the whole rest per chunk. The bytes the joins copy prove it,
    // where a time bound is flaky on a loaded CI runner.
    const concat = Buffer.concat;
    let joined = 0;
    Buffer.concat = ((list: readonly Uint8Array[], total?: number) => {
      const out = concat(list, total);
      joined += out.length;
      return out;
    }) as typeof Buffer.concat;
    let reply: RedisReply | undefined;
    try {
      [reply] = readAll(wire, 65_536);
    } finally {
      Buffer.concat = concat;
    }
    expect(reply?.kind === 'bulk' && reply.bytes.length).toBe(size);
    expect(joined).toBeLessThan(3 * size);
  });
});

function readAllWith(
  wire: string,
  limits: ConstructorParameters<typeof RespReader>[0]
): RedisReply[] {
  const reader = new RespReader(limits);
  reader.push(Buffer.from(wire, 'latin1'));
  const out: RedisReply[] = [];
  for (let reply = reader.next(); reply; reply = reader.next()) out.push(reply);
  return out;
}

/** A seeded random number in [0, 1): the same seed gives the same replies on every run. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The wire of a random reply of every RESP2 and RESP3 kind, nested to `depth`, as latin1. */
function randomWire(random: () => number, depth: number): string {
  const count = (most: number) => Math.floor(random() ** 2 * most);
  const text = (length: number, line: boolean) =>
    Array.from({ length }, () => {
      const byte = Math.floor(random() * 256);
      return String.fromCharCode(line && (byte === 10 || byte === 13) ? 65 : byte);
    }).join('');
  const blob = (prefix: string, body: string) => `${prefix}${body.length}\r\n${body}\r\n`;
  const attribute =
    random() < 0.05 ? `|1\r\n+ttl\r\n:${count(100)}\r\n` : random() < 0.01 ? '|0\r\n' : '';
  const kind = Math.floor(random() * (depth > 0 ? 15 : 11));
  const items = (length: number) =>
    Array.from({ length }, () => randomWire(random, depth - 1)).join('');
  const integer = random() < 0.1 ? '9007199254740993' : String(Math.floor(random() * 2e6) - 1e6);
  const double = ['1.5', 'inf', '-inf', 'nan', '0.30000000000000004', '1e+300'][count(6)];
  switch (kind) {
    case 0:
      return `${attribute}+${text(count(40), true)}\r\n`;
    case 1:
      return `${attribute}-ERR ${text(count(40), true)}\r\n`;
    case 2:
      return `${attribute}:${integer}\r\n`;
    case 3:
      return attribute + blob('$', text(count(random() < 0.05 ? 3000 : 40), false));
    case 4:
      return attribute + (['_\r\n', '$-1\r\n', '*-1\r\n'][count(3)] as string);
    case 5:
      return `${attribute},${double}\r\n`;
    case 6:
      return `${attribute}#${random() < 0.5 ? 't' : 'f'}\r\n`;
    case 7:
      return `${attribute}(3492890328409238509324850943850943825024385\r\n`;
    case 8:
      return attribute + blob('!', `SYNTAX ${text(count(40), false)}`);
    case 9:
      return attribute + blob('=', `txt:${text(count(40), false)}`);
    case 10:
      return attribute + blob('$', '');
    case 11:
    case 12: {
      const length = count(12);
      return `${attribute}${kind === 11 ? '*' : '~'}${length}\r\n${items(length)}`;
    }
    case 13: {
      const length = count(12);
      return `${attribute}>${length}\r\n${items(length)}`;
    }
    default: {
      const length = count(8);
      return `${attribute}%${length}\r\n${items(length * 2)}`;
    }
  }
}

/** Every reply of `wire` read in random chunks, each reply in the keep mode `keep`. */
function readKept(wire: Buffer, random: () => number, keep?: RespKeep): RedisReply[] {
  const reader = new RespReader();
  const out: RedisReply[] = [];
  for (let at = 0; at < wire.length; ) {
    const size = 1 + Math.floor(random() ** 3 * 4096);
    reader.push(wire.subarray(at, at + size));
    at += size;
    for (let reply = reader.next(keep); reply; reply = reader.next(keep)) out.push(reply);
  }
  return out;
}

/** What a kept tree costs the keep mode's budget, as the reader counts it. */
function costOf(reply: RedisReply): number {
  const own =
    'bytes' in reply
      ? Math.ceil(reply.bytes.length / 3) * 4
      : 'text' in reply
        ? reply.text.length
        : reply.kind === 'boolean'
          ? 1
          : 0;
  const children =
    'items' in reply
      ? reply.items
      : 'entries' in reply
        ? reply.entries.flat()
        : ([] as RedisReply[]);
  const attributes = (reply.attributes ?? []).flat();
  return (
    NODE_COST + own + [...children, ...attributes].reduce((sum, child) => sum + costOf(child), 0)
  );
}

/** `kept` is a part of `whole`: each cut node says the server's counts, each other node is whole. */
function expectPart(kept: RedisReply, whole: RedisReply, keep: RespKeep): void {
  expect(kept.kind).toBe(whole.kind);
  const keptAttributes = (kept.attributes ?? []).flat();
  const wholeAttributes = (whole.attributes ?? []).flat();
  expect(keptAttributes.length).toBe(wholeAttributes.length);
  keptAttributes.forEach((node, i) => {
    expectPart(node, wholeAttributes[i] as RedisReply, keep);
  });
  if ('bytes' in kept && 'bytes' in whole) {
    expect(kept.size ?? kept.bytes.length).toBe(whole.bytes.length);
    expect(kept.bytes.length).toBeLessThanOrEqual(keep.cellBytes);
    expect(kept.bytes).toEqual(whole.bytes.subarray(0, kept.bytes.length));
    return;
  }
  const keptItems = 'items' in kept ? kept.items : 'entries' in kept ? kept.entries.flat() : null;
  const wholeItems =
    'items' in whole ? whole.items : 'entries' in whole ? whole.entries.flat() : null;
  if (keptItems && wholeItems) {
    const pairs = kept.kind === 'map' ? 2 : 1;
    const cut = 'cut' in kept ? kept.cut : undefined;
    expect(cut?.total ?? keptItems.length / pairs).toBe(wholeItems.length / pairs);
    if (cut) expect([cut.kept, cut.kept < cut.total]).toEqual([keptItems.length / pairs, true]);
    expect(keptItems.length / pairs).toBeLessThanOrEqual(keep.items);
    keptItems.forEach((node, i) => {
      expectPart(node, wholeItems[i] as RedisReply, keep);
    });
    return;
  }
  const { cutBy: _cutBy, ...rest } = kept;
  expect(rest).toEqual(whole);
}

describe('the keep mode of a console reply', () => {
  const WIDE: RespKeep = { items: 1e6, payloadBytes: 1e9, cellBytes: 1e9, depth: 1000 };
  const SMALL: RespKeep = { items: 3, payloadBytes: 600, cellBytes: 5, depth: 3 };
  const replies = (seed: number, length: number) => {
    const random = seeded(seed);
    return Array.from({ length }, () => Buffer.from(randomWire(random, 4), 'latin1'));
  };

  it('reads 2,000 random replies in random chunks as the plain reader does, with wide bounds', () => {
    for (let stream = 0; stream < 20; stream++) {
      const wire = Buffer.concat(replies(stream + 1, 100));
      const plain = readAll(wire);
      expect(plain).toHaveLength(100);
      expect(readKept(wire, seeded(stream + 101), WIDE)).toEqual(plain);
    }
  });

  it('keeps a part of 2,000 random replies with small bounds, and says each cut', () => {
    const random = seeded(7);
    let cuts = 0;
    for (const wire of replies(42, 2000)) {
      const [whole] = readAll(wire);
      const kept = readKept(wire, random, SMALL)[0] as RedisReply;
      if (kept.kind === 'null' && kept.cutBy) {
        cuts++;
        continue;
      }
      expectPart(kept, whole as RedisReply, SMALL);
      expect(costOf(kept)).toBeLessThanOrEqual(SMALL.payloadBytes);
      if (kept.cutBy) cuts++;
      else expect(kept).toEqual(whole as RedisReply);
    }
    // The bounds cut a good share of the replies, so the property tests the cut paths.
    expect(cuts).toBeGreaterThan(200);
  });

  it('keeps 10,000 items of a list or a map of 20,000, and says the total', () => {
    const reader = new RespReader();
    reader.push(Buffer.from(`*20000\r\n${':1\r\n'.repeat(20_000)}`));
    const array = reader.next(RD_CONSOLE_REPLY);
    expect(array).toMatchObject({ kind: 'array', cut: { kept: 10_000, total: 20_000 } });
    expect(array?.kind === 'array' && array.items.length).toBe(10_000);
    expect(array?.cutBy).toBe('item-limit');
    expect(reader.abandoned).toBe(true);
    const map = new RespReader();
    map.push(Buffer.from(`%20000\r\n${'+f\r\n:1\r\n'.repeat(20_000)}`));
    const read = map.next(RD_CONSOLE_REPLY);
    expect(read).toMatchObject({ kind: 'map', cut: { kept: 10_000, total: 20_000 } });
    expect(read?.kind === 'map' && read.entries.length).toBe(10_000);
    // A header of two million items is no limit in keep mode; the plain reader refuses it.
    const huge = new RespReader();
    huge.push(Buffer.from(`*2000000\r\n${':1\r\n'.repeat(10_000)}`));
    expect(huge.next(RD_CONSOLE_REPLY)).toMatchObject({
      cut: { kept: 10_000, total: 2_000_000 }
    });
  });

  it('keeps 1 MiB of a 3 MiB string with its size, skips the rest, and reads the next reply', () => {
    const size = 3 * 1024 * 1024;
    const wire = Buffer.concat([
      Buffer.from(`$${size}\r\n`),
      Buffer.alloc(size, 0x61),
      Buffer.from('\r\n*1\r\n+next\r\n')
    ]);
    const read = readKept(wire, () => 0.9, RD_CONSOLE_REPLY);
    expect(read).toHaveLength(2);
    const [cut, next] = read as [Extract<RedisReply, { kind: 'bulk' }>, RedisReply];
    expect([cut.kind, cut.bytes.length, cut.size, cut.cutBy]).toEqual([
      'bulk',
      RD_CONSOLE_REPLY.cellBytes,
      size,
      'value-limit'
    ]);
    expect(next).toEqual({ kind: 'array', items: [{ kind: 'simple', bytes: bytes('next') }] });
  });

  it('stops at a value whose rest passes the bound, without reading the rest', () => {
    const reader = new RespReader();
    reader.push(Buffer.from(`*2\r\n$70000000\r\n${'a'.repeat(RD_CONSOLE_REPLY.cellBytes)}`));
    const read = reader.next(RD_CONSOLE_REPLY);
    // The stop lost an item, which says more than the value's cut.
    expect(read).toMatchObject({ kind: 'array', cut: { kept: 1, total: 2 }, cutBy: 'byte-limit' });
    expect(read?.kind === 'array' && read.items[0]).toMatchObject({
      kind: 'bulk',
      size: 70_000_000
    });
    expect(reader.abandoned).toBe(true);
    // The reader reads nothing after it stopped.
    reader.push(Buffer.from('+more\r\n'));
    expect(reader.next(RD_CONSOLE_REPLY)).toBeUndefined();
  });

  it('keeps a long error line as a value, and still refuses a long number line', () => {
    const kept = (wire: string) => {
      const reader = new RespReader();
      reader.push(Buffer.from(wire, 'latin1'));
      return reader.next(RD_CONSOLE_REPLY);
    };
    const line = `ERR ${'x'.repeat(200 * 1024)}`;
    expect(kept(`-${line}\r\n`)).toEqual({ kind: 'error', bytes: bytes(line) });
    const long = `-ERR ${'y'.repeat(2 * 1024 * 1024)}\r\n`;
    const cut = kept(long) as Extract<RedisReply, { kind: 'error' }>;
    expect([cut.kind, cut.size, cut.bytes.length, cut.cutBy]).toEqual([
      'error',
      long.length - 3,
      RD_CONSOLE_REPLY.cellBytes,
      'value-limit'
    ]);
    expect(() => kept(`:${'1'.repeat(70_000)}\r\n`)).toThrow(RespLimitError);
    expect(() => kept(`+${'z'.repeat(9 * 1024 * 1024)}`)).toThrow(RespLimitError);
  });

  it('keeps 64 levels and cuts the 65th, with no items', () => {
    const at = (levels: number) => {
      const reader = new RespReader();
      reader.push(Buffer.from(`${'*1\r\n'.repeat(levels)}:7\r\n`));
      return reader.next(RD_CONSOLE_REPLY) as RedisReply;
    };
    const innermost = (reply: RedisReply) => {
      let node = reply;
      while (node.kind === 'array' && node.items[0]) node = node.items[0];
      return node;
    };
    expect(at(64).cutBy).toBeUndefined();
    expect(innermost(at(64))).toEqual({ kind: 'integer', text: '7' });
    expect(at(65).cutBy).toBe('depth-limit');
    expect(innermost(at(65))).toEqual({ kind: 'array', items: [], cut: { kept: 0, total: 1 } });
  });

  it('counts each node in the budget: a million empty arrays stop under 8 MiB', () => {
    const inner = `*1000\r\n${'*0\r\n'.repeat(1000)}`;
    const reader = new RespReader();
    reader.push(Buffer.from(`*1000\r\n${inner.repeat(1000)}`));
    const read = reader.next(RD_CONSOLE_REPLY) as Extract<RedisReply, { kind: 'array' }>;
    expect(read.cutBy).toBe('byte-limit');
    expect(read.cut?.total).toBe(1000);
    expect(costOf(read)).toBeLessThanOrEqual(RD_CONSOLE_REPLY.payloadBytes);
    expect(costOf(read)).toBeGreaterThan(RD_CONSOLE_REPLY.payloadBytes - 1000);
  });

  it('a reply keeps the keep mode it started with, and each reply has its own budget', () => {
    const reader = new RespReader();
    reader.push(Buffer.from('*5\r\n:1\r\n'));
    expect(reader.next(SMALL)).toBeUndefined();
    reader.push(Buffer.from(':2\r\n:3\r\n:4\r\n:5\r\n'));
    // The connection passes the waiting command's mode; a reply in progress keeps its own.
    expect(reader.next()).toEqual({
      kind: 'array',
      items: [
        { kind: 'integer', text: '1' },
        { kind: 'integer', text: '2' },
        { kind: 'integer', text: '3' }
      ],
      cut: { kept: 3, total: 5 },
      cutBy: 'item-limit'
    });
    const keep = { ...SMALL, items: 10, payloadBytes: 300 };
    const twice = new RespReader();
    twice.push(Buffer.from('*3\r\n:1\r\n:2\r\n:3\r\n'.repeat(2)));
    // Each reply costs 195 of the 300: the second is whole too.
    expect(twice.next(keep)?.cutBy).toBeUndefined();
    const second = twice.next(keep);
    expect([second?.cutBy, second?.kind === 'array' && second.items.length]).toEqual([
      undefined,
      3
    ]);
    expect(twice.abandoned).toBe(false);
  });

  it('a map cut in a pair keeps whole pairs, and an attribute in progress goes', () => {
    const reader = new RespReader();
    reader.push(Buffer.from('%2\r\n+a\r\n:1\r\n+b\r\n:2\r\n'));
    expect(reader.next({ ...SMALL, payloadBytes: NODE_COST * 4 + 8 })).toEqual({
      kind: 'map',
      entries: [
        [
          { kind: 'simple', bytes: bytes('a') },
          { kind: 'integer', text: '1' }
        ]
      ],
      cut: { kept: 1, total: 2 },
      cutBy: 'byte-limit'
    });
    const inAttribute = new RespReader();
    inAttribute.push(Buffer.from('|5\r\n+a\r\n:1\r\n+b\r\n:2\r\n+c\r\n:3\r\n+d\r\n:4\r\n'));
    expect(inAttribute.next(SMALL)).toEqual({ kind: 'null', cutBy: 'item-limit' });
  });
});
