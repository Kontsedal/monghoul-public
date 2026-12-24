import { lexSql } from '@shared/providers/sql/sqlTokens';
import { describe, expect, it } from 'vitest';

/** The shared SQL lexer's dollar-quoted strings in both dialects. */

const kinds = (text: string, dialect: 'postgresql' | 'clickhouse') =>
  lexSql(text, dialect).map((token) => `${token.kind}:${token.text}`);

describe('lexSql: dollar-quoted strings', () => {
  it("reads ClickHouse's heredoc, with a tag of digits too, as one string", () => {
    expect(kinds('select $$ {a:String} $$, $1x$ b $1x$', 'clickhouse')).toEqual([
      'word:select',
      'string:$$ {a:String} $$',
      'symbol:,',
      'string:$1x$ b $1x$'
    ]);
  });

  it('reads no ClickHouse heredoc with no closing tag', () => {
    expect(kinds('select $x$a', 'clickhouse')).toEqual(['word:select', 'symbol:$', 'word:x$a']);
  });

  it('reads a tag of any length', () => {
    const tag = `$${'t'.repeat(80)}$`;
    expect(kinds(`select ${tag} x ${tag}`, 'clickhouse')).toEqual([
      'word:select',
      `string:${tag} x ${tag}`
    ]);
  });

  it("keeps PostgreSQL's rule: a tag starts with a letter, and an open one runs to the end", () => {
    expect(kinds('select $t$ x $t$', 'postgresql')).toEqual(['word:select', 'string:$t$ x $t$']);
    expect(lexSql('select $$ open', 'postgresql').at(-1)).toMatchObject({
      kind: 'string',
      open: true
    });
  });
});

describe('lexSql: SQLite, for the formatter guard', () => {
  const sqlite = (text: string) => lexSql(text, 'sqlite').map((t) => `${t.kind}:${t.text}`);

  it('reads [name], backticks with a doubled quote, and "name" as quoted names', () => {
    expect(sqlite('select [my  col], `a``b`, "c" from t')).toEqual([
      'word:select',
      'quoted:[my  col]',
      'symbol:,',
      'quoted:`a``b`',
      'symbol:,',
      'quoted:"c"',
      'word:from',
      'word:t'
    ]);
    expect(lexSql('[a b]', 'sqlite')[0]).toMatchObject({ value: 'a b' });
    expect(lexSql('[a b', 'sqlite')[0]).toMatchObject({ kind: 'quoted', open: true });
    // PostgreSQL reads a bracket.
    expect(lexSql('[a b]', 'postgresql').map((t) => t.kind)).toEqual([
      'open',
      'word',
      'word',
      'close'
    ]);
  });

  it("reads #name and the Tcl forms as one token, as SQLite's tokenizer does", () => {
    expect(sqlite('x = #n and y = $a::b and z = $a(k) and w = :a:b')).toEqual([
      'word:x',
      'symbol:=',
      'word:#n',
      'word:and',
      'word:y',
      'symbol:=',
      'word:$a::b',
      'word:and',
      'word:z',
      'symbol:=',
      'word:$a(k)',
      'word:and',
      'word:w',
      'symbol:=',
      'word::a',
      'word::b'
    ]);
  });

  it('reads each parameter as one token, and a bare ? as a symbol', () => {
    expect(sqlite('x = ?12 and y = :name and z = @v and w = $p and q = ?')).toEqual([
      'word:x',
      'symbol:=',
      'word:?12',
      'word:and',
      'word:y',
      'symbol:=',
      'word::name',
      'word:and',
      'word:z',
      'symbol:=',
      'word:@v',
      'word:and',
      'word:w',
      'symbol:=',
      'word:$p',
      'word:and',
      'word:q',
      'symbol:=',
      'symbol:?'
    ]);
  });

  it("reads a string with '' only: no E prefix, no backslash, no dollar quote", () => {
    expect(sqlite(String.raw`select E'a\', 'it''s', $$x$$`)).toEqual([
      'word:select',
      'word:E',
      String.raw`string:'a\'`,
      'symbol:,',
      "string:'it''s'",
      'symbol:,',
      'word:$$x$$'
    ]);
  });

  it('ends a /* */ comment at the first */, as SQLite does', () => {
    expect(sqlite('/* a /* b */ c */')).toEqual([
      'comment:/* a /* b */',
      'word:c',
      'symbol:*',
      'symbol:/'
    ]);
    // PostgreSQL's nest.
    expect(lexSql('/* a /* b */ c */', 'postgresql').map((t) => t.kind)).toEqual(['comment']);
  });
});
