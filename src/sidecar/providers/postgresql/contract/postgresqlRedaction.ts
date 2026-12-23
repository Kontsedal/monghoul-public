/**
 * Redact role passwords, `password=` and URI passwords from SQL text; loads no PostgreSQL package.
 */
import { REDACTED } from '@shared/query/queryRedaction';

/** A dollar string's opening tag (`$$`, `$tag$`), read in place with `lastIndex`. */
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/y;
/** A string's opening: `'`, `E'` or `U&'`, read in place with `lastIndex`. */
const STRING_OPEN = /(?:[eE]|[uU]&)?'/y;
/** A word: a keyword or a plain name. */
const WORD = /[A-Za-z_\u0080-￿][A-Za-z0-9_$\u0080-￿]*/y;
/** A string holding a role password statement is hidden whole. */
const NESTED_IN_QUOTES = /\bPASSWORD\b\s*(?:\/\*|--|[eE]?''|[eE]?\\'|[uU]&''|\$|%|\s'$)/i;
const NESTED_IN_DOLLARS = /\bPASSWORD\b\s*(?:\/\*|--|[eE]?'|[uU]&'|\$|%|\s+$)/i;
/** A role statement's `PASSWORD'` at a string end takes its value from a later string. */
const ROLE_PASSWORD_AT_END_IN_QUOTES = /\b(?:ROLE|USER)\b[\s\S]*\bPASSWORD'$/i;
const ROLE_PASSWORD_AT_END_IN_DOLLARS = /\b(?:ROLE|USER)\b[\s\S]*\bPASSWORD$/i;
/** Likewise when an earlier string named the ROLE or USER. */
const PASSWORD_AT_END_IN_QUOTES = /\bPASSWORD\s*'$/i;
const PASSWORD_AT_END_IN_DOLLARS = /\bPASSWORD\s*$/i;
/** A string that names a role statement's subject. */
const NAMES_ROLE = /\b(?:ROLE|USER)\b/i;

/** A string that is the word "password" alone, as a list item such as `IN ('password', 'x')`. */
const BARE_PASSWORD = /^(?:[eE]|[uU]&)?'password'$|^\$[^$]*\$password\$[^$]*\$$/i;

/** The keyword before the bracket of a value list: `k IN (...)`, `k NOT IN (...)`. */
const LIST_KEYWORD = /^in$/i;

/** Ends an item outside brackets, so a PASSWORD string joins nothing after it. */
const ENDS_ITEM =
  /^(?:FROM|WHERE|GROUP|ORDER|HAVING|LIMIT|OFFSET|UNION|INTERSECT|EXCEPT|RETURNING|INTO|AND|OR)$/i;

/** `CASE` holds its strings until `END`, like a bracket. */
type Bracket = 'list' | 'other' | 'case';

/** A string's place: open brackets, whether inside an `IN` list, and whether it starts an item. */
interface StringPlace {
  depth: number;
  inList: boolean;
  item: boolean;
}

/** A trailing PASSWORD whose value joins later; a closing bracket lifts it. */
interface PasswordMark {
  start: number;
  depth: number;
  listItem: boolean;
}

/** `join` when the value follows, `end` when the expression ended, `keep` otherwise. */
function markAfter(
  mark: PasswordMark,
  token: string,
  depth: number,
  top: Bracket | undefined
): 'join' | 'end' | 'keep' {
  if (depth > mark.depth) return 'keep';
  if (token === '||') return 'join';
  if (token === ',') {
    if (depth === 0) return 'end';
    return depth === mark.depth && top === 'list' && mark.listItem ? 'end' : 'join';
  }
  // Outside any bracket a comparison or a clause word ends the expression the string is in.
  if (depth === 0 && (/^[=<>!]/.test(token) || ENDS_ITEM.test(token))) return 'end';
  return 'keep';
}

/** `||`, or a comma inside a bracket; only in an `IN` list is the word an item alone. */
function joinsAfter(text: string, raw: string, end: number, place: StringPlace): boolean {
  const next = pastSpace(text, end);
  if (text.startsWith('||', next)) return true;
  if (place.depth === 0) return false;
  if (text[next] === ',') return !(place.inList && BARE_PASSWORD.test(raw));
  return !place.inList && place.item && (text[next] === ')' || text[next] === ']');
}

/** The literal holds a role password statement. */
function holdsPassword(raw: string, roleBefore: boolean, joined: boolean): boolean {
  const tag = stickyAt(DOLLAR_TAG, raw, 0);
  if (tag === null) {
    return (
      NESTED_IN_QUOTES.test(raw) ||
      ROLE_PASSWORD_AT_END_IN_QUOTES.test(raw) ||
      ((roleBefore || joined) && PASSWORD_AT_END_IN_QUOTES.test(raw))
    );
  }
  const closed = raw.length >= tag.length * 2 && raw.endsWith(tag);
  const body = raw.slice(tag.length, closed ? -tag.length : undefined);
  return (
    NESTED_IN_DOLLARS.test(body) ||
    ROLE_PASSWORD_AT_END_IN_DOLLARS.test(body) ||
    ((roleBefore || joined) && PASSWORD_AT_END_IN_DOLLARS.test(body))
  );
}

/** The token a sticky regex reads at `at`, or null. */
function stickyAt(regex: RegExp, text: string, at: number): string | null {
  regex.lastIndex = at;
  return regex.exec(text)?.[0] ?? null;
}

/** Null when no literal starts there; the text's length when unfinished, so nothing leaks. */
function literalEnd(text: string, at: number): number | null {
  const tag = stickyAt(DOLLAR_TAG, text, at);
  if (tag !== null) {
    const end = text.indexOf(tag, at + tag.length);
    return end === -1 ? text.length : end + tag.length;
  }
  const prefix = stickyAt(STRING_OPEN, text, at);
  if (prefix === null) return null;
  const escapes = /^[eE]/.test(prefix);
  let i = at + prefix.length;
  while (i < text.length) {
    if (escapes && text[i] === '\\') {
      i += 2;
    } else if (text[i] === "'" && text[i + 1] === "'") {
      i += 2;
    } else if (text[i] === "'") {
      return i + 1;
    } else {
      i++;
    }
  }
  return text.length;
}

/** `--` to line end, or a nested block comment; null if none starts there. */
function commentEnd(text: string, at: number): number | null {
  if (text.startsWith('--', at)) {
    const end = text.indexOf('\n', at);
    return end === -1 ? text.length : end + 1;
  }
  if (!text.startsWith('/*', at)) return null;
  let depth = 1;
  let i = at + 2;
  while (i < text.length && depth > 0) {
    if (text.startsWith('/*', i)) {
      depth++;
      i += 2;
    } else if (text.startsWith('*/', i)) {
      depth--;
      i += 2;
    } else {
      i++;
    }
  }
  return i;
}

/** The position after the spaces and comments at `at`. */
function pastSpace(text: string, at: number): number {
  let i = at;
  while (i < text.length) {
    if (/\s/.test(text[i] as string)) {
      i++;
      continue;
    }
    const end = commentEnd(text, i);
    if (end === null) return i;
    i = end;
  }
  return i;
}

/** The end of the quoted name that starts at `at` (`"a ""b"""`), or the text's length. */
function quotedNameEnd(text: string, at: number): number {
  let i = at + 1;
  while (i < text.length) {
    if (text[i] === '"' && text[i + 1] === '"') i += 2;
    else if (text[i] === '"') return i + 1;
    else i++;
  }
  return text.length;
}

/** The place of the `;` that ends the statement at `at`, past strings and comments; or the end. */
function statementEnd(text: string, at: number): number {
  let i = at;
  while (i < text.length) {
    if (text[i] === ';') return i;
    const comment = commentEnd(text, i);
    if (comment !== null) {
      i = comment;
      continue;
    }
    if (text[i] === '"') {
      i = quotedNameEnd(text, i);
      continue;
    }
    const literal = literalEnd(text, i);
    i = literal ?? i + 1;
  }
  return text.length;
}

/** One pass over the tokens; every string after the keyword counts, since adjacent strings join. */
function redactRolePasswords(text: string): string {
  let out = '';
  let from = 0;
  let i = 0;
  // An earlier string of this statement named the ROLE or USER.
  let roleBefore = false;
  // The open brackets of this statement.
  const brackets: Bracket[] = [];
  // The name just before, for an `IN (`; and whether the last token starts an item of a bracket.
  let name = '';
  let item = false;
  // A PASSWORD string whose value can still join after its expression.
  let mark: PasswordMark | null = null;
  /** Hides the rest of the statement from `start` on, and reads on after it. */
  const hideFrom = (start: number, after: number) => {
    const end = statementEnd(text, after);
    out += `${text.slice(from, start)}'${REDACTED}'`;
    from = end;
    i = end;
    roleBefore = false;
    brackets.length = 0;
    mark = null;
  };
  while (i < text.length) {
    const comment = commentEnd(text, i);
    if (comment !== null) {
      i = comment;
      continue;
    }
    if (text[i] === '"') {
      const end = quotedNameEnd(text, i);
      name = text.slice(i + 1, end - 1);
      item = false;
      i = end;
      continue;
    }
    const literal = literalEnd(text, i);
    if (literal !== null) {
      const raw = text.slice(i, literal);
      const place = { depth: brackets.length, inList: brackets.at(-1) === 'list', item };
      if (holdsPassword(raw, roleBefore, joinsAfter(text, raw, literal, place))) {
        // The value can be in this string, a later argument (`format(... PASSWORD %L, ...)`) or a
        // joined string (`'... PASSWORD ' || ...`): the rest of the statement goes.
        hideFrom(i, literal);
        continue;
      }
      if (mark === null && holdsPassword(raw, roleBefore, true)) {
        const listItem = place.inList && BARE_PASSWORD.test(raw);
        mark = { start: i, depth: place.depth, listItem };
      }
      if (NAMES_ROLE.test(raw)) roleBefore = true;
      name = '';
      item = false;
      i = literal;
      continue;
    }
    const word = stickyAt(WORD, text, i);
    if (word === null) {
      const char = text[i] as string;
      if (/\s/.test(char)) {
        i++;
        continue;
      }
      const join = text.startsWith('||', i);
      const token = join ? '||' : char;
      if (mark !== null) {
        const next = markAfter(mark, token, brackets.length, brackets.at(-1));
        if (next === 'join') {
          hideFrom(mark.start, i);
          continue;
        }
        if (next === 'end') mark = null;
      }
      if (char === ';') {
        roleBefore = false;
        brackets.length = 0;
        mark = null;
      } else if (char === '(' || char === '[') {
        brackets.push(char === '(' && LIST_KEYWORD.test(name) ? 'list' : 'other');
      } else if (char === ')' || char === ']') {
        mark = closeBracket(brackets, mark);
      }
      item = join || char === '(' || char === '[' || char === ',';
      name = '';
      i += token.length;
      continue;
    }
    if (mark !== null && markAfter(mark, word, brackets.length, brackets.at(-1)) === 'end') {
      mark = null;
    }
    const keyword = word.toUpperCase();
    if (keyword === 'CASE') brackets.push('case');
    else if (keyword === 'END' && brackets.at(-1) === 'case') mark = closeBracket(brackets, mark);
    name = word;
    item = false;
    i += word.length;
    if (keyword !== 'PASSWORD') continue;
    let at = pastSpace(text, i);
    let end = literalEnd(text, at);
    if (end === null) continue;
    out += `${text.slice(from, i)} '${REDACTED}'`;
    // Every string after the first: PostgreSQL joins them into one value.
    while (end !== null) {
      i = end;
      at = pastSpace(text, end);
      end = literalEnd(text, at);
    }
    from = i;
    mark = null;
  }
  return out + text.slice(from);
}

/** A mark goes up with its expression, but ends at an `IN` list. */
function closeBracket(brackets: Bracket[], mark: PasswordMark | null): PasswordMark | null {
  const closed = brackets.pop();
  if (mark === null || mark.depth <= brackets.length) return mark;
  return closed === 'list' ? null : { ...mark, depth: brackets.length };
}

/** `password=value` in a libpq connection string, quoted or not. */
const CONNINFO_PASSWORD = /(\bpassword\s*=\s*)('(?:[^'\\]|\\.)*'|[^\s']+)/gi;

/** The password in the authority of a PostgreSQL URI; the user name stays. */
const URI_CREDENTIALS = /\b(postgres(?:ql)?:\/\/[^\s:/'"@]+:)([^@\s'"]+)(@)/gi;

export function redactSqlText(text: string): string {
  return redactRolePasswords(text)
    .replace(CONNINFO_PASSWORD, (_match, key) => `${key}${REDACTED}`)
    .replace(URI_CREDENTIALS, (_match, prefix, _secret, at) => `${prefix}${REDACTED}${at}`);
}
