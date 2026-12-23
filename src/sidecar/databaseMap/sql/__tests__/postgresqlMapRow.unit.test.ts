import { describe, expect, it } from 'bun:test';
import {
  cutColumns,
  jsonColumns,
  PEEK_VALUE_CAP,
  peekBytesCell,
  peekDocument,
  peekValue
} from '@sidecar/databaseMap/sql/postgresqlMapRow';
import { categoryOf } from '@sidecar/providers/postgresql/contract/postgresqlResult';

/**
 * The row a PostgreSQL reference peeks at: a value becomes MongoDB's Extended JSON only when its
 * text reads back the same, and a long text is cut with its length.
 */

// Each type's category by PostgreSQL's OID, as the row read gives it.
const BOOL = categoryOf(16);
const INT8 = categoryOf(20);
const INT4 = categoryOf(23);
const TEXT = categoryOf(25);
const FLOAT8 = categoryOf(701);
const NUMERIC = categoryOf(1700);
const JSONB = categoryOf(3802);

describe('a peeked value', () => {
  it('NULL, booleans and numbers that keep their text', () => {
    expect(peekValue(null, INT4)).toBeNull();
    expect(peekValue('t', BOOL)).toBe(true);
    expect(peekValue('f', BOOL)).toBe(false);
    // ClickHouse writes a Bool as `true` and `false`.
    expect(peekValue('true', 'boolean')).toBe(true);
    expect(peekValue('false', 'boolean')).toBe(false);
    expect(peekValue('42', INT4)).toBe(42);
    expect(peekValue('-7', INT8)).toBe(-7);
    expect(peekValue('9007199254740993', INT8)).toEqual({ $numberLong: '9007199254740993' });
    expect(peekValue('12.50', NUMERIC)).toEqual({ $numberDecimal: '12.50' });
    expect(peekValue('NaN', FLOAT8)).toEqual({ $numberDecimal: 'NaN' });
    expect(peekValue('{"a": 1}', JSONB)).toBe('{"a": 1}');
    expect(peekValue('eu', TEXT)).toBe('eu');
  });

  it('a long text is cut at the cap with its length, never inside a surrogate pair', () => {
    const exact = 'x'.repeat(PEEK_VALUE_CAP);
    expect(peekValue(exact, TEXT)).toBe(exact);
    expect(peekValue(`${exact}y`, TEXT)).toBe(`${exact}… (cut: 1,001 characters)`);
    const pair = `${'x'.repeat(PEEK_VALUE_CAP - 1)}😀z`;
    expect(peekValue(pair, TEXT)).toBe(
      `${'x'.repeat(PEEK_VALUE_CAP - 1)}… (cut: 1,002 characters)`
    );
  });

  it('a row is a document of own fields; a repeated name keeps its first value', () => {
    const document = peekDocument(
      [
        { name: 'id', category: INT4 },
        { name: '__proto__', category: TEXT },
        { name: 'id', category: TEXT }
      ],
      ['1', 'p', 'two']
    );
    expect(Object.keys(document)).toEqual(['id', '__proto__']);
    expect(document['id']).toBe(1);
    expect(Object.getPrototypeOf(document)).toBe(Object.prototype);
    expect(JSON.stringify(document)).toBe('{"id":1,"__proto__":"p"}');
  });
});

describe('the cut columns of a peek', () => {
  it('names each column whose text the peek cuts', () => {
    const long = 'x'.repeat(PEEK_VALUE_CAP + 1);
    expect(
      cutColumns(
        [
          { name: 'id', category: INT4 },
          { name: 'body', category: TEXT },
          { name: 'note', category: TEXT }
        ],
        ['1', long, null]
      )
    ).toEqual(['body']);
  });

  it('names the first of a repeated name, as the document keeps it', () => {
    const long = 'x'.repeat(PEEK_VALUE_CAP + 1);
    const columns = [
      { name: 'x', category: TEXT },
      { name: 'x', category: TEXT },
      { name: 'y', category: TEXT },
      { name: 'y', category: TEXT }
    ];
    expect(cutColumns(columns, ['short', long, long, 'short'])).toEqual(['y']);
  });
});

describe('the JSON columns of a peek', () => {
  it('names each json and jsonb column whose whole text the peek holds', () => {
    const JSON_OID = categoryOf(114);
    const long = `[${'1,'.repeat(PEEK_VALUE_CAP)}1]`;
    expect(
      jsonColumns(
        [
          { name: 'id', category: INT4 },
          { name: 'attributes', category: JSONB },
          { name: 'raw', category: JSON_OID },
          { name: 'note', category: TEXT },
          { name: 'empty', category: JSONB },
          { name: 'big', category: JSONB }
        ],
        ['1', '{"a": 1}', '[1, 2]', '{"b": 2}', null, long]
      )
    ).toEqual(['attributes', 'raw']);
  });

  it('follows the document: a name that comes two times is its first column', () => {
    const columns = [
      { name: 'x', category: TEXT },
      { name: 'x', category: JSONB },
      { name: 'y', category: JSONB },
      { name: 'y', category: TEXT }
    ];
    const values = ['{"a": 1}', '{"b": 2}', '{"c": 3}', 'text'];
    expect(jsonColumns(columns, values)).toEqual(['y']);
    expect(peekDocument(columns, values)).toEqual({ x: '{"a": 1}', y: '{"c": 3}' });
  });
});

describe('a ClickHouse value of bytes that are not UTF-8 in a peek', () => {
  it("is the grid's bytes cell, its hex cut at the cap, and a cut one is a cut column", () => {
    const short = peekBytesCell(new Uint8Array([0xff, 0x41]));
    expect(short).toEqual({ kind: 'bytes', hex: 'ff41', originalBytes: 2 });
    const long = peekBytesCell(new Uint8Array(PEEK_VALUE_CAP).fill(0xfe));
    expect(long.hex).toHaveLength(PEEK_VALUE_CAP);
    expect(long.originalBytes).toBe(PEEK_VALUE_CAP);
    const columns = [
      { name: 'a', category: TEXT },
      { name: 'b', category: TEXT },
      { name: 'c', category: TEXT }
    ];
    // The text `\xff41` stays a text, so the two never look the same.
    const text = '\\xff41';
    expect(peekDocument(columns, [short, long, text])).toEqual({ a: short, b: long, c: text });
    expect(cutColumns(columns, [short, long, text])).toEqual(['b']);
    expect(jsonColumns(columns, [short, long, null])).toEqual([]);
  });
});
