/**
 * One lexical pass over the text before the cursor: strings, regexes, comments and brackets, with
 * no MongoDB knowledge. `completionHelpers.ts` builds on it. One scanner, so answers cannot
 * disagree.
 */

export interface StringContext {
  inString: boolean;
  /** 0-based index of the opening quote in the line, or -1 when it opened on an earlier one */
  stringStart: number;
  quoteChar: string;
  /** Text typed so far inside the string */
  content: string;
  /** True when the string opened before the cursor's line, so there is no line range to complete */
  openedOnEarlierLine?: boolean;
  /** In the whole text, or -1, so a key on an earlier line can own the string. */
  stringStartOffset: number;
}

/**
 * Punctuation after which `/` opens a regex. `>` covers arrow bodies; `a > /2/` errs the safe way.
 */
const REGEX_MAY_FOLLOW = new Set('([{,:=!&|?;+*%~^->'.split(''));

/**
 * Keywords after which `/` opens a regex, for `$function` bodies: `return /\{/` must not push a
 * brace.
 */
const REGEX_MAY_FOLLOW_KEYWORD = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield'
]);

/** `)` closing one of these heads may precede a regex; any other `)` divides. */
const REGEX_MAY_FOLLOW_PAREN_OF = new Set(['if', 'while', 'for', 'switch', 'catch', 'with']);

/** The identifier ending at `end` (exclusive), skipping whitespace backwards first. */
function identifierBefore(text: string, end: number): string {
  let i = end - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  if (i < 0 || !/[\w$]/.test(text[i]!)) return '';
  let start = i;
  while (start >= 0 && /[\w$]/.test(text[start]!)) start--;
  return text.slice(start + 1, i + 1);
}

/** Can the `/` at `index` open a regex literal, given what comes before it? */
function regexMayStartAt(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  if (i < 0) return true; // start of input
  const ch = text[i]!;
  if (REGEX_MAY_FOLLOW.has(ch)) return true;
  // A `)` divides — unless it closes a control statement's head. Walk back to the matching `(`
  // counting depth, then ask what the `(` belonged to. Without this, the `{` inside
  // `if (v) /\{/.test(v)` joined the bracket stack and every stage after it lost its routing.
  if (ch === ')') {
    let depth = 0;
    for (let j = i; j >= 0; j--) {
      const c = text[j]!;
      if (c === ')') depth++;
      else if (c === '(') {
        depth--;
        if (depth === 0) return REGEX_MAY_FOLLOW_PAREN_OF.has(identifierBefore(text, j));
      }
    }
    return false;
  }
  if (!/[A-Za-z_$]/.test(ch)) return false;
  return REGEX_MAY_FOLLOW_KEYWORD.has(identifierBefore(text, i + 1));
}

/** Offset of the closing `/` of the regex opening at `start`, or -1 when it never closes. */
function regexEndsAt(text: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '\n') return -1; // unterminated — the `/` was ordinary text
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) return i;
  }
  return -1;
}

/** The `{` of a `${ … }` interpolation — a bracket, but not one the document's structure owns. */
export const TEMPLATE_HOLE = '${';

/** One still-open bracket, and where it sits in its parent. */
export interface OpenBracket {
  char: string;
  index: number;
  /** Commas at this bracket's own depth, recorded on each child to answer "first element". */
  commas: number;
  /** The parent's comma count when this bracket opened. 0 means the first element. */
  precedingCommas: number;
}

/** A half-open `[start, end)` region of the text that is not code. */
interface NonCodeSpan {
  start: number;
  end: number;
  /** A string literal, which may still be a quoted KEY. Comments and regexes never are. */
  isString: boolean;
}

export interface DocumentScan {
  /** Still-open `{`, `[` and `(` at the end of the text, innermost LAST, with their offsets. */
  brackets: OpenBracket[];
  /** The string literal still open at the end of the text, if there is one. */
  openString: { quote: string; index: number; line: number } | null;
  /** True when the text ends inside a `//` or unterminated `/* *\/` comment. */
  inComment: boolean;
  /** 0-based index of the line the text ends on. */
  line: number;
  /** Offset of the first character of that line. */
  lineStart: number;
  /** Spans that are not code. `isString` tells a quoted key from a value for `codeOnly()`. */
  noncode: NonCodeSpan[];
}

/** One forward pass; a backward walk cannot tell a `{` in a string from a real one. */
export function scanDocument(text: string): DocumentScan {
  const brackets: OpenBracket[] = [];
  let openString: { quote: string; index: number; line: number } | null = null;
  /** Templates the cursor is inside but has stepped OUT of, via `${`. Innermost last. */
  const interpolated: Array<{ quote: string; index: number; line: number }> = [];
  let inComment = false;
  let line = 0;
  let lineStart = 0;
  const noncode: NonCodeSpan[] = [];
  /** Where the string or template region currently open began, for its `noncode` span. */
  let maskStart = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    if (openString) {
      // `${ … }` inside a template is CODE, not string content. Leave the string, remember it,
      // and let the matching `}` put it back — otherwise a query written in an interpolation is
      // read as text and offered nothing at all.
      if (openString.quote === '`' && ch === '$' && text[i + 1] === '{') {
        noncode.push({ start: maskStart, end: i, isString: true });
        interpolated.push(openString);
        brackets.push({ char: TEMPLATE_HOLE, index: i + 1, commas: 0, precedingCommas: 0 });
        openString = null;
        i++;
        continue;
      }
      if (ch === '\\') {
        // A line continuation still ends the line, and the count has to follow it.
        if (text[i + 1] === '\n') {
          line++;
          lineStart = i + 2;
        }
        i++;
        continue;
      }
      if (ch === '\n') {
        line++;
        lineStart = i + 1;
        // Only a template literal survives a newline; an unterminated ' or " ends at it.
        if (openString.quote !== '`') {
          noncode.push({ start: maskStart, end: i, isString: true });
          openString = null;
        }
        continue;
      }
      if (ch === openString.quote) {
        noncode.push({ start: maskStart, end: i + 1, isString: true });
        openString = null;
      }
      continue;
    }

    if (ch === '\n') {
      line++;
      lineStart = i + 1;
      continue;
    }

    // Comments are skipped, not counted. A `}` inside one unbalances the stack for the rest of
    // the document, and `// TODO: close this }` is an ordinary thing to have in a saved query.
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      if (nl === -1) {
        inComment = true; // the comment runs to the cursor
        noncode.push({ start: i, end: text.length, isString: false });
        break;
      }
      noncode.push({ start: i, end: nl, isString: false });
      i = nl - 1; // let the loop's own `++` land on the newline, so the line count follows
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) {
        inComment = true;
        noncode.push({ start: i, end: text.length, isString: false });
        break;
      }
      noncode.push({ start: i, end: close + 2, isString: false });
      for (let k = i; k < close; k++) {
        if (text[k] === '\n') {
          line++;
          lineStart = k + 1;
        }
      }
      i = close + 1;
      continue;
    }

    // A regex LITERAL, whose braces and quotes are not structure.
    if (ch === '/' && regexMayStartAt(text, i)) {
      const end = regexEndsAt(text, i);
      if (end !== -1) {
        noncode.push({ start: i, end: end + 1, isString: false });
        i = end;
        continue;
      }
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      openString = { quote: ch, index: i, line };
      maskStart = i;
    } else if (ch === ',') {
      const top = brackets[brackets.length - 1];
      if (top) top.commas++;
    } else if (ch === '{' || ch === '[' || ch === '(') {
      brackets.push({
        char: ch,
        index: i,
        commas: 0,
        precedingCommas: brackets[brackets.length - 1]?.commas ?? 0
      });
    } else if (ch === '}' || ch === ']' || ch === ')') {
      // Closing the `}` of a `${ … }` puts the cursor back inside its template.
      if (brackets.pop()?.char === TEMPLATE_HOLE) {
        openString = interpolated.pop() ?? null;
        // The template resumes after the hole's `}`, and its remainder is string content again.
        if (openString) maskStart = i + 1;
      }
    }
  }

  // A string still open at the cursor runs to the end of the text.
  if (openString && maskStart !== -1)
    noncode.push({ start: maskStart, end: text.length, isString: true });

  return { brackets, openString, inComment, line, lineStart, noncode };
}

/**
 * The text with comments, regexes and string values blanked, offsets kept. A quoted key stays,
 * since the `:` after it makes it a key.
 */
export function codeOnly(text: string): string {
  const { noncode } = scanDocument(text);
  if (noncode.length === 0) return text;
  const out = [...text];
  for (const span of noncode) {
    if (span.isString && isFollowedByColon(text, span.end)) continue;
    for (let i = Math.max(0, span.start); i < Math.min(span.end, out.length); i++) {
      if (out[i] !== '\n') out[i] = ' ';
    }
  }
  return out.join('');
}

/** Is the next non-space character at or after `from` a `:`? */
function isFollowedByColon(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ':') return true;
    if (!/\s/.test(ch)) return false;
  }
  return false;
}

/**
 * The open `{` and `[` only: `(` is a JavaScript bracket. `isAtPipelineStageLevel` and
 * `enclosingKeyChain` read the unfiltered stack.
 */
export function openBracketStack(textBeforeCursor: string): OpenBracket[] {
  return scanDocument(textBeforeCursor).brackets.filter(
    (b) => b.char !== '(' && b.char !== TEMPLATE_HOLE
  );
}

/** The string the cursor is in, from the whole document. Offsets stay line-relative for Monaco. */
export function stringContextAt(textBeforeCursor: string): StringContext {
  const { openString, line, lineStart } = scanDocument(textBeforeCursor);
  if (!openString) {
    return { inString: false, stringStart: -1, quoteChar: '', content: '', stringStartOffset: -1 };
  }
  const onThisLine = openString.line === line;
  return {
    inString: true,
    stringStart: onThisLine ? openString.index - lineStart : -1,
    quoteChar: openString.quote,
    content: textBeforeCursor.slice(openString.index + 1),
    openedOnEarlierLine: !onThisLine,
    stringStartOffset: openString.index
  };
}

/** In a string that started on an earlier line; used only to suppress completion. */
export function isInsideMultilineString(textBeforeCursor: string): boolean {
  return stringContextAt(textBeforeCursor).openedOnEarlierLine === true;
}

/** In a comment, where nothing MongoDB belongs. */
export function isInsideComment(textBeforeCursor: string): boolean {
  return scanDocument(textBeforeCursor).inComment;
}
