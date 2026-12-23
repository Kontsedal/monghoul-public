import { clickhouseIdentifier, sqlIdentifier } from '@renderer/editor/sql/sqlCompletion';
import {
  applyEdits,
  CROSSED_ALIAS_TEXT,
  LIMITED_WRAP_TEXT,
  NO_COLUMN_TEXT,
  planFilter,
  planSort,
  SHARED_NAME_TEXT,
  UNSURE_CLAUSES_TEXT
} from '@renderer/editor/sql/sqlFilterEdit';
import {
  analyzeShape,
  NO_FROM_TEXT,
  NOT_SELECT_TEXT,
  OPEN_TEXT_TEXT
} from '@renderer/editor/sql/sqlFilterShape';
import { lexSql } from '@shared/providers/sql/sqlTokens';
import { describe, expect, it } from 'vitest';

/** Click-to-filter's statement shape and text edits. */

const eq = (expr: string) => `${expr} = 'x'`;

/** The new text of a filter on the column `name` of the result columns `names`. */
function filtered(
  text: string,
  name: string,
  names: string[] = [name],
  dialect: 'postgresql' | 'clickhouse' = 'postgresql'
): string {
  const plan = planFilter(
    text,
    dialect,
    { name, ordinal: names.indexOf(name) },
    names,
    dialect === 'clickhouse' ? clickhouseIdentifier : sqlIdentifier,
    eq
  );
  if (!plan.ok) throw new Error(plan.reason);
  return applyEdits(text, plan.edits);
}

const refusal = (text: string, name: string, names: string[] = [name]) => {
  const plan = planFilter(
    text,
    'postgresql',
    { name, ordinal: names.indexOf(name) },
    names,
    sqlIdentifier,
    eq
  );
  return plan.ok ? null : plan.reason;
};

function sorted(
  text: string,
  name: string,
  names: string[],
  direction: 'ASC' | 'DESC' = 'DESC'
): string {
  const plan = planSort(
    text,
    'postgresql',
    { name, ordinal: names.indexOf(name) },
    names,
    sqlIdentifier,
    direction
  );
  if (!plan.ok) throw new Error(plan.reason);
  return applyEdits(text, plan.edits);
}

describe('analyzeShape', () => {
  it('reads the main SELECT, its list and its top-level clauses', () => {
    const shape = analyzeShape(
      'WITH x AS (SELECT 1 FROM y WHERE a ORDER BY b) SELECT a, count(*) FROM t WHERE p GROUP BY a HAVING q ORDER BY 2 LIMIT 5',
      'postgresql'
    );
    expect(shape.kind).toBe('select');
    if (shape.kind !== 'select') return;
    expect(shape.clauses.map((c) => c.word)).toEqual([
      'FROM',
      'WHERE',
      'GROUP BY',
      'HAVING',
      'ORDER BY',
      'LIMIT'
    ]);
  });

  it('reads no clause in a call, a string, after DISTINCT, or inside OVER', () => {
    const shape = analyzeShape(
      "SELECT extract(year FROM d), format('%s FROM x', a), a IS DISTINCT FROM b, rank() OVER (ORDER BY a) FROM t -- WHERE",
      'postgresql'
    );
    if (shape.kind !== 'select') throw new Error(shape.kind);
    expect(shape.clauses.map((c) => c.word)).toEqual(['FROM']);
  });

  it('a set, a bracket, TABLE and VALUES wrap; SHOW, an open string and no FROM are refused', () => {
    expect(
      analyzeShape('SELECT a FROM t UNION SELECT a FROM u ORDER BY 1', 'postgresql')
    ).toMatchObject({
      kind: 'wrap',
      set: true
    });
    expect(analyzeShape('(SELECT 1 FROM t)', 'postgresql').kind).toBe('wrap');
    expect(analyzeShape('TABLE t', 'postgresql').kind).toBe('wrap');
    expect(analyzeShape('SHOW search_path', 'postgresql')).toEqual({
      kind: 'refused',
      reason: NOT_SELECT_TEXT
    });
    expect(analyzeShape("SELECT 'a FROM t", 'postgresql')).toEqual({
      kind: 'refused',
      reason: OPEN_TEXT_TEXT
    });
    expect(analyzeShape('SELECT 1 AS a', 'postgresql')).toEqual({
      kind: 'refused',
      reason: NO_FROM_TEXT
    });
  });

  it('ClickHouse: PREWHERE, LIMIT BY, SETTINGS and FORMAT; `* EXCEPT (a)` is no set', () => {
    const shape = analyzeShape(
      'SELECT * EXCEPT (a) FROM t FINAL PREWHERE x WHERE y LIMIT 1 BY z SETTINGS max_threads = 1 FORMAT JSON',
      'clickhouse'
    );
    if (shape.kind !== 'select') throw new Error(shape.kind);
    expect(shape.clauses.map((c) => c.word)).toEqual([
      'FROM',
      'PREWHERE',
      'WHERE',
      'LIMIT',
      'SETTINGS',
      'FORMAT'
    ]);
  });
});

describe('planFilter', () => {
  it('adds a WHERE before the later clauses, or ANDs with the old one in brackets', () => {
    expect(filtered('SELECT a, b FROM t ORDER BY b LIMIT 3', 'a', ['a', 'b'])).toBe(
      "SELECT a, b FROM t WHERE a = 'x' ORDER BY b LIMIT 3"
    );
    expect(filtered('SELECT a FROM t WHERE b > 1 OR c', 'a')).toBe(
      "SELECT a FROM t WHERE (b > 1 OR c) AND a = 'x'"
    );
    expect(filtered('SELECT a FROM t WHERE (b > 1)', 'a')).toBe(
      "SELECT a FROM t WHERE (b > 1) AND a = 'x'"
    );
    expect(filtered('SELECT a FROM t', 'a')).toBe("SELECT a FROM t WHERE a = 'x'");
  });

  it('keeps a comment where it is, and a clause on its own line gets its own line', () => {
    expect(filtered('SELECT a FROM t -- note\nORDER BY a', 'a')).toBe(
      "SELECT a FROM t\nWHERE a = 'x' -- note\nORDER BY a"
    );
    expect(filtered('SELECT a\nFROM t\n  ORDER BY a', 'a')).toBe(
      "SELECT a\nFROM t\n  WHERE a = 'x'\n  ORDER BY a"
    );
  });

  it('writes the expression, never the alias; brackets for more than a name or a call', () => {
    expect(filtered('SELECT o.total AS t FROM orders o', 't')).toBe(
      "SELECT o.total AS t FROM orders o WHERE o.total = 'x'"
    );
    expect(filtered('SELECT lower(name) n FROM c', 'n')).toBe(
      "SELECT lower(name) n FROM c WHERE lower(name) = 'x'"
    );
    expect(filtered('SELECT a + b AS s FROM t', 's')).toBe(
      "SELECT a + b AS s FROM t WHERE (a + b) = 'x'"
    );
  });

  it('an aggregate goes to HAVING; a window function and a set wrap', () => {
    expect(filtered('SELECT a, count(*) AS n FROM t GROUP BY a ORDER BY n', 'n', ['a', 'n'])).toBe(
      "SELECT a, count(*) AS n FROM t GROUP BY a HAVING count(*) = 'x' ORDER BY n"
    );
    expect(filtered('SELECT a, rank() OVER (ORDER BY a) AS r FROM t', 'r', ['a', 'r'])).toBe(
      "SELECT * FROM (\nSELECT a, rank() OVER (ORDER BY a) AS r FROM t\n) AS q\nWHERE r = 'x'"
    );
    expect(filtered('SELECT a FROM t UNION SELECT a FROM u -- end', 'a')).toBe(
      "SELECT * FROM (\nSELECT a FROM t UNION SELECT a FROM u -- end\n) AS q\nWHERE a = 'x'"
    );
  });

  it('a wrap of a limited statement is refused; so are a shared name and an unreadable list', () => {
    expect(refusal('SELECT a FROM t UNION SELECT a FROM u LIMIT 5', 'a')).toBe(LIMITED_WRAP_TEXT);
    expect(refusal('SELECT * FROM a JOIN b ON true', 'id', ['id', 'id'])).toBe(SHARED_NAME_TEXT);
    expect(refusal('SELECT a, b FROM t', 'c', ['a', 'b', 'c'])).toBe(NO_COLUMN_TEXT);
  });

  it('a star gives the name; a qualified star gives its qualifier; ClickHouse quotes with a backtick', () => {
    expect(filtered('SELECT * FROM t', 'my col', ['id', 'my col'])).toBe(
      'SELECT * FROM t WHERE "my col" = \'x\''
    );
    expect(filtered('SELECT a.* FROM a JOIN b ON a.id = b.a_id', 'id', ['id', 'v'])).toBe(
      "SELECT a.* FROM a JOIN b ON a.id = b.a_id WHERE a.id = 'x'"
    );
    expect(filtered('SELECT * FROM t PREWHERE p', 'my col', ['my col'], 'clickhouse')).toBe(
      "SELECT * FROM t PREWHERE p WHERE `my col` = 'x'"
    );
  });

  it('a CTE and a subquery in FROM stay as they are', () => {
    expect(filtered('WITH r AS (SELECT a FROM t WHERE b) SELECT a FROM r', 'a')).toBe(
      "WITH r AS (SELECT a FROM t WHERE b) SELECT a FROM r WHERE a = 'x'"
    );
    expect(filtered('SELECT a FROM (SELECT a FROM t WHERE b) s', 'a')).toBe(
      "SELECT a FROM (SELECT a FROM t WHERE b) s WHERE a = 'x'"
    );
  });

  it('every new text lexes to balanced brackets and keeps the old tokens in order', () => {
    const texts = [
      'SELECT a, b FROM t WHERE (c OR d) AND e GROUP BY a, b HAVING count(*) > 1 ORDER BY a',
      "SELECT a FROM t WHERE b = 'x' -- c\n LIMIT 2",
      'WITH x AS (SELECT 1 a FROM y) SELECT a FROM x'
    ];
    for (const text of texts) {
      const next = filtered(text, 'a', text.includes('a, b') ? ['a', 'b'] : ['a']);
      const tokens = lexSql(next).filter((t) => t.kind !== 'comment');
      let depth = 0;
      for (const t of tokens) {
        if (t.kind === 'open') depth++;
        if (t.kind === 'close') depth--;
        expect(depth).toBeGreaterThanOrEqual(0);
      }
      expect(depth).toBe(0);
      const old = lexSql(text).map((t) => t.text);
      let at = 0;
      const all = lexSql(next).map((t) => t.text);
      for (const word of old) {
        at = all.indexOf(word, at);
        expect(at).toBeGreaterThanOrEqual(0);
        at++;
      }
    }
  });
});

describe('planSort', () => {
  it('adds an ORDER BY before LIMIT, or puts the key first and drops the old item of that key', () => {
    expect(sorted('SELECT a, b FROM t LIMIT 3', 'b', ['a', 'b'])).toBe(
      'SELECT a, b FROM t ORDER BY b DESC LIMIT 3'
    );
    expect(sorted('SELECT a, b FROM t ORDER BY a, b ASC', 'b', ['a', 'b'])).toBe(
      'SELECT a, b FROM t ORDER BY b DESC, a'
    );
    expect(sorted('SELECT a, b FROM t ORDER BY b ASC, a', 'b', ['a', 'b'])).toBe(
      'SELECT a, b FROM t ORDER BY b DESC, a'
    );
    expect(sorted('SELECT a, b FROM t ORDER BY b', 'b', ['a', 'b'], 'ASC')).toBe(
      'SELECT a, b FROM t ORDER BY b ASC'
    );
  });

  it('sorts by the alias; a set by its output position; never wraps', () => {
    expect(sorted('SELECT o.total AS t FROM o LIMIT 1', 't', ['t'])).toBe(
      'SELECT o.total AS t FROM o ORDER BY t DESC LIMIT 1'
    );
    expect(sorted('SELECT a, b FROM t UNION SELECT a, b FROM u LIMIT 9', 'b', ['a', 'b'])).toBe(
      'SELECT a, b FROM t UNION SELECT a, b FROM u ORDER BY 2 DESC LIMIT 9'
    );
    expect(sorted('SELECT a, rank() OVER (ORDER BY a) r FROM t', 'r', ['a', 'r'])).toBe(
      'SELECT a, rank() OVER (ORDER BY a) r FROM t ORDER BY r DESC'
    );
  });
});

describe('planFilter and planSort: aliases, wraps and clauses', () => {
  const ch = (text: string, name: string, names: string[]) =>
    filtered(text, name, names, 'clickhouse');

  it('ClickHouse filters by the alias, which its WHERE reads before a column', () => {
    expect(ch('SELECT intDiv(number, 2) AS number FROM numbers(6)', 'number', ['number'])).toBe(
      "SELECT intDiv(number, 2) AS number FROM numbers(6) WHERE number = 'x'"
    );
    // PostgreSQL does not read an alias in WHERE: the expression stays.
    expect(filtered('SELECT a + 1 AS a FROM t', 'a')).toBe(
      "SELECT a + 1 AS a FROM t WHERE (a + 1) = 'x'"
    );
  });

  it('a ClickHouse set sorts in a wrap; a PostgreSQL set by position', () => {
    const plan = planSort(
      'SELECT number AS n FROM numbers(3) UNION ALL SELECT number + 10 FROM numbers(3) LIMIT 5',
      'clickhouse',
      { name: 'n', ordinal: 0 },
      ['n'],
      clickhouseIdentifier,
      'DESC'
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(
      applyEdits(
        'SELECT number AS n FROM numbers(3) UNION ALL SELECT number + 10 FROM numbers(3) LIMIT 5',
        plan.edits
      )
    ).toBe(
      'SELECT * FROM (\nSELECT number AS n FROM numbers(3) UNION ALL SELECT number + 10 FROM numbers(3) LIMIT 5\n) AS q\nORDER BY n DESC'
    );
    // A ClickHouse set's LIMIT belongs to its last arm, so a filter's wrap is not refused.
    expect(ch('SELECT a FROM t UNION ALL SELECT a FROM u LIMIT 5', 'a', ['a'])).toContain(
      'WHERE a = '
    );
  });

  it('a name after NOT, OR, IS or COLLATE is no alias', () => {
    expect(sorted('SELECT id, NOT flag FROM t', 'flag', ['id', 'flag'])).toBe(
      'SELECT id, NOT flag FROM t ORDER BY (NOT flag) DESC'
    );
    expect(refusal('SELECT id, flag OR other FROM t', 'other', ['id', 'other'])).toBeNull();
    expect(filtered('SELECT id, flag OR other FROM t', 'other', ['id', 'other'])).toBe(
      "SELECT id, flag OR other FROM t WHERE (flag OR other) = 'x'"
    );
    expect(filtered('SELECT name COLLATE "C" FROM t', 'name')).toBe(
      'SELECT name COLLATE "C" FROM t WHERE (name COLLATE "C") = \'x\''
    );
  });

  it('a column named settings or format is no clause; an empty clause refuses', () => {
    expect(filtered('SELECT id FROM t WHERE settings IS NOT NULL', 'id')).toBe(
      "SELECT id FROM t WHERE (settings IS NOT NULL) AND id = 'x'"
    );
    expect(ch('SELECT id FROM t WHERE settings = 1 SETTINGS max_threads = 1', 'id', ['id'])).toBe(
      "SELECT id FROM t WHERE (settings = 1) AND id = 'x' SETTINGS max_threads = 1"
    );
    expect(refusal('SELECT id FROM t WHERE ORDER BY id', 'id')).toBe(UNSURE_CLAUSES_TEXT);
  });

  it('a key the ORDER BY holds twice: one copy goes, and the edits do not overlap', () => {
    expect(sorted('SELECT a FROM t ORDER BY a, a', 'a', ['a'])).toBe(
      'SELECT a FROM t ORDER BY a DESC, a'
    );
  });

  it('a bracket or TABLE statement with a LIMIT refuses its wrap', () => {
    expect(refusal('TABLE t LIMIT 5', 'a')).toBe(LIMITED_WRAP_TEXT);
    expect(refusal('(SELECT a FROM t) LIMIT 5', 'a')).toBe(LIMITED_WRAP_TEXT);
    expect(refusal('SELECT a FROM t UNION SELECT 1 LIMIT 5', 'a')).toBe(LIMITED_WRAP_TEXT);
  });

  it('DISTINCT ON and a window item in another column wrap the statement', () => {
    expect(filtered('SELECT DISTINCT ON (g) g, v FROM t ORDER BY g, v', 'v', ['g', 'v'])).toBe(
      "SELECT * FROM (\nSELECT DISTINCT ON (g) g, v FROM t ORDER BY g, v\n) AS q\nWHERE v = 'x'"
    );
    expect(filtered('SELECT a, rank() OVER (ORDER BY a) AS r FROM t', 'a', ['a', 'r'])).toBe(
      "SELECT * FROM (\nSELECT a, rank() OVER (ORDER BY a) AS r FROM t\n) AS q\nWHERE a = 'x'"
    );
  });

  it('a star beside an unnamed item cannot tell its columns; s.t.* is a star; a shared alias sorts by the expression', () => {
    expect(refusal('SELECT *, upper(name) FROM t', 'upper', ['id', 'name', 'upper'])).toBe(
      NO_COLUMN_TEXT
    );
    expect(filtered('SELECT s.t.* FROM s.t', 'id', ['id', 'v'])).toBe(
      "SELECT s.t.* FROM s.t WHERE s.t.id = 'x'"
    );
    expect(sorted('SELECT a AS x, b AS x FROM t', 'x', ['x', 'x'])).toBe(
      'SELECT a AS x, b AS x FROM t ORDER BY a DESC'
    );
  });
});

describe('ClickHouse aliases that name other columns', () => {
  const chPlan = (text: string, name: string, names: string[]) =>
    planFilter(
      text,
      'clickhouse',
      { name, ordinal: names.indexOf(name) },
      names,
      clickhouseIdentifier,
      eq
    );

  it('refuses a filter when an alias is a name in another item, as a crossed pair', () => {
    const plan = chPlan('SELECT b AS a, a AS b FROM t', 'a', ['a', 'b']);
    expect(plan).toEqual({ ok: false, reason: CROSSED_ALIAS_TEXT });
  });

  it('a qualified name or an alias of its own item is no crossing', () => {
    expect(chPlan('SELECT t.b AS a, x AS b FROM t', 'a', ['a', 'b']).ok).toBe(true);
    expect(chPlan('SELECT a + 1 AS a FROM t', 'a', ['a']).ok).toBe(true);
  });

  it('PostgreSQL filters the same text, since its WHERE reads no alias', () => {
    expect(filtered('SELECT b AS a, a AS b FROM t', 'a', ['a', 'b'])).toBe(
      "SELECT b AS a, a AS b FROM t WHERE b = 'x'"
    );
  });
});
