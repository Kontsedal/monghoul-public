/**
 * The function call around the caret, for signature help: the name and the argument index. Pure. It
 * walks back to the caret's bracket, counting commas at its depth; the word before it is the
 * function. Grouping brackets are passed over (no word before, or a keyword's: `THEN (`, `IN (`,
 * `OVER (`), so `coalesce(CASE WHEN x THEN (1 + |` is coalesce's. Declaration brackets give null
 * (`INSERT INTO t (a, |`, `WITH x (a, |) AS`), as do a bracket after `)` (`quantile(0.5)(x)`) and a
 * caret in a string or comment.
 */

import {
  keywordOf,
  lexSql,
  type SqlDialect,
  type SqlToken,
  tokenAt
} from '@shared/providers/sql/sqlTokens';
import type { SqlFunction } from './sqlFunctions';

/**
 * Words whose bracket holds no call's arguments: `x IN (1, 2)`, `VALUES (...)`, `USING (id)`,
 * `OVER (...)`. ClickHouse's `in(x, set)` is a function, but `x in (1, 2)` is not a call of it.
 */
const NOT_A_CALL = new Set(
  (
    'in values exists using over filter within as on into table and or not from join where ' +
    'select with by then else when lateral returning set'
  ).split(' ')
);

/**
 * Words after which a name with a bracket declares columns: `INSERT INTO t (a, b)`, `WITH x (a)`.
 * A name after FROM or JOIN with a bracket is a table function, so those words are not here.
 */
const BEFORE_DECLARATION = new Set('into table update references only with recursive'.split(' '));

const isName = (token: SqlToken | undefined) =>
  token !== undefined && !token.open && (token.kind === 'word' || token.kind === 'quoted');

/**
 * Whether the name at `index` of `tokens`, before an open bracket, declares columns: after INTO,
 * TABLE, WITH and the like, also with a schema (`INTO public.t (`), or a CTE whose bracket `AS (`
 * follows (`, x (a) AS (`).
 */
function declares(tokens: readonly SqlToken[], index: number): boolean {
  let i = index;
  while (tokens[i - 1]?.kind === 'symbol' && tokens[i - 1]?.text === '.' && isName(tokens[i - 2])) {
    i -= 2;
  }
  if (BEFORE_DECLARATION.has((keywordOf(tokens[i - 1]) ?? '').toLowerCase())) return true;
  // The bracket's close, then `AS (`, `AS MATERIALIZED (` or `AS NOT MATERIALIZED (`.
  let depth = 0;
  for (let j = index + 1; j < tokens.length; j++) {
    const token = tokens[j] as SqlToken;
    if (token.kind === 'open') depth++;
    else if (token.kind === 'close' && --depth === 0) {
      if (keywordOf(tokens[j + 1]) !== 'AS') return false;
      const after = tokens[j + 2];
      return (
        after?.kind === 'open' || keywordOf(after) === 'MATERIALIZED' || keywordOf(after) === 'NOT'
      );
    }
  }
  return false;
}

/** Whether the word at `index` of `tokens`, before an open bracket, names a function call. */
export function namesCall(tokens: readonly SqlToken[], index: number): boolean {
  const word = tokens[index];
  if (word?.kind !== 'word' || NOT_A_CALL.has(word.value.toLowerCase())) return false;
  return !declares(tokens, index);
}

/** ClickHouse's parametric form, `quantile(level)(x)`: two bracket groups. */
export const isParametric = (fn: SqlFunction) => fn.args.indexOf('(', 1) > 0;

export interface SqlCall {
  /** The function's name as the text writes it. */
  fn: string;
  /** The argument the caret is in, from 0. */
  active: number;
}

/** The call around `offset` in `text`, or null. */
export function signatureAt(text: string, offset: number, dialect: SqlDialect): SqlCall | null {
  const all = lexSql(text, dialect);
  const at = tokenAt(all, offset);
  if (at && at.kind !== 'word' && at.kind !== 'number') return null;
  // The whole text's code tokens: a declaration is told by what follows its bracket.
  const tokens = all.filter((token) => token.kind !== 'comment');
  let count = 0;
  while (count < tokens.length && (tokens[count] as SqlToken).start < offset) count++;
  let depth = 0;
  let commas = 0;
  for (let i = count - 1; i >= 0; i--) {
    const token = tokens[i] as SqlToken;
    if (token.kind === 'close') depth++;
    else if (token.kind === 'open') {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (token.text !== '(') return null;
      const before = tokens[i - 1];
      if (before?.kind === 'word') {
        if (namesCall(tokens, i - 1)) return { fn: before.value, active: commas };
        if (declares(tokens, i - 1)) return null;
        // A keyword's bracket, `THEN (`, `IN (`: a group inside the outer call's argument.
      } else if (before?.kind === 'close') {
        // A bracket after `)` is ClickHouse's parametric form: no signature.
        return null;
      }
      // A grouping bracket, `(1 + |`: the caret's argument is the outer call's.
      commas = 0;
    } else if (depth === 0 && token.kind === 'symbol') {
      if (token.text === ',') commas++;
      // A statement end: the caret is in no call.
      if (token.text === ';') return null;
    }
  }
  return null;
}

/**
 * A signature as Monaco shows it: the label, and each parameter's `[start, end]` in it. A
 * parameter in `[...]` is optional; `...` repeats the one before it and is a parameter of its own.
 */
export function signatureInfo(fn: SqlFunction): {
  label: string;
  parameters: Array<{ label: [number, number] }>;
} {
  const label = `${fn.name}${fn.args} -> ${fn.result}`;
  // The last bracket group holds the arguments (ClickHouse's parametric form has two).
  const open = fn.args.lastIndexOf('(');
  const inner = fn.args.slice(open + 1, -1);
  const base = fn.name.length + open + 1;
  const parameters: Array<{ label: [number, number] }> = [];
  let cursor = 0;
  for (const part of inner.replace(/[[\]]/g, ' ').split(',')) {
    const name = part.trim();
    if (name === '') continue;
    const at = inner.indexOf(name, cursor);
    if (at < 0) continue;
    parameters.push({ label: [base + at, base + at + name.length] });
    cursor = at + name.length;
  }
  return { label, parameters };
}

/**
 * The parameter of `info` that the argument `active` fills: the same place, or a trailing `...`
 * for any argument past it. Null when the signature takes fewer arguments.
 */
export function parameterIndex(
  info: ReturnType<typeof signatureInfo>,
  active: number
): number | null {
  const count = info.parameters.length;
  if (active < count) return active;
  const last = info.parameters[count - 1];
  return last && info.label.slice(last.label[0], last.label[1]).endsWith('...') ? count - 1 : null;
}
