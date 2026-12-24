import { describe, expect, it } from 'bun:test';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';

/** The exact tokens of ClickHouse source, one case per lexer rule. */

const tokensOf = (text: string) => {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) throw new Error(lexed.message);
  return lexed.tokens.map((t) => [t.kind, t.text, t.start, t.end]);
};

describe('the tokenizer reads numbers, strings and quoted names exactly', () => {
  it('starts a number at a zero', () => {
    expect(tokensOf('SELECT 0, 007')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '0', 7, 8],
      ['symbol', ',', 8, 9],
      ['number', '007', 10, 13]
    ]);
  });

  it('ends a string right after its closing quote', () => {
    expect(tokensOf("'a'")).toEqual([['string', "'a'", 0, 3]]);
    expect(tokensOf("''")).toEqual([['string', "''", 0, 2]]);
  });

  it('reads a doubled quote as one quote inside one string', () => {
    expect(tokensOf("'a''b'")).toEqual([['string', "'a''b'", 0, 6]]);
  });

  it('marks the kind of a string and of a quoted name', () => {
    expect(tokensOf('\'a\' "b" `c`')).toEqual([
      ['string', "'a'", 0, 3],
      ['quoted', '"b"', 4, 7],
      ['quoted', '`c`', 8, 11]
    ]);
  });

  it('reports a string with no end at its start', () => {
    expect(lexClickhouse("SELECT 'abc")).toEqual({
      ok: false,
      message: 'The string has no closing quote.',
      at: 7
    });
    expect(lexClickhouse("'abc")).toEqual({
      ok: false,
      message: 'The string has no closing quote.',
      at: 0
    });
  });
});

describe('the tokenizer drops comments and makes no token of them', () => {
  it('drops a block comment between two tokens', () => {
    expect(tokensOf('SELECT 1 /* c */, 2')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 7, 8],
      ['symbol', ',', 16, 17],
      ['number', '2', 18, 19]
    ]);
  });

  it('drops an empty block comment and a nested one', () => {
    expect(tokensOf('SELECT /**/ 1')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 12, 13]
    ]);
    expect(tokensOf('SELECT /* a /* b */ c */ 1')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 25, 26]
    ]);
    expect(lexClickhouse('SELECT /* a /* b */ c')).toEqual({
      ok: false,
      message: 'The comment has no end.',
      at: 7
    });
  });

  it('drops a hash comment only when a space or a bang follows the hash', () => {
    expect(tokensOf('SELECT 1 # note')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 7, 8]
    ]);
    expect(tokensOf('SELECT 1# note')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 7, 8]
    ]);
    expect(tokensOf('SELECT 1#!note')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 7, 8]
    ]);
    // A hash before any other character is a symbol, even after a space.
    expect(tokensOf('SELECT 1 #x')).toEqual([
      ['word', 'SELECT', 0, 6],
      ['number', '1', 7, 8],
      ['symbol', '#', 9, 10],
      ['word', 'x', 10, 11]
    ]);
  });
});
