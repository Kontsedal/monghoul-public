/**
 * The functions the SQL editor offers: a hand-written list for each dialect,
 * one line a signature (`sqlFunctionsPostgresql.ts`, `sqlFunctionsClickhouse.ts`). A function the
 * user's own database defines is not in it. Pure.
 *
 * A line is `[kind:]name(params) -> result | doc`: `agg:` an aggregate, `win:` a window function,
 * `tbl:` a table function, `kw:` a word with no brackets (`kw:current_date -> date | ...`), none a
 * scalar function. An overload is another line with the same name.
 */

import type { SqlDialect } from '@shared/providers/sql/sqlTokens';
import type { SqlCompletionEntry } from '../sqlCompletion';
import type { SqlClause } from '../sqlScope';
import { CLICKHOUSE_FUNCTION_LINES } from './sqlFunctionsClickhouse';
import { POSTGRESQL_FUNCTION_LINES } from './sqlFunctionsPostgresql';

export type SqlFunctionKind = 'aggregate' | 'window' | 'scalar' | 'table' | 'keyword-like';

export interface SqlFunction {
  name: string;
  /**
   * The parameters as the documentation writes them, with their brackets: `(string text)`, or
   * ClickHouse's parametric `(level)(x)`; empty for a keyword-like word.
   */
  args: string;
  result: string;
  doc: string;
  kind: SqlFunctionKind;
}

const KIND_OF: Record<string, SqlFunctionKind> = {
  agg: 'aggregate',
  win: 'window',
  tbl: 'table',
  kw: 'keyword-like'
};

/** One line of a data file, or null when it does not follow the grammar. */
export function parseFunctionLine(line: string): SqlFunction | null {
  const prefix = /^(agg|win|tbl|kw):/.exec(line);
  const kind = prefix ? (KIND_OF[prefix[1] as string] as SqlFunctionKind) : 'scalar';
  const rest = prefix ? line.slice(prefix[0].length) : line;
  const bar = rest.indexOf(' | ');
  const arrow = rest.lastIndexOf(' -> ', bar < 0 ? rest.length : bar);
  if (bar < 0 || arrow < 0) return null;
  const head = rest.slice(0, arrow).trim();
  const result = rest.slice(arrow + 4, bar).trim();
  const doc = rest.slice(bar + 3).trim();
  if (kind === 'keyword-like') {
    return /^\w+$/.test(head) && doc ? { name: head, args: '', result, doc, kind } : null;
  }
  const open = head.indexOf('(');
  if (open <= 0 || !head.endsWith(')')) return null;
  const name = head.slice(0, open);
  if (!/^\w+$/.test(name) || !doc) return null;
  return { name, args: head.slice(open), result, doc, kind };
}

/** A function's signature as the list shows it: `lower(string text) -> text`. */
export const signatureOf = (fn: SqlFunction): string =>
  fn.kind === 'keyword-like'
    ? `${fn.name} -> ${fn.result}`
    : `${fn.name}${fn.args} -> ${fn.result}`;

const parsed = new Map<SqlDialect, readonly SqlFunction[]>();

/** The functions of a dialect, parsed once. */
export function functionsOf(dialect: SqlDialect): readonly SqlFunction[] {
  let list = parsed.get(dialect);
  if (!list) {
    const lines = dialect === 'clickhouse' ? CLICKHOUSE_FUNCTION_LINES : POSTGRESQL_FUNCTION_LINES;
    list = lines.map(parseFunctionLine).filter((fn): fn is SqlFunction => fn !== null);
    parsed.set(dialect, list);
  }
  return list;
}

/** Every overload of a name: PostgreSQL compares without case, ClickHouse exactly. */
export function functionsNamed(dialect: SqlDialect, name: string): SqlFunction[] {
  const same =
    dialect === 'clickhouse'
      ? (a: string) => a === name
      : (a: string) => a.toLowerCase() === name.toLowerCase();
  return functionsOf(dialect).filter((fn) => same(fn.name));
}

/**
 * Whether SQL takes a function of `kind` in `clause`: an aggregate not in WHERE, ON, GROUP BY,
 * SET or VALUES; a window function in the select list and ORDER BY only; a table function in FROM
 * and JOIN, and for PostgreSQL in the select list too. A clause the scope cannot name
 * (`other`) takes every function.
 */
export function functionKindAllowed(
  kind: SqlFunctionKind,
  clause: SqlClause,
  dialect: SqlDialect
): boolean {
  if (clause === 'other') return true;
  if (kind === 'table') {
    // PostgreSQL's set-returning functions go in the select list too: `SELECT unnest(tags)`.
    return (
      clause === 'from' ||
      clause === 'join-target' ||
      (dialect === 'postgresql' && clause === 'select-list')
    );
  }
  if (clause === 'from' || clause === 'join-target' || clause === 'table-target') return false;
  // ClickHouse's QUALIFY filters on a window function's value.
  if (kind === 'window') {
    return clause === 'select-list' || clause === 'order-by' || clause === 'qualify';
  }
  if (kind === 'aggregate') {
    return !['where', 'join-on', 'group-by', 'set', 'values'].includes(clause);
  }
  return true;
}

/**
 * The text a function inserts: brackets with the caret inside, two pairs for ClickHouse's
 * parametric aggregate (`quantile($1)($0)`), `OVER (...)` for a window.
 */
function insertOf(fn: SqlFunction, others: readonly SqlFunction[]): string {
  if (fn.kind === 'keyword-like') return fn.name;
  if (fn.args.includes(')(') && others.every((other) => other.args.includes(')('))) {
    return `${fn.name}($1)($0)`;
  }
  const takesArguments = others.some((other) => other.args !== '()');
  if (fn.kind === 'window')
    return takesArguments ? `${fn.name}($1) OVER ($0)` : `${fn.name}() OVER ($0)`;
  return takesArguments ? `${fn.name}($0)` : `${fn.name}()`;
}

const entries = new Map<
  SqlDialect,
  readonly (SqlCompletionEntry & { fnKind: SqlFunctionKind })[]
>();

/**
 * One entry per function name, built once per dialect: the shortest signature in `detail`, every
 * signature and the doc in `doc`. The entry inserts a snippet with the caret in the brackets.
 */
export function functionEntries(
  dialect: SqlDialect
): readonly (SqlCompletionEntry & { fnKind: SqlFunctionKind })[] {
  let list = entries.get(dialect);
  if (list) return list;
  const byName = new Map<string, SqlFunction[]>();
  for (const fn of functionsOf(dialect)) {
    const key = dialect === 'clickhouse' ? fn.name : fn.name.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), fn]);
  }
  list = [...byName.values()].map((overloads) => {
    const first = overloads[0] as SqlFunction;
    const shortest = [...overloads].sort((a, b) => a.args.length - b.args.length)[0] as SqlFunction;
    return {
      label: first.name,
      insertText: insertOf(first, overloads),
      kind: 'function' as const,
      snippet: true as const,
      detail: signatureOf(shortest),
      doc: [...overloads.map(signatureOf), '', first.doc].join('\n'),
      fnKind: first.kind
    };
  });
  entries.set(dialect, list);
  return list;
}
