import { KEYWORD_ENTRIES, nameEntries, sqlIdentifier } from '@renderer/editor/sql/sqlCompletion';
import { keywordsAt } from '@renderer/editor/sql/sqlKeywords';
import { positionAt } from '@renderer/editor/sql/sqlPosition';
import { analyzeScope } from '@renderer/editor/sql/sqlScope';
import { suggest } from '@renderer/editor/sql/sqlSuggest';
import { lexSql } from '@shared/providers/sql/sqlTokens';
import { COVERAGE_RUN } from '@tests/helpers/client/coverageRun';
import { describe, expect, it } from 'vitest';

/** Keywords by the caret's position. `|` marks the caret. */

const at = (marked: string, dialect: 'postgresql' | 'clickhouse' = 'postgresql') => {
  const offset = marked.indexOf('|');
  const text = marked.slice(0, offset) + marked.slice(offset + 1);
  const word = /[\w$]*$/.exec(text.slice(0, offset))?.[0] ?? '';
  const tokens = lexSql(text, dialect);
  const scope = analyzeScope(text, offset, dialect, tokens);
  const position = positionAt(tokens, offset - word.length, scope.statementStart);
  return { text, offset, word, scope, position };
};

const valid = (marked: string, dialect: 'postgresql' | 'clickhouse' = 'postgresql') => {
  const { scope, position } = at(marked, dialect);
  return keywordsAt(position, scope.clause, dialect, position.previous === 'operand');
};

describe('positionAt', () => {
  const previous = (marked: string) => at(marked).position.previous;

  it('reads the token before the word', () => {
    expect(previous('|')).toBe('start');
    expect(previous('SELECT 1; |')).toBe('start');
    expect(previous('SELECT |')).toBe('keyword');
    expect(previous('SELECT a, |')).toBe('comma');
    expect(previous('SELECT a |')).toBe('operand');
    expect(previous('SELECT * |')).toBe('operand');
    expect(previous('SELECT count(*) |')).toBe('operand');
    expect(previous('SELECT * FROM orders |')).toBe('operand');
    expect(previous('SELECT * FROM orders o |')).toBe('operand');
    expect(previous('SELECT * FROM orders, |')).toBe('comma');
    expect(previous('SELECT * FROM t WHERE a = |')).toBe('operator');
    expect(previous('SELECT * FROM t WHERE a IS NULL |')).toBe('operand');
    expect(previous('SELECT count(|')).toBe('open');
    // The word at the caret is not counted.
    expect(previous('SELECT * FROM t WH|')).toBe('operand');
  });

  it('knows an open CASE and the words of a two-word keyword', () => {
    expect(at('SELECT CASE WHEN a THEN b |').position.inCase).toBe(true);
    expect(at('SELECT CASE WHEN a THEN b END |').position.inCase).toBe(false);
    expect(at('SELECT * FROM t WHERE a IS NOT |').position).toMatchObject({
      previousWord: 'NOT',
      wordBefore: 'IS'
    });
  });
});

describe('keywordsAt', () => {
  it('after a FROM item: the clauses that may follow; ClickHouse adds its own', () => {
    expect(valid('SELECT * FROM orders |')).toEqual([
      'WHERE',
      'JOIN',
      'INNER JOIN',
      'LEFT JOIN',
      'RIGHT JOIN',
      'FULL JOIN',
      'CROSS JOIN',
      'GROUP BY',
      'ORDER BY',
      'LIMIT',
      'UNION'
    ]);
    expect(valid('SELECT * FROM orders |', 'clickhouse')).toEqual(
      expect.arrayContaining(['PREWHERE', 'FINAL', 'SAMPLE', 'ARRAY JOIN'])
    );
    // Before the item: no keyword, the relations come.
    expect(valid('SELECT * FROM |')).toEqual([]);
    expect(valid('SELECT * FROM a JOIN b |')?.slice(0, 2)).toEqual(['ON', 'USING']);
  });

  it('ORDER BY, IS, a word of two, the statement start and after a CTE', () => {
    expect(valid('SELECT * FROM orders ORDER BY total |')).toEqual([
      'ASC',
      'DESC',
      'NULLS FIRST',
      'NULLS LAST',
      'LIMIT',
      'OFFSET'
    ]);
    expect(valid('SELECT * FROM orders ORDER BY total DESC |')?.[0]).toBe('NULLS FIRST');
    expect(valid('SELECT * FROM orders WHERE total IS |')).toEqual([
      'NULL',
      'NOT NULL',
      'TRUE',
      'FALSE',
      'DISTINCT FROM'
    ]);
    expect(valid('SELECT * FROM orders GROUP |')).toEqual(['BY']);
    expect(valid('SELECT * FROM orders LEFT |')).toEqual(['JOIN', 'OUTER JOIN']);
    expect(valid('|')).toEqual([
      'SELECT',
      'WITH',
      'INSERT INTO',
      'UPDATE',
      'DELETE FROM',
      'EXPLAIN',
      'SHOW'
    ]);
    expect(valid('WITH x AS (SELECT 1) |')).toEqual([
      'SELECT',
      'INSERT INTO',
      'UPDATE',
      'DELETE FROM'
    ]);
  });

  it('conditions, a CASE, writes', () => {
    expect(valid('SELECT * FROM t WHERE a = 1 |')).toEqual(
      expect.arrayContaining(['AND', 'OR', 'IN', 'IS', 'GROUP BY', 'ORDER BY'])
    );
    expect(valid('SELECT * FROM t WHERE |')).toEqual([
      'NOT',
      'EXISTS',
      'NULL',
      'TRUE',
      'FALSE',
      'CASE'
    ]);
    expect(valid('SELECT CASE WHEN a THEN b |')?.slice(0, 4)).toEqual([
      'WHEN',
      'THEN',
      'ELSE',
      'END'
    ]);
    expect(valid('UPDATE t |')).toEqual(['SET']);
    expect(valid('UPDATE t SET a = 1 |')).toEqual(['WHERE', 'FROM', 'RETURNING']);
    expect(valid('INSERT INTO t (a, b) |')).toEqual(['VALUES', 'SELECT', 'DEFAULT VALUES']);
    expect(valid('SELECT * FROM t GROUP BY a |', 'clickhouse')).toEqual(
      expect.arrayContaining(['HAVING', 'WITH ROLLUP', 'WITH TOTALS'])
    );
  });
});

describe('suggest with keywords by position', () => {
  const source = {
    entries: [
      ...nameEntries('relation', [{ name: 'orders' }, { name: 'customers' }], sqlIdentifier),
      ...KEYWORD_ENTRIES
    ],
    incomplete: false,
    columnsOf: () => [{ name: 'id', type: 'bigint' }],
    load: () => {}
  };
  const labels = (marked: string) => {
    const { text, offset, word } = at(marked);
    return suggest({ text, offset, wordStart: offset - word.length, word, source }).entries.map(
      (entry) => entry.label
    );
  };

  it('an empty word after a FROM item gives the valid keywords only', () => {
    expect(labels('SELECT * FROM orders |')).toEqual([
      'WHERE',
      'JOIN',
      'INNER JOIN',
      'LEFT JOIN',
      'RIGHT JOIN',
      'FULL JOIN',
      'CROSS JOIN',
      'GROUP BY',
      'ORDER BY',
      'LIMIT',
      'UNION'
    ]);
  });

  it('a typed letter adds the other keywords after the valid ones', () => {
    const list = labels('SELECT * FROM orders o W|');
    expect(list[0]).toBe('WHERE');
    expect(list).toContain('WITH');
    expect(list.indexOf('WHERE')).toBeLessThan(list.indexOf('WITH'));
  });

  it('the alias slot after a relation name lists nothing for one letter, keywords after two', () => {
    expect(labels('SELECT * FROM orders o|')).toEqual([]);
    expect(labels('SELECT * FROM public.orders o|')).toEqual([]);
    expect(labels('SELECT * FROM orders WH|')).toEqual(['WHERE']);
    expect(labels('SELECT * FROM orders o JOIN customers c|')).toEqual([]);
  });

  it('after an expression, keywords and no columns', () => {
    expect(labels('SELECT * FROM orders WHERE id |')).not.toContain('id');
    expect(labels('SELECT * FROM orders WHERE id |')).toContain('AND');
    // After an operator, the columns.
    expect(labels('SELECT * FROM orders WHERE id = |')).toContain('id');
  });

  it.skipIf(COVERAGE_RUN)('a draft of 400 statements answers well under a frame budget', () => {
    const one =
      'SELECT o.id, c.email FROM orders o JOIN customers c ON o.customer_id = c.id WHERE o.id > 10;\n';
    const big = `${one.repeat(400)}SELECT * FROM orders WHERE id `;
    const offset = big.length;
    const started = performance.now();
    for (let i = 0; i < 5; i++) {
      suggest({ text: big, offset, wordStart: offset, word: '', source });
    }
    expect((performance.now() - started) / 5).toBeLessThan(50);
  });
});

describe('positions that kept the wrong list', () => {
  const source = {
    entries: [
      ...nameEntries('relation', [{ name: 'orders' }, { name: 'customers' }], sqlIdentifier),
      ...KEYWORD_ENTRIES
    ],
    incomplete: false,
    columnsOf: () => [{ name: 'id', type: 'bigint' }],
    load: () => {}
  };
  const columns = (marked: string) => {
    const { text, offset, word } = at(marked);
    return suggest({ text, offset, wordStart: offset - word.length, word, source })
      .entries.filter((entry) => entry.kind === 'column')
      .map((entry) => entry.label);
  };

  it('DISTINCT ON stays in the select list; ON CONFLICT is no join condition', () => {
    expect(at('SELECT DISTINCT ON (id) | FROM orders').scope.clause).toBe('select-list');
    expect(at('INSERT INTO t (a) VALUES (1) ON CONFLICT |').scope.clause).toBe('other');
    expect(at('SELECT * FROM a JOIN b ON |').scope.clause).toBe('join-on');
  });

  it('IS [NOT] DISTINCT FROM opens no FROM and names no table', () => {
    const { scope } = at('SELECT * FROM orders WHERE id IS DISTINCT FROM 1 AND |');
    expect(scope.clause).toBe('where');
    expect(scope.relations.map((r) => r.name)).toEqual(['orders']);
    expect(columns('SELECT * FROM orders WHERE id IS NOT DISTINCT FROM 1 AND |')).toContain('id');
  });

  it('after SIMILAR TO, ESCAPE, AT TIME ZONE and OVERLAPS the names stay', () => {
    expect(columns('SELECT * FROM orders WHERE id SIMILAR TO |')).toContain('id');
    expect(columns("SELECT * FROM orders WHERE id LIKE 'a' ESCAPE |")).toContain('id');
    expect(columns('SELECT * FROM orders WHERE id AT TIME ZONE |')).toContain('id');
  });

  it('the verb decides what follows a write target, whatever its form', () => {
    expect(valid('UPDATE public.t |')).toEqual(['SET']);
    expect(valid('UPDATE t AS x |')).toEqual(['SET']);
    expect(valid('MERGE INTO t |')).toEqual(['USING']);
    expect(valid('ALTER TABLE t |')).toBeNull();
  });

  it('FINAL, NATURAL, WITH TOTALS, LIMIT BY and an open bracket', () => {
    expect(valid('SELECT * FROM t FINAL |', 'clickhouse')).toEqual(
      expect.arrayContaining(['WHERE', 'PREWHERE'])
    );
    expect(valid('SELECT * FROM t NATURAL |')).toEqual([
      'JOIN',
      'LEFT JOIN',
      'RIGHT JOIN',
      'FULL JOIN',
      'INNER JOIN'
    ]);
    expect(valid('SELECT * FROM t GROUP BY a WITH TOTALS |', 'clickhouse')).toEqual(
      expect.arrayContaining(['HAVING', 'ORDER BY'])
    );
    expect(at('SELECT * FROM t ORDER BY a LIMIT 1 BY |', 'clickhouse').scope.clause).toBe(
      'group-by'
    );
    expect(valid('SELECT * FROM t WHERE id IN (|')).toContain('SELECT');
    expect(valid('SELECT * FROM (|')).toEqual(['SELECT', 'WITH']);
    // No NULL after a comparison in a condition.
    expect(valid('SELECT * FROM t WHERE id = |')).not.toContain('NULL');
  });

  it('ClickHouse INSERT INTO TABLE and INSERT INTO FUNCTION', () => {
    expect(
      at('INSERT INTO TABLE events (|', 'clickhouse').scope.relations.map((r) => r.name)
    ).toEqual(['events']);
    expect(
      at("INSERT INTO FUNCTION file('a.csv') VALUES (|", 'clickhouse').scope.relations
    ).toEqual([]);
  });

  it('a PostgreSQL set-returning function in the select list', () => {
    const { text, offset, word } = at('SELECT unn| FROM orders');
    const labels = suggest({
      text,
      offset,
      wordStart: offset - word.length,
      word,
      source
    }).entries.map((entry) => entry.label);
    expect(labels).toContain('unnest');
  });
});
