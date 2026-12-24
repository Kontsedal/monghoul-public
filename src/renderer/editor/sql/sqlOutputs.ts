/**
 * The output columns of a query body: what a CTE or a derived table gives its
 * readers, and the output aliases of the caret's own select list. Pure.
 *
 * It reads the select list of the body's first arm (a UNION's later arms add no names):
 * - `expr AS name`, and `expr name` after an operand: the output is `name`;
 * - `col` and `alias.col`: the output is `col`, with the type of the source column;
 * - `*` and `alias.*`: the columns of the relation, a table, a CTE or a derived table, four levels
 *   deep at most;
 * - any other expression with no alias gives no output: its server name (`?column?`, a function
 *   name, the expression text) is worth no entry.
 * A CTE's column list (`WITH x (a, b) AS ...`) renames the outputs by position, an expression
 * with no alias included; a list longer than the outputs is an error, so null. A name two outputs
 * share is ambiguous to a reader, so it gives no entry. An unqualified `*` through JOIN USING or
 * NATURAL gives null, because the merged columns' place and type are not read. Where it cannot
 * tell, it answers null, never a part of the list; while a source still
 * loads, `undefined`.
 */

import { keywordOf, lexSql, type SqlDialect, type SqlToken } from '@shared/providers/sql/sqlTokens';
import type { SqlColumnFacts, SqlRelationRef } from './sqlCompletion';
import { analyzeScope, type SqlCteDef, type SqlRange, type SqlScopeRelation } from './sqlScope';

/** The deepest a body reads through CTEs and derived tables. */
const MAX_DEPTH = 4;

/**
 * What an output keeps of the column it reads: the name, the type and an enum's labels, so a value
 * after `col =` reads them through a CTE or a subquery. A key or a default is the table's own.
 */
const outputOf = ({ name, type, values }: SqlColumnFacts): SqlColumnFacts => ({
  name,
  type,
  ...(values ? { values } : {})
});

/** What the outputs read: the loaded columns, and the CTEs visible where the body is. */
export interface OutputLookup {
  columnsOf(relation: SqlRelationRef): readonly SqlColumnFacts[] | undefined;
  /** The CTEs of `text`, as `analyzeScope` gives them, with that text. */
  ctes: readonly SqlCteDef[];
  text: string;
  /**
   * The lookup of the text around `text`, when `text` is a body inside it: a CTE of a derived
   * table's body is visible in the bodies inside it.
   */
  outer?: OutputLookup;
}

/** The innermost CTE named `name` in `lookup` or the lookups around it, with its lookup. */
function cteNamed(
  lookup: OutputLookup | undefined,
  name: string
): { def: SqlCteDef; lookup: OutputLookup } | null {
  for (let at = lookup; at; at = at.outer) {
    const def = at.ctes.filter((cte) => cte.name === name).at(-1);
    if (def) return { def, lookup: at };
  }
  return null;
}

/** One item of a select list: its output name and the column it reads, when it reads one. */
interface SelectItem {
  name: string | null;
  column?: { qualifier?: string; name: string };
  /** `*` (no qualifier) or `q.*`. */
  star?: { qualifier?: string };
}

const isNameToken = (token: SqlToken | undefined) =>
  token !== undefined && !token.open && (token.kind === 'quoted' || token.kind === 'word');

/** Words that cannot be an implicit alias. */
const NOT_ALIAS = new Set(['FROM', 'AS', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'END', 'DESC', 'ASC']);

function selectItems(text: string, range: SqlRange, dialect: SqlDialect): SelectItem[] {
  const folded = (token: SqlToken) =>
    token.kind === 'word' && dialect === 'postgresql' ? token.value.toLowerCase() : token.value;
  const tokens = lexSql(text.slice(range.start, range.end), dialect).filter(
    (token) => token.kind !== 'comment'
  );
  // DISTINCT, ALL and PostgreSQL's DISTINCT ON (...) start the list, no item.
  let from = 0;
  if (keywordOf(tokens[0]) === 'DISTINCT' || keywordOf(tokens[0]) === 'ALL') from = 1;
  if (keywordOf(tokens[1]) === 'ON' && tokens[2]?.kind === 'open') {
    let depth = 0;
    for (let i = 2; i < tokens.length; i++) {
      if (tokens[i]?.kind === 'open') depth++;
      if (tokens[i]?.kind === 'close' && --depth === 0) {
        from = i + 1;
        break;
      }
    }
  }
  const items: SqlToken[][] = [[]];
  let depth = 0;
  for (const token of tokens.slice(from)) {
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth--;
    if (depth === 0 && token.kind === 'symbol' && token.text === ',') items.push([]);
    else (items[items.length - 1] as SqlToken[]).push(token);
  }
  return items
    .filter((item) => item.length > 0)
    .map((item) => {
      const n = item.length;
      const last = item[n - 1] as SqlToken;
      const before = item[n - 2];
      let alias: string | null = null;
      let expr = item;
      if (n >= 2 && isNameToken(last) && keywordOf(before) === 'AS') {
        alias = folded(last);
        expr = item.slice(0, n - 2);
      } else if (
        n >= 2 &&
        isNameToken(last) &&
        !NOT_ALIAS.has(keywordOf(last) ?? '') &&
        before !== undefined &&
        before.kind !== 'symbol' &&
        before.kind !== 'open'
      ) {
        // `total amount`, `count(*) c`: a name right after an operand is its alias.
        alias = folded(last);
        expr = item.slice(0, n - 1);
      }
      const star =
        (expr.length === 1 && expr[0]?.text === '*') ||
        (expr.length === 3 && expr[1]?.text === '.' && expr[2]?.text === '*');
      if (star) {
        return {
          name: null,
          star: expr.length === 3 ? { qualifier: folded(expr[0] as SqlToken) } : {}
        };
      }
      const column =
        expr.length === 1 && isNameToken(expr[0])
          ? { name: folded(expr[0] as SqlToken) }
          : expr.length === 3 &&
              isNameToken(expr[0]) &&
              expr[1]?.text === '.' &&
              isNameToken(expr[2])
            ? { qualifier: folded(expr[0] as SqlToken), name: folded(expr[2] as SqlToken) }
            : undefined;
      return { name: alias ?? column?.name ?? null, ...(column ? { column } : {}) };
    });
}

/**
 * The columns of a relation of `scope`: a table's from the loader, a CTE's or a derived table's
 * from the outputs of its body. The completion, the values of a column and the hover
 * read them the same way. `undefined` while a source loads, null when they
 * cannot be told.
 */
export function relationColumns(
  relation: SqlScopeRelation,
  scope: { cteDefs: readonly SqlCteDef[] },
  text: string,
  dialect: SqlDialect,
  columnsOf: (ref: SqlRelationRef) => readonly SqlColumnFacts[] | undefined
): readonly SqlColumnFacts[] | null | undefined {
  if (relation.kind === 'table') {
    return columnsOf(
      relation.schema === undefined
        ? { name: relation.name }
        : { schema: relation.schema, name: relation.name }
    );
  }
  const lookup = { columnsOf, ctes: scope.cteDefs, text };
  if (relation.kind === 'derived') {
    return relation.body ? outputsOf(text, relation.body, dialect, lookup) : null;
  }
  const def = scope.cteDefs.filter((cte) => cte.name === relation.name).at(-1);
  return def ? outputsOf(text, def.body, dialect, lookup, 0, def.columns) : null;
}

/** The output aliases of a select list: the names an `AS` or an implicit alias gives. */
export function outputAliases(text: string, range: SqlRange, dialect: SqlDialect): string[] {
  return selectItems(text, range, dialect)
    .filter((item) => item.name !== null && item.name !== item.column?.name)
    .map((item) => item.name as string);
}

/**
 * The outputs of the body at `range` of `text`. `undefined` while a source loads, null when they
 * cannot be told.
 */
export function outputsOf(
  text: string,
  range: SqlRange,
  dialect: SqlDialect,
  lookup: OutputLookup,
  depth = 0,
  rename?: readonly string[]
): SqlColumnFacts[] | null | undefined {
  if (depth > MAX_DEPTH) return null;
  const body = text.slice(range.start, range.end);
  // The body's own relations: the scope just after its first SELECT.
  // The scope just after the body's own SELECT, at its top level (a nested CTE has its own).
  let depthNow = 0;
  const select = lexSql(body, dialect).find((token) => {
    if (token.kind === 'open') depthNow++;
    if (token.kind === 'close') depthNow--;
    return depthNow === 0 && keywordOf(token) === 'SELECT';
  });
  if (!select) return null;
  const scope = analyzeScope(body, select.end, dialect);
  if (!scope.select) return null;
  const own = scope.relations.filter((relation) => relation.depth === 0);
  // The bodies inside this one see its CTEs, then the ones around it.
  const inner: OutputLookup = {
    columnsOf: lookup.columnsOf,
    ctes: scope.cteDefs,
    text: body,
    outer: lookup
  };
  const columnsOf = (relation: SqlScopeRelation): SqlColumnFacts[] | null | undefined => {
    // A bare name a CTE of this body or of the text around it has is that CTE, not a table.
    const cte =
      relation.kind === 'cte' ||
      (relation.kind === 'table' &&
        relation.schema === undefined &&
        cteNamed(inner, relation.name) !== null);
    if (relation.kind === 'table' && !cte) {
      const ref =
        relation.schema === undefined
          ? { name: relation.name }
          : { schema: relation.schema, name: relation.name };
      const columns = lookup.columnsOf(ref);
      return columns === undefined ? undefined : [...columns];
    }
    if (relation.kind === 'derived') {
      return relation.body ? outputsOf(body, relation.body, dialect, inner, depth + 1) : null;
    }
    // A CTE: defined in this body, or in the texts around it (the innermost first).
    const found = cteNamed(inner, relation.name);
    if (!found) return null;
    return outputsOf(
      found.lookup.text,
      found.def.body,
      dialect,
      found.lookup,
      depth + 1,
      found.def.columns
    );
  };
  const named = (qualifier: string) =>
    own.find((relation) => relation.alias === qualifier) ??
    own.find((relation) => !relation.alias && relation.name === qualifier);
  // JOIN USING and NATURAL merge the shared columns of the two sides.
  let level = 0;
  const merges = lexSql(body, dialect).some((token) => {
    if (token.kind === 'open') level++;
    if (token.kind === 'close') level--;
    const word = keywordOf(token);
    return level === 0 && (word === 'USING' || word === 'NATURAL');
  });
  // One slot an item, null for an expression with no name, so the column list renames by
  // position.
  const outputs: Array<SqlColumnFacts | null> = [];
  for (const item of selectItems(body, scope.select, dialect)) {
    if (item.star) {
      if (item.star.qualifier === undefined && merges) return null;
      const sources = item.star.qualifier === undefined ? own : [named(item.star.qualifier)];
      for (const relation of sources) {
        if (!relation) return null;
        const columns = columnsOf(relation);
        if (columns === undefined || columns === null) return columns;
        outputs.push(...columns.map(outputOf));
      }
      continue;
    }
    if (item.name === null) {
      outputs.push(null);
      continue;
    }
    // The column the item reads, of its one owner: its type and its enum labels.
    let read: SqlColumnFacts | undefined;
    if (item.column) {
      const owners =
        item.column.qualifier === undefined ? own : [named(item.column.qualifier)].filter(Boolean);
      const found: SqlColumnFacts[] = [];
      for (const relation of owners as SqlScopeRelation[]) {
        const columns = columnsOf(relation);
        if (columns === undefined) return undefined;
        const column = columns?.find((c) => c.name === (item.column as { name: string }).name);
        if (column) found.push(column);
      }
      if (found.length === 1) read = found[0];
    }
    outputs.push(read ? { ...outputOf(read), name: item.name } : { name: item.name, type: '' });
  }
  // The column list renames by position; the server refuses a list longer than the outputs.
  if (rename && rename.length > outputs.length) return null;
  const renamed = outputs
    .map((output, i) => {
      const name = rename?.[i];
      return name === undefined ? output : { ...(output ?? { type: '' }), name };
    })
    .filter((output): output is SqlColumnFacts => output !== null);
  // A name two outputs share: `r.id` is ambiguous, so neither gives an entry.
  const count = new Map<string, number>();
  for (const output of renamed) count.set(output.name, (count.get(output.name) ?? 0) + 1);
  return renamed.filter((output) => count.get(output.name) === 1);
}
