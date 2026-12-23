/**
 * The column whose value the caret types, outside a string: after a
 * comparison (`active = |`), after IS (`active IS |`), and at a slot of `INSERT INTO t (cols)
 * VALUES (..., |)`. The sibling of `sqlValueContext.ts`, which answers inside a string. A cast, a
 * function call, LIKE or `||` before the caret gives no context. Pure.
 */
import { editBaseType } from '@shared/providers/clickhouse/clickhouseEnum';
import { keywordOf, lexSql, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';
import { columnEndingAt, insertColumn } from './sqlValueContext';

export interface SqlOperandContext {
  qualifier: string[];
  column: string;
  /** After `=`, `<>`, `!=` or `==`; after IS (or IS NOT); at a VALUES slot. */
  operator: 'compare' | 'is' | 'values';
}

const COMPARE = new Set(['=', '<>', '!=', '==']);

/**
 * The operand context of the word that starts at `wordStart`, or null. `all` are
 * `lexSql(text, dialect)` when the caller has them.
 */
export function operandAt(
  text: string,
  wordStart: number,
  dialect: SqlDialect,
  all: readonly SqlToken[] = lexSql(text, dialect)
): SqlOperandContext | null {
  const tokens: SqlToken[] = [];
  for (const token of all) {
    if (token.end > wordStart) break;
    if (token.kind !== 'comment') tokens.push(token);
  }
  const at = tokens.length;
  const last = tokens[at - 1];
  if (!last) return null;
  if (last.kind === 'symbol' && COMPARE.has(last.text)) {
    const named = columnEndingAt(tokens, at - 2, dialect);
    return named ? { ...named, operator: 'compare' } : null;
  }
  const word = keywordOf(last);
  if (word === 'IS' || (word === 'NOT' && keywordOf(tokens[at - 2]) === 'IS')) {
    const named = columnEndingAt(tokens, word === 'IS' ? at - 2 : at - 3, dialect);
    return named ? { ...named, operator: 'is' } : null;
  }
  if (last.kind === 'open' || (last.kind === 'symbol' && last.text === ',')) {
    // A VALUES slot: the tuple position names the column of the INSERT's list.
    const named = insertColumn(tokens, at, dialect);
    return named ? { ...named, operator: 'values' } : null;
  }
  return null;
}

/**
 * A boolean column type: PostgreSQL's `boolean`, ClickHouse's `Bool`, also inside `Nullable` and
 * `LowCardinality`. A domain over boolean shows its own name, and gives false: no entry rather
 * than a guess.
 */
export function isBooleanType(type: string, dialect: SqlDialect): boolean {
  if (dialect === 'clickhouse') {
    const base = editBaseType(type);
    return base === 'Bool' || base === 'Boolean';
  }
  return type === 'boolean' || type === 'bool';
}
