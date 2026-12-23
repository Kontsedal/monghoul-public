import { uuidFromBase64, valueCopyText } from '@renderer/results/values/copyText';
import { indexExactTypes } from '@renderer/results/values/exactTypeIndex';
import { describe, expect, it } from 'vitest';

/** The text Copy Value writes. */

describe('valueCopyText', () => {
  it('copies an object or an array as Extended JSON with its exact types', () => {
    const docs = [{ _id: 1, meta: { n: 2, list: [3] } }];
    indexExactTypes(docs, [
      { path: [0, 'meta', 'n'], type: 'double' },
      { path: [0, 'meta', 'list', 0], type: 'negZero' }
    ]);
    const doc = docs[0]!;
    expect(JSON.parse(valueCopyText(doc, 'meta', doc.meta))).toEqual({
      n: { $numberDouble: '2.0' },
      list: [3]
    });
    expect(valueCopyText(doc, 'meta.list', doc.meta.list)).toBe(JSON.stringify([3], null, 2));
  });

  it('copies an object outside a document as it reads', () => {
    expect(valueCopyText(undefined, 'x', { a: 1 })).toBe(JSON.stringify({ a: 1 }, null, 2));
  });

  it('copies the digits of a Long, and the number when an edit changed it', () => {
    const docs = [{ _id: 1, big: 9007199254740992 }];
    indexExactTypes(docs, [{ path: [0, 'big'], type: 'long', value: '9007199254740993' }]);
    expect(valueCopyText(docs[0], 'big', 9007199254740992)).toBe('9007199254740993');
    expect(valueCopyText(docs[0], 'big', 5)).toBe('5');
  });

  it('copies a UUID as its text, other binary as base64, code as its source', () => {
    const uuid = { $binary: { base64: 'AAECAwQFBgcICQoLDA0ODw==', subType: '04' } };
    expect(valueCopyText(undefined, 'id', uuid)).toBe('00010203-0405-0607-0809-0a0b0c0d0e0f');
    expect(valueCopyText(undefined, 'b', { $binary: { base64: 'AQI=', subType: '00' } })).toBe(
      'AQI='
    );
    expect(valueCopyText(undefined, 'u', { $uuid: 'abc' })).toBe('abc');
    expect(valueCopyText(undefined, 'c', { $code: 'function () {}' })).toBe('function () {}');
  });

  it('copies other scalars as before', () => {
    expect(valueCopyText(undefined, 'n', 'text')).toBe('text');
    expect(valueCopyText(undefined, 'n', null)).toBe('null');
    expect(valueCopyText(undefined, 'n', { $oid: 'abc' })).toBe('abc');
  });
});

describe('uuidFromBase64', () => {
  it('spells 16 bytes as a UUID and leaves anything else as it is', () => {
    expect(uuidFromBase64('AAECAwQFBgcICQoLDA0ODw==')).toBe('00010203-0405-0607-0809-0a0b0c0d0e0f');
    expect(uuidFromBase64('AQI=')).toBe('AQI=');
    expect(uuidFromBase64('not base64 !')).toBe('not base64 !');
  });
});
