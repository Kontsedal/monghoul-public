/**
 * The class of one ClickHouse statement, from its tokens. Clauses the app owns (query parameters,
 * `INTO OUTFILE`, `ON CLUSTER`, a read's `FORMAT`, a write's `SETTINGS`) refuse it before any
 * request. Reads run with `readonly = 2`, so the server has the last word.
 */

import type { ClickhouseReviewReason } from '@shared/providers/clickhouse/clickhouseReviewReasons';
import { deniedReadSetting } from '@shared/providers/clickhouse/clickhouseSettingsPolicy';
import type { SqlStatementClass } from '@shared/providers/sql/sqlAnalysis';
import { readSettingsClauses, settingsClauseAt } from './clickhouseSettingsClause';
import { type ClickhouseSqlToken, keywordOf } from './clickhouseTokens';

/** Why the allowlist refuses a ClickHouse statement. */
type ClickhouseRefusalReason =
  | 'into-outfile'
  | 'format-clause'
  | 'settings-clause'
  | 'settings-denied'
  | 'settings-unreadable'
  | 'on-cluster'
  | 'inline-data'
  | 'session-setting'
  | 'use-database'
  | 'system'
  | 'kill'
  | 'access-control'
  | 'backup'
  | 'attach-detach'
  | 'temporary-table'
  | 'unlisted-alter'
  | 'unlisted-statement';

export interface ClickhouseClassification {
  command: string;
  statementClass: SqlStatementClass;
  allowed: boolean;
  /** DROP, TRUNCATE, mutations, constant DELETE or UPDATE, and other changes that can lose data. */
  requiresDestructiveReview: boolean;
  /** Why a write needs the review, for the confirm; empty for every other write. */
  reviewReasons?: ClickhouseReviewReason[];
  /**
   * Commits in parts (INSERT ... SELECT, CREATE ... AS SELECT, RENAME or DROP lists), so an error
   * never means "nothing changed".
   */
  inParts?: true;
  reasonCode?: ClickhouseRefusalReason;
  /** The refusal as the editor's marker and the Run show it. */
  reason?: string;
}

const doesNotRun = (command: string) => `${command} does not run in Monghoul.`;

const REASON_TEXTS: Record<ClickhouseRefusalReason, (command: string) => string> = {
  'into-outfile': () => 'INTO OUTFILE does not run in Monghoul. Use Export to save a result.',
  'format-clause': () =>
    'Monghoul reads every result in one format and shows it in the grid. Remove the FORMAT clause, and use Export to save a result in another format.',
  'settings-clause': () =>
    'Monghoul sets the time limit and the read-only mode. Remove the SETTINGS clause.',
  // The policy's text names the setting; this one is the fallback.
  'settings-denied': () => 'Monghoul sets this setting. Remove it from SETTINGS.',
  // A read's clause this reader does not know.
  'settings-unreadable': () =>
    'Monghoul cannot read this SETTINGS clause. Write each setting as name = value, with commas between them.',
  'on-cluster': () =>
    'ON CLUSTER does not run in Monghoul. A statement runs on the server of the connection only.',
  'inline-data': () =>
    'INSERT with FORMAT and inline data does not run in Monghoul. Use INSERT ... VALUES or INSERT ... SELECT.',
  'session-setting': (command) =>
    `${command} does not run in Monghoul, because each run has no session.`,
  'use-database': (command) => `${doesNotRun(command)} Choose the database in the toolbar.`,
  system: doesNotRun,
  kill: (command) => `${doesNotRun(command)} Use Stop to stop a query.`,
  'access-control': doesNotRun,
  backup: doesNotRun,
  'attach-detach': doesNotRun,
  'temporary-table': (command) =>
    `${command} does not run in Monghoul, because a temporary table needs a session.`,
  'unlisted-alter': () =>
    'This ALTER TABLE does not run in Monghoul. It runs UPDATE, DELETE, ADD INDEX, MATERIALIZE INDEX, and ADD, DROP, MODIFY, RENAME or COMMENT COLUMN.',
  'unlisted-statement': doesNotRun
};

/** The objects of access control: users, roles, quotas, row policies and settings profiles. */
const ACCESS_OBJECTS = new Set(['USER', 'ROLE', 'QUOTA', 'ROW', 'POLICY', 'SETTINGS', 'PROFILE']);

/** The statements that can carry `ON CLUSTER` before their action. */
const CLUSTER_STATEMENTS = new Set([
  'DELETE',
  'UPDATE',
  'ALTER',
  'CREATE',
  'DROP',
  'TRUNCATE',
  'RENAME',
  'EXCHANGE',
  'OPTIMIZE'
]);

/**
 * MODIFY COLUMN changes that lose no data. A type is lossy; FIRST and AFTER count as one, since
 * 26.3 and 26.8 read `MODIFY COLUMN x FIRST` as the type FIRST.
 */
const SAFE_MODIFY = new Set(['COMMENT', 'CODEC', 'REMOVE', 'DEFAULT', 'MODIFY', 'RESET']);

/** Lossy anywhere in a MODIFY COLUMN, also after a safe first word. */
const LOSSY_MODIFY = new Set(['TTL', 'ALIAS', 'MATERIALIZED', 'EPHEMERAL']);

/** The column changes an ALTER TABLE may run. */
const COLUMN_VERBS = new Set(['ADD', 'DROP', 'MODIFY', 'RENAME', 'COMMENT']);

/** The words of a constant condition: `WHERE 1`, `WHERE true`, `WHERE 1 = 1`. */
const CONSTANT_WORDS = new Set(['TRUE', 'FALSE', 'NULL', 'NOT', 'AND', 'OR', 'IS']);

/** A word before which `FORMAT` is a name, not the FORMAT clause: `ORDER BY format`. */
const NAME_CONTEXT = new Set([
  'SELECT',
  'DISTINCT',
  'BY',
  'AS',
  'WHERE',
  'PREWHERE',
  'HAVING',
  'AND',
  'OR',
  'NOT',
  'ON',
  'USING',
  'FROM',
  'JOIN',
  'WHEN',
  'THEN',
  'ELSE',
  'CASE',
  'IN',
  'IS',
  'LIKE',
  'ILIKE',
  'BETWEEN',
  'LIMIT',
  'OFFSET',
  'QUALIFY',
  'INTERVAL',
  'WITH',
  'TOP',
  'ARRAY',
  'GLOBAL'
]);

const read = (command: string): ClickhouseClassification => ({
  command,
  statementClass: 'read',
  allowed: true,
  requiresDestructiveReview: false
});

const write = (
  command: string,
  statementClass: 'dml' | 'ddl',
  reviewReasons: ClickhouseReviewReason[] = [],
  inParts = false
): ClickhouseClassification => ({
  command,
  statementClass,
  allowed: true,
  requiresDestructiveReview: reviewReasons.length > 0,
  reviewReasons,
  ...(inParts ? { inParts: true as const } : {})
});

/** Whether a top-level comma follows `at`: a list of objects (RENAME pairs, a DROP list). */
const listsObjects = (top: readonly ClickhouseSqlToken[], at: number) =>
  top.slice(at).some((t) => t.kind === 'symbol' && t.text === ',');

function refused(command: string, reasonCode: ClickhouseRefusalReason): ClickhouseClassification {
  return {
    command,
    statementClass: 'unsupported',
    allowed: false,
    requiresDestructiveReview: false,
    reasonCode,
    reason: REASON_TEXTS[reasonCode](command)
  };
}

/** The tokens outside every bracket; an open and its close are in it. */
function topLevel(tokens: readonly ClickhouseSqlToken[]): ClickhouseSqlToken[] {
  const top: ClickhouseSqlToken[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'close') depth = Math.max(0, depth - 1);
    if (depth === 0) top.push(token);
    if (token.kind === 'open') depth++;
  }
  return top;
}

const isName = (token: ClickhouseSqlToken | undefined) =>
  token?.kind === 'word' || token?.kind === 'quoted';

/** The index after a name at `at`: `name` or `database.name`. */
function afterName(top: readonly ClickhouseSqlToken[], at: number): number {
  if (!isName(top[at])) return at;
  if (top[at + 1]?.kind === 'symbol' && top[at + 1]!.text === '.' && isName(top[at + 2])) {
    return at + 3;
  }
  return at + 1;
}

/** The index after `IF EXISTS` or `IF NOT EXISTS` at `at`, or `at`. */
function afterIf(top: readonly ClickhouseSqlToken[], at: number): number {
  if (keywordOf(top[at]) !== 'IF') return at;
  return keywordOf(top[at + 1]) === 'NOT' ? at + 3 : at + 2;
}

/** `INTO OUTFILE`; `INSERT INTO outfile` names a table. */
function hasIntoOutfile(tokens: readonly ClickhouseSqlToken[]): boolean {
  return tokens.some(
    (t, i) =>
      keywordOf(t) === 'INTO' &&
      keywordOf(tokens[i + 1]) === 'OUTFILE' &&
      keywordOf(tokens[i - 1]) !== 'INSERT'
  );
}

/** `ON CLUSTER name`; `ON cluster.x = b.x` is a join on a table named `cluster`. */
function hasOnCluster(top: readonly ClickhouseSqlToken[]): boolean {
  return top.some(
    (t, i) =>
      keywordOf(t) === 'ON' &&
      keywordOf(top[i + 1]) === 'CLUSTER' &&
      !(top[i + 2]?.kind === 'symbol' && top[i + 2]!.text === '.')
  );
}

/** Whether `FORMAT` at `i` starts a FORMAT clause: a format name after an expression. */
function formatAt(top: readonly ClickhouseSqlToken[], i: number): boolean {
  if (keywordOf(top[i]) !== 'FORMAT' || i === 0) return false;
  const before = top[i - 1]!;
  if (!isName(top[i + 1])) return false;
  if (before.kind === 'open' || (before.kind === 'symbol' && before.text !== '*')) return false;
  return !NAME_CONTEXT.has(keywordOf(before) ?? '');
}

/** A trailing `FORMAT name`; `ORDER BY format` and `SELECT format, x` name a column. */
function hasFormatClause(top: readonly ClickhouseSqlToken[]): boolean {
  return top.some((_, i) => {
    const after = top[i + 2];
    return formatAt(top, i) && (!after || keywordOf(after) === 'SETTINGS');
  });
}

/** A SETTINGS clause at any depth, since a subquery's settings count too. Pass every token. */
function hasSettingsClause(tokens: readonly ClickhouseSqlToken[]): boolean {
  return tokens.some((_, i) => settingsClauseAt(tokens, i));
}

/**
 * The refusal of a read's SETTINGS, or null: an unparsed clause or a name the app keeps refuses.
 */
function readSettingsRefusal(
  command: string,
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseClassification | null {
  const { names, unreadable } = readSettingsClauses(tokens);
  if (unreadable) return refused(command, 'settings-unreadable');
  for (const name of names) {
    const reason = deniedReadSetting(name);
    if (reason) return { ...refused(command, 'settings-denied'), reason };
  }
  return null;
}

/** Every word is a constant or a call name and nothing is quoted, as in `toUInt8(1)`. */
function namesNoColumn(tokens: readonly ClickhouseSqlToken[]): boolean {
  return tokens.every((t, i) => {
    if (t.kind === 'quoted') return false;
    if (t.kind !== 'word') return true;
    const next = tokens[i + 1];
    return CONSTANT_WORDS.has(t.text.toUpperCase()) || (next?.kind === 'open' && next.text === '(');
  });
}

/** The parts of a condition between its top-level `word`s (`OR`, `AND`). */
function splitAt(tokens: readonly ClickhouseSqlToken[], word: string): ClickhouseSqlToken[][] {
  const parts: ClickhouseSqlToken[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth = Math.max(0, depth - 1);
    if (depth === 0 && keywordOf(token) === word) parts.push([]);
    else parts[parts.length - 1]!.push(token);
  }
  return parts;
}

/** The tokens inside one bracket pair that holds the whole part, or null. */
function inBrackets(part: readonly ClickhouseSqlToken[]): ClickhouseSqlToken[] | null {
  if (part[0]?.kind !== 'open' || part[part.length - 1]?.kind !== 'close') return null;
  let depth = 0;
  for (const [i, token] of part.entries()) {
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth--;
    if (depth === 0 && i < part.length - 1) return null;
  }
  return part.slice(1, -1);
}

/** The comparisons that hold for every row when both sides are the same: `n = n`, `n >= n`. */
const SELF_TRUE = new Set(['=', '==', '>=', '<=']);

/** A comparison of an expression with itself, such as `n = n`. */
function comparesItself(part: readonly ClickhouseSqlToken[]): boolean {
  let depth = 0;
  for (let i = 0; i < part.length; i++) {
    const token = part[i]!;
    if (token.kind === 'open') depth++;
    if (token.kind === 'close') depth--;
    if (depth !== 0 || token.kind !== 'symbol' || !'=<>!'.includes(token.text)) continue;
    // `>=` is two symbol tokens with no space between them.
    let end = i + 1;
    while (part[end]?.kind === 'symbol' && part[end]!.start === part[end - 1]!.end) end++;
    const operator = part
      .slice(i, end)
      .map((t) => t.text)
      .join('');
    const left = part.slice(0, i);
    const right = part.slice(end);
    return (
      SELF_TRUE.has(operator) &&
      left.length > 0 &&
      left.length === right.length &&
      left.every((t, k) => t.kind === right[k]!.kind && t.text === right[k]!.text)
    );
  }
  return false;
}

/**
 * Row-independent: names no column, or an OR branch is constant. `WHERE 0` counts: safe to review.
 */
function isConstant(tokens: readonly ClickhouseSqlToken[]): boolean {
  if (namesNoColumn(tokens)) return true;
  return splitAt(tokens, 'OR').some((branch) =>
    splitAt(branch, 'AND').every((part) => {
      if (part.length === 0) return false;
      if (namesNoColumn(part) || comparesItself(part)) return true;
      const inner = inBrackets(part);
      return inner !== null && inner.length > 0 && isConstant(inner);
    })
  );
}

function insertOf(top: readonly ClickhouseSqlToken[]): ClickhouseClassification {
  if (keywordOf(top[1]) !== 'INTO') return refused('INSERT', 'unlisted-statement');
  let i = keywordOf(top[2]) === 'TABLE' ? 3 : 2;
  if (keywordOf(top[i]) === 'FUNCTION')
    return refused('INSERT INTO FUNCTION', 'unlisted-statement');
  for (i = afterName(top, i); i < top.length; i++) {
    const keyword = keywordOf(top[i]);
    if (keyword === 'VALUES') return write('INSERT', 'dml');
    if (keyword === 'SELECT' || keyword === 'WITH') {
      // `SELECT ... FROM input() FORMAT CSV` and inline data after it.
      const rest = top.slice(i);
      return rest.some((_, k) => formatAt(rest, k))
        ? refused('INSERT', 'inline-data')
        : write('INSERT', 'dml', [], true);
    }
    if (keyword === 'FORMAT') return refused('INSERT', 'inline-data');
    if (keyword === 'SETTINGS') return refused('INSERT', 'settings-clause');
    // `FROM INFILE`.
    if (keyword === 'FROM') break;
  }
  return refused('INSERT', 'unlisted-statement');
}

function deleteOf(
  top: readonly ClickhouseSqlToken[],
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseClassification {
  if (keywordOf(top[1]) !== 'FROM') return refused('DELETE', 'unlisted-statement');
  const where = top.findIndex((t, i) => i > 1 && keywordOf(t) === 'WHERE');
  const condition = where < 0 ? [] : tokens.slice(tokens.indexOf(top[where]!) + 1);
  return write('DELETE', 'dml', where < 0 || isConstant(condition) ? ['no-where'] : []);
}

/** `UPDATE [db.]t SET ... WHERE ...`; a constant WHERE changes every row. */
function updateOf(
  top: readonly ClickhouseSqlToken[],
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseClassification {
  const at = afterName(top, 1);
  if (at === 1 || keywordOf(top[at]) !== 'SET') return refused('UPDATE', 'unlisted-statement');
  const where = top.findIndex((t, i) => i > at && keywordOf(t) === 'WHERE');
  if (where < 0) return refused('UPDATE', 'unlisted-statement');
  const condition = tokens.slice(tokens.indexOf(top[where]!) + 1);
  return write('UPDATE', 'dml', isConstant(condition) ? ['no-where'] : []);
}

function alterOf(top: readonly ClickhouseSqlToken[]): ClickhouseClassification {
  const object = keywordOf(top[1]);
  if (object === 'TEMPORARY') return refused('ALTER TEMPORARY TABLE', 'temporary-table');
  if (object !== null && ACCESS_OBJECTS.has(object)) {
    return refused(`ALTER ${object}`, 'access-control');
  }
  if (object !== 'TABLE') return refused(`ALTER ${object ?? ''}`.trim(), 'unlisted-statement');
  const at = afterName(top, 2);
  const action = keywordOf(top[at]);
  // A comma after the WHERE starts a second command, which the app does not run.
  if (action === 'UPDATE' || action === 'DELETE') {
    const where = top.findIndex((t, i) => i > at && keywordOf(t) === 'WHERE');
    const second =
      where >= 0 && top.slice(where).some((t) => t.kind === 'symbol' && t.text === ',');
    if (second) return refused('ALTER TABLE', 'unlisted-alter');
    return write(`ALTER TABLE ${action}`, 'dml', ['mutation']);
  }
  // A mutation, so it must be the ALTER's only command.
  if (action === 'MATERIALIZE' && keywordOf(top[at + 1]) === 'INDEX') {
    const second = top.slice(at).some((t) => t.kind === 'symbol' && t.text === ',');
    if (second) return refused('ALTER TABLE', 'unlisted-alter');
    return write('ALTER TABLE MATERIALIZE INDEX', 'dml', ['mutation']);
  }
  const changes: ClickhouseSqlToken[][] = [[]];
  for (const token of top.slice(at)) {
    if (token.kind === 'symbol' && token.text === ',') changes.push([]);
    else changes[changes.length - 1]!.push(token);
  }
  const reasons = new Set<ClickhouseReviewReason>();
  for (const change of changes) {
    const verb = keywordOf(change[0]);
    // ADD INDEX builds for new parts only. DROP and CLEAR INDEX are refused.
    if (verb === 'ADD' && keywordOf(change[1]) === 'INDEX') continue;
    if (verb === null || !COLUMN_VERBS.has(verb) || keywordOf(change[1]) !== 'COLUMN') {
      return refused('ALTER TABLE', 'unlisted-alter');
    }
    // A dropped column loses its data.
    if (verb === 'DROP') reasons.add('drop-column');
    if (verb === 'MODIFY') {
      const name = afterIf(change, 2);
      const what = keywordOf(change[name + 1]);
      const lossyLater =
        what !== 'REMOVE' &&
        change.slice(name + 2).some((t) => LOSSY_MODIFY.has(keywordOf(t) ?? ''));
      if (change.length > name + 1 && (!(what !== null && SAFE_MODIFY.has(what)) || lossyLater)) {
        reasons.add('modify-column');
      }
    }
  }
  return write('ALTER TABLE', 'ddl', [...reasons]);
}

function createOf(
  top: readonly ClickhouseSqlToken[],
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseClassification {
  // OR REPLACE drops the object it replaces.
  const replace = keywordOf(top[1]) === 'OR' && keywordOf(top[2]) === 'REPLACE';
  const at = replace ? 3 : 1;
  const object = keywordOf(top[at]);
  if (object === 'TEMPORARY') return refused('CREATE TEMPORARY TABLE', 'temporary-table');
  const reasons: ClickhouseReviewReason[] = replace ? ['or-replace'] : [];
  // Filled from a SELECT at any depth or by POPULATE: 26.3 keeps rows of a CREATE that fails late.
  const filled = tokens.some((t) => {
    const word = keywordOf(t);
    // `CLONE AS src` copies the rows of src.
    return word === 'POPULATE' || word === 'SELECT' || word === 'CLONE';
  });
  const fillsTable = filled && object !== 'VIEW';
  if (object === 'TABLE' || object === 'VIEW' || object === 'DATABASE') {
    return write(`CREATE ${object}`, 'ddl', reasons, fillsTable);
  }
  if (object === 'MATERIALIZED' && keywordOf(top[at + 1]) === 'VIEW') {
    return write('CREATE MATERIALIZED VIEW', 'ddl', reasons, fillsTable);
  }
  if (object !== null && ACCESS_OBJECTS.has(object)) {
    return refused(`CREATE ${object}`, 'access-control');
  }
  return refused(`CREATE ${object ?? ''}`.trim(), 'unlisted-statement');
}

function dropOf(top: readonly ClickhouseSqlToken[]): ClickhouseClassification {
  const object = keywordOf(top[1]);
  if (object === 'TEMPORARY') return refused('DROP TEMPORARY TABLE', 'temporary-table');
  if (object === 'TABLE' || object === 'VIEW' || object === 'DATABASE' || object === 'DICTIONARY') {
    // DROP DATABASE drops its tables one by one, and a DROP list its objects.
    return write(`DROP ${object}`, 'ddl', ['drop'], object === 'DATABASE' || listsObjects(top, 2));
  }
  if (object !== null && ACCESS_OBJECTS.has(object)) {
    return refused(`DROP ${object}`, 'access-control');
  }
  return refused(`DROP ${object ?? ''}`.trim(), 'unlisted-statement');
}

function truncateOf(top: readonly ClickhouseSqlToken[]): ClickhouseClassification {
  const object = keywordOf(top[1]);
  if (object === 'TEMPORARY') return refused('TRUNCATE TEMPORARY TABLE', 'temporary-table');
  // These empty a whole database.
  if (object === 'ALL' || object === 'TABLES' || object === 'DATABASE') {
    return refused('TRUNCATE', 'unlisted-statement');
  }
  const at = afterIf(top, object === 'TABLE' ? 2 : 1);
  return isName(top[at])
    ? write('TRUNCATE', 'ddl', ['truncate'])
    : refused('TRUNCATE', 'unlisted-statement');
}

/** DEDUPLICATE, and FINAL CLEANUP of a ReplacingMergeTree, remove rows. */
function optimizeOf(top: readonly ClickhouseSqlToken[]): ClickhouseClassification {
  // The words after the table's name: a table can be named `cleanup`.
  const words = top.slice(afterName(top, 2)).map(keywordOf);
  const reasons: ClickhouseReviewReason[] = [];
  if (words.includes('DEDUPLICATE')) reasons.push('deduplicate');
  if (words.includes('CLEANUP')) reasons.push('cleanup');
  return write('OPTIMIZE TABLE', 'ddl', reasons);
}

/** ClickHouse reads `WITH 1 AS x INSERT INTO t SELECT x` as an INSERT. */
function withOf(top: readonly ClickhouseSqlToken[]): ClickhouseClassification {
  const at = top.findIndex((t) => keywordOf(t) === 'SELECT' || keywordOf(t) === 'INSERT');
  if (at < 0) return refused('WITH', 'unlisted-statement');
  return keywordOf(top[at]) === 'SELECT' ? read('SELECT') : insertOf(top.slice(at));
}

/** The class from the first keywords alone. */
function classOf(
  first: string,
  top: readonly ClickhouseSqlToken[],
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseClassification {
  const second = keywordOf(top[1]);
  switch (first) {
    case 'SELECT':
      return read('SELECT');
    case 'WITH':
      return withOf(top);
    case 'SHOW':
    case 'EXISTS':
    case 'EXPLAIN':
      return read(first);
    case 'DESCRIBE':
    case 'DESC':
      return read('DESCRIBE');
    case 'CHECK':
      return second === 'TABLE' ? read('CHECK TABLE') : refused('CHECK', 'unlisted-statement');
    case 'INSERT':
      return insertOf(top);
    case 'DELETE':
      return deleteOf(top, tokens);
    case 'UPDATE':
      return updateOf(top, tokens);
    case 'ALTER':
      return alterOf(top);
    case 'CREATE':
      return createOf(top, tokens);
    case 'DROP':
      return dropOf(top);
    case 'TRUNCATE':
      return truncateOf(top);
    case 'RENAME':
      // For the tree's Rename. A RENAME of several pairs is not atomic.
      return second === 'TABLE' || second === 'DICTIONARY' || second === 'DATABASE'
        ? write(`RENAME ${second}`, 'ddl', [], listsObjects(top, 2))
        : refused('RENAME', 'unlisted-statement');
    case 'EXCHANGE':
      return second === 'TABLES'
        ? write('EXCHANGE TABLES', 'ddl', ['exchange'])
        : refused('EXCHANGE', 'unlisted-statement');
    case 'OPTIMIZE':
      return second === 'TABLE' ? optimizeOf(top) : refused('OPTIMIZE', 'unlisted-statement');
    case 'SET':
      return refused('SET', 'session-setting');
    case 'USE':
      return refused('USE', 'use-database');
    case 'SYSTEM':
      return refused('SYSTEM', 'system');
    case 'KILL':
      return refused('KILL', 'kill');
    case 'GRANT':
    case 'REVOKE':
      return refused(first, 'access-control');
    case 'BACKUP':
    case 'RESTORE':
      return refused(first, 'backup');
    case 'ATTACH':
    case 'DETACH':
      return refused(first, 'attach-detach');
    default:
      return refused(first, 'unlisted-statement');
  }
}

/** The class of a statement's tokens; the tokens are not empty and hold no semicolon. */
export function classifyClickhouse(
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseClassification {
  const top = topLevel(tokens);
  const lead = tokens.find((t) => t.kind !== 'open');
  // A text of brackets only has no command of its own.
  const first = keywordOf(lead) ?? lead?.text ?? 'This statement';
  // A bracketed read, unless an INSERT follows a bracketed WITH.
  const bracketedRead =
    first === 'SELECT' || (first === 'WITH' && !tokens.some((t) => keywordOf(t) === 'INSERT'));
  const base =
    tokens[0]?.kind === 'open'
      ? bracketedRead
        ? read('SELECT')
        : refused(first, 'unlisted-statement')
      : classOf(first, top, tokens);
  if (hasIntoOutfile(tokens)) return refused(base.command, 'into-outfile');
  if (CLUSTER_STATEMENTS.has(first) && hasOnCluster(top)) {
    return refused(base.command, 'on-cluster');
  }
  if (!base.allowed) return base;
  if (base.statementClass === 'read') {
    if (hasFormatClause(top)) return refused(base.command, 'format-clause');
    const settings = readSettingsRefusal(base.command, tokens);
    if (settings) return settings;
  }
  // A write's own SETTINGS could set `mutations_sync` or the time limit; a table's are its DDL.
  if (base.statementClass === 'dml' && hasSettingsClause(tokens)) {
    return refused(base.command, 'settings-clause');
  }
  return base;
}
