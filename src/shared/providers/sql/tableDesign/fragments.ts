/**
 * The checks every table-dialog builder shares: a raw SQL fragment stays one piece,
 * and a new name is one the engine takes. A type, a default or a condition is raw text the user
 * typed. Without this check a default of `0 -- x` comments out the rest of the statement, and the
 * user gets the server's parse error with no field to fix. The sidecar holds the same rule with the
 * one-statement plan and its check of the planned command. Pure.
 */

import { type LexDialect, lexSql } from '../sqlTokens';
import { SQL_NAME_MAX_BYTES } from '../sqlTreeAction';
import type { FieldProblem, TableDesignEngine } from './tableDesign.types';

/** The longest raw fragment a design takes. */
export const FRAGMENT_MAX_CHARS = 4096;

/** The most columns a Create Table takes, and the most keys of an index. */
export const DESIGN_MAX_COLUMNS = 200;
export const DESIGN_MAX_KEYS = 32;

/** The longest name of the engines that do not cut names (a transport cap; the server checks). */
const NAME_MAX_CHARS = 256;

/**
 * Why `text` is not one piece of SQL, or null: a `;`, a comment, a string or quoted name that does
 * not close, or brackets that do not pair. The text inside a string literal is not checked. A
 * `single` fragment, a column's type, default or codec, also takes no comma outside brackets: in
 * an ALTER TABLE a comma there starts another change, such as `0, DROP COLUMN x`.
 */
export function fragmentProblem(
  text: string,
  engine: TableDesignEngine,
  options: { single?: boolean } = {}
): string | null {
  if (text.length > FRAGMENT_MAX_CHARS) {
    return `The text can have at most ${FRAGMENT_MAX_CHARS} characters.`;
  }
  const dialect: LexDialect = engine;
  const tokens = lexSql(text, dialect);
  const pairs: string[] = [];
  for (const token of tokens) {
    if (token.open) return 'A quote or a comment is not closed.';
    if (token.kind === 'comment') return 'Remove the comment.';
    if (token.kind === 'symbol' && token.text === ';') return 'Remove the semicolon.';
    if (options.single && pairs.length === 0 && token.kind === 'symbol' && token.text === ',') {
      return 'Remove the comma, or put the value in brackets.';
    }
    if (token.kind === 'open') pairs.push(token.text === '(' ? ')' : ']');
    if (token.kind === 'close' && pairs.pop() !== token.text) {
      return 'The brackets do not pair.';
    }
  }
  if (pairs.length > 0) return 'The brackets do not pair.';
  return null;
}

/**
 * The offsets of the commas outside brackets, quotes and comments in `text`, such as the one in the
 * key `id, ts`. The comma of `toYYYYMM(ts)` or of a quoted name is not one.
 */
export function topLevelCommas(text: string, engine: TableDesignEngine): number[] {
  const offsets: number[] = [];
  let depth = 0;
  for (const token of lexSql(text, engine)) {
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth--;
    if (depth === 0 && token.kind === 'symbol' && token.text === ',') offsets.push(token.start);
  }
  return offsets;
}

/** Whether `text` has a comma outside brackets, such as the key `id, ts`. */
export function hasTopLevelComma(text: string, engine: TableDesignEngine): boolean {
  return topLevelCommas(text, engine).length > 0;
}

/** Adds the problem of a fragment at `path`, when it has one. An empty fragment has none. */
export function checkFragment(
  problems: FieldProblem[],
  path: string,
  text: string | undefined,
  engine: TableDesignEngine,
  options: { single?: boolean } = {}
): void {
  if (text === undefined || text.trim() === '') return;
  const problem = fragmentProblem(text, engine, options);
  if (problem !== null) problems.push({ path, message: problem });
}

/** SQLite keeps the names that start with `sqlite_` for itself, in any case. */
const SQLITE_RESERVED = /^sqlite_/i;

/**
 * Why `name` cannot be the name of a new table, column or index, or null. The rules of the rename
 * checks that exist (`sqlRenameProblem`, `sqliteRenameProblem`, `clickhouseRenameProblem`), less the
 * rule against the current name.
 */
export function nameProblem(engine: TableDesignEngine, name: string): string | null {
  if (name.length === 0) return 'Enter a name.';
  if (name.includes('\0')) return 'A name cannot hold a NUL character.';
  if (name.trim() !== name) return 'A name cannot start or end with a space.';
  if (engine === 'postgresql' && new TextEncoder().encode(name).length > SQL_NAME_MAX_BYTES) {
    return `A name can have at most ${SQL_NAME_MAX_BYTES} bytes.`;
  }
  if (name.length > NAME_MAX_CHARS) return `A name can have at most ${NAME_MAX_CHARS} characters.`;
  if (engine === 'sqlite' && SQLITE_RESERVED.test(name)) {
    return 'A name cannot start with sqlite_: SQLite keeps those names.';
  }
  return null;
}

/** Adds the problem of a name at `path`, when it has one. */
export function checkName(
  problems: FieldProblem[],
  path: string,
  name: string,
  engine: TableDesignEngine
): void {
  const problem = nameProblem(engine, name);
  if (problem !== null) {
    problems.push({ path, message: problem, ...(name.length === 0 ? { required: true } : {}) });
  }
}

/**
 * The paths of names that repeat in `names`, each with the problem. PostgreSQL and ClickHouse
 * compare exactly; SQLite compares with no case, as it does.
 */
export function duplicateNames(
  problems: FieldProblem[],
  names: readonly string[],
  pathOf: (index: number) => string,
  engine: TableDesignEngine,
  noun: string
): void {
  const key = (name: string) => (engine === 'sqlite' ? name.toLowerCase() : name);
  const counts = new Map<string, number>();
  for (const name of names) {
    if (name !== '') counts.set(key(name), (counts.get(key(name)) ?? 0) + 1);
  }
  names.forEach((name, index) => {
    if (name !== '' && (counts.get(key(name)) ?? 0) > 1) {
      problems.push({ path: pathOf(index), message: `Another ${noun} has this name.` });
    }
  });
}
