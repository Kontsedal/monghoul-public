/**
 * The write helpers of the SQL editor's completion. Pure; the text only
 * changes in the editor, and a run still goes through the review of a write.
 *
 * - INSERT's column list: the columns the role may insert and the list does not name yet, the
 *   required ones first (NOT NULL, no default); an identity column by default last. An identity
 *   always and a computed column are left out.
 * - After `INSERT INTO t `: one snippet `(a, b) VALUES (${1:a}, ${2:b})$0` with the required
 *   columns, or the first 8 insertable ones when none is required. More than 12 required columns
 *   give no snippet, because a part of them makes an insert the server refuses.
 * - A SET target: the columns the role may update and the list does not set yet. A ClickHouse key
 *   column (primary, sorting or partition key) stays, marked KEY and last: whether the server takes
 *   it depends on its version. Only the left side of each assignment counts as set.
 * - A value: `true` and `false` first for a boolean column after a comparison or at a VALUES slot;
 *   NULL at the slot of a nullable column (ClickHouse: a Nullable type), DEFAULT at any PostgreSQL
 *   slot, and an enum's labels quoted. A column that takes no value of its own (generated, identity
 *   ALWAYS) gets DEFAULT only; a column the role may not insert gets nothing. After IS: TRUE and
 *   FALSE for a boolean column only.
 */

import { keywordOf, lexSql, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';
import type { SqlColumnFacts, SqlCompletionEntry } from './sqlCompletion';
import { snippetText } from './sqlJoin';
import { isBooleanType, type SqlOperandContext } from './sqlOperandContext';

/** The most columns the INSERT snippet names. */
const TEMPLATE_LIMIT = 12;

const insertable = (column: SqlColumnFacts) =>
  column.canInsert !== false && !column.generated && column.identity !== 'always';

const required = (column: SqlColumnFacts) =>
  insertable(column) && column.notNull === true && !column.hasDefault;

/**
 * The columns a SET list assigns before the caret: the left side of each top-level item, a name or
 * a tuple `(a, b) = (...)`. A name inside a value (`active = id = 1`) is read, not set. `start` is
 * the token after SET or UPDATE.
 */
function setTargets(
  tokens: readonly SqlToken[],
  start: number,
  nameOf: (token: SqlToken) => string
): Set<string> {
  const names = new Set<string>();
  const isName = (token: SqlToken | undefined) =>
    token !== undefined && (token.kind === 'word' || token.kind === 'quoted');
  const isAssign = (token: SqlToken | undefined) => token?.kind === 'symbol' && token.text === '=';
  let depth = 0;
  let itemStart = true;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i] as SqlToken;
    if (depth === 0 && itemStart) {
      itemStart = false;
      if (isName(token) && isAssign(tokens[i + 1])) names.add(nameOf(token));
      else if (token.kind === 'open') {
        // A tuple target: its names count when `=` follows its closing bracket.
        let j = i + 1;
        const inside: string[] = [];
        while (j < tokens.length && tokens[j]?.kind !== 'close') {
          if (isName(tokens[j])) inside.push(nameOf(tokens[j] as SqlToken));
          j++;
        }
        if (isAssign(tokens[j + 1])) for (const name of inside) names.add(name);
      }
    }
    if (token.kind === 'open') depth++;
    else if (token.kind === 'close') depth--;
    else if (depth === 0 && token.kind === 'symbol' && token.text === ',') itemStart = true;
  }
  return names;
}

/** The names a bracket or a SET list already holds before `wordStart`: `(a, b, |` gives a, b. */
function namesBefore(
  text: string,
  wordStart: number,
  dialect: SqlDialect,
  from: 'bracket' | 'set'
): Set<string> {
  const tokens: SqlToken[] = [];
  for (const token of lexSql(text, dialect)) {
    if (token.end > wordStart) break;
    if (token.kind !== 'comment') tokens.push(token);
  }
  const names = new Set<string>();
  const nameOf = (token: SqlToken) =>
    token.kind === 'word' && dialect === 'postgresql' ? token.value.toLowerCase() : token.value;
  let depth = 0;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i] as SqlToken;
    if (token.kind === 'close') depth++;
    else if (token.kind === 'open') {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0) {
      const word = keywordOf(token);
      if (from === 'set' && (word === 'SET' || word === 'UPDATE')) {
        return setTargets(tokens, i + 1, nameOf);
      }
      if (from === 'bracket' && (token.kind === 'word' || token.kind === 'quoted')) {
        names.add(nameOf(token));
      }
    }
  }
  return names;
}

const columnItem = (
  column: SqlColumnFacts,
  owner: string,
  identifier: (name: string) => string,
  rank: number,
  mark?: string
): SqlCompletionEntry => ({
  label: column.name,
  insertText: identifier(column.name),
  kind: 'column',
  detail: column.type,
  description: [owner, ...(mark ? [mark] : []), ...(required(column) ? ['required'] : [])].join(
    ' · '
  ),
  rank
});

/** The columns of INSERT's list the user may still name. */
export function insertColumnItems(
  columns: readonly SqlColumnFacts[],
  owner: string,
  text: string,
  wordStart: number,
  dialect: SqlDialect,
  identifier: (name: string) => string
): SqlCompletionEntry[] {
  const named = namesBefore(text, wordStart, dialect, 'bracket');
  return columns
    .filter((column) => insertable(column) && !named.has(column.name))
    .map((column) =>
      columnItem(
        column,
        owner,
        identifier,
        required(column) ? 0 : column.identity === 'by-default' ? 2 : 1
      )
    );
}

/** The INSERT snippet after its target, or null when no column fits. */
export function insertTemplateItem(
  columns: readonly SqlColumnFacts[],
  identifier: (name: string) => string
): SqlCompletionEntry | null {
  const must = columns.filter(required);
  // A part of the required columns makes an insert the server refuses.
  if (must.length > TEMPLATE_LIMIT) return null;
  const chosen =
    must.length > 0
      ? must
      : columns.filter((column) => insertable(column) && !column.hasDefault).slice(0, 8);
  if (chosen.length === 0) return null;
  const names = chosen.map((column) => identifier(column.name));
  const slots = names.map((name, i) => `\${${i + 1}:${snippetText(name)}}`);
  return {
    label: `(${names.join(', ')}) VALUES (…)`,
    insertText: `(${names.map(snippetText).join(', ')}) VALUES (${slots.join(', ')})$0`,
    kind: 'join',
    snippet: true,
    detail: must.length > 0 ? 'the required columns' : 'columns with no default',
    filterText: 'VALUES',
    rank: -2
  };
}

/** The columns a SET may still assign. */
export function setColumnItems(
  columns: readonly SqlColumnFacts[],
  owner: string,
  text: string,
  wordStart: number,
  dialect: SqlDialect,
  identifier: (name: string) => string
): SqlCompletionEntry[] {
  const assigned = namesBefore(text, wordStart, dialect, 'set');
  return columns
    .filter(
      (column) =>
        column.canUpdate !== false &&
        !column.generated &&
        // An identity ALWAYS column takes only DEFAULT in an UPDATE.
        column.identity !== 'always' &&
        !assigned.has(column.name)
    )
    .map((column) =>
      dialect === 'clickhouse' && (column.primaryKey || column.tableKey)
        ? columnItem(column, owner, identifier, 3, 'KEY')
        : columnItem(column, owner, identifier, 0)
    );
}

/** The value items of an operand: booleans, NULL and DEFAULT at a slot, an enum's labels. */
export function valueItems(
  operand: SqlOperandContext,
  column: SqlColumnFacts,
  dialect: SqlDialect,
  quoteLabel: (label: string) => string
): SqlCompletionEntry[] {
  const value = (label: string, rank: number, detail: string): SqlCompletionEntry => ({
    label,
    insertText: label,
    kind: 'value',
    detail,
    rank
  });
  if (operand.operator === 'is') return [];
  // A VALUES slot of a column that takes no value of its own: DEFAULT only, and nothing when the
  // role may not insert it or ClickHouse computes it.
  if (operand.operator === 'values' && !insertable(column)) {
    return dialect === 'postgresql' && column.canInsert !== false
      ? [value('DEFAULT', 0.2, column.default ?? 'the default')]
      : [];
  }
  const items: SqlCompletionEntry[] = [];
  if (isBooleanType(column.type, dialect)) {
    items.push(value('true', -1, column.type), value('false', -0.999, column.type));
  }
  if (operand.operator === 'values') {
    // NULL, DEFAULT, then the labels in the enum's own order: a rank a step apart each.
    // ClickHouse: only a Nullable type takes NULL.
    const nullable =
      dialect === 'clickhouse' ? /\bNullable\(/.test(column.type) : column.notNull !== true;
    if (nullable) items.push(value('NULL', 0.1, 'no value'));
    if (dialect === 'postgresql') {
      items.push(value('DEFAULT', 0.2, column.default ?? 'the default'));
    }
    (column.values ?? []).forEach((label, i) => {
      items.push({ ...value(quoteLabel(label), 1 + i / 1000, 'enum'), filterText: label });
    });
  }
  return items;
}

/** After IS, TRUE and FALSE fit a boolean column only. */
export const isWordsFor = (column: SqlColumnFacts | null, dialect: SqlDialect) =>
  column === null || isBooleanType(column.type, dialect) ? null : new Set(['TRUE', 'FALSE']);
