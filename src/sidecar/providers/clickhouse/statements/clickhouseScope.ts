/**
 * The databases a ClickHouse statement names, for the MCP database allowlist: `db.table` in a
 * table's place, SHOW and DESCRIBE forms, `dictGet` and `joinGet` names, and table functions,
 * which can reach any database and are refused. Not a hard boundary: a view reads what it names.
 */
import { unquoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import { type ClickhouseSqlToken, keywordOf, lexClickhouse } from './clickhouseTokens';

/** The table functions that read no table: they reach no database. */
const NO_TABLE_FUNCTIONS = new Set([
  'NUMBERS',
  'NUMBERS_MT',
  'ZEROS',
  'ZEROS_MT',
  'GENERATERANDOM',
  'GENERATE_SERIES',
  'GENERATESERIES',
  'VALUES',
  'NULL',
  'INPUT',
  'FORMAT'
]);

/** Words that end a `FROM` list; JOIN keeps it open, `ARRAY JOIN` closes it. */
const FROM_LIST_ENDS = new Set([
  'WHERE',
  'PREWHERE',
  'GROUP',
  'HAVING',
  'ORDER',
  'LIMIT',
  'SETTINGS',
  'FORMAT',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'WINDOW',
  'QUALIFY'
]);

/** The function forms of IN, whose second argument is a table: `in(x, db.t)`. */
const IN_FUNCTIONS = /^(GLOBAL)?(NOT)?(NULL)?IN$/;

/** A dictionary or join function: it reads the object its first argument names. */
const DICTIONARY_FUNCTIONS = /^(DICTGET|DICTHAS|DICTISIN|JOINGET)/;

/** The words a subquery's bracket can follow: a bracket after one is no call's. */
const BEFORE_SUBQUERY = new Set([
  'FROM',
  'JOIN',
  'IN',
  'AS',
  'EXISTS',
  'ALL',
  'ANY',
  'SOME',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'WITH',
  'ON',
  'AND',
  'OR',
  'NOT',
  'WHERE',
  'PREWHERE',
  'HAVING',
  'SELECT',
  'BY',
  'WHEN',
  'THEN',
  'ELSE',
  'USING'
]);

/** A SHOW statement whose first `FROM` or `IN` names a table, not a database. */
const SHOW_OF_TABLE = new Set(['COLUMNS', 'FIELDS', 'INDEX', 'INDEXES', 'INDICES', 'KEYS']);

/** A name token's name: a word or a quoted name decoded; null for any other token. */
function nameOf(token: ClickhouseSqlToken | undefined): string | null {
  return token?.kind === 'word' || token?.kind === 'quoted'
    ? unquoteClickhouseIdentifier(token.text)
    : null;
}

const isSymbol = (token: ClickhouseSqlToken | undefined, text: string) =>
  token?.kind === 'symbol' && token.text === text;

/**
 * Engines that keep their own data; any other counts as a table function, refused by an allowlist.
 */
const LOCAL_ENGINES =
  /^(?:(?:Replicated|Shared)?[A-Za-z]*MergeTree|Memory|Log|TinyLog|StripeLog|Null|Set|Join|Atomic|Ordinary)$/;

/** Their Keeper path argument can make the table a replica of another. */
const KEEPER_ENGINES = /^(?:Replicated|Shared)/;

/** The text of a string literal with its quotes off (a dictionary's `'db.name'`). */
const stringOf = (token: ClickhouseSqlToken | undefined): string | null =>
  token?.kind === 'string' ? token.text.slice(1, -1) : null;

/** Named databases and table functions; null when the tokenizer cannot read the text. */
export function clickhouseNamedTargets(
  text: string
): { databases: string[]; tableFunctions: string[] } | null {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) return null;
  const tokens = lexed.tokens;
  // A `{name:Identifier}` value can name any database, and the text cannot show which.
  if (
    tokens.some(
      (token) =>
        token.kind === 'parameter' &&
        /:\s*Identifier\s*\}$/i.test(text.slice(token.start, token.end))
    )
  ) {
    return null;
  }
  const databases = new Set<string>();
  const tableFunctions = new Set<string>();
  const first = keywordOf(tokens[0]);
  const describing =
    first === 'SHOW' ||
    first === 'DESCRIBE' ||
    first === 'DESC' ||
    first === 'EXISTS' ||
    first === 'CHECK';

  /** The table (or table function) in a table's place at `at`. */
  const tableAt = (at: number) => {
    const name = nameOf(tokens[at]);
    if (name === null) return;
    const next = tokens[at + 1];
    if (next?.kind === 'open' && next.text === '(') {
      if (!NO_TABLE_FUNCTIONS.has(name.toUpperCase())) tableFunctions.add(name);
      return;
    }
    if (isSymbol(next, '.') && nameOf(tokens[at + 2]) !== null) databases.add(name);
  };

  /** A table in any number of brackets; a list or subquery is not one. */
  const bracketedTableAt = (at: number) => {
    let opens = 0;
    while (tokens[at + opens]?.kind === 'open' && tokens[at + opens]?.text === '(') opens++;
    const name = at + opens;
    if (nameOf(tokens[name]) === null) return;
    const end = isSymbol(tokens[name + 1], '.') ? name + 3 : name + 1;
    if (isSymbol(tokens[name + 1], '.') && nameOf(tokens[name + 2]) === null) return;
    for (let k = 0; k < opens; k++) if (tokens[end + k]?.kind !== 'close') return;
    tableAt(name);
  };

  /** The token after `IF EXISTS` or `IF NOT EXISTS` at `at`, or `at`. */
  const pastIfExists = (at: number) => {
    if (keywordOf(tokens[at]) !== 'IF') return at;
    const next = keywordOf(tokens[at + 1]) === 'NOT' ? at + 2 : at + 1;
    return keywordOf(tokens[next]) === 'EXISTS' ? next + 1 : at;
  };

  /** The token ends an operand, so a following `IN` is the operator. */
  const endsOperand = (at: number) => {
    const token = tokens[at];
    if (token === undefined) return false;
    if (token.kind === 'word') return !BEFORE_SUBQUERY.has(keywordOf(token) ?? '');
    return (
      token.kind === 'quoted' ||
      token.kind === 'number' ||
      token.kind === 'string' ||
      token.kind === 'parameter' ||
      token.kind === 'close'
    );
  };

  // Per open bracket: a call's arguments, a function-form IN, or none; and the FROM list state.
  const calls: ('call' | 'in' | 'none')[] = [];
  const fromList: boolean[] = [false];
  let showFroms = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as ClickhouseSqlToken;
    const word = keywordOf(token);
    if (token.kind === 'open') {
      const before = tokens[i - 1];
      const beforeName = nameOf(before)?.toUpperCase() ?? '';
      // A bracket starting with SELECT or WITH is a subquery.
      const opensQuery =
        keywordOf(tokens[i + 1]) === 'SELECT' || keywordOf(tokens[i + 1]) === 'WITH';
      calls.push(
        token.text !== '(' || opensQuery
          ? 'none'
          : IN_FUNCTIONS.test(beforeName) && !endsOperand(i - 2)
            ? 'in'
            : before?.kind === 'quoted' ||
                (before?.kind === 'word' && !BEFORE_SUBQUERY.has(keywordOf(before) ?? ''))
              ? 'call'
              : 'none'
      );
      fromList.push(false);
      continue;
    }
    if (token.kind === 'close') {
      calls.pop();
      fromList.pop();
      continue;
    }
    const inside = calls.at(-1);
    const depth = fromList.length - 1;
    // A computed name is an unknown target, refused like a table function.
    const called = nameOf(token)?.toUpperCase() ?? '';
    if (DICTIONARY_FUNCTIONS.test(called) && tokens[i + 1]?.kind === 'open') {
      const named = stringOf(tokens[i + 2]);
      const plain = named !== null && isSymbol(tokens[i + 3], ',');
      if (!plain) tableFunctions.add(nameOf(token) as string);
      const dot = named?.indexOf('.') ?? -1;
      if (plain && named && dot > 0) databases.add(named.slice(0, dot));
      continue;
    }
    // A function-form IN's table is its second argument.
    if (inside === 'in' && isSymbol(token, ',')) {
      bracketedTableAt(i + 1);
      continue;
    }
    // The operator IN at every depth. A call after it is a plain function: the server refuses
    // `1 IN numbers(3)`.
    if (word === 'IN' && first !== 'SHOW') {
      const next = tokens[i + 1];
      const call =
        nameOf(next) !== null && tokens[i + 2]?.kind === 'open' && tokens[i + 2]?.text === '(';
      if (next?.kind === 'open' && next.text === '(') bracketedTableAt(i + 1);
      else if (!call) tableAt(i + 1);
      continue;
    }
    if (inside === 'call' || inside === 'in') continue;
    if (word === 'FROM' || (word === 'JOIN' && keywordOf(tokens[i - 1]) !== 'ARRAY')) {
      if (first === 'SHOW') {
        // SHOW TABLES FROM db; SHOW COLUMNS FROM t FROM db names its table first.
        showFroms += 1;
        const ofTable = SHOW_OF_TABLE.has(keywordOf(tokens[1]) ?? '') && showFroms === 1;
        const name = nameOf(tokens[i + 1]);
        if (name !== null && !ofTable && !isSymbol(tokens[i + 2], '.')) databases.add(name);
      }
      tableAt(i + 1);
      fromList[depth] = true;
      continue;
    }
    if (word === 'JOIN') {
      // ARRAY JOIN: the commas after it list arrays.
      fromList[depth] = false;
      continue;
    }
    if (word === 'IN' && first === 'SHOW') {
      const name = nameOf(tokens[i + 1]);
      if (name !== null && !isSymbol(tokens[i + 2], '.')) databases.add(name);
      continue;
    }
    // A table engine that names another table or a source, with or without `=`.
    if (word === 'ENGINE') {
      const at = isSymbol(tokens[i + 1], '=') ? i + 2 : i + 1;
      const engine = nameOf(tokens[at]);
      const withArguments =
        tokens[at + 1]?.kind === 'open' &&
        tokens[at + 1]?.text === '(' &&
        tokens[at + 2]?.text !== ')';
      if (
        engine !== null &&
        (!LOCAL_ENGINES.test(engine) || (KEEPER_ENGINES.test(engine) && withArguments))
      ) {
        tableFunctions.add(engine);
      }
      continue;
    }
    // Each table of a DROP list, `DROP TABLE a.x, b.y`.
    if (isSymbol(token, ',') && first === 'DROP' && depth === 0) {
      tableAt(i + 1);
      continue;
    }
    // The table of a lightweight UPDATE, `UPDATE db.t SET ...`.
    if (word === 'UPDATE' && i === 0) {
      tableAt(1);
      continue;
    }
    // CREATE TABLE t AS db.other copies another table's columns.
    const after = keywordOf(tokens[i + 1]);
    if (word === 'AS' && first === 'CREATE' && after !== 'SELECT' && after !== 'WITH') {
      tableAt(i + 1);
    }
    // Each pair of RENAME TABLE a TO b, c TO d; the new name of RENAME DATABASE a TO b.
    if (isSymbol(token, ',') && first === 'RENAME') {
      tableAt(i + 1);
      continue;
    }
    if (word === 'TO' && first === 'RENAME' && keywordOf(tokens[1]) === 'DATABASE') {
      const name = nameOf(tokens[i + 1]);
      if (name !== null) databases.add(name);
      continue;
    }
    // A table after IN, TABLE and INTO, and the DDL forms the classifier allows.
    if (
      word === 'TABLE' ||
      word === 'TABLES' ||
      word === 'INTO' ||
      word === 'TRUNCATE' ||
      word === 'VIEW' ||
      word === 'DICTIONARY' ||
      (word === 'TO' && (first === 'RENAME' || first === 'CREATE')) ||
      (word === 'AND' && first === 'EXCHANGE')
    ) {
      tableAt(pastIfExists(i + 1));
      continue;
    }
    // A database's own name: DROP, CREATE, SHOW CREATE and RENAME DATABASE.
    if (word === 'DATABASE' && first !== 'SHOW') {
      const at = pastIfExists(i + 1);
      const name = nameOf(tokens[at]);
      if (name !== null && !isSymbol(tokens[at + 1], '.')) databases.add(name);
      continue;
    }
    if (word !== null && FROM_LIST_ENDS.has(word)) fromList[depth] = false;
    if (isSymbol(token, ',') && fromList[depth]) tableAt(i + 1);
    if (
      describing &&
      nameOf(token) !== null &&
      isSymbol(tokens[i + 1], '.') &&
      nameOf(tokens[i + 2]) !== null
    ) {
      databases.add(nameOf(token) as string);
    }
  }
  return { databases: [...databases], tableFunctions: [...tableFunctions] };
}

/** The system tables that hold the queries of every database. */
const SERVER_WIDE_TABLES = new Set(['processes', 'query_log', 'query_thread_log', 'text_log']);

/**
 * A read that sees every database's queries (`system.processes`, the query logs, `SHOW
 * PROCESSLIST`), or null. An assistant runs it only with access to every database.
 */
export function clickhouseServerWideRead(text: string, database: string): string | null {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) return null;
  const tokens = lexed.tokens;
  if (keywordOf(tokens[0]) === 'SHOW' && keywordOf(tokens[1]) === 'PROCESSLIST') {
    return 'SHOW PROCESSLIST';
  }
  for (let i = 0; i < tokens.length; i++) {
    const name = nameOf(tokens[i]);
    if (name === null || !SERVER_WIDE_TABLES.has(name)) continue;
    const qualified = isSymbol(tokens[i - 1], '.');
    if (qualified ? nameOf(tokens[i - 2]) === 'system' : database === 'system') {
      return `system.${name}`;
    }
  }
  return null;
}
