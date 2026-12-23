import { describe, expect, it } from 'bun:test';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  ClickhouseRowsError,
  type ClickhouseRowsItem,
  exceptionBlockError,
  parseLine,
  readRows
} from '@sidecar/providers/clickhouse/client/clickhouseRows';
import { rejection } from '@tests/helpers/rejection';

/**
 * The byte reader: tokens keep the server's exact text, a string that is not UTF-8 keeps its bytes,
 * and an exception block at the end of a body is the server's error.
 */

const enc = new TextEncoder();
const bytesOf = (...parts: Array<string | number[]>): Uint8Array => {
  const out: number[] = [];
  for (const part of parts) {
    if (typeof part === 'string') out.push(...enc.encode(part));
    else out.push(...part);
  }
  return Uint8Array.from(out);
};

function stream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  });
}

/** An exception block as the server frames it: the footer counts the message and its newline. */
function frame(tag: string, message: string): string {
  const length = new TextEncoder().encode(`${message}\n`).byteLength;
  return `__exception__\r\n${tag}\r\n${message}\n${length} ${tag}\r\n__exception__\r\n`;
}

async function collect(
  chunks: Uint8Array[],
  tag: string | null = null
): Promise<ClickhouseRowsItem[]> {
  const items: ClickhouseRowsItem[] = [];
  for await (const item of readRows(stream(chunks), tag)) items.push(item);
  return items;
}

describe('readRows with skip', () => {
  const body = bytesOf('["n"]\n["UInt64"]\n[1]\n[2]\n[3]\n[4]\n');
  const rows = async (chunks: Uint8Array[], skip: number) => {
    const items: ClickhouseRowsItem[] = [];
    for await (const item of readRows(stream(chunks), null, { skip })) items.push(item);
    return items.flatMap((item) =>
      item.kind === 'row' ? [item.tokens.map((t) => (t as { text?: string }).text)] : []
    );
  };

  it('drops the first rows after the head, which it never counts, also across chunks', async () => {
    expect(await rows([body], 2)).toEqual([['3'], ['4']]);
    // A skip that ends inside a chunk, with a row cut between two chunks.
    expect(await rows([body.subarray(0, 25), body.subarray(25)], 3)).toEqual([['4']]);
    expect(await rows([body], 9)).toEqual([]);
    expect(await rows([body], 0)).toEqual([['1'], ['2'], ['3'], ['4']]);
  });

  it("never drops an older server's error text in a row's place", async () => {
    const failed = bytesOf('["n"]\n["UInt64"]\n[1]\nCode: 241. DB::Exception: Memory limit\n');
    const error = (await rejection(rows([failed], 5))) as Error;
    expect(error.message).toContain('Memory limit');
  });
});

describe('parseLine', () => {
  it('keeps number tokens as their text, never parsed', () => {
    const tokens = parseLine(
      bytesOf(
        '[9223372036854775807, -1.10, 1e-310, 115792089237316195423570985008687907853269984665640564039457584007913129639935]'
      )
    );
    expect(tokens).toEqual([
      { t: 'number', text: '9223372036854775807' },
      { t: 'number', text: '-1.10' },
      { t: 'number', text: '1e-310' },
      {
        t: 'number',
        text: '115792089237316195423570985008687907853269984665640564039457584007913129639935'
      }
    ]);
  });

  it('reads null, booleans, quoted text with escapes and surrogate pairs', () => {
    const tokens = parseLine(
      bytesOf('[null, true, false, "a\\"b\\\\c\\n\\u0000\\u00e9\\ud83d\\ude00", "nan"]')
    );
    expect(tokens).toEqual([
      { t: 'null' },
      { t: 'bool', value: true },
      { t: 'bool', value: false },
      { t: 'text', text: 'a"b\\c\n\u0000é😀' },
      { t: 'text', text: 'nan' }
    ]);
  });

  it('keeps the exact bytes of a string that is not UTF-8', () => {
    const tokens = parseLine(bytesOf('["', [0xff, 0x00, 0xc3, 0x28], '"]'));
    expect(tokens).toHaveLength(1);
    const token = tokens[0]!;
    expect(token.t).toBe('bytes');
    expect(Array.from((token as { bytes: Uint8Array }).bytes)).toEqual([0xff, 0x00, 0xc3, 0x28]);
  });

  it('undoes an escaped control byte inside a binary string', () => {
    const tokens = parseLine(bytesOf('["\\u0001', [0xfe], '"]'));
    expect(Array.from((tokens[0] as { bytes: Uint8Array }).bytes)).toEqual([0x01, 0xfe]);
  });

  it('keeps an array or object as its exact JSON text, big numbers included', () => {
    const tokens = parseLine(
      bytesOf('[[1,2,3], {"a":18446744073709551615,"b":{"c":["]",1]}}, [], {}]')
    );
    expect(tokens).toEqual([
      { t: 'json', text: '[1,2,3]', lossy: false },
      { t: 'json', text: '{"a":18446744073709551615,"b":{"c":["]",1]}}', lossy: false },
      { t: 'json', text: '[]', lossy: false },
      { t: 'json', text: '{}', lossy: false }
    ]);
  });

  it('marks a nested value with a byte that is not UTF-8 as lossy', () => {
    const [token] = parseLine(bytesOf('[["', [0xff], '"]]'));
    expect(token).toMatchObject({ t: 'json', lossy: true });
  });

  it('reads an empty row, and refuses text after it', () => {
    expect(parseLine(bytesOf('[]'))).toEqual([]);
    expect(() => parseLine(bytesOf('[] trailing'))).toThrow(ClickhouseRowsError);
  });

  it('keeps a leading U+FEFF, literal or escaped, in a value and a name', () => {
    expect(parseLine(bytesOf('["', [0xef, 0xbb, 0xbf], 'abc", "\\ufeffabc"]'))).toEqual([
      { t: 'text', text: '\ufeffabc' },
      { t: 'text', text: '\ufeffabc' }
    ]);
    const [nested] = parseLine(bytesOf('[["', [0xef, 0xbb, 0xbf], 'x"]]'));
    expect(nested).toEqual({ t: 'json', text: '["\ufeffx"]', lossy: false });
  });

  it('refuses a lone surrogate, a bad number and brackets that do not match', () => {
    for (const bad of [
      '["\\ud800\\u0041"]',
      '["\\udc00"]',
      '["\\ud800"]',
      '[1e+]',
      '[01]',
      '[1.]',
      '[-]',
      '[[1}]',
      '[{"a":1]]'
    ]) {
      expect(() => parseLine(bytesOf(bad)), bad).toThrow(ClickhouseRowsError);
    }
    expect(parseLine(bytesOf('[-0.5e+10, 0, 1E3]'))).toEqual([
      { t: 'number', text: '-0.5e+10' },
      { t: 'number', text: '0' },
      { t: 'number', text: '1E3' }
    ]);
  });

  it('encodes a code point on a UTF-8 width edge in the right number of bytes', () => {
    expect(parseLine(bytesOf('["\\u0800", "\\u07ff", "\\ud800\\udc00", "\\uffff"]'))).toEqual([
      { t: 'text', text: 'ࠀ' },
      { t: 'text', text: '߿' },
      { t: 'text', text: '\u{10000}' },
      { t: 'text', text: '￿' }
    ]);
  });

  it('refuses a high surrogate whose pair is above the low range', () => {
    expect(() => parseLine(bytesOf('["\\ud800\\ue000"]'))).toThrow(ClickhouseRowsError);
    expect(() => parseLine(bytesOf('["\\ud800\\udfff"]'))).not.toThrow();
  });

  it('undoes the escapes \\f and \\/', () => {
    expect(parseLine(bytesOf('["\\f\\/\\b"]'))).toEqual([{ t: 'text', text: '\f/\b' }]);
  });

  it('skips an escaped quote inside a string in a nested value', () => {
    expect(parseLine(bytesOf('[["a\\"]","b"]]'))).toEqual([
      { t: 'json', text: '["a\\"]","b"]', lossy: false }
    ]);
  });

  it('refuses a line that is not one array', () => {
    for (const bad of ['{"a":1}', '[1, 2', '[1] x', '[nope]', '["cut', '[1 2]']) {
      expect(() => parseLine(bytesOf(bad))).toThrow(ClickhouseRowsError);
    }
  });
});

describe('readRows', () => {
  const head = '["id", "s"]\n["UInt64", "String"]\n';

  it('yields the head, then the rows, across chunk edges', async () => {
    const all = bytesOf(head, '[1, "one"]\n[2, "two"]\n');
    const chunks = [all.subarray(0, 7), all.subarray(7, 30), all.subarray(30)];
    expect(await collect(chunks)).toEqual([
      { kind: 'head', names: ['id', 's'], types: ['UInt64', 'String'] },
      {
        kind: 'row',
        tokens: [
          { t: 'number', text: '1' },
          { t: 'text', text: 'one' }
        ]
      },
      {
        kind: 'row',
        tokens: [
          { t: 'number', text: '2' },
          { t: 'text', text: 'two' }
        ]
      }
    ]);
  });

  it('splits a body one byte a chunk', async () => {
    const all = bytesOf(head, '[1, "é"]\n');
    const chunks = Array.from(all, (byte) => Uint8Array.of(byte));
    const items = await collect(chunks);
    expect(items[1]).toEqual({
      kind: 'row',
      tokens: [
        { t: 'number', text: '1' },
        { t: 'text', text: 'é' }
      ]
    });
  });

  it('reads a last row with no newline and CRLF line ends', async () => {
    const items = await collect([bytesOf('["a"]\r\n["UInt8"]\r\n[7]')]);
    expect(items).toEqual([
      { kind: 'head', names: ['a'], types: ['UInt8'] },
      { kind: 'row', tokens: [{ t: 'number', text: '7' }] }
    ]);
  });

  it('yields an empty head for an empty body', async () => {
    expect(await collect([])).toEqual([{ kind: 'head', names: [], types: [] }]);
  });

  it('throws the error of an exception block after rows, and drops a cut row', async () => {
    const tag = 'nazcmuvawpbfvhuu';
    const message =
      'Code: 394. DB::Exception: Query was cancelled. (QUERY_WAS_CANCELLED) (version 26.3.60.2 (official build))';
    const body = bytesOf(
      head,
      '[1, "one"]\n[2, "tw',
      `\r\n__exception__\r\n${tag}\r\n${message}\n106 ${tag}\r\n__exception__\r\n`
    );
    const items: ClickhouseRowsItem[] = [];
    let error: unknown;
    try {
      for await (const item of readRows(stream([body.subarray(0, 40), body.subarray(40)]), tag)) {
        items.push(item);
      }
    } catch (caught) {
      error = caught;
    }
    expect(items.map((item) => item.kind)).toEqual(['head', 'row']);
    expect(error).toBeInstanceOf(ClickhouseServerError);
    expect(error).toMatchObject({ code: 394, codeName: 'QUERY_WAS_CANCELLED' });
    expect((error as Error).message).toBe('Query was cancelled.');
  });

  it('finds the block when the marker is split across chunks', async () => {
    const tag = 'abcdefghabcdefgh';
    const body = bytesOf(
      head,
      frame(tag, 'Code: 159. DB::Exception: Timeout exceeded. (TIMEOUT_EXCEEDED)')
    );
    const chunks = Array.from(body, (byte) => Uint8Array.of(byte));
    expect(await rejection(collect(chunks, tag))).toMatchObject({ code: 159 });
  });

  it('a message that holds __exception__ does not end the block', async () => {
    const tag = 'qwertyuiopasdfgh';
    const message =
      'Code: 395. DB::Exception: Value: __exception__\r\n__exception__ in the text. (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO) (version 26.8.34.13 (official build))';
    const body = bytesOf(head, '[1, "one"]\n', frame(tag, message));
    const at = body.indexOf(0x5f, body.indexOf(0x5f, 40) + 20) + 13;
    for (const chunks of [[body], [body.subarray(0, at), body.subarray(at)]]) {
      const error = await rejection<ClickhouseServerError>(collect(chunks, tag));
      expect(error).toBeInstanceOf(ClickhouseServerError);
      expect(error.codeName).toBe('FUNCTION_THROW_IF_VALUE_IS_NON_ZERO');
      expect(error.message).toContain('in the text.');
    }
  });

  it('drops a cut row before the block when the block comes in a later chunk', async () => {
    const tag = 'zxcvbnmlkjhgfdsa';
    const body = bytesOf(
      head,
      '[1, "one"]\n[2, "tw\r\n',
      frame(tag, 'Code: 394. DB::Exception: Query was cancelled. (QUERY_WAS_CANCELLED)')
    );
    const cut = body.indexOf(0x5f);
    const items: ClickhouseRowsItem[] = [];
    let error: unknown;
    try {
      for await (const item of readRows(stream([body.subarray(0, cut), body.subarray(cut)]), tag)) {
        items.push(item);
      }
    } catch (caught) {
      error = caught;
    }
    expect(items.map((item) => item.kind)).toEqual(['head', 'row']);
    expect(error).toMatchObject({ code: 394 });
  });

  it('a body that ends inside a block throws what the block holds', async () => {
    const tag = 'poiuytrewqlkjhgf';
    const body = bytesOf(
      head,
      `__exception__\r\n${tag}\r\nCode: 394. DB::Exception: Query was cancelled.`
    );
    expect(await rejection(collect([body], tag))).toMatchObject({ code: 394 });
  });

  it("an older server's error text where a row should be is the server's error", async () => {
    const body = bytesOf(
      head,
      '[1, "one"]\nCode: 241. DB::Exception: Memory limit exceeded. (MEMORY_LIMIT_EXCEEDED)\n'
    );
    expect(await rejection(collect([body]))).toMatchObject({
      code: 241,
      codeName: 'MEMORY_LIMIT_EXCEEDED'
    });
  });

  it('a line that does not parse and is not followed by a block is refused', async () => {
    const body = bytesOf(head, '[1, "on\n[2, "two"]\n');
    expect(await rejection(collect([body]))).toBeInstanceOf(ClickhouseRowsError);
  });

  it('refuses a line over the bound, whole or still open', async () => {
    const long = `[${'1,'.repeat(40)}1]\n`;
    expect(
      await rejection(
        (async () => {
          for await (const _ of readRows(stream([bytesOf(head, long)]), null, {
            maxLineBytes: 50
          })) {
            // read
          }
        })()
      )
    ).toBeInstanceOf(ClickhouseRowsError);
    expect(
      await rejection(
        (async () => {
          for await (const _ of readRows(stream([bytesOf(head, long.slice(0, 70))]), null, {
            maxLineBytes: 50
          })) {
            // read
          }
        })()
      )
    ).toBeInstanceOf(ClickhouseRowsError);
  });

  it('does not yield a row after a line that did not parse', async () => {
    const items: ClickhouseRowsItem[] = [];
    let error: unknown;
    try {
      for await (const item of readRows(stream([bytesOf(head, '[1, "on\n[2, "two"]\n')]), null)) {
        items.push(item);
      }
    } catch (caught) {
      error = caught;
    }
    expect(items.map((item) => item.kind)).toEqual(['head']);
    expect(error).toBeInstanceOf(ClickhouseRowsError);
  });

  it('a body that ends on the marker with no newline is the server error', async () => {
    const error = await rejection(collect([bytesOf(head, '[1, "one"]\n__exception__')]));
    expect(error).toBeInstanceOf(ClickhouseServerError);
  });

  it('cancels the body when the caller stops early', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytesOf(head, '[1, "a"]\n[2, "b"]\n'));
      },
      cancel() {
        cancelled = true;
      }
    });
    for await (const item of readRows(body, null)) {
      if (item.kind === 'row') break;
    }
    expect(cancelled).toBe(true);
  });

  it('refuses names with no types, and types that are not text', async () => {
    expect(await rejection(collect([bytesOf('["a"]\n')]))).toBeInstanceOf(ClickhouseRowsError);
    expect(await rejection(collect([bytesOf('["a"]\n[1]\n')]))).toBeInstanceOf(ClickhouseRowsError);
  });
});

describe('exceptionBlockError', () => {
  const tag = 'tag';

  it('is complete for a whole block, tagged or not', () => {
    const message = 'Code: 60. DB::Exception: Gone. (UNKNOWN_TABLE)';
    expect(exceptionBlockError(bytesOf(frame(tag, message)), tag)).toMatchObject({ code: 60 });
    const plain = `__exception__\r\n${message}\n${message.length + 1} x\r\n__exception__\r\n`;
    expect(exceptionBlockError(bytesOf(plain), null)).toMatchObject({ code: 60 });
  });

  it('is not complete when the footer length is bigger than the message', () => {
    const block = `__exception__\r\n${tag}\r\nmsg\n9 ${tag}\r\n__exception__\r\n`;
    expect(exceptionBlockError(bytesOf(block), tag)).toBeNull();
  });

  it('is not complete without the closing marker', () => {
    const block = `__exception__\r\n${tag}\r\nmsg\n4 ${tag}\r\n`;
    expect(exceptionBlockError(bytesOf(block), tag)).toBeNull();
  });

  it('is not complete when the footer tag differs from the header tag', () => {
    const block = '__exception__\r\ntag\r\nmsg\n4 tbg\r\n__exception__\r\n';
    expect(exceptionBlockError(bytesOf(block), tag)).toBeNull();
  });
});
