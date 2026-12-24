/**
 * The text edits of click-to-filter: a condition into the statement's own WHERE (or HAVING), or a
 * sort key first in its ORDER BY. Pure, over `analyzeShape`.
 * - A result column maps to a select-list item by position (no star, matching count), else by
 *   output name; a shared name or unreadable list gives no edit. The item's expression is written
 *   (`o.total`, `lower(name)`), never its alias (PostgreSQL does not read aliases in WHERE),
 *   bracketed when more than a name or one call.
 * - Aggregate conditions go to HAVING, window functions wrap the statement, others go to WHERE: an
 *   existing one becomes `(old) AND new`; a new clause goes after the last code token before the
 *   next clause, so comments stay comments. Sets and statements starting with `(`, TABLE or VALUES
 *   are wrapped (`SELECT * FROM (...) AS q WHERE new`), refused when the statement has a top-level
 *   LIMIT, OFFSET or FETCH (the filter would act on limited rows).
 * - A sort puts `key DIR` first in ORDER BY, dropping an older item for the key, or adds ORDER BY
 *   before LIMIT, OFFSET, FETCH, FOR, SETTINGS, FORMAT and INTO; the key is the alias, else the
 *   expression, or the output position for a set. Sorts never wrap.
 */

import { keywordOf, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';
import { isAggregateName } from './functions/sqlAggregates';
import { analyzeShape, type SqlClause, type SqlFilterShape } from './sqlFilterShape';

/** One replacement in the statement's text, as UTF-16 offsets. */
export interface SqlTextEdit {
  start: number;
  end: number;
  text: string;
}

export type SqlFilterPlan = { ok: true; edits: SqlTextEdit[] } | { ok: false; reason: string };

export const NO_COLUMN_TEXT = 'Cannot tell which part of the query makes this column.';
export const SHARED_NAME_TEXT = 'Two columns have this name. Name the column in the query first.';
export const LIMITED_WRAP_TEXT =
  'This filter would apply after the row limit. Edit the query by hand.';

/** One item of the select list. */
interface ListItem {
  /** The item's expression tokens, the alias taken off. */
  expr: SqlToken[];
  /** The output name, folded as the engine folds it; null for an expression with no name. */
  name: string | null;
  alias: string | null;
  /** `*`, `t.*`, ClickHouse's `* EXCEPT (...)` and `COLUMNS(...)`. */
  star: boolean;
  kind: 'plain' | 'aggregate' | 'window';
}

const NOT_ALIAS = new Set(['FROM', 'AS', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'END', 'DESC', 'ASC']);

/**
 * Words after which the last name of an item is an operand, not an alias: `NOT flag`, `a OR b`,
 * `x IS TRUE`, `name COLLATE "C"`.
 */
const OPERATOR_WORDS = new Set(
  (
    'NOT AND OR IS IN LIKE ILIKE SIMILAR BETWEEN COLLATE DISTINCT ALL ANY SOME CASE WHEN THEN ' +
    'ELSE INTERVAL ARRAY ROW EXISTS AT ZONE TO ESCAPE OPERATOR SELECT'
  ).split(' ')
);

export const UNSURE_CLAUSES_TEXT = 'Cannot tell where the clauses of this query are.';
export const CROSSED_ALIAS_TEXT =
  "This query's aliases name other columns of it, so a filter could mean another thing. Edit it by hand.";

/**
 * Whether an item's alias is a bare name in another item's expression (`b AS a, a AS b`): ClickHouse
 * then reads names through the aliases in a way two servers do not agree on.
 */
function crossedAliases(items: readonly ListItem[]): boolean {
  return items.some((item, i) =>
    items.some((other, j) => {
      const alias = other.alias?.toLowerCase();
      if (j === i || alias === undefined) return false;
      return item.expr.some(
        (token, k) =>
          isName(token) &&
          item.expr[k - 1]?.text !== '.' &&
          (token.kind === 'quoted' ? token.value : token.value.toLowerCase()) === alias
      );
    })
  );
}

const isName = (token: SqlToken | undefined) =>
  token !== undefined && !token.open && (token.kind === 'word' || token.kind === 'quoted');

/** The select list's items, split at depth-0 commas. */
function listItems(
  tokens: readonly SqlToken[],
  start: number,
  end: number,
  dialect: SqlDialect
): ListItem[] {
  const fold = (token: SqlToken) =>
    token.kind === 'word' && dialect === 'postgresql' ? token.value.toLowerCase() : token.value;
  const groups: SqlToken[][] = [[]];
  let depth = 0;
  for (let i = start; i < end; i++) {
    const token = tokens[i] as SqlToken;
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth--;
    if (depth === 0 && token.kind === 'symbol' && token.text === ',') groups.push([]);
    else (groups[groups.length - 1] as SqlToken[]).push(token);
  }
  return groups
    .filter((group) => group.length > 0)
    .map((group) => {
      const n = group.length;
      const last = group[n - 1] as SqlToken;
      const before = group[n - 2];
      let alias: string | null = null;
      let expr = group;
      if (n >= 3 && isName(last) && keywordOf(before) === 'AS') {
        alias = fold(last);
        expr = group.slice(0, n - 2);
      } else if (
        n >= 2 &&
        isName(last) &&
        !NOT_ALIAS.has(keywordOf(last) ?? '') &&
        before !== undefined &&
        (before.kind === 'close' ||
          before.kind === 'number' ||
          before.kind === 'string' ||
          before.kind === 'quoted' ||
          (before.kind === 'word' && !OPERATOR_WORDS.has(keywordOf(before) ?? '')))
      ) {
        alias = fold(last);
        expr = group.slice(0, n - 1);
      }
      const head = expr[0];
      const star =
        head?.text === '*' ||
        (expr[expr.length - 1]?.text === '*' && expr[expr.length - 2]?.text === '.') ||
        (keywordOf(head) === 'COLUMNS' && expr[1]?.kind === 'open');
      const column =
        expr.length === 1 && isName(head)
          ? fold(head as SqlToken)
          : expr.length === 3 && isName(head) && expr[1]?.text === '.' && isName(expr[2])
            ? fold(expr[2] as SqlToken)
            : null;
      return { expr, alias, name: alias ?? column, star, kind: kindOf(expr, dialect) };
    });
}

/** An item's kind: a window function (OVER), else an aggregate call, outside a subquery. */
function kindOf(expr: readonly SqlToken[], dialect: SqlDialect): ListItem['kind'] {
  let aggregate = false;
  let subquery = 0;
  const opens: boolean[] = [];
  for (let i = 0; i < expr.length; i++) {
    const token = expr[i] as SqlToken;
    if (token.kind === 'open') {
      const isSelect = keywordOf(expr[i + 1]) === 'SELECT';
      opens.push(isSelect);
      if (isSelect) subquery++;
      continue;
    }
    if (token.kind === 'close') {
      if (opens.pop()) subquery--;
      continue;
    }
    if (subquery > 0 || token.kind !== 'word') continue;
    if (keywordOf(token) === 'OVER') return 'window';
    if (expr[i + 1]?.kind === 'open' && isAggregateName(dialect, token.value)) {
      aggregate = true;
    }
  }
  return aggregate ? 'aggregate' : 'plain';
}

/** The statement's text of tokens `[from, to]`. */
const textOf = (text: string, tokens: readonly SqlToken[]) =>
  tokens.length === 0
    ? ''
    : text.slice((tokens[0] as SqlToken).start, (tokens[tokens.length - 1] as SqlToken).end);

/** An expression as a condition's left side: in brackets unless it is a name or one call. */
function operand(text: string, expr: readonly SqlToken[]): string {
  const body = textOf(text, expr);
  const simple =
    (expr.length === 1 && isName(expr[0])) ||
    (expr.length === 3 && isName(expr[0]) && expr[1]?.text === '.' && isName(expr[2]));
  if (simple) return body;
  // One call: a name, an open bracket, and its close as the last token.
  if (isName(expr[0]) && expr[1]?.kind === 'open') {
    let depth = 0;
    for (let i = 1; i < expr.length; i++) {
      if (expr[i]?.kind === 'open') depth++;
      else if (expr[i]?.kind === 'close' && --depth === 0) {
        if (i === expr.length - 1) return body;
        break;
      }
    }
  }
  return `(${body})`;
}

export interface FilterColumn {
  /** The result column's name, as the result gives it. */
  name: string;
  /** Its place among the result's columns, from 0. */
  ordinal: number;
}

/** The item that makes a result column, or why none can be told. */
function itemFor(
  items: readonly ListItem[],
  column: FilterColumn,
  columnNames: readonly string[]
): { item: ListItem | null } | { reason: string } {
  const starred = items.some((item) => item.star);
  if (!starred) {
    if (items.length !== columnNames.length) return { reason: NO_COLUMN_TEXT };
    return { item: items[column.ordinal] ?? null };
  }
  if (columnNames.filter((name) => name === column.name).length > 1) {
    return { reason: SHARED_NAME_TEXT };
  }
  const named = items.filter((item) => !item.star && item.name === column.name);
  if (named.length > 1) return { reason: SHARED_NAME_TEXT };
  // An item with no name (`upper(name)`) names its column as the server likes: it may be this one.
  if (named.length === 0 && items.some((item) => !item.star && item.name === null)) {
    return { reason: NO_COLUMN_TEXT };
  }
  // The star gives the column: its name is the expression.
  return { item: named[0] ?? null };
}

/**
 * A column a star gives: its name, with the star's qualifier when the list has one star and it is
 * qualified (`a.*` in a join, where the other relation may have the name too).
 */
function starColumn(
  text: string,
  items: readonly ListItem[],
  name: string,
  identifier: (name: string) => string
): string {
  const stars = items.filter((item) => item.star);
  const only = stars.length === 1 ? stars[0] : undefined;
  // `a.*` or `s.t.*`: every token before the last `.*` is the qualifier.
  if (only && only.expr.length >= 3 && only.expr[only.expr.length - 2]?.text === '.') {
    return `${textOf(text, only.expr.slice(0, -2))}.${identifier(name)}`;
  }
  return identifier(name);
}

/** The end of the last code token before token `index`, and the text to put before a new clause. */
function insertPoint(
  text: string,
  tokens: readonly SqlToken[],
  index: number
): { at: number; lead: string } {
  const previous = tokens[index - 1];
  const at = previous ? previous.end : 0;
  const next = tokens[index];
  if (!next) return { at, lead: ' ' };
  const gap = text.slice(at, next.start);
  if (!gap.includes('\n')) return { at, lead: ' ' };
  const lineStart = text.lastIndexOf('\n', next.start - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart, next.start))?.[0] ?? '';
  return { at, lead: `\n${indent}` };
}

/** The end of the statement's last code token. */
const textEnd = (_text: string, tokens: readonly SqlToken[]) =>
  (tokens[tokens.length - 1] as SqlToken | undefined)?.end ?? 0;

/** The first clause of `words` in `clauses`, or undefined. */
const firstOf = (clauses: readonly SqlClause[], words: readonly string[]) =>
  clauses.find((clause) => words.includes(clause.word));

const AFTER_WHERE = [
  'GROUP BY',
  'HAVING',
  'QUALIFY',
  'WINDOW',
  'ORDER BY',
  'LIMIT',
  'OFFSET',
  'FETCH',
  'FOR',
  'SETTINGS',
  'FORMAT',
  'INTO'
];
const AFTER_HAVING = AFTER_WHERE.slice(2);
const AFTER_ORDER = ['LIMIT', 'OFFSET', 'FETCH', 'FOR', 'SETTINGS', 'FORMAT', 'INTO'];

/** The edits that add `condition` to the clause `word` (WHERE or HAVING) of a SELECT. */
function addCondition(
  text: string,
  tokens: readonly SqlToken[],
  clauses: readonly SqlClause[],
  word: 'WHERE' | 'HAVING',
  condition: string
): SqlTextEdit[] {
  const existing = clauses.find((clause) => clause.word === word);
  if (existing && existing.bodyEnd > existing.bodyStart) {
    const first = tokens[existing.bodyStart] as SqlToken;
    const last = tokens[existing.bodyEnd - 1] as SqlToken;
    // `WHERE (o)`, one bracket over the whole condition: no second bracket.
    let wrapped = first.kind === 'open';
    if (wrapped) {
      let depth = 0;
      for (let i = existing.bodyStart; i < existing.bodyEnd; i++) {
        const token = tokens[i] as SqlToken;
        if (token.kind === 'open') depth++;
        else if (token.kind === 'close' && --depth === 0 && i !== existing.bodyEnd - 1) {
          wrapped = false;
          break;
        }
      }
    }
    return wrapped
      ? [{ start: last.end, end: last.end, text: ` AND ${condition}` }]
      : [
          { start: first.start, end: first.start, text: '(' },
          { start: last.end, end: last.end, text: `) AND ${condition}` }
        ];
  }
  const next = firstOf(clauses, word === 'WHERE' ? AFTER_WHERE : AFTER_HAVING);
  const { at, lead } = insertPoint(text, tokens, next ? next.start : tokens.length);
  return [{ start: at, end: at, text: `${lead}${word} ${condition}` }];
}

const hasLimit = (clauses: readonly SqlClause[]) =>
  clauses.some(
    (clause) => clause.word === 'LIMIT' || clause.word === 'OFFSET' || clause.word === 'FETCH'
  );

/** The wrap of a whole statement with an outer WHERE. */
function wrap(
  text: string,
  shape: Extract<SqlFilterShape, { kind: 'wrap' }>,
  condition: string,
  dialect: SqlDialect,
  clause: 'WHERE' | 'ORDER BY' = 'WHERE'
): SqlFilterPlan {
  // A ClickHouse set's LIMIT belongs to its last arm only, so the wrap keeps its meaning.
  const armLimit = dialect === 'clickhouse' && shape.set;
  if (clause === 'WHERE' && !armLimit && hasLimit(shape.clauses)) {
    return { ok: false, reason: LIMITED_WRAP_TEXT };
  }
  const end = textEnd(text, shape.tokens);
  return {
    ok: true,
    edits: [
      { start: 0, end: 0, text: 'SELECT * FROM (\n' },
      // A newline before `)` keeps a last `--` comment a comment.
      { start: end, end: text.length, text: `${text.slice(end)}\n) AS q\n${clause} ${condition}` }
    ]
  };
}

/**
 * The edits that filter the statement `text` by a result column. `condition` builds the condition
 * from the column's expression (`sqlFilterLiteral.ts`).
 */
export function planFilter(
  text: string,
  dialect: SqlDialect,
  column: FilterColumn,
  columnNames: readonly string[],
  identifier: (name: string) => string,
  condition: (expr: string) => string
): SqlFilterPlan {
  const shape = analyzeShape(text, dialect);
  if (shape.kind === 'refused') return { ok: false, reason: shape.reason };
  if (shape.kind === 'wrap') {
    if (columnNames.filter((name) => name === column.name).length > 1) {
      return { ok: false, reason: SHARED_NAME_TEXT };
    }
    return wrap(text, shape, condition(identifier(column.name)), dialect);
  }
  // A clause with no body: the scan misread the text.
  if (shape.clauses.some((clause) => clause.bodyEnd <= clause.bodyStart)) {
    return { ok: false, reason: UNSURE_CLAUSES_TEXT };
  }
  const items = listItems(shape.tokens, shape.listStart, shape.listEnd, dialect);
  const found = itemFor(items, column, columnNames);
  if ('reason' in found) return { ok: false, reason: found.reason };
  const { item } = found;
  // A WHERE acts before window functions and DISTINCT ON, so it would change the other columns'
  // values or show rows the result did not show: such a statement is wrapped.
  if (shape.distinctOn || items.some((each) => each.kind === 'window')) {
    return wrap(
      text,
      { kind: 'wrap', tokens: shape.tokens, clauses: shape.clauses, set: false },
      condition(identifier(column.name)),
      dialect
    );
  }
  if (dialect === 'clickhouse' && crossedAliases(items)) {
    return { ok: false, reason: CROSSED_ALIAS_TEXT };
  }
  // ClickHouse reads a name in WHERE as a select alias before a column, so its expression could
  // mean another thing there; the alias is the item.
  const expr = item
    ? dialect === 'clickhouse' && item.alias
      ? identifier(item.alias)
      : operand(text, item.expr)
    : starColumn(text, items, column.name, identifier);
  return {
    ok: true,
    edits: addCondition(
      text,
      shape.tokens,
      shape.clauses,
      item?.kind === 'aggregate' ? 'HAVING' : 'WHERE',
      condition(expr)
    )
  };
}

/** The tokens of an ORDER BY item, without ASC, DESC and NULLS FIRST or LAST, as one text. */
function sortKeyText(tokens: readonly SqlToken[]): string {
  const words = tokens.map((token) => token.text);
  while (words.length > 0) {
    const last = (words[words.length - 1] as string).toUpperCase();
    if (last === 'ASC' || last === 'DESC') words.pop();
    else if (
      (last === 'FIRST' || last === 'LAST') &&
      words[words.length - 2]?.toUpperCase() === 'NULLS'
    ) {
      words.splice(words.length - 2, 2);
    } else break;
  }
  return words.join(' ');
}

/** The edits that sort the statement `text` by a result column, first in its ORDER BY. */
export function planSort(
  text: string,
  dialect: SqlDialect,
  column: FilterColumn,
  columnNames: readonly string[],
  identifier: (name: string) => string,
  direction: 'ASC' | 'DESC'
): SqlFilterPlan {
  const shape = analyzeShape(text, dialect);
  if (shape.kind === 'refused') return { ok: false, reason: shape.reason };
  let key: string;
  let keyTokens: string | null = null;
  if (shape.kind === 'wrap') {
    if (!shape.set) return { ok: false, reason: NO_COLUMN_TEXT };
    if (dialect === 'clickhouse') {
      // ClickHouse's ORDER BY after a set sorts its last arm only: the set is wrapped.
      if (columnNames.filter((name) => name === column.name).length > 1) {
        return { ok: false, reason: SHARED_NAME_TEXT };
      }
      return wrap(text, shape, `${identifier(column.name)} ${direction}`, dialect, 'ORDER BY');
    }
    // After a PostgreSQL set, ORDER BY takes an output position.
    key = String(column.ordinal + 1);
  } else {
    const items = listItems(shape.tokens, shape.listStart, shape.listEnd, dialect);
    const found = itemFor(items, column, columnNames);
    if ('reason' in found) return { ok: false, reason: found.reason };
    const { item } = found;
    // An alias two items share is ambiguous in ORDER BY: the expression then.
    const sharedAlias =
      item?.alias !== undefined &&
      items.filter((each) => each.alias !== null && each.alias === item?.alias).length > 1;
    key =
      item?.alias && !sharedAlias
        ? identifier(item.alias)
        : item
          ? operand(text, item.expr)
          : starColumn(text, items, column.name, identifier);
    keyTokens = key;
  }
  const clauses = shape.clauses;
  const tokens = shape.tokens;
  const order = clauses.find((clause) => clause.word === 'ORDER BY');
  if (!order || order.bodyEnd <= order.bodyStart) {
    const next = firstOf(clauses, AFTER_ORDER);
    const { at, lead } = insertPoint(text, tokens, next ? next.start : tokens.length);
    return {
      ok: true,
      edits: [{ start: at, end: at, text: `${lead}ORDER BY ${key} ${direction}` }]
    };
  }
  // The old items, split at depth-0 commas; an item of the same key goes.
  const edits: SqlTextEdit[] = [];
  const first = tokens[order.bodyStart] as SqlToken;
  edits.push({ start: first.start, end: first.start, text: `${key} ${direction}, ` });
  const wanted = (keyTokens ?? key).replace(/\s+/g, ' ');
  let removed = false;
  let depth = 0;
  let itemStart = order.bodyStart;
  for (let i = order.bodyStart; i <= order.bodyEnd; i++) {
    const token = tokens[i];
    const atEnd = i === order.bodyEnd;
    if (!atEnd && token?.kind === 'open') depth++;
    if (!atEnd && token?.kind === 'close') depth--;
    const comma = !atEnd && depth === 0 && token?.kind === 'symbol' && token.text === ',';
    if (!comma && !atEnd) continue;
    const itemTokens = tokens.slice(itemStart, i);
    if (!removed && itemTokens.length > 0 && sortKeyText(itemTokens) === tokensText(wanted)) {
      removed = true;
      const startTok = itemTokens[0] as SqlToken;
      if (comma) {
        // The item and its comma, up to the next item.
        const nextTok = tokens[i + 1] as SqlToken | undefined;
        edits.push({
          start: startTok.start,
          end: nextTok ? nextTok.start : (token as SqlToken).end,
          text: ''
        });
      } else {
        // The last item: the comma before it goes with it.
        const commaTok = tokens[itemStart - 1] as SqlToken | undefined;
        const endTok = itemTokens[itemTokens.length - 1] as SqlToken;
        if (commaTok && commaTok.text === ',') {
          edits.push({ start: commaTok.start, end: endTok.end, text: '' });
        } else {
          // The only old item: the new key takes its place.
          edits[0] = { start: startTok.start, end: endTok.end, text: `${key} ${direction}` };
        }
      }
    }
    itemStart = i + 1;
  }
  return { ok: true, edits: mergeAtStart(edits) };
}

/** A key's text as `sortKeyText` writes tokens: words apart by one space. */
function tokensText(key: string): string {
  return key
    .replace(/([(),.])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/**
 * The edits sorted by start, with an insertion and a removal at one offset made one edit: Monaco
 * refuses ranges that touch.
 */
function mergeAtStart(edits: SqlTextEdit[]): SqlTextEdit[] {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: SqlTextEdit[] = [];
  for (const edit of sorted) {
    const last = out[out.length - 1];
    if (last && edit.start <= last.end && edit.start === last.start) {
      out[out.length - 1] = {
        start: last.start,
        end: Math.max(last.end, edit.end),
        text: last.text + edit.text
      };
    } else out.push(edit);
  }
  return out;
}

/** `text` with the edits applied (for the tests and the caller's new end). */
export function applyEdits(text: string, edits: readonly SqlTextEdit[]): string {
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}
