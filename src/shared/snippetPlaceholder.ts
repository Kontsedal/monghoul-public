/**
 * The collection name in snippet code.
 *
 * A snippet's stored code holds the `{{collectionName}}` placeholder, and the opened tab's code
 * holds the name. A collection name can hold a quote, a backslash, a backtick, a slash or a
 * newline, so the name goes in escaped for the place the placeholder stands. The scanner follows
 * the code's strings, template literals, comments and regular expression literals to find that
 * place. The stored template keeps its placeholder.
 *
 * Each place's escape is also inert in every other place, so a scanner that reads a snippet wrong
 * cannot let the name end its string and run:
 *
 * - In a `'`, `"` or template string, every ASCII symbol but space and `._:@#%-` gets a
 *   backslash: an identity escape there, and a syntax error in code. Line breaks and other control
 *   characters get their escapes, and `$` its backslash, so no `${` starts.
 * - In a regular expression literal, the name is escaped as a regular expression.
 * - In a comment, line breaks, `*` and `/` become spaces, so the name cannot end the comment.
 * - In code, an identifier goes in as it is, and any other name as a string literal whose
 *   characters outside `A-Z`, `a-z`, `0-9` and `_` are `\u` escapes.
 */

const COLLECTION_NAME_PLACEHOLDER = '{{collectionName}}';

/** Where the scanner is: code, one of the three strings, a regular expression, or a comment. */
type Place = 'code' | "'" | '"' | '`' | 'regex' | 'line' | 'block';

interface Frame {
  place: Place;
  /** In code: the open braces of a template's `${` expression. */
  braces: number;
  /** In code: the last character that was not white space, `''` at the start. */
  prev: string;
  /** In code: the identifier or keyword that ends at `prev`. */
  word: string;
  /** In code: white space came after `prev`. */
  gap: boolean;
  /** In a regular expression: inside a `[...]` class. */
  inClass: boolean;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const WORD_CHAR = /[\w$]/;
const SPACE = /\s/;
/** A string keeps these ASCII characters as they are; it escapes every other ASCII symbol. */
const PLAIN = /[A-Za-z0-9 ._:@#%-]/;
const REGEX_SYNTAX = /[\\^$.*+?()[\]{}|/-]/;
/** After one of these, a `/` starts a regular expression literal, not a division. */
const REGEX_AFTER_CHAR = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const REGEX_AFTER_WORD = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await'
]);

const frame = (place: Place): Frame => ({
  place,
  braces: 0,
  prev: '',
  word: '',
  gap: false,
  inClass: false
});

/** The escape of a line break or another control character, or `undefined` for any other. */
function controlEscape(char: string): string | undefined {
  if (char === '\n') return '\\n';
  if (char === '\r') return '\\r';
  if (char === '\u2028') return '\\u2028';
  if (char === '\u2029') return '\\u2029';
  const code = char.charCodeAt(0);
  if (code < 0x20 || code === 0x7f) return `\\x${code.toString(16).padStart(2, '0')}`;
  // A lone surrogate: a save as UTF-8 would turn it into U+FFFD.
  if (char.length === 1 && code >= 0xd800 && code <= 0xdfff) return `\\u${code.toString(16)}`;
  return undefined;
}

function escapeForString(name: string): string {
  let out = '';
  for (const char of name) {
    const control = controlEscape(char);
    if (control) out += control;
    else if (char.charCodeAt(0) < 0x80 && !PLAIN.test(char)) out += `\\${char}`;
    else out += char;
  }
  return out;
}

/**
 * `name` as text a completion inserts into a string literal the user is typing, of any quote. A
 * name that cannot end, break or change the string goes in as it is. Any other gets the string
 * escape of a snippet's placeholder, which holds in a `'`, `"` or template string alike.
 */
export function nameInString(name: string): string {
  for (const char of name) {
    if (char === '\\' || char === "'" || char === '"' || char === '`') return escapeForString(name);
    if (controlEscape(char)) return escapeForString(name);
  }
  return name.includes('${') ? escapeForString(name) : name;
}

function escapeForRegex(name: string): string {
  let out = '';
  for (const char of name) {
    const control = controlEscape(char);
    if (control) out += control;
    else if (REGEX_SYNTAX.test(char)) out += `\\${char}`;
    else out += char;
  }
  return out;
}

function stringLiteral(name: string): string {
  let out = '"';
  for (let i = 0; i < name.length; i++) {
    const char = name[i]!;
    out += /[A-Za-z0-9_]/.test(char)
      ? char
      : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
  }
  return `${out}"`;
}

function nameFor(place: Place, name: string): string {
  switch (place) {
    case "'":
    case '"':
    case '`':
      return escapeForString(name);
    case 'regex':
      return escapeForRegex(name);
    case 'line':
    case 'block':
      return name.replace(/[\n\r\u2028\u2029*/]/g, ' ');
    default:
      return IDENTIFIER.test(name) ? name : stringLiteral(name);
  }
}

/** Whether a `/` in code starts a regular expression literal rather than a division. */
function startsRegex(code: Frame): boolean {
  if (code.prev === '') return true;
  if (REGEX_AFTER_CHAR.has(code.prev)) return true;
  return WORD_CHAR.test(code.prev) && REGEX_AFTER_WORD.has(code.word);
}

/** `code` with each `{{collectionName}}` replaced by `collectionName`, escaped for its place. */
export function fillCollectionName(code: string, collectionName: string): string {
  if (!code.includes(COLLECTION_NAME_PLACEHOLDER)) return code;
  const stack: Frame[] = [frame('code')];
  /** Back in code after a string, a template or a regular expression: the last token was a value. */
  const popToValue = (): void => {
    stack.pop();
    const top = stack[stack.length - 1]!;
    top.prev = '"';
    top.word = '';
    top.gap = false;
  };
  let out = '';
  let i = 0;
  while (i < code.length) {
    const top = stack[stack.length - 1]!;
    if (code.startsWith(COLLECTION_NAME_PLACEHOLDER, i)) {
      out += nameFor(top.place, collectionName);
      if (top.place === 'code') {
        top.prev = '"';
        top.word = '';
        top.gap = false;
      }
      i += COLLECTION_NAME_PLACEHOLDER.length;
      continue;
    }
    const char = code[i]!;
    const next = code[i + 1];
    let step = 1;
    switch (top.place) {
      case 'code':
        if (char === "'" || char === '"' || char === '`') {
          stack.push(frame(char));
        } else if (char === '/' && next === '/') {
          stack.push(frame('line'));
          step = 2;
        } else if (char === '/' && next === '*') {
          stack.push(frame('block'));
          step = 2;
        } else if (char === '/' && startsRegex(top)) {
          stack.push(frame('regex'));
        } else if (char === '}' && top.braces === 0 && stack.length > 1) {
          // The `}` that closes a template's `${` returns to the template.
          stack.pop();
        } else if (!SPACE.test(char)) {
          if (char === '{') top.braces += 1;
          if (char === '}') top.braces = Math.max(0, top.braces - 1);
          // White space ends a word: `return /x/` is a regular expression, `returnx / y` is not.
          const joins = WORD_CHAR.test(char) && WORD_CHAR.test(top.prev) && !top.gap;
          top.word = joins ? top.word + char : char;
          top.prev = char;
          top.gap = false;
        } else {
          top.gap = true;
        }
        break;
      case "'":
      case '"':
        if (char === '\\') step = 2;
        else if (char === top.place) popToValue();
        else if (char === '\n') stack.pop();
        break;
      case '`':
        if (char === '\\') step = 2;
        else if (char === '`') popToValue();
        else if (char === '$' && next === '{') {
          stack.push(frame('code'));
          step = 2;
        }
        break;
      case 'regex':
        if (char === '\\') step = 2;
        else if (top.inClass) {
          if (char === ']') top.inClass = false;
        } else if (char === '[') top.inClass = true;
        else if (char === '/') popToValue();
        else if (char === '\n') stack.pop();
        break;
      case 'line':
        if (char === '\n') stack.pop();
        break;
      case 'block':
        if (char === '*' && next === '/') {
          stack.pop();
          step = 2;
        }
        break;
    }
    out += code.slice(i, i + step);
    i += step;
  }
  return out;
}
