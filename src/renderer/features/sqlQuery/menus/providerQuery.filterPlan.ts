/**
 * Click-to-filter's planning: the change an action makes to the result's
 * statement, or why there is none. Pure. It is loaded on demand when a result first shows
 * (`providerQuery.filter.ts`), so its editor modules stay off the app's boot path.
 */
import { clickhouseIdentifier, sqlIdentifier } from '@renderer/editor/sql/sqlCompletion';
import {
  applyEdits,
  planFilter,
  planSort,
  type SqlFilterPlan
} from '@renderer/editor/sql/sqlFilterEdit';
import type { RunPlacement } from '@renderer/workspace/providers/runSubmissions';
import {
  type FilterEngine,
  filterCondition,
  filterParameter
} from '@shared/providers/sql/sqlFilterLiteral';
import { SQL_PARAMETERS_MAX } from '@shared/providers/sql/sqlLimits';
import { parametersOf } from '@shared/providers/sql/sqlParameters';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { lexSql, type SqlDialect } from '@shared/providers/sql/sqlTokens';
import { sqliteParametersOf } from '@shared/providers/sqlite/sqliteParameters';
import { lexSqlite } from '@shared/providers/sqlite/sqliteTokens';
import {
  FILTER_STATEMENT_MAX,
  type FilterAction,
  type FilterTarget,
  GONE_TEXT,
  LONG_STATEMENT_TEXT,
  NO_EDITOR_TEXT,
  NO_PLACE_TEXT,
  QUERY_CHANGED_TEXT,
  RUN_ON_TEXT
} from './providerQuery.filterTexts';

export interface PlanInput {
  result: SqlResult | null;
  place: RunPlacement | null;
  idle: boolean;
  /** The editor text of the tab, or undefined when no editor of it is open here. */
  code: string | undefined;
  target: FilterTarget;
  action: FilterAction;
  /** The draft's saved parameter values; none: the filter writes a literal. */
  parameters?: SqlRequest['parameters'];
}

/**
 * The placeholder of a new parameter in `statement` at `start` of `code`, or null when
 * none fits. PostgreSQL takes the statement's next `$n`, because a statement needs every number
 * from `$1` up; a number another statement of the draft uses would share its value, so then the
 * filter writes a literal. ClickHouse takes the column's name, made a name, with `_2` and up while
 * the draft uses it. SQLite names a placeholder by its text (`?3`, `:id`), and a statement binds by
 * number or by name, not both: a statement that numbers its places takes its next `?n`, any other
 * takes `:` and the column's name as ClickHouse's; a bare `?` in the statement writes the literal,
 * because the window numbers it over the whole draft.
 */
function placeholderOf(
  dialect: FilterEngine,
  code: string,
  start: number,
  statement: string,
  column: { name: string },
  type: string
): { name: string; placeholder: string } | null {
  const end = start + statement.length;
  if (dialect === 'sqlite') return sqlitePlaceholderOf(code, start, end, statement, column);
  const outside = parametersOf(
    code.slice(0, start) + ' '.repeat(statement.length) + code.slice(end),
    dialect
  );
  if (dialect === 'postgresql') {
    const used = parametersOf(statement, 'postgresql').map((use) => Number(use.name));
    const name = String(Math.max(0, ...used) + 1);
    // Over `$100` the request schema takes no value: the literal.
    if (Number(name) > SQL_PARAMETERS_MAX) return null;
    if (outside.some((use) => use.name === name)) return null;
    return { name, placeholder: `$${name}` };
  }
  const taken = new Set(parametersOf(code, 'clickhouse').map((use) => use.name));
  const base = nameOfColumn(column);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  return { name, placeholder: `{${name}:${type}}` };
}

/** The column's name made a placeholder name: letters, digits and `_`, a letter or `_` first. */
function nameOfColumn(column: { name: string }): string {
  let base = column.name.replace(/[^\p{L}\p{N}_]/gu, '_');
  if (!/^[\p{L}_]/u.test(base)) base = `_${base}`;
  return base.slice(0, 120);
}

/** SQLite's placeholder of a new parameter (see `placeholderOf`), or null for the literal. */
function sqlitePlaceholderOf(
  code: string,
  start: number,
  end: number,
  statement: string,
  column: { name: string }
): { name: string; placeholder: string } | null {
  const lexed = lexSqlite(statement);
  if (!lexed.ok) return null;
  const written = lexed.tokens.filter((token) => token.kind === 'parameter');
  if (written.some((token) => token.text === '?')) return null;
  const outside = new Set(
    sqliteParametersOf(code.slice(0, start) + ' '.repeat(end - start) + code.slice(end)).map(
      (use) => use.name
    )
  );
  if (written.some((token) => token.text.startsWith('?'))) {
    const used = written.map((token) => Number(token.text.slice(1)));
    const name = `?${Math.max(0, ...used) + 1}`;
    if (Number(name.slice(1)) > SQL_PARAMETERS_MAX || outside.has(name)) return null;
    return { name, placeholder: name };
  }
  const taken = new Set([...outside, ...written.map((token) => token.text)]);
  const base = `:${nameOfColumn(column)}`;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  return { name, placeholder: name };
}

/**
 * Whether the statement at `[start, end)` of `code` is a whole statement there: the code before it
 * ends with `;` or is none, and the code after it starts with `;` or is none. A statement that is
 * only the start of the editor's (`LIMIT 10` typed on to `LIMIT 100`) is not it.
 */
function wholeStatement(code: string, start: number, end: number, dialect: SqlDialect): boolean {
  const before = lexSql(code.slice(0, start), dialect).filter((t) => t.kind !== 'comment');
  const after = lexSql(code.slice(end), dialect).filter((t) => t.kind !== 'comment');
  const last = before[before.length - 1];
  const next = after[0];
  return (last === undefined || last.text === ';') && (next === undefined || next.text === ';');
}

export interface Planned {
  /** The edits as offsets of the whole editor text. */
  edits: { start: number; end: number; text: string }[];
  /** The statement's place and text before the change. */
  start: number;
  text: string;
  /** The statement's text after the change. */
  newText: string;
  /** The parameter the change added, with its value for the strip. */
  parameter?: { name: string; text: string };
}

/** The change an action makes, or why there is none. */
export function planChange(input: PlanInput): Planned | { reason: string } {
  const { target, action } = input;
  const result = input.result;
  if (!result || result.operationId !== target.operationId) return { reason: GONE_TEXT };
  const place = input.place;
  // An Explain's placement has a prefix: its text is not the editor's.
  if (!place || place.prefixUtf16 > 0) return { reason: NO_PLACE_TEXT };
  if (!input.idle) return { reason: RUN_ON_TEXT };
  const statement = place.executedText;
  if (statement.length > FILTER_STATEMENT_MAX) return { reason: LONG_STATEMENT_TEXT };
  const code = input.code;
  if (code === undefined) return { reason: NO_EDITOR_TEXT };
  // SQLite's text reads with PostgreSQL's lexer here; its literals and placeholders are its own.
  const engine: FilterEngine =
    result.providerId === 'clickhouse' || result.providerId === 'sqlite'
      ? result.providerId
      : 'postgresql';
  const dialect: SqlDialect = engine === 'clickhouse' ? 'clickhouse' : 'postgresql';
  const whole = (at: number) =>
    code.slice(at, at + statement.length) === statement &&
    wholeStatement(code, at, at + statement.length, dialect);
  let start = place.sourceStartUtf16;
  if (!whole(start)) {
    // The user typed above it: the statement once elsewhere is still the one the result ran.
    const first = code.indexOf(statement);
    if (first < 0 || code.indexOf(statement, first + 1) >= 0 || !whole(first)) {
      return { reason: QUERY_CHANGED_TEXT };
    }
    start = first;
  }
  const table = tabularOf(result);
  const columns = table ? [...table.columns].sort((a, b) => a.ordinal - b.ordinal) : [];
  const column = columns.find((c) => c.id === target.columnId);
  if (!table || !column) return { reason: GONE_TEXT };
  const identifier = dialect === 'clickhouse' ? clickhouseIdentifier : sqlIdentifier;
  const names = columns.map((c) => c.name);
  const at = { name: column.name, ordinal: columns.indexOf(column) };
  let planned: SqlFilterPlan;
  let added: Planned['parameter'];
  if (action === 'filter' || action === 'exclude') {
    if (target.rowIndex === undefined) return { reason: GONE_TEXT };
    const cell = table.rows[target.rowIndex]?.[column.ordinal];
    if (cell === undefined) return { reason: GONE_TEXT };
    // A parameter when the draft takes one, else the literal.
    const parameter =
      input.parameters === undefined ? null : filterParameter(cell, column, action, engine);
    const placed = parameter
      ? placeholderOf(engine, code, start, statement, column, parameter.type)
      : null;
    if (parameter && placed) {
      planned = planFilter(statement, dialect, at, names, identifier, (expr) =>
        parameter.condition(expr, placed.placeholder)
      );
      if (planned.ok) added = { name: placed.name, text: parameter.value };
    } else {
      const condition = filterCondition(cell, column, action, engine);
      if (!condition.ok) return { reason: condition.reason };
      planned = planFilter(statement, dialect, at, names, identifier, condition.condition);
    }
  } else {
    planned = planSort(
      statement,
      dialect,
      at,
      names,
      identifier,
      action === 'sortAsc' ? 'ASC' : 'DESC'
    );
  }
  if (!planned.ok) return { reason: planned.reason };
  return {
    edits: planned.edits.map((e) => ({
      start: e.start + start,
      end: e.end + start,
      text: e.text
    })),
    start,
    text: statement,
    newText: applyEdits(statement, planned.edits),
    ...(added ? { parameter: added } : {})
  };
}
