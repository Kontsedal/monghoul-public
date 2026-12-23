import { describe, expect, it } from 'bun:test';
import { redisCliQuote, redisCliQuoteText } from '@shared/providers/redis/redisBytesText';
import { tokenizeRedisLine, tokenizeRedisText } from '@shared/providers/redis/redisTokens';

/**
 * The console text read as redis-cli reads it: the documented cases, the errors with their
 * offsets, the lines, the round trip with `redisCliQuote` on seeded random bytes, and a literal
 * port of `sdssplitargs` that the tokenizer must agree with on random lines. The live test
 * `tests/integration/providers/redis/run/redisConsoleParse.integration.test.ts` checks the rules against redis-cli.
 */

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const bytesOf = (text: string) => new TextEncoder().encode(text);

/** The arguments of `line` as text, or the error's code and offset. */
function read(line: string): string[] | { code: string; at: number } {
  const result = tokenizeRedisLine(line);
  if ('error' in result) return { code: result.error.code, at: result.error.at };
  return result.args.map((arg) => Buffer.from(arg).toString('latin1'));
}

describe('tokenizeRedisLine: the documented cases', () => {
  it('splits bare words on spaces and tabs, and skips white space at either end', () => {
    expect(read('SET k v')).toEqual(['SET', 'k', 'v']);
    expect(read('  GET\t\tk  ')).toEqual(['GET', 'k']);
    expect(read('GET k\r')).toEqual(['GET', 'k']);
    expect(read('')).toEqual([]);
    expect(read(' \t\r')).toEqual([]);
    // VT and FF are skipped before a word but do not end one.
    expect(read('\vGET a\vb')).toEqual(['GET', 'a\vb']);
    // A bare word has no escapes.
    expect(read('a\\x41 b\\n')).toEqual(['a\\x41', 'b\\n']);
  });

  it('reads every double-quote escape', () => {
    expect(read('"a\\"b" "c\\\\d"')).toEqual(['a"b', 'c\\d']);
    expect(read('"\\n\\r\\t\\a\\b"')).toEqual(['\n\r\t\x07\x08']);
    expect(read('"\\x41\\x6a\\xFF\\xfF"')).toEqual(['Aj\xff\xff']);
    // An unknown escape keeps its character; a bad hex keeps the x.
    expect(read('"\\q\\ \\\'"')).toEqual(["q '"]);
    expect(read('"\\x4" "\\xzz" "a\\x"')).toEqual(['x4', 'xzz', 'ax']);
  });

  it("reads single quotes with only \\' as an escape", () => {
    expect(read("'it\\'s'")).toEqual(["it's"]);
    expect(read("'a\\\\b'")).toEqual(['a\\\\b']);
    expect(read("'a\\nb' 'say \"hi\"'")).toEqual(['a\\nb', 'say "hi"']);
  });

  it('reads empty arguments, a quote inside a word, and two quoted arguments', () => {
    expect(read('SET k ""')).toEqual(['SET', 'k', '']);
    expect(read("SET k ''")).toEqual(['SET', 'k', '']);
    expect(read('ab"c d"')).toEqual(['abc d']);
    expect(read("ab'c d'")).toEqual(['abc d']);
    expect(read('"a" "b"')).toEqual(['a', 'b']);
  });

  it('writes text over U+007F as its UTF-8 bytes, so \\xc3\\xa9 and é are one argument', () => {
    const [plain] = (tokenizeRedisLine('é') as { args: Uint8Array[] }).args;
    const [escaped] = (tokenizeRedisLine('"\\xc3\\xa9"') as { args: Uint8Array[] }).args;
    expect(hex(plain as Uint8Array)).toBe('c3a9');
    expect(hex(escaped as Uint8Array)).toBe('c3a9');
    const [astral] = (tokenizeRedisLine('"😀\\😀"') as { args: Uint8Array[] }).args;
    expect(hex(astral as Uint8Array)).toBe('f09f9880f09f9880');
  });
});

describe('tokenizeRedisLine: errors with their offsets', () => {
  it('a closing quote with text after it', () => {
    expect(read('"a"b')).toEqual({ code: 'text-after-quote', at: 3 });
    expect(read('x "a""b"')).toEqual({ code: 'text-after-quote', at: 5 });
    expect(read("'a'b")).toEqual({ code: 'text-after-quote', at: 3 });
  });

  it('a quote that never closes, also when a backslash takes its place', () => {
    expect(read('SET "abc')).toEqual({ code: 'unterminated-quote', at: 4 });
    expect(read("'abc")).toEqual({ code: 'unterminated-quote', at: 0 });
    expect(read('"abc\\"')).toEqual({ code: 'unterminated-quote', at: 0 });
    expect(read('"abc\\')).toEqual({ code: 'unterminated-quote', at: 0 });
  });

  it('a literal NUL and a lone surrogate, with words', () => {
    expect(read('SET k a\u0000b')).toEqual({ code: 'nul', at: 7 });
    expect(read('"\\\u0000"')).toEqual({ code: 'nul', at: 2 });
    expect(read('a\ud800')).toEqual({ code: 'surrogate', at: 1 });
    expect(read('"\udc00"')).toEqual({ code: 'surrogate', at: 1 });
    const result = tokenizeRedisLine('\u0000', 10);
    expect(result).toEqual({
      error: { code: 'nul', at: 10, message: 'Write a NUL byte as \\x00.' }
    });
  });
});

describe('tokenizeRedisText', () => {
  it('skips blank lines, keeps CRLF, gives offsets, and reads a line after a bad one', () => {
    const text = 'GET a\r\n\n   \nSET "b\nPING';
    const lines = tokenizeRedisText(text);
    expect(lines.map((line) => [line.line, line.start, line.end, line.ok])).toEqual([
      [0, 0, 6, true],
      [3, 12, 18, false],
      [4, 19, 23, true]
    ]);
    const [first, bad, last] = lines;
    expect(first?.ok && first.args.map((arg) => Buffer.from(arg).toString())).toEqual(['GET', 'a']);
    // A line break inside quotes leaves the quote open; the offset is in the whole text.
    expect(!bad?.ok && bad?.error).toMatchObject({ code: 'unterminated-quote', at: 16 });
    expect(last?.ok && last.args.length).toBe(1);
    expect(tokenizeRedisText('')).toEqual([]);
  });
});

/** A seeded generator, so a failure names the case that broke. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WEIGHTED = [
  0x00, 0x07, 0x08, 0x09, 0x0a, 0x0d, 0x20, 0x22, 0x27, 0x5c, 0x78, 0x30, 0x41, 0x66, 0x7f, 0x80,
  0xff
];

function randomBytes(next: () => number): Uint8Array {
  const length = Math.floor(next() * 12);
  return Uint8Array.from({ length }, () =>
    next() < 0.6
      ? (WEIGHTED[Math.floor(next() * WEIGHTED.length)] as number)
      : Math.floor(next() * 256)
  );
}

describe('the round trip with redisCliQuote', () => {
  it('reads back every quoted byte string, alone and in a line of several', () => {
    for (let seed = 1; seed <= 2_000; seed++) {
      const next = random(seed);
      const one = randomBytes(next);
      const quoted = redisCliQuote(one);
      expect(quoted.includes('\n') || quoted.includes('\u0000'), `seed ${seed}`).toBe(false);
      const alone = tokenizeRedisLine(quoted);
      expect('args' in alone && alone.args.map(hex), `seed ${seed}: ${quoted}`).toEqual([hex(one)]);
      const many = Array.from({ length: 1 + Math.floor(next() * 6) }, () => randomBytes(next));
      const line = tokenizeRedisLine(many.map(redisCliQuote).join(' '));
      expect('args' in line && line.args.map(hex), `seed ${seed}`).toEqual(many.map(hex));
    }
  });
});

/** Random bytes with whole and cut UTF-8 characters among them. */
const CHARS = [
  'é',
  '€',
  '😀',
  'ё',
  ' ',
  ' ',
  '‮',
  '́',
  '\u0085',
  '“',
  // Characters that draw nothing.
  '\ufe0f',
  '\u034f',
  '\u3164',
  '\u115f',
  '\u1160',
  '\uffa0',
  '\u2800'
];
function randomTextBytes(next: () => number): Uint8Array {
  const parts: number[] = [];
  for (let n = Math.floor(next() * 6); n > 0; n--) {
    const char = bytesOf(CHARS[Math.floor(next() * CHARS.length)] as string);
    // A cut character: its first bytes only.
    const cut = next() < 0.2 ? char.subarray(0, Math.max(1, char.length - 1)) : char;
    parts.push(...cut, ...randomBytes(next).subarray(0, 3));
  }
  return Uint8Array.from(parts);
}

describe('the round trip with redisCliQuoteText', () => {
  it('keeps a UTF-8 letter or symbol as text, and escapes a space, a control and a cut byte', () => {
    expect(redisCliQuoteText(bytesOf('café'))).toBe('café');
    expect(redisCliQuoteText(bytesOf('ключ:1'))).toBe('ключ:1');
    expect(redisCliQuoteText(bytesOf('a b€'))).toBe('"a b€"');
    expect(redisCliQuoteText(bytesOf('a b'))).toBe('"a\\xc2\\xa0b"');
    expect(redisCliQuoteText(bytesOf('‮ab'))).toBe('"\\xe2\\x80\\xaeab"');
    expect(redisCliQuoteText(Uint8Array.from([0x63, 0xc3]))).toBe('"c\\xc3"');
    expect(redisCliQuoteText(bytesOf('"\\'))).toBe('"\\"\\\\"');
    expect(redisCliQuoteText(new Uint8Array())).toBe('""');
  });

  it('escapes a character that draws nothing, and a mark with no base before it', () => {
    // A variation selector, a Hangul filler and the blank Braille pattern look like nothing.
    expect(redisCliQuoteText(bytesOf('a\ufe0f'))).toBe('"a\\xef\\xb8\\x8f"');
    expect(redisCliQuoteText(bytesOf('a\u3164'))).toBe('"a\\xe3\\x85\\xa4"');
    expect(redisCliQuoteText(bytesOf('\u2800'))).toBe('"\\xe2\\xa0\\x80"');
    expect(redisCliQuoteText(bytesOf('a\u034fb'))).toBe('"a\\xcd\\x8fb"');
    // A mark after a letter draws on it, so it stays; at the start or after a space it is escaped.
    expect(redisCliQuoteText(bytesOf('e\u0301'))).toBe('e\u0301');
    expect(redisCliQuoteText(bytesOf('\u0301a'))).toBe('"\\xcc\\x81a"');
    expect(redisCliQuoteText(bytesOf('a \u0301'))).toBe('"a \\xcc\\x81"');
  });

  it('reads back every quoted byte string, alone and in a line of several', () => {
    for (let seed = 1; seed <= 2_000; seed++) {
      const next = random(seed);
      const one = randomTextBytes(next);
      const quoted = redisCliQuoteText(one);
      expect(quoted.includes('\n') || quoted.includes('\u0000'), `seed ${seed}`).toBe(false);
      const alone = tokenizeRedisLine(quoted);
      expect('args' in alone && alone.args.map(hex), `seed ${seed}: ${quoted}`).toEqual([hex(one)]);
      const many = Array.from({ length: 1 + Math.floor(next() * 4) }, () => randomTextBytes(next));
      const line = tokenizeRedisLine(many.map(redisCliQuoteText).join(' '));
      expect('args' in line && line.args.map(hex), `seed ${seed}`).toEqual(many.map(hex));
    }
  });
});

/**
 * A literal port of `sdssplitargs`, byte by byte over the line's UTF-8 bytes, with its two sets of
 * white space. A C string ends at NUL, so the random lines hold none.
 */
function sdssplitargs(line: Uint8Array): Uint8Array[] | 'error' {
  const at = (k: number) => (k < line.length ? (line[k] as number) : 0);
  const isspace = (c: number) => c === 32 || (c >= 9 && c <= 13);
  const ishex = (c: number) => /[0-9a-fA-F]/.test(String.fromCharCode(c));
  const out: Uint8Array[] = [];
  let p = 0;
  for (;;) {
    while (at(p) && isspace(at(p))) p++;
    if (!at(p)) return out;
    let inq = false;
    let insq = false;
    let done = false;
    const current: number[] = [];
    while (!done) {
      const c = at(p);
      if (inq) {
        if (c === 92 && at(p + 1) === 120 && ishex(at(p + 2)) && ishex(at(p + 3))) {
          current.push(Number.parseInt(String.fromCharCode(at(p + 2), at(p + 3)), 16));
          p += 3;
        } else if (c === 92 && at(p + 1)) {
          p++;
          const e = at(p);
          const map: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 97: 7 };
          current.push(map[e] ?? e);
        } else if (c === 34) {
          if (at(p + 1) && !isspace(at(p + 1))) return 'error';
          done = true;
        } else if (!c) {
          return 'error';
        } else {
          current.push(c);
        }
      } else if (insq) {
        if (c === 92 && at(p + 1) === 39) {
          p++;
          current.push(39);
        } else if (c === 39) {
          if (at(p + 1) && !isspace(at(p + 1))) return 'error';
          done = true;
        } else if (!c) {
          return 'error';
        } else {
          current.push(c);
        }
      } else if (c === 32 || c === 10 || c === 13 || c === 9 || c === 0) {
        done = true;
      } else if (c === 34) {
        inq = true;
      } else if (c === 39) {
        insq = true;
      } else {
        current.push(c);
      }
      if (at(p)) p++;
    }
    out.push(Uint8Array.from(current));
  }
}

describe('the tokenizer against a port of sdssplitargs', () => {
  it('agrees on 20,000 random lines of quotes, backslashes, hex, white space and UTF-8', () => {
    const alphabet = ['"', "'", '\\', 'x', '4', 'f', 'n', ' ', '\t', '\v', 'a', 'b', 'é', '😀'];
    for (let seed = 1; seed <= 20_000; seed++) {
      const next = random(seed);
      const line = Array.from(
        { length: Math.floor(next() * 14) },
        () => alphabet[Math.floor(next() * alphabet.length)]
      ).join('');
      const expected = sdssplitargs(bytesOf(line));
      const actual = tokenizeRedisLine(line);
      if (expected === 'error') {
        expect('error' in actual, `seed ${seed}: ${JSON.stringify(line)}`).toBe(true);
      } else {
        expect(
          'args' in actual && actual.args.map(hex),
          `seed ${seed}: ${JSON.stringify(line)}`
        ).toEqual(expected.map(hex));
      }
    }
  });
});
