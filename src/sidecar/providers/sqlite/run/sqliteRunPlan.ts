/**
 * The plan of a SQLite run. The splitter picks the statement, the host classes it from its bytecode,
 * and the refusals of a draft apply. The keywords then name the command, the shared
 * class (`read`, `dml` or `ddl`) and the review reasons. Explain runs `EXPLAIN QUERY PLAN`, which
 * never runs the statement. Nothing is sent to run before the plan passes.
 */
import { WRITE_NOT_AVAILABLE_TEXT } from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResultClass } from '@shared/providers/sql/sqlResult';
import {
  SQLITE_BARE_PARAMETER_TEXT,
  sqliteBindingOf,
  sqliteParametersOf
} from '@shared/providers/sqlite/sqliteParameters';
import { SQLITE_EXPLAIN, SQLITE_EXPLAIN_PREFIX } from '@shared/providers/sqlite/sqlitePlan';
import {
  SQLITE_REVIEW_REASON_LABELS,
  type SqliteReviewReason
} from '@shared/providers/sqlite/sqliteReviewReasons';
import type { SqliteSqlToken } from '@shared/providers/sqlite/sqliteTokens';
import { SqlSelectionError, StatementNotSupportedError } from '../../providerUnavailable';
import type { SqlReviewReason, SqlRunPlan, SqlSourceOffsets } from '../../sql/run/sqlProviders';
import type { SqliteStatementClass } from '../statements/sqliteClassify';
import {
  type SqliteStatement,
  selectSqliteStatement,
  sqliteStatementRefusal,
  sqliteStatementText
} from '../statements/sqliteStatements';

/** A plan the SQLite adapter made: the host's class and the review reasons are there. */
export interface SqliteRunPlan extends SqlRunPlan {
  hostClass: SqliteStatementClass;
  reviewReasons: SqliteReviewReason[];
}

/** The host's class of a statement's text; it throws SQLite's error when the text does not prepare. */
export type SqliteClassOf = (sql: string) => Promise<SqliteStatementClass>;

const upper = (token: SqliteSqlToken | undefined) =>
  token?.kind === 'word' ? token.text.toUpperCase() : '';

/** The commands whose write changes the schema or the file, not rows. */
const DDL_COMMANDS = new Set(['CREATE', 'DROP', 'ALTER', 'VACUUM', 'REINDEX', 'ANALYZE', 'PRAGMA']);
/** The verbs a `WITH` statement can end in. */
const MAIN_VERBS = new Set(['SELECT', 'VALUES', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE']);
/** The words that end a WHERE condition at its own depth. */
const CONDITION_ENDS = new Set(['RETURNING', 'ORDER', 'LIMIT']);
/** The words a condition can hold and still name no column. */
const CONSTANT_WORDS = new Set([
  'TRUE',
  'FALSE',
  'NULL',
  'NOT',
  'AND',
  'OR',
  'IS',
  'IN',
  'BETWEEN',
  'LIKE',
  'GLOB',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'CURRENT_DATE',
  'CURRENT_TIME',
  'CURRENT_TIMESTAMP'
]);

/** The tokens at the statement's own depth, with their index; a bracket's inside is left out. */
function topLevel(tokens: readonly SqliteSqlToken[]): Array<{ token: SqliteSqlToken; at: number }> {
  const top: Array<{ token: SqliteSqlToken; at: number }> = [];
  let depth = 0;
  tokens.forEach((token, at) => {
    if (token.text === '(') depth++;
    else if (token.text === ')') depth--;
    else if (depth === 0) top.push({ token, at });
  });
  return top;
}

/** The index of the verb that runs: the first token, or the verb after a `WITH`'s tables. */
function verbAt(tokens: readonly SqliteSqlToken[]): number {
  if (upper(tokens[0]) !== 'WITH') return 0;
  const verb = topLevel(tokens).find(({ token, at }) => at > 0 && MAIN_VERBS.has(upper(token)));
  return verb?.at ?? 0;
}

/** Whether a condition names no column: a word in it is a constant or a function's name. */
function namesNoColumn(condition: readonly SqliteSqlToken[]): boolean {
  return condition.every((token, at) => {
    if (token.kind === 'quoted') return false;
    if (token.kind !== 'word') return true;
    return CONSTANT_WORDS.has(upper(token)) || condition[at + 1]?.text === '(';
  });
}

/** The parts of a condition between its own-depth `word`s (`OR`, `AND`). */
function splitAt(tokens: readonly SqliteSqlToken[], word: string): SqliteSqlToken[][] {
  const parts: SqliteSqlToken[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.text === '(') depth++;
    if (token.text === ')') depth--;
    if (depth === 0 && upper(token) === word) parts.push([]);
    else parts[parts.length - 1]?.push(token);
  }
  return parts;
}

/** The comparisons that hold for a value against itself. */
const SELF_TRUE = new Set(['=', '==', '>=', '<=', 'IS']);

/** Whether a part compares one side with the same text: `a = a`, `"a" >= "a"`, `a IS a`. */
function comparesItself(part: readonly SqliteSqlToken[]): boolean {
  let depth = 0;
  for (let at = 0; at < part.length; at++) {
    const token = part[at] as SqliteSqlToken;
    if (token.text === '(') depth++;
    if (token.text === ')') depth--;
    if (depth !== 0) continue;
    // `>=` is two symbol tokens with no space between them.
    let end = at + 1;
    if (token.kind === 'symbol') {
      while (part[end]?.kind === 'symbol' && part[end]?.start === part[end - 1]?.end) end++;
    }
    const operator = part
      .slice(at, end)
      .map((t) => (t.kind === 'word' ? t.text.toUpperCase() : t.text))
      .join('');
    if (!SELF_TRUE.has(operator)) continue;
    const text = (side: readonly SqliteSqlToken[]) =>
      side.map((t) => (t.kind === 'word' ? t.text.toUpperCase() : t.text)).join(' ');
    const left = part.slice(0, at);
    return left.length > 0 && text(left) === text(part.slice(end));
  }
  return false;
}

/** Whether a condition holds for every row: it names no column, or a branch of its ORs does. */
function isConstant(condition: readonly SqliteSqlToken[]): boolean {
  if (namesNoColumn(condition)) return true;
  return splitAt(condition, 'OR').some((branch) =>
    splitAt(branch, 'AND').every(
      (part) => part.length > 0 && (namesNoColumn(part) || comparesItself(part))
    )
  );
}

/** Whether a DELETE or UPDATE from `verb` changes every row: no WHERE, or a constant one. */
function changesEveryRow(tokens: readonly SqliteSqlToken[], verb: number): boolean {
  const top = topLevel(tokens).filter(({ at }) => at > verb);
  const where = top.find(({ token }) => upper(token) === 'WHERE');
  if (!where) return true;
  const end = top.find(({ token, at }) => at > where.at && CONDITION_ENDS.has(upper(token)));
  return isConstant(tokens.slice(where.at + 1, end?.at ?? tokens.length));
}

/** The review reasons of a write: no WHERE, DROP, a rebuild, VACUUM. Pure. */
export function sqliteReviewReasons(statement: SqliteStatement): SqliteReviewReason[] {
  const tokens = statement.tokens;
  const verb = verbAt(tokens);
  const command = upper(tokens[verb]);
  if (command === 'DELETE' || command === 'UPDATE') {
    return changesEveryRow(tokens, verb) ? ['no-where'] : [];
  }
  if (command === 'DROP') return ['drop'];
  if (command === 'VACUUM') return ['vacuum'];
  if (command === 'ALTER') {
    const top = topLevel(tokens);
    const drops = top.some(
      ({ token, at }) => upper(token) === 'DROP' && upper(tokens[at + 1]) !== 'CONSTRAINT'
    );
    return drops ? ['drop-column'] : [];
  }
  return [];
}

/** The command and the shared class of a statement; any class but `read` is a write here. */
export function sqliteCommandOf(
  statement: SqliteStatement,
  hostClass: SqliteStatementClass
): { command: string; statementClass: SqlResultClass } {
  const tokens = statement.tokens;
  const command = upper(tokens[verbAt(tokens)]) || upper(tokens[0]);
  if (hostClass === 'read') return { command, statementClass: 'read' };
  return { command, statementClass: DDL_COMMANDS.has(command) ? 'ddl' : 'dml' };
}

/** A plan's review reasons as the confirm lists them: the adapter's `reasons`. */
export function sqliteReasonsOf(plan: SqliteRunPlan): SqlReviewReason[] {
  return plan.reviewReasons.map((code) => ({ code, label: SQLITE_REVIEW_REASON_LABELS[code] }));
}

function refused(reason: string, message: string): never {
  throw new StatementNotSupportedError(reason, message);
}

/**
 * The plan of a run from `source` at `offsets`. Throws `SqlSelectionError` (no statement, two
 * statements, an unclosed string or comment), the host's error for a statement that does not
 * prepare, or `StatementNotSupportedError` (a draft's refusal, a value not entered or a mix of
 * named and numbered placeholders, a write where `writes` is false, Explain of an EXPLAIN).
 */
export async function planSqliteRun(
  source: string,
  offsets: SqlSourceOffsets,
  options: { explain: boolean; writes: boolean; parameters?: SqlRequest['parameters'] },
  classOf: SqliteClassOf
): Promise<SqliteRunPlan> {
  const picked = selectSqliteStatement(source, offsets);
  if (picked.state === 'refused') {
    const message = picked.diagnostic?.message ?? `No statement runs: ${picked.reasonCode}`;
    throw new SqlSelectionError(picked.reasonCode, message);
  }
  return planSqliteStatement(source, picked.statement, options, classOf);
}

/**
 * The plan of one statement of `source` that the splitter found: a single run's or a script's.
 * It throws as `planSqliteRun` does, less the selection's errors.
 */
export async function planSqliteStatement(
  source: string,
  statement: SqliteStatement,
  options: { explain: boolean; writes: boolean; parameters?: SqlRequest['parameters'] },
  classOf: SqliteClassOf
): Promise<SqliteRunPlan> {
  const text = sqliteStatementText(source, statement);
  // The values the statement uses: each must be entered, by name or by number.
  const uses = sqliteParametersOf(text);
  // The window numbers a bare `?` over the whole text, and the statement alone numbers it from 1.
  // When the two differ, a value would bind to a place the user did not mean.
  const inSource = sqliteParametersOf(source)
    .filter((use) => use.start >= statement.startUtf16 && use.end <= statement.endUtf16)
    .map((use) => use.name);
  if (inSource.join(' ') !== uses.map((use) => use.name).join(' ')) {
    refused('parameters', SQLITE_BARE_PARAMETER_TEXT);
  }
  const parameters = options.parameters ?? [];
  const binding = sqliteBindingOf(uses, parameters);
  if (!binding.ok) refused('parameters', binding.message);
  const names = new Set(uses.map((use) => use.name));
  const bind = parameters.filter((parameter) => names.has(parameter.name ?? ''));
  const hostClass = await classOf(text);
  const refusal = sqliteStatementRefusal(statement, hostClass);
  if (refusal) refused('refused-statement', refusal);
  const place = { sourceStartUtf16: statement.startUtf16, sourceEndUtf16: statement.endUtf16 };
  if (options.explain) {
    if (upper(statement.tokens[0]) === 'EXPLAIN') {
      refused('explain-not-available', 'Explain does not run on an EXPLAIN statement.');
    }
    // SQLite applies a flag PRAGMA when it prepares it, so an Explain of one would set it;
    // a PRAGMA has no plan to show.
    if (upper(statement.tokens[0]) === 'PRAGMA') {
      refused('explain-not-available', 'Explain does not run on a PRAGMA.');
    }
    return {
      text: `${SQLITE_EXPLAIN_PREFIX}${text}`,
      ...place,
      prefixUtf16: SQLITE_EXPLAIN_PREFIX.length,
      explain: SQLITE_EXPLAIN,
      facts: { statementClass: 'read', command: 'EXPLAIN', destructive: false },
      ...(bind.length > 0 ? { bind } : {}),
      hostClass,
      reviewReasons: []
    };
  }
  if (hostClass !== 'read' && !options.writes) {
    refused('write-not-available', WRITE_NOT_AVAILABLE_TEXT);
  }
  const { command, statementClass } = sqliteCommandOf(statement, hostClass);
  const reviewReasons = hostClass === 'read' ? [] : sqliteReviewReasons(statement);
  return {
    text,
    ...place,
    prefixUtf16: 0,
    facts: { statementClass, command, destructive: reviewReasons.length > 0 },
    ...(bind.length > 0 ? { bind } : {}),
    hostClass,
    reviewReasons
  };
}
