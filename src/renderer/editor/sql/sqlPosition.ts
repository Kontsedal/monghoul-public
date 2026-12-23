/**
 * Where the word at the caret stands in its clause: the kind of the token
 * before it. The keywords the list offers depend on it (`sqlKeywords.ts`): after `FROM orders` the
 * next word is WHERE or JOIN, never a column. Pure.
 */
import { keywordOf, type SqlToken } from '@shared/providers/sql/sqlTokens';

type SqlPrevious =
  /** No token before the word in its statement. */
  | 'start'
  /** A name, an alias, a number, a string, `*` or a closing bracket: an expression ended. */
  | 'operand'
  /** `=`, `<`, `+`, `||` and the like. */
  | 'operator'
  | 'comma'
  | 'open'
  | 'keyword'
  | 'dot';

export interface SqlPosition {
  previous: SqlPrevious;
  /** The keyword before the word, upper case, or null. */
  previousWord: string | null;
  /** The keyword before that one, for a word of two (`IS NOT |`). */
  wordBefore: string | null;
  /** A CASE before the caret, at its bracket depth, has no END yet. */
  inCase: boolean;
  /** The statement's verb: SELECT, INSERT, UPDATE, DELETE, MERGE or ALTER. */
  verb: string | null;
  /** The token before the token before the word: `,` or `.` there, as text. */
  secondText: string | null;
}

/**
 * The words the position reads as keywords. A name spelled as one of them reads as a keyword too;
 * the list then offers the operands, which costs a click, not a wrong word.
 */
const KEYWORDS = new Set(
  (
    'SELECT FROM WHERE PREWHERE AND OR NOT IN IS NULL AS ON JOIN INNER LEFT RIGHT FULL OUTER ' +
    'CROSS NATURAL USING GROUP BY ORDER HAVING LIMIT OFFSET FETCH DISTINCT ALL UNION INTERSECT ' +
    'EXCEPT WITH RECURSIVE CASE WHEN THEN ELSE END LIKE ILIKE SIMILAR BETWEEN EXISTS ANY SOME ' +
    'ASC DESC NULLS FIRST LAST TRUE FALSE LATERAL WINDOW OVER PARTITION VALUES SET UPDATE ' +
    'DELETE INSERT INTO RETURNING FINAL SAMPLE ARRAY GLOBAL QUALIFY ROLLUP CUBE TOTALS FILL ' +
    'EXPLAIN SHOW DESCRIBE TABLE ONLY DEFAULT CONFLICT DO NOTHING ' +
    // A word after which an operand comes: the names must stay in the list.
    'TO ESCAPE AT ZONE OVERLAPS COLLATE INTERVAL NATURAL MERGE ALTER USING'
  ).split(' ')
);

/** The words that start a statement. */
const VERBS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'ALTER']);

/** Keywords that are values: after one, an expression has ended. */
const VALUE_WORDS = new Set(['NULL', 'TRUE', 'FALSE', 'END']);

/** The position of the word that starts at `wordStart`, from the statement's code tokens. */
export function positionAt(
  tokens: readonly SqlToken[],
  wordStart: number,
  statementStart: number
): SqlPosition {
  const before: SqlToken[] = [];
  for (const token of tokens) {
    if (token.end > wordStart) break;
    if (token.start >= statementStart && token.kind !== 'comment') before.push(token);
  }
  const last = before[before.length - 1];
  const previousWord = keywordOf(last);
  const second = before[before.length - 2];
  const wordBefore = keywordOf(second);
  // An open CASE at the caret's bracket depth.
  let depth = 0;
  let cases = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const token = before[i] as SqlToken;
    if (token.kind === 'close') depth++;
    else if (token.kind === 'open') {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0) {
      const word = keywordOf(token);
      if (word === 'END') cases--;
      else if (word === 'CASE') cases++;
    }
  }
  const inCase = cases > 0;
  // The statement's verb: its first word of these at the top level.
  let verb: string | null = null;
  let level = 0;
  for (const token of before) {
    if (token.kind === 'open') level++;
    else if (token.kind === 'close') level--;
    else if (level === 0) {
      const word = keywordOf(token);
      if (word !== null && VERBS.has(word)) {
        verb = word;
        break;
      }
    }
  }
  const base = {
    verb,
    secondText: second ? second.text : null,
    previousWord: previousWord !== null && KEYWORDS.has(previousWord) ? previousWord : null,
    wordBefore: wordBefore !== null && KEYWORDS.has(wordBefore) ? wordBefore : null,
    inCase
  };
  if (!last) return { previous: 'start', ...base };
  if (last.kind === 'symbol') {
    if (last.text === ',') return { previous: 'comma', ...base };
    if (last.text === '.') return { previous: 'dot', ...base };
    if (last.text === ';') return { previous: 'start', ...base };
    // `SELECT *`, `t.*`, `count(*)`: a star is the operand there.
    if (
      last.text === '*' &&
      (keywordOf(second) === 'SELECT' ||
        second?.text === ',' ||
        second?.text === '.' ||
        second?.kind === 'open')
    ) {
      return { previous: 'operand', ...base };
    }
    return { previous: 'operator', ...base };
  }
  if (last.kind === 'open') return { previous: 'open', ...base };
  // `SELECT DISTINCT ON (id) |`: the bracket ends the DISTINCT ON prefix, and the select list's
  // first item comes next, as after DISTINCT.
  if (last.kind === 'close') {
    let depth = 0;
    for (let i = before.length - 1; i >= 0; i--) {
      const token = before[i] as SqlToken;
      if (token.kind === 'close') depth++;
      else if (token.kind === 'open' && --depth === 0) {
        if (keywordOf(before[i - 1]) === 'ON' && keywordOf(before[i - 2]) === 'DISTINCT') {
          return { ...base, previous: 'keyword', previousWord: 'DISTINCT', wordBefore: 'SELECT' };
        }
        break;
      }
    }
  }
  // A value word and CASE's END end an expression: `IS NULL |`, `= TRUE |`, `END |`.
  if (last.kind === 'word' && base.previousWord !== null && !VALUE_WORDS.has(base.previousWord)) {
    return { previous: 'keyword', ...base };
  }
  return { previous: 'operand', ...base };
}
