/**
 * The keywords that fit where the caret is: after `FROM orders` WHERE, JOIN,
 * GROUP BY and the like; after `ORDER BY total` ASC, DESC, NULLS FIRST; after `IS` NULL and NOT
 * NULL. A table keyed by the clause and the token before the word (`sqlPosition.ts`). A word of
 * several (`GROUP BY`, `LEFT JOIN`) goes in whole; after its first word (`GROUP`) only the rest
 * (`BY`). Null where the table does not know the position: the list then keeps every keyword. Pure.
 */

import type { SqlDialect } from '@shared/providers/sql/sqlTokens';
import type { SqlPosition } from './sqlPosition';
import type { SqlClause } from './sqlScope';
import type { SqlWindowPart } from './sqlWindowScope';

/** The rest of a keyword of several words after its first word, or after two. */
const REST_OF: Record<string, string[]> = {
  GROUP: ['BY'],
  ORDER: ['BY'],
  PARTITION: ['BY'],
  LEFT: ['JOIN', 'OUTER JOIN'],
  RIGHT: ['JOIN', 'OUTER JOIN'],
  FULL: ['JOIN', 'OUTER JOIN'],
  INNER: ['JOIN'],
  CROSS: ['JOIN'],
  OUTER: ['JOIN'],
  NULLS: ['FIRST', 'LAST'],
  UNION: ['ALL', 'SELECT'],
  INSERT: ['INTO'],
  DELETE: ['FROM'],
  NOT: ['NULL', 'IN', 'LIKE', 'ILIKE', 'BETWEEN', 'EXISTS'],
  NATURAL: ['JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'FULL JOIN', 'INNER JOIN']
};

const STATEMENT_START = [
  'SELECT',
  'WITH',
  'INSERT INTO',
  'UPDATE',
  'DELETE FROM',
  'EXPLAIN',
  'SHOW'
];
const AFTER_ITEM = [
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
];
const CLICKHOUSE_AFTER_ITEM = ['PREWHERE', 'FINAL', 'SAMPLE', 'ARRAY JOIN', 'LEFT ARRAY JOIN'];
const OPERAND_START = ['NOT', 'EXISTS', 'NULL', 'TRUE', 'FALSE', 'CASE'];
const AFTER_CONDITION = [
  'AND',
  'OR',
  'IN',
  'NOT',
  'IS',
  'LIKE',
  'ILIKE',
  'BETWEEN',
  'GROUP BY',
  'ORDER BY',
  'LIMIT',
  'UNION'
];

/** The valid keywords of the position, or null when the table does not know it. */
export function keywordsAt(
  position: SqlPosition,
  clause: SqlClause,
  dialect: SqlDialect,
  /** A FROM or JOIN item is complete: the relation is typed, an alias may follow. */
  itemComplete: boolean
): string[] | null {
  const { previous, previousWord, wordBefore, verb } = position;
  const clickhouse = dialect === 'clickhouse';
  if (previous === 'dot') return null;
  if (previousWord === 'IS') return ['NULL', 'NOT NULL', 'TRUE', 'FALSE', 'DISTINCT FROM'];
  if (previousWord === 'NOT' && wordBefore === 'IS')
    return ['NULL', 'TRUE', 'FALSE', 'DISTINCT FROM'];
  if (previous === 'keyword' && previousWord && REST_OF[previousWord]) {
    // `NOT` can also start an operand: `WHERE NOT active`.
    if (previousWord !== 'NOT') return REST_OF[previousWord] as string[];
  }
  if (previous === 'start') return clickhouse ? [...STATEMENT_START, 'DESCRIBE'] : STATEMENT_START;
  // An open CASE: its words first.
  const caseWords = position.inCase
    ? previous === 'operand'
      ? ['WHEN', 'THEN', 'ELSE', 'END']
      : []
    : [];
  switch (clause) {
    case 'start':
      // `WITH x AS (...) |`: the statement the CTEs feed.
      return previous === 'operand' ? ['SELECT', 'INSERT INTO', 'UPDATE', 'DELETE FROM'] : null;
    case 'from':
    case 'join-target':
      // `FROM (|`: a subquery's first word.
      if (previous === 'open') return ['SELECT', 'WITH'];
      // ClickHouse's `FROM t FINAL |` and `SAMPLE 0.1 |`: the item is complete.
      if (!itemComplete && previousWord !== 'FINAL') return [];
      return [
        ...(clause === 'join-target' ? ['ON', 'USING'] : []),
        ...AFTER_ITEM,
        ...(clickhouse ? CLICKHOUSE_AFTER_ITEM : [])
      ];
    case 'select-list':
      if (previous === 'operand') {
        return [
          ...caseWords,
          'AS',
          'FROM',
          'AND',
          'OR',
          'IN',
          'IS',
          'LIKE',
          'ILIKE',
          'BETWEEN',
          'NOT',
          'OVER'
        ];
      }
      // After DISTINCT (or DISTINCT ON (...)) the first item: no second DISTINCT or ALL.
      if (previousWord === 'DISTINCT') return [...caseWords, ...OPERAND_START];
      return [...caseWords, 'DISTINCT', 'ALL', ...OPERAND_START];
    case 'where':
    case 'qualify':
    case 'join-on':
    case 'having':
      // `IN (|`, `EXISTS (|`: a subquery's first word, or an operand.
      if (previous === 'open') return [...caseWords, 'SELECT', ...OPERAND_START];
      // `col = |` in a condition: NULL never compares true there.
      if (previous === 'operator') {
        return [...caseWords, ...OPERAND_START.filter((word) => word !== 'NULL')];
      }
      if (previous === 'operand') {
        return [
          ...caseWords,
          ...AFTER_CONDITION,
          ...(clause === 'join-on' ? ['WHERE', 'JOIN', 'LEFT JOIN'] : []),
          ...(clause === 'having' && clickhouse ? ['WITH TOTALS'] : [])
        ];
      }
      return [...caseWords, ...OPERAND_START];
    case 'group-by':
      if (
        previous === 'operand' ||
        previousWord === 'TOTALS' ||
        previousWord === 'ROLLUP' ||
        previousWord === 'CUBE'
      ) {
        return [
          'HAVING',
          'ORDER BY',
          'LIMIT',
          'UNION',
          ...(clickhouse ? ['WITH ROLLUP', 'WITH CUBE', 'WITH TOTALS'] : [])
        ];
      }
      return [...OPERAND_START];
    case 'order-by':
      if (previous === 'operand' || previousWord === 'ASC' || previousWord === 'DESC') {
        return [
          ...(previous === 'operand' ? ['ASC', 'DESC'] : []),
          'NULLS FIRST',
          'NULLS LAST',
          'LIMIT',
          'OFFSET',
          ...(clickhouse ? ['WITH FILL', 'LIMIT BY'] : [])
        ];
      }
      return [...OPERAND_START];
    case 'limit':
      return previous === 'operand' ? ['OFFSET'] : [];
    case 'set':
      return previous === 'operand'
        ? ['WHERE', 'FROM', 'RETURNING']
        : [...OPERAND_START, 'DEFAULT'];
    case 'table-target':
      if (previous !== 'operand') return null;
      // The statement's verb decides what follows its target, whatever the target's form
      // (`public.t`, `t AS x`).
      if (verb === 'UPDATE') return ['SET'];
      if (verb === 'MERGE') return ['USING'];
      if (verb !== 'INSERT' || wordBefore === 'TABLE') return null;
      // INSERT INTO t (a, b) |: what fills the columns.
      return ['VALUES', 'SELECT', 'DEFAULT VALUES'];
    default:
      return null;
  }
}

/**
 * The keywords inside a window's brackets: PARTITION BY and ORDER BY
 * first, ASC, DESC and NULLS after an ORDER BY item, then a frame. Null in the frame, where the
 * table does not know the words.
 */
export function windowKeywordsAt(position: SqlPosition, part: SqlWindowPart): string[] | null {
  const { previous, previousWord } = position;
  if (previous === 'keyword' && previousWord && previousWord !== 'NOT' && REST_OF[previousWord]) {
    return REST_OF[previousWord] as string[];
  }
  const frame = ['ROWS BETWEEN', 'RANGE BETWEEN'];
  const ended = previous === 'operand';
  switch (part) {
    case 'start':
      return ['PARTITION BY', 'ORDER BY'];
    case 'partition':
      return ended ? ['ORDER BY', ...frame] : [...OPERAND_START];
    case 'order':
      if (ended || previousWord === 'ASC' || previousWord === 'DESC') {
        return [...(ended ? ['ASC', 'DESC'] : []), 'NULLS FIRST', 'NULLS LAST', ...frame];
      }
      return [...OPERAND_START];
    default:
      return null;
  }
}
