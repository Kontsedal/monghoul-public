import { describe, expect, it } from 'bun:test';
import { parametersOf } from '@shared/providers/sql/sqlParameters';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';

/** The shared parameter scan against ClickHouse's own lexer. */

describe('parity of the shared scan with ClickHouse’s own lexer', () => {
  const corpus = [
    'select {id:UInt64}',
    'select { id : UInt64 }',
    'select {names:Array(String)}, {m:Map(String, UInt8)}',
    "select '{a:String}', {b:String}",
    'select 1 -- {c:String}\n, {d:String}',
    'select 1 # {e:String}\n, {f:String}',
    "select {'k':1}, {g:String}",
    'select {é_ü:String}',
    'select {h:Nullable(Decimal(10, 2))} from t where x = {h:Nullable(Decimal(10, 2))}',
    'select /* {i:String} */ {j:String}',
    'select `{k:String}`, "{l:String}", {m:String}',
    'select $$ {n:String} $$, {o:String}'
  ];
  it('finds the same parameters, at the same places', () => {
    for (const text of corpus) {
      const lexed = lexClickhouse(text);
      if (!lexed.ok) throw new Error(`${text}: ${lexed.message}`);
      const theirs = lexed.tokens
        .filter((token) => token.kind === 'parameter')
        .map((token) => text.slice(token.start, token.end));
      const ours = parametersOf(text, 'clickhouse').map((use) => text.slice(use.start, use.end));
      expect({ text, ours }).toEqual({ text, ours: theirs });
    }
  });
});
