/**
 * ClickHouse's redaction of a statement before the activity log keeps it. ClickHouse takes
 * credentials where PostgreSQL's rules (`redactSqlText`) do not look: string arguments of a table
 * function or engine that reaches another server (`mysql(...)`, `s3(...)`, `remote(...)`,
 * `url(...)`), strings after `IDENTIFIED ... BY`/`SALT` or `PASSWORD`, a `password = '...'`
 * setting, and a URL's `user:password@`. The rules read tokens, so strings in comments and quoted
 * names stay; unreadable text loses every string literal. An error that echoes the statement is
 * prose, so the log hides each secret its request held instead (`clickhouseSecrets`,
 * `hideSecrets`).
 */
import { unquoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import { REDACTED } from '@shared/query/queryRedaction';
import { redactSqlText } from '../../postgresql/contract/postgresqlRedaction';
import { type ClickhouseSqlToken, keywordOf, lexClickhouse } from './clickhouseTokens';

const REDACTED_STRING = `'${REDACTED}'`;

/**
 * Table functions, engines and clauses whose string arguments can hold a user, a key or a
 * password, by the start of the name, so a family's later members (`icebergS3`, `paimonAzure`,
 * `S3Queue`, `azureQueue`, a `...Cluster` form) count too. `HEADERS` is an HTTP source's headers.
 */
const CREDENTIAL_CALL =
  /^(MYSQL|POSTGRES|MONGO|REDIS|S3|GCS|COSN|OSS|URL|REMOTE|AZURE|HDFS|JDBC|ODBC|SQLITE|MATERIALIZED(MYSQL|POSTGRES)|DELTALAKE|ICEBERG|HUDI|PAIMON|BIGQUERY|ARROWFLIGHT|NATS|RABBITMQ|KAFKA|YTSAURUS|HEADERS)/;

/**
 * The table functions that take no credential: any other function in a table's place (after
 * `FROM`, `JOIN`, `ENGINE =` or `FUNCTION`) has its strings blanked, so a family the list above
 * does not know yet is blanked too.
 */
const SAFE_TABLE_FUNCTIONS = new Set([
  'NUMBERS',
  'NUMBERS_MT',
  'ZEROS',
  'ZEROS_MT',
  'GENERATERANDOM',
  'GENERATE_SERIES',
  'GENERATESERIES',
  'VALUES',
  'NULL',
  'VIEW',
  'MERGE',
  'INPUT',
  'FORMAT',
  'FILE',
  'CLUSTER',
  'CLUSTERALLREPLICAS',
  'DICTIONARY',
  'LOOP',
  'MERGETREEINDEX',
  'MERGETREEPARTS'
]);

/** The name of a call's function or engine, in capitals: a word, or a quoted name decoded. */
function callNameOf(token: ClickhouseSqlToken | undefined): string {
  if (token?.kind === 'quoted') {
    return (unquoteClickhouseIdentifier(token.text) ?? '').toUpperCase();
  }
  return keywordOf(token) ?? '';
}

/**
 * The token at `at` is in a table's place: after `FROM`, `JOIN`, `FUNCTION`, `ENGINE` with or
 * with no `=`, or `AS` (`CREATE TABLE t AS remote(...)`). A comma of a FROM list is the caller's.
 */
function inTablePlace(tokens: readonly ClickhouseSqlToken[], at: number): boolean {
  const before = keywordOf(tokens[at - 1]);
  if (
    before === 'FROM' ||
    before === 'JOIN' ||
    before === 'FUNCTION' ||
    before === 'ENGINE' ||
    before === 'AS'
  ) {
    return true;
  }
  const equals = tokens[at - 1];
  return equals?.kind === 'symbol' && equals.text === '=' && keywordOf(tokens[at - 2]) === 'ENGINE';
}

/** The words that end a FROM list: after one, a comma is no table's place. */
const FROM_LIST_ENDS =
  /^(WHERE|PREWHERE|GROUP|HAVING|ORDER|LIMIT|SETTINGS|FORMAT|UNION|EXCEPT|INTERSECT|WINDOW|QUALIFY|ON|USING)$/;

/**
 * A setting or a source key whose value is a secret (`password = '...'`, `SECRET_ACCESS_KEY
 * '...'`, a named collection's `account_key` or `connection_string`).
 */
const SECRET_KEY =
  /pass(word)?|secret|token|access_key|private_key|account_key|connection_string|credential/i;

/** A URL's `user:password@` or `user@`. */
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]*@/gi;

/** Every string literal of a text the tokenizer cannot read: its secrets cannot be found. */
const ANY_STRING = /'(?:[^'\\]|\\.|'')*'?/gs;

/** The tokens of a text and the indexes of the string tokens that hold a secret. */
function secretStrings(text: string): { tokens: ClickhouseSqlToken[]; blank: Set<number> } | null {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) return null;
  const tokens = lexed.tokens;
  const blank = new Set<number>();
  // The stack of open brackets: whether each one is a credential call's argument list, and
  // whether a FROM list is open at each depth, where a comma puts the next call in a table's place.
  const calls: boolean[] = [];
  const fromLists: boolean[] = [false];
  let identified = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const word = keywordOf(token);
    if (word === 'IDENTIFIED') identified = true;
    if (word === 'FROM') fromLists[fromLists.length - 1] = true;
    else if (word !== null && FROM_LIST_ENDS.test(word)) fromLists[fromLists.length - 1] = false;
    if (token.kind === 'open') {
      const name = callNameOf(tokens[i - 1]);
      const afterComma =
        tokens[i - 2]?.kind === 'symbol' &&
        tokens[i - 2]?.text === ',' &&
        fromLists[fromLists.length - 1] === true;
      calls.push(
        token.text === '(' &&
          name !== '' &&
          (CREDENTIAL_CALL.test(name) ||
            ((inTablePlace(tokens, i - 1) || afterComma) && !SAFE_TABLE_FUNCTIONS.has(name)))
      );
      fromLists.push(false);
      continue;
    }
    if (token.kind === 'close') {
      calls.pop();
      fromLists.pop();
      continue;
    }
    if (token.kind !== 'string') continue;
    // Each `BY '...'` and `SALT '...'` after an `IDENTIFIED`: one method or several.
    const before = keywordOf(tokens[i - 1]);
    const identifiedBy = identified && (before === 'BY' || before === 'SALT');
    const keyBefore =
      tokens[i - 1]?.kind === 'symbol' && tokens[i - 1]?.text === '='
        ? tokens[i - 2]?.text
        : tokens[i - 1]?.kind === 'word'
          ? tokens[i - 1]?.text
          : undefined;
    if (
      calls.includes(true) ||
      identifiedBy ||
      (keyBefore !== undefined && SECRET_KEY.test(keyBefore))
    ) {
      blank.add(i);
    }
  }
  return { tokens, blank };
}

/** The escapes of a ClickHouse string literal (`readAnyQuotedString`). */
const STRING_ESCAPES: Record<string, string> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  '0': '\0'
};

/** The text of a string literal with its quotes off and its escapes read (`\xHH` too). */
function stringValue(literal: string): string {
  return literal
    .slice(1, -1)
    .replace(/\\x([0-9a-fA-F]{2})|\\(.)|''/gs, (_match, hex, escaped) =>
      hex !== undefined
        ? String.fromCharCode(Number.parseInt(hex, 16))
        : escaped !== undefined
          ? (STRING_ESCAPES[escaped] ?? escaped)
          : "'"
    );
}

/**
 * The secret values a statement holds, as the request's text writes them and as they read: the
 * strings `redactClickhouseText` blanks and a URL's user information. Null for a text the
 * tokenizer cannot read: its secrets are not known. Values of fewer than two characters are left
 * out: hiding one letter would hide the error.
 */
export function clickhouseSecrets(text: string): string[] | null {
  const found = secretStrings(text);
  if (!found) return null;
  const out = new Set<string>();
  for (const [i, token] of found.tokens.entries()) {
    if (token.kind !== 'string') continue;
    if (found.blank.has(i)) {
      out.add(token.text.slice(1, -1));
      out.add(stringValue(token.text));
    }
    for (const match of token.text.matchAll(/[a-z][a-z0-9+.-]*:\/\/([^\s/@'"]*)@/gi)) {
      if (!match[1]) continue;
      out.add(match[1]);
      // The password alone, which an error can quote apart from its user.
      const password = match[1].slice(match[1].indexOf(':') + 1);
      if (match[1].includes(':') && password !== '') out.add(password);
    }
  }
  return [...out].filter((value) => value.length >= 2);
}

export function redactClickhouseText(text: string): string {
  const found = secretStrings(text);
  if (!found) return redactSqlText(text).replace(ANY_STRING, REDACTED_STRING);
  return redactSqlText(blanked(text, found));
}

/** `text` with the found secret strings blanked and each URL's user information hidden. */
function blanked(
  text: string,
  { tokens, blank }: { tokens: ClickhouseSqlToken[]; blank: Set<number> }
): string {
  let out = '';
  let at = 0;
  for (const [i, token] of tokens.entries()) {
    if (token.kind !== 'string') continue;
    out += text.slice(at, token.start);
    out += blank.has(i) ? REDACTED_STRING : token.text.replace(URL_USERINFO, `$1${REDACTED}@`);
    at = token.end;
  }
  return out + text.slice(at);
}

/**
 * The credentials of a code whose engine the caller does not know, such as an assistant's draft
 * in the AI Access trail: ClickHouse's credential strings and a URL's user information, when the
 * text reads as ClickHouse tokens; any other text as it is, so a MongoDB script keeps its strings.
 */
export function redactCredentialStrings(text: string): string {
  const found = secretStrings(text);
  if (found) return blanked(text, found);
  // A string, quoted name or comment with no end, as in an unfinished draft: the part before it
  // as above, and the rest hidden, so a credential written before an unfinished string never stays.
  const lexed = lexClickhouse(text);
  const at = lexed.ok ? text.length : lexed.at;
  const head = text.slice(0, at);
  const headFound = secretStrings(head);
  return (headFound ? blanked(head, headFound) : head) + (at < text.length ? REDACTED_STRING : '');
}
