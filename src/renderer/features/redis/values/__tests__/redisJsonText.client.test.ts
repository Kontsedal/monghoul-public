import { replyDocumentOf } from '@renderer/features/redis/redisReplyDocument';
import {
  compactJsonText,
  jsonValueOf,
  prettyJsonText
} from '@renderer/features/redis/values/redisJsonText';
import { redisCliQuote } from '@shared/providers/redis/redisBytesText';
import { describe, expect, it } from 'vitest';

/**
 * JSON and replies as the inspector shows them: a lossless document, a re-indent that keeps every
 * digit, a reply as a tree document, and a key quoted as redis-cli reads it.
 */

const enc = new TextEncoder();
const DOC = '{"a":12345678901234567890,"b":[1,2.50,"x\\"y"],"c":{},"d":[]}';

describe('jsonValueOf', () => {
  it('reads a document losslessly: a number past 2^53 keeps its digits', () => {
    expect(jsonValueOf(enc.encode(DOC), false)).toEqual({
      a: { $numberLong: '12345678901234567890' },
      b: [1, { $numberDecimal: '2.50' }, 'x"y'],
      c: {},
      d: []
    });
  });

  it('gives null for a cut text, bytes that are not UTF-8, plain text, a repeated key or bad JSON', () => {
    expect(jsonValueOf(enc.encode(DOC), true)).toBeNull();
    expect(jsonValueOf(Uint8Array.from([0x7b, 0xff, 0x7d]), false)).toBeNull();
    expect(jsonValueOf(enc.encode('"just text"'), false)).toBeNull();
    expect(jsonValueOf(enc.encode('42'), false)).toBeNull();
    expect(jsonValueOf(enc.encode('{"a":1,"a":2}'), false)).toBeNull();
    expect(jsonValueOf(enc.encode('{"a":'), false)).toBeNull();
    expect(jsonValueOf(enc.encode('  [1]  '), false)).toEqual([1]);
  });
});

describe('prettyJsonText', () => {
  it('re-indents token by token: strings, numbers and empty containers as they are', () => {
    expect(prettyJsonText(DOC)).toBe(
      [
        '{',
        '  "a": 12345678901234567890,',
        '  "b": [',
        '    1,',
        '    2.50,',
        '    "x\\"y"',
        '  ],',
        '  "c": {},',
        '  "d": []',
        '}'
      ].join('\n')
    );
    // A brace or a colon inside a string is text.
    expect(prettyJsonText('{"k":"a{b}:c,d"}')).toBe('{\n  "k": "a{b}:c,d"\n}');
    expect(prettyJsonText('[ ]')).toBe('[]');
  });
});

describe('compactJsonText', () => {
  it('drops the white space between tokens and keeps strings and digits as they are', () => {
    expect(compactJsonText(prettyJsonText(DOC))).toBe(DOC);
    expect(compactJsonText('{ "k" : "a b\\" c" ,\r\n\t"n": 1.50 }')).toBe(
      '{"k":"a b\\" c","n":1.50}'
    );
  });
});

describe('replyDocumentOf', () => {
  it('keeps each number as its text and each byte string exact or escaped', () => {
    const b64 = (text: string) => btoa(text);
    expect(
      replyDocumentOf({
        kind: 'map',
        entries: [
          [
            { kind: 'bulk', bytes: { base64: b64('length'), size: 6 } },
            { kind: 'integer', text: '9007199254740993' }
          ],
          [
            { kind: 'bulk', bytes: { base64: b64('score'), size: 5 } },
            { kind: 'double', text: '-inf' }
          ],
          [
            { kind: 'bulk', bytes: { base64: b64('score'), size: 5 } },
            { kind: 'bignum', text: '1' }
          ],
          [
            { kind: 'bulk', bytes: { base64: b64('raw'), size: 3 } },
            { kind: 'bulk', bytes: { base64: btoa('\xff\x00'), size: 2 } }
          ],
          [
            { kind: 'bulk', bytes: { base64: b64('cut'), size: 3 } },
            { kind: 'bulk', bytes: { base64: b64('ab'), size: 9 } }
          ],
          [
            { kind: 'simple', bytes: { base64: b64('list'), size: 4 } },
            { kind: 'array', items: [{ kind: 'null' }, { kind: 'boolean', value: true }] }
          ],
          [
            { kind: 'bulk', bytes: { base64: b64('err'), size: 3 } },
            { kind: 'error', bytes: { base64: b64('ERR x'), size: 5 } }
          ]
        ]
      })
    ).toEqual({
      length: { $numberLong: '9007199254740993' },
      score: { $numberDecimal: '-inf' },
      'score (2)': { $numberDecimal: '1' },
      raw: '\\xff\\x00',
      cut: 'ab…',
      list: [null, true],
      err: { error: 'ERR x' }
    });
  });
});

describe('redisCliQuote', () => {
  it('writes a plain key as it is and quotes every other with escapes', () => {
    expect(redisCliQuote(enc.encode('bloom:seen'))).toBe('bloom:seen');
    expect(redisCliQuote(enc.encode('a b'))).toBe('"a b"');
    expect(redisCliQuote(Uint8Array.from([0x22, 0x5c, 0x0a, 0x0d, 0x09, 0xff, 0x27]))).toBe(
      '"\\"\\\\\\n\\r\\t\\xff\'"'
    );
    expect(redisCliQuote(new Uint8Array())).toBe('""');
  });
});
