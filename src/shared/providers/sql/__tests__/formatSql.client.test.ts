import {
  compactSelectLists,
  FORMAT_SQL_MAX,
  FORMAT_SQL_MAX_DEPTH,
  FormatSqlError,
  formatOnOpen,
  formatSql,
  sameSqlTokens
} from '@shared/providers/sql/formatSql';
import { describe, expect, it } from 'vitest';

/** The SQL formatter of a draft, over the real `sql-formatter` package. */

const failure = async (text: string, dialect: 'postgresql' | 'clickhouse' | 'sqlite') => {
  try {
    await formatSql(text, dialect);
  } catch (error) {
    return error instanceof FormatSqlError ? error.kind : 'other';
  }
  return null;
};

describe('formatSql', () => {
  it('puts each clause on its own line and keeps the case of every word', async () => {
    expect(
      await formatSql('select a,b from t where x=1 and y in (1,2) order by a', 'postgresql')
    ).toBe('select\n  a,\n  b\nfrom\n  t\nwhere\n  x = 1\n  and y in (1, 2)\norder by\n  a');
    expect(await formatSql('SELECT "Name", lower(Code)::TEXT FROM T', 'postgresql')).toBe(
      'SELECT\n  "Name",\n  lower(Code)::TEXT\nFROM\n  T'
    );
  });

  it('keeps the leading and trailing white space, and an empty text as it is', async () => {
    expect(await formatSql('\n  select 1\n\n', 'postgresql')).toBe('\n  select\n  1\n\n');
    expect(await formatSql('   ', 'postgresql')).toBe('   ');
  });

  it("keeps PostgreSQL's parameters, operators, casts and string bodies", async () => {
    const out = await formatSql(
      "select data->>'n', data#>>'{a}', data @> '{}', data ? 'k', data ?| array['a'], x::int, " +
        "$$ a  b $$, $t$ x\n y $t$, E'a\\n b' from t where id = $1 and n = $2",
      'postgresql'
    );
    for (const part of [
      "data ->> 'n'",
      "data #>> '{a}'",
      "data @> '{}'",
      "data ? 'k'",
      "data ?| array['a']",
      'x::int',
      '$$ a  b $$',
      '$t$ x\n y $t$',
      "E'a\\n b'",
      'id = $1',
      'n = $2'
    ]) {
      expect(out).toContain(part);
    }
  });

  it("keeps ClickHouse's parameters, lambdas, map literals and its clauses", async () => {
    const out = await formatSql(
      "select `col`, arrayMap(x -> x * 2, arr), {'k':1} from t prewhere a = {id:UInt64} " +
        'and n in {names:Array(String)} settings max_threads = 2 format JSON',
      'clickhouse'
    );
    for (const part of [
      '`col`',
      'arrayMap(x -> x * 2, arr)',
      "{'k': 1}",
      'a = {id:UInt64}',
      'n in {names:Array(String)}',
      'max_threads = 2',
      'JSON'
    ]) {
      expect(out).toContain(part);
    }
  });

  it('keeps comments: --, /* */ and ClickHouse # and #!', async () => {
    expect(await formatSql('select 1 -- note\n, 2 /* b  c */ from t', 'postgresql')).toContain(
      '-- note'
    );
    const ch = await formatSql('select 1 # hash\n, 2 #! bang\n, 3 from t', 'clickhouse');
    expect(ch).toContain('# hash');
    expect(ch).toContain('#! bang');
  });

  it('formats every statement, with one blank line between them, and Unicode as it is', async () => {
    expect(await formatSql('select 1; select 2;', 'postgresql')).toBe(
      'select\n  1;\n\nselect\n  2;'
    );
    expect(await formatSql(`select "名前", '😀' from "My Table"`, 'postgresql')).toBe(
      `select\n  "名前",\n  '😀'\nfrom\n  "My Table"`
    );
  });

  it('lets a sign come apart from a comparison: a=-1 is a = -1', async () => {
    expect(await formatSql('select x from t where a=-1', 'postgresql')).toContain('a = -1');
  });

  it("refuses a result that changes the code: ClickHouse's tuple(1, 2).1 written as .1", async () => {
    // sql-formatter writes `tuple(1, 2) .1`, which ClickHouse reads as a number of its own.
    expect(await failure("select tuple(1, 2).1, map('a', 1)['a'] from t", 'clickhouse')).toBe(
      'changed'
    );
  });

  it('refuses a text over the limit before the package loads', async () => {
    expect(await failure(`select ${'1'.repeat(FORMAT_SQL_MAX)}`, 'postgresql')).toBe('too-long');
  });

  it('a text the package cannot read is a parse error, never changed code', async () => {
    const kind = await failure("select 'open", 'postgresql');
    expect(kind).toBe('parse');
  });

  it('gives the same text when it formats its own result', async () => {
    const queries: [string, 'postgresql' | 'clickhouse'][] = [
      [
        'select a, b from t join u on u.id = t.u_id left join v using (k) where t.x > 1',
        'postgresql'
      ],
      [
        'with c as (select a, row_number() over (partition by b order by c desc) rn from t) select * from c where rn = 1',
        'postgresql'
      ],
      ["select case when a > 1 then 'x' else 'y' end as k from t", 'postgresql'],
      [
        'insert into t (a, b) values (1, 2) on conflict (a) do update set b = excluded.b returning *',
        'postgresql'
      ],
      ['update t set a = a + 1 where id in (select id from u where u.k = $1)', 'postgresql'],
      ["delete from t where created_at < now() - interval '7 days'", 'postgresql'],
      ['select count(*) filter (where ok) from t group by g having count(*) > 2', 'postgresql'],
      ['select * from t order by a desc nulls last limit 10 offset 20', 'postgresql'],
      ['select a from t union all select b from u except select c from v', 'postgresql'],
      ["select jsonb_build_object('a', 1) ->> 'a', array[1, 2][1] from t", 'postgresql'],
      [
        'with 1 as x select x, count() from system.numbers limit 10 settings max_block_size = 10',
        'clickhouse'
      ],
      ['select a from t array join arr as a group by a with totals', 'clickhouse'],
      ['select uniqExact(u), quantile(0.9)(d) from hits where dt = today()', 'clickhouse'],
      ['select * from t final where a global in (select a from u)', 'clickhouse'],
      [
        'select toStartOfHour(ts) h, sumIf(v, ok) from t group by h order by h with fill',
        'clickhouse'
      ],
      ['select arrayFilter(x -> x > 1, [1, 2, 3]) from numbers(3)', 'clickhouse'],
      ['insert into t (a, b) values (1, 2)', 'clickhouse'],
      ['select a from t sample 0.1 limit 5 by a', 'clickhouse'],
      ["select tupleElement(tuple(1, 2), 1), map('a', 1)['a'] from t", 'clickhouse'],
      ['select * from t where id = {id:UInt64} format JSONEachRow', 'clickhouse']
    ];
    for (const [sql, dialect] of queries) {
      const once = await formatSql(sql, dialect);
      expect({ sql, again: await formatSql(once, dialect) }).toEqual({ sql, again: once });
    }
  });
});

describe('sameSqlTokens', () => {
  it('allows white space only: code, comments up to spaces, and joined operators', () => {
    expect(sameSqlTokens('select a,b', 'select\n  a,\n  b', 'postgresql')).toBe(true);
    expect(sameSqlTokens('/* a  b */ 1', '/* a\n b */\n1', 'postgresql')).toBe(true);
    expect(sameSqlTokens('select a', 'select b', 'postgresql')).toBe(false);
    expect(sameSqlTokens('select 1 -- x\n, 2', 'select 1 -- x , 2', 'postgresql')).toBe(false);
    // `lexSql` splits ->> into one-character symbols; a space between them is other code.
    expect(sameSqlTokens("d->>'k'", "d -> > 'k'", 'postgresql')).toBe(false);
    expect(sameSqlTokens("d->>'k'", "d ->> 'k'", 'postgresql')).toBe(true);
    // @- is one PostgreSQL operator (it holds @); =- is = then -.
    expect(sameSqlTokens('a@-1', 'a @ -1', 'postgresql')).toBe(false);
    expect(sameSqlTokens('a=-1', 'a = -1', 'postgresql')).toBe(true);
  });
});

describe('edge cases of the formatter', () => {
  it('the space that means something stays: string prefixes, two strings, a dot', () => {
    // PostgreSQL joins two strings only across a line break; on one line they are an error.
    expect(sameSqlTokens("select 'a'\n'b'", "select 'a' 'b'", 'postgresql')).toBe(false);
    expect(sameSqlTokens("select N'abc'", "select N 'abc'", 'postgresql')).toBe(false);
    expect(sameSqlTokens("select B'101'", "select B '101'", 'postgresql')).toBe(false);
    expect(sameSqlTokens("select U&'x'", "select U & 'x'", 'postgresql')).toBe(false);
    expect(sameSqlTokens('select U&"x"', 'select U& "x"', 'postgresql')).toBe(false);
    expect(sameSqlTokens('select a.b', 'select a . b', 'postgresql')).toBe(false);
    // ClickHouse's tuple access: `t .1` is a name and a number.
    expect(sameSqlTokens('select t.1', 'select t .1', 'clickhouse')).toBe(false);
  });

  it('a sign inside an operator keeps the operator whole, read forward too', () => {
    expect(sameSqlTokens('a<->b', 'a < ->b', 'postgresql')).toBe(false);
    expect(sameSqlTokens('a<+>b', 'a < +>b', 'postgresql')).toBe(false);
    expect(sameSqlTokens('a=->b', 'a = ->b', 'postgresql')).toBe(false);
    expect(sameSqlTokens('a=-1', 'a = -1', 'postgresql')).toBe(true);
  });

  it("ClickHouse's own operators: a sign after any operator may come apart, a lambda not", () => {
    expect(sameSqlTokens('x!=-1', 'x != -1', 'clickhouse')).toBe(true);
    expect(sameSqlTokens('5%-1', '5 % -1', 'clickhouse')).toBe(true);
    expect(sameSqlTokens('a||-1', 'a || -1', 'clickhouse')).toBe(true);
    expect(sameSqlTokens('x -> x', 'x - > x', 'clickhouse')).toBe(false);
  });

  it('the formatter refuses what it would break', async () => {
    expect(await failure("select 'a'\n'b'", 'postgresql')).toBe('changed');
    expect(await failure("select N'abc'", 'postgresql')).toBe('changed');
    expect(await failure('select t.1 from t', 'clickhouse')).toBe('changed');
    expect(await formatSql('select x!=-1 from t', 'clickhouse')).toBe(
      'select\n  x != -1\nfrom\n  t'
    );
  });

  it('a text nested deeper than the limit is refused before the package runs', async () => {
    const at = (depth: number) => `select ${'('.repeat(depth)}1${')'.repeat(depth)}`;
    expect(await failure(at(FORMAT_SQL_MAX_DEPTH), 'postgresql')).toBeNull();
    expect(await failure(at(FORMAT_SQL_MAX_DEPTH + 1), 'postgresql')).toBe('too-deep');
  });

  it('format on open keeps the text when the guard refuses or the package fails', async () => {
    expect(await formatOnOpen("select N'abc'", 'postgresql')).toBe("select N'abc'");
    expect(await formatOnOpen("select 'open", 'postgresql')).toBe("select 'open");
    expect(await formatOnOpen('select 1', 'mongodb')).toBe('select 1');
  });

  it("Browse's columns go on few lines; a multi-line item keeps its layout", async () => {
    const columns = Array.from({ length: 12 }, (_, i) => `"column_${i}"`).join(', ');
    expect(
      await formatOnOpen(`SELECT ${columns} FROM "s"."t" ORDER BY "column_0"`, 'postgresql', {
        compact: true
      })
    ).toBe(
      [
        'SELECT',
        '  "column_0", "column_1", "column_2", "column_3", "column_4", "column_5",',
        '  "column_6", "column_7", "column_8", "column_9", "column_10", "column_11"',
        'FROM',
        '  "s"."t"',
        'ORDER BY',
        '  "column_0"'
      ].join('\n')
    );
    const caseItem = 'SELECT\n  case\n    when a then 1\n  end,\n  b\nFROM\n  t';
    expect(compactSelectLists(caseItem)).toBe(caseItem);
    // Without `compact`, each column keeps its own line.
    expect(await formatOnOpen('SELECT a, b FROM t', 'postgresql')).toBe(
      'SELECT\n  a,\n  b\nFROM\n  t'
    );
  });
});

describe('SQLite in its own dialect', () => {
  it('formats a SELECT with each quote and parameter, and keeps every one whole', async () => {
    expect(
      await formatSql(
        'select [my  col], `a  b`, "c" from t where x = :name and y = ?1 and z = @v and w = $p and q = ?',
        'sqlite'
      )
    ).toBe(
      'select\n  [my  col],\n  `a  b`,\n  "c"\nfrom\n  t\nwhere\n  x = :name\n  and y = ?1\n  and z = @v\n  and w = $p\n  and q = ?'
    );
  });

  it("keeps SQLite's operators, a blob and a comment, beside a backtick name PostgreSQL cannot read", async () => {
    const text = "select `data`->>'$.a', `data`->'b', 1<<2, x'00ff' -- note\nfrom t /* c */";
    const out = await formatSql(text, 'sqlite');
    expect(out).toContain("`data` ->> '$.a'");
    expect(out).toContain("`data` -> 'b'");
    expect(out).toContain('1 << 2');
    expect(out).toContain("x'00ff'");
    expect(out).toContain('-- note');
    expect(out).toContain('/* c */');
    // The PostgreSQL dialect, which a SQLite draft used before B11, cannot read the same text.
    expect(await failure(text, 'postgresql')).toBe('parse');
  });

  it('the guard refuses a change inside a [name], which the PostgreSQL lexer missed', () => {
    expect(sameSqlTokens('select [my  col]', 'select [my col]', 'sqlite')).toBe(false);
    expect(sameSqlTokens('select [my  col]', 'select\n  [my  col]', 'sqlite')).toBe(true);
    expect(sameSqlTokens('x = :name', 'x = : name', 'sqlite')).toBe(false);
    expect(sameSqlTokens('a ->> b', 'a -> > b', 'sqlite')).toBe(false);
    // The forms SQLite's tokenizer reads as one parameter.
    expect(sameSqlTokens('x = #name', 'x = # name', 'sqlite')).toBe(false);
    expect(sameSqlTokens('x = $a(k)', 'x = $a (k)', 'sqlite')).toBe(false);
    expect(sameSqlTokens('x = $a::b', 'x = $a :: b', 'sqlite')).toBe(false);
    expect(sameSqlTokens('x = $a(k)', 'x =\n  $a(k)', 'sqlite')).toBe(true);
    // SQLite reads U+00A0 and U+FEFF as name characters, not as white space.
    expect(sameSqlTokens('select \u00a0b from t', 'select b from t', 'sqlite')).toBe(false);
    expect(sameSqlTokens('select \ufeffb from t', 'select b from t', 'sqlite')).toBe(false);
    expect(sameSqlTokens('select \u00a0b from t', 'select b from t', 'postgresql')).toBe(true);
  });

  it('a new SQLite draft opens formatted, and Browse lays its columns on few lines', async () => {
    expect(await formatOnOpen('select a, [b c] from t where x = ?1', 'sqlite')).toBe(
      'select\n  a,\n  [b c]\nfrom\n  t\nwhere\n  x = ?1'
    );
    expect(
      await formatOnOpen('SELECT "id", "name", "email" FROM "main"."users" LIMIT 500', 'sqlite', {
        compact: true
      })
    ).toBe('SELECT\n  "id", "name", "email"\nFROM\n  "main"."users"\nLIMIT\n  500');
    // A text the guard or the parser refuses opens as it was.
    expect(await formatOnOpen('select a::int from t', 'sqlite')).toBe('select a::int from t');
  });

  it("reads SQLite's grammar: a PostgreSQL cast is a parse error there", async () => {
    expect(await failure('select a::int from t', 'sqlite')).toBe('parse');
    expect(await failure('select a::int from t', 'postgresql')).toBeNull();
  });
});
