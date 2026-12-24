/**
 * A PostgreSQL step's key detail: a join's condition, a sort's keys, a group's
 * keys, a scan's index condition, else its filter. The text loses PostgreSQL's outer brackets and
 * its type casts, so `((status)::text = 'paid'::text)` reads `status = 'paid'`; the panel keeps the
 * server's text.
 */
import { firstConditionOf } from './planConditions';
import type { PlanNode } from './planModel';

/** The words that end a type of more than one word: `timestamp without time zone`. */
const TYPE_TAILS = /^ (?:without time zone|with time zone|precision|varying)\b/i;
/** A type's size: `(20)`, `(10,2)`. */
const TYPE_SIZE = /^\(\s*\d+(?:\s*,\s*\d+)?\s*\)/;
/** A name: `text`, `order_status`. */
const NAME = /^[a-z_][a-z0-9_$]*/i;
/** The keywords whose bracket is a list or a call form: `ANY (ids)`, `IN (x)`. */
const LIST_WORD = /\b(?:any|all|some|in|exists|array|values)\s*$/i;

/**
 * The bracket that follows `before` is a function's or a list's, so it stays:
 * a name character, a quote or a dot right before it (`lower(name)`, `"MyFn"(x)`, `public.f(x)`),
 * or a keyword that takes a list (`ANY (ids)`).
 */
const keepsBracket = (before: string) => /[\w$".]$/.test(before) || LIST_WORD.test(before);

/** A bracket around one name only: `(status)`. */
const ONE_NAME = /^\(([a-z_][\w.]*)\)/i;
/** What may follow a cast: the end, a bracket, a comma, an operator or a keyword. */
const AFTER_CAST =
  /^(?:$|[)\],;]|\s*$|\s*[=<>!~+\-*/|&%^@#]|\s+(?:and|or|is|in|not|like|ilike|between|collate|at|any|all)\b)/i;

/** The end of a cast's type that starts at `at`, or -1 when the shape is not known. */
function typeEnd(text: string, at: number): number {
  let i = at;
  const take = (re: RegExp) => {
    const m = re.exec(text.slice(i));
    if (!m) return false;
    i += m[0].length;
    return true;
  };
  // A quoted type, or a name, with a schema before it: `public.order_status`, `"MyType"`.
  do {
    if (text[i] === '"') {
      const close = text.indexOf('"', i + 1);
      if (close < 0) return -1;
      i = close + 1;
    } else if (!take(NAME)) return -1;
  } while (text[i] === '.' && ++i);
  // The size comes before the tail (`timestamp(3) without time zone`) or after it
  // (`character varying(20)`).
  take(TYPE_SIZE);
  take(TYPE_TAILS);
  take(TYPE_SIZE);
  while (text.startsWith('[]', i)) i += 2;
  return AFTER_CAST.test(text.slice(i)) ? i : -1;
}

/**
 * `((status)::text = 'paid'::text)` to `status = 'paid'`: each cast
 * goes, a type of more than one word included, a string literal stays whole, and a bracket around
 * one name only goes. A text of a shape this does not know, such as an unclosed string or a cast
 * to nothing, comes back as the server wrote it, never half cut.
 */
export function plainSqlCondition(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "'") {
      // A string literal, with '' as an escaped quote.
      let j = i + 1;
      for (;;) {
        const close = text.indexOf("'", j);
        if (close < 0) return text;
        if (text[close + 1] === "'") j = close + 2;
        else {
          j = close + 1;
          break;
        }
      }
      out += text.slice(i, j);
      i = j;
    } else if (c === ':' && text[i + 1] === ':') {
      const end = typeEnd(text, i + 2);
      if (end < 0) return text;
      i = end;
    } else if (c === '(' && ONE_NAME.test(text.slice(i)) && !keepsBracket(out)) {
      // A bracket around one name only, outside a string: `(status)` to `status`.
      const name = ONE_NAME.exec(text.slice(i)) as RegExpExecArray;
      out += name[1];
      i += name[0].length;
    } else {
      out += c;
      i += 1;
    }
  }
  if (!balanced(out)) return text;
  while (out.startsWith('(') && out.endsWith(')') && closesAtEnd(out)) out = out.slice(1, -1);
  return out.trim();
}

/** The brackets outside string literals of `text`, by depth: each step, and at the end. */
function depthsOf(text: string): number[] {
  const out: number[] = [];
  let depth = 0;
  let quoted = false;
  for (const c of text) {
    if (c === "'") quoted = !quoted;
    else if (!quoted && c === '(') depth += 1;
    else if (!quoted && c === ')') depth -= 1;
    out.push(depth);
  }
  return out;
}

/** Every bracket outside a string closes, and none closes before it opens. */
const balanced = (text: string) => {
  const depths = depthsOf(text);
  return depths.every((d) => d >= 0) && (depths[depths.length - 1] ?? 0) === 0;
};

/** The bracket at the start of `text` closes at its last character. */
function closesAtEnd(text: string): boolean {
  const depths = depthsOf(text);
  return depths.slice(0, -1).every((d) => d > 0) && depths[depths.length - 1] === 0;
}

export function postgresqlDetailOf(node: PlanNode): string | undefined {
  const found = firstConditionOf(node, ['join', 'sort', 'group', 'index', 'filter']);
  return found ? plainSqlCondition(found.text) : undefined;
}
