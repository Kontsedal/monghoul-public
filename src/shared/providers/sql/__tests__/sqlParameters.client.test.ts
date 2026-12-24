import { parametersOf, uniqueParameters } from '@shared/providers/sql/sqlParameters';
import { describe, expect, it } from 'vitest';

/** The query parameters a SQL text names. */

const names = (text: string, dialect: 'postgresql' | 'clickhouse') =>
  parametersOf(text, dialect).map((use) => use.name);

describe('parametersOf: PostgreSQL', () => {
  it('reads $n with its place and the type of a cast', () => {
    const text = 'select * from t where id = $1::int and n = $2 and d > $1';
    expect(parametersOf(text, 'postgresql')).toEqual([
      { name: '1', type: 'int', start: text.indexOf('$1'), end: text.indexOf('$1') + 2 },
      { name: '2', type: null, start: text.indexOf('$2'), end: text.indexOf('$2') + 2 },
      { name: '1', type: null, start: text.lastIndexOf('$1'), end: text.lastIndexOf('$1') + 2 }
    ]);
  });

  it('reads a cast with a precision and an array', () => {
    const types = (text: string) => parametersOf(text, 'postgresql').map((use) => use.type);
    expect(types('select $1::numeric(10, 2), $2::text[], $3::"MyType"')).toEqual([
      'numeric(10, 2)',
      'text[]',
      '"MyType"'
    ]);
  });

  it('reads a schema and a type name of more words', () => {
    const types = (text: string) => parametersOf(text, 'postgresql').map((use) => use.type);
    expect(
      types(
        'select $1::timestamp with time zone, $2::pg_catalog.date, $3::double precision, ' +
          '$4::timestamp(3) WITHOUT TIME ZONE[], $5::character varying(20), $6::time, $7::bit with'
      )
    ).toEqual([
      'timestamp with time zone',
      'pg_catalog.date',
      'double precision',
      'timestamp(3) WITHOUT TIME ZONE[]',
      'character varying(20)',
      'time',
      'bit'
    ]);
  });

  it('finds none in a string, a quoted name, a comment or a dollar body', () => {
    expect(
      names(`select '$1', "$2", $$ $3 $$, $t$ $4 $t$ -- $5\n/* $6 */ from t`, 'postgresql')
    ).toEqual([]);
  });

  it('takes $01 as $1 and no $0, $1abc or a$1', () => {
    expect(names('select $01, $0, $1abc, a$1', 'postgresql')).toEqual(['1']);
  });
});

describe('parametersOf: ClickHouse', () => {
  it('reads {name:Type} with spaces, nested types and Nullable', () => {
    const text =
      'select * from t where id = {id:UInt64} and n in { names : Array(String) } and x = {x:Nullable(Int8)}';
    expect(parametersOf(text, 'clickhouse').map(({ name, type }) => ({ name, type }))).toEqual([
      { name: 'id', type: 'UInt64' },
      { name: 'names', type: 'Array(String)' },
      { name: 'x', type: 'Nullable(Int8)' }
    ]);
    const use = parametersOf(text, 'clickhouse')[0];
    expect(text.slice(use?.start, use?.end)).toBe('{id:UInt64}');
  });

  it('finds none in a string, a comment, a map literal or an unclosed brace', () => {
    expect(
      names("select '{a:String}', {'k':1} -- {b:String}\n # {c:String}\n", 'clickhouse')
    ).toEqual([]);
    expect(names('select {a:String', 'clickhouse')).toEqual([]);
  });

  it('reads no $1: it is not ClickHouse syntax', () => {
    expect(names('select $1', 'clickhouse')).toEqual([]);
  });
});

describe('uniqueParameters', () => {
  it('gives one field a name, in the order of its first use, with its other types', () => {
    const uses = parametersOf(
      'select {a:String}, {b:UInt8}, {a:String}, {a:FixedString(3)}',
      'clickhouse'
    );
    expect(uniqueParameters(uses)).toEqual([
      { name: 'a', type: 'String', otherTypes: ['FixedString(3)'] },
      { name: 'b', type: 'UInt8', otherTypes: [] }
    ]);
    expect(uniqueParameters(parametersOf('select $2, $1::date, $1', 'postgresql'))).toEqual([
      { name: '2', type: null, otherTypes: [] },
      { name: '1', type: 'date', otherTypes: [] }
    ]);
  });
});
