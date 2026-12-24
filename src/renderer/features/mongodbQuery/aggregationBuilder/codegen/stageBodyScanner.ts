/**
 * A small scanner over a stage body's TEXT: where each top-level property of an object literal
 * starts and ends, and how many elements a top-level array holds. It evaluates nothing.
 *
 * It knows strings, template literals, comments, regex literals and bracket depth, which is enough
 * to find where each value starts and ends. A body it cannot walk (not one object literal, a
 * spread, a computed or shorthand key) reads as `null`, and a caller stays off rather than guess.
 * `lookupFields.ts` edits a `$lookup` with it, `facetBranches.ts` reads a `$facet`, and
 * `pipelineCodegen.ts` finds where an aggregate call ends and carries a pipeline's comments.
 */

export interface TopLevelProperty {
  key: string;
  keyStart: number;
  valueStart: number;
  /** Exclusive, with trailing whitespace and comments trimmed off. */
  valueEnd: number;
}

export interface ObjectScan {
  props: TopLevelProperty[];
  open: number;
  close: number;
}

/** The index after a comment that starts at `i`, or `i` when none starts there. */
function skipComment(src: string, i: number): number {
  if (src[i] !== '/') return i;
  if (src[i + 1] === '/') {
    const end = src.indexOf('\n', i);
    return end === -1 ? src.length : end;
  }
  if (src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    return end === -1 ? -1 : end + 2;
  }
  return i;
}

/** The index of the first character that is not whitespace or a comment, or -1 on an open comment. */
export function skipTrivia(src: string, from: number): number {
  let i = from;
  while (i < src.length) {
    if (/\s/.test(src[i]!)) {
      i++;
      continue;
    }
    const after = skipComment(src, i);
    if (after === -1) return -1;
    if (after === i) return i;
    i = after;
  }
  return i;
}

/** The index after a quoted string or template literal that starts at `i`, or -1 if it never closes. */
function skipString(src: string, i: number): number {
  const quote = src[i];
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') {
      j++;
      continue;
    }
    if (src[j] === quote) return j + 1;
    if (quote !== '`' && src[j] === '\n') return -1;
  }
  return -1;
}

/** The index after a regex literal that starts at `i`, character classes included. */
function skipRegex(src: string, i: number): number {
  let inClass = false;
  for (let j = i + 1; j < src.length; j++) {
    const ch = src[j];
    if (ch === '\\') {
      j++;
      continue;
    }
    if (ch === '\n') return -1;
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      let k = j + 1;
      while (k < src.length && /[a-z]/i.test(src[k]!)) k++;
      return k;
    }
  }
  return -1;
}

/** The value of a `"…"` or `'…'` literal, or `null` for anything else. */
export function readStringLiteral(raw: string): string | null {
  const quote = raw[0];
  if ((quote !== '"' && quote !== "'") || raw.length < 2 || raw[raw.length - 1] !== quote) {
    return null;
  }
  const inner = raw.slice(1, -1);
  let asDouble = inner;
  if (quote === "'") {
    // Re-quote for JSON: `\'` loses its backslash, a bare `"` gains one, other escapes stay.
    asDouble = '';
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i]!;
      if (ch === '\\' && inner[i + 1] === "'") {
        asDouble += "'";
        i++;
      } else if (ch === '\\') {
        asDouble += ch + (inner[i + 1] ?? '');
        i++;
      } else asDouble += ch === '"' ? '\\"' : ch;
    }
  }
  try {
    const value: unknown = JSON.parse(`"${asDouble}"`);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

export function quoteString(value: string, quote: '"' | "'"): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), `\\${quote}`);
  return `${quote}${escaped}${quote}`;
}

/** Where each top-level property of the object literal in `src` sits, or `null`. */
export function scanObject(src: string): ObjectScan | null {
  let i = skipTrivia(src, 0);
  if (i === -1 || src[i] !== '{') return null;
  const open = i;
  i++;
  const props: TopLevelProperty[] = [];

  for (;;) {
    i = skipTrivia(src, i);
    if (i === -1 || i >= src.length) return null;
    if (src[i] === '}') {
      const rest = skipTrivia(src, i + 1);
      return rest === src.length ? { props, open, close: i } : null;
    }

    const keyStart = i;
    let key: string;
    if (src[i] === '"' || src[i] === "'") {
      const end = skipString(src, i);
      const literal = end === -1 ? null : readStringLiteral(src.slice(i, end));
      if (literal === null) return null;
      key = literal;
      i = end;
    } else {
      const match = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
      if (!match) return null;
      key = match[0];
      i += key.length;
    }

    i = skipTrivia(src, i);
    if (i === -1 || src[i] !== ':') return null;
    const valueStart = skipTrivia(src, i + 1);
    if (valueStart === -1) return null;

    // The value runs to the next `,` or `}` at its own depth. It ENDS after its last token, so a
    // comment after it is not part of it: replacing the value keeps the comment, and a new key's
    // comma lands before a line comment rather than inside it.
    let depth = 0;
    let j = valueStart;
    let lastSignificant = ':';
    let valueEnd = valueStart;
    for (; j < src.length; j++) {
      const ch = src[j]!;
      if (ch === '"' || ch === "'" || ch === '`') {
        const end = skipString(src, j);
        if (end === -1) return null;
        j = end - 1;
        lastSignificant = ch;
        valueEnd = end;
        continue;
      }
      if (ch === '/') {
        const afterComment = skipComment(src, j);
        if (afterComment === -1) return null;
        if (afterComment !== j) {
          j = afterComment - 1;
          continue;
        }
        if ('(,=:[!&|?{};'.includes(lastSignificant)) {
          const end = skipRegex(src, j);
          if (end === -1) return null;
          j = end - 1;
          lastSignificant = '/';
          valueEnd = end;
          continue;
        }
      }
      if (ch === '{' || ch === '[' || ch === '(') depth++;
      else if (ch === '}' || ch === ']' || ch === ')') {
        if (depth === 0) break;
        depth--;
      } else if (ch === ',' && depth === 0) break;
      if (!/\s/.test(ch)) {
        lastSignificant = ch;
        valueEnd = j + 1;
      }
    }
    if (j >= src.length || src[j] === ']' || src[j] === ')') return null;

    props.push({ key, keyStart, valueStart, valueEnd });
    i = src[j] === ',' ? j + 1 : j;
  }
}

/**
 * The index of the bracket that closes the `(`, `[` or `{` at `open`, or -1 when it never closes.
 * A bracket inside a string, a comment or a regex literal does not count.
 * `pipelineCodegen.ts` finds the end of the pipeline array and of the aggregate call with it.
 */
export function closingBracket(src: string, open: number): number {
  let depth = 0;
  let lastSignificant = '(';
  for (let i = open; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = skipString(src, i);
      if (end === -1) return -1;
      i = end - 1;
      lastSignificant = ch;
      continue;
    }
    if (ch === '/') {
      const afterComment = skipComment(src, i);
      if (afterComment === -1) return -1;
      if (afterComment !== i) {
        i = afterComment - 1;
        continue;
      }
      if ('(,=:[!&|?{};'.includes(lastSignificant)) {
        const end = skipRegex(src, i);
        if (end === -1) return -1;
        i = end - 1;
        lastSignificant = '/';
        continue;
      }
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
    if (!/\s/.test(ch)) lastSignificant = ch;
  }
  return -1;
}

/** One run of `src` the scanner reads as one thing. `code` is everything else, whitespace too. */
interface Piece {
  kind: 'code' | 'string' | 'regex' | 'line-comment' | 'block-comment';
  start: number;
  end: number;
}

/** `src` cut into strings, regex literals, comments and the code between them, or `null`. */
function pieces(src: string): Piece[] | null {
  const out: Piece[] = [];
  let codeStart = 0;
  let lastSignificant = '(';
  for (let i = 0; i < src.length; ) {
    const ch = src[i]!;
    let kind: Piece['kind'] | null = null;
    let end = i;
    if (ch === '"' || ch === "'" || ch === '`') {
      kind = 'string';
      end = skipString(src, i);
    } else if (ch === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      kind = src[i + 1] === '/' ? 'line-comment' : 'block-comment';
      end = skipComment(src, i);
    } else if (ch === '/' && '(,=:[!&|?{};'.includes(lastSignificant)) {
      kind = 'regex';
      end = skipRegex(src, i);
    }
    if (kind === null) {
      if (!/\s/.test(ch)) lastSignificant = ch;
      i++;
      continue;
    }
    if (end === -1) return null;
    if (i > codeStart) out.push({ kind: 'code', start: codeStart, end: i });
    out.push({ kind, start: i, end });
    if (kind === 'string') lastSignificant = ch;
    else if (kind === 'regex') lastSignificant = '/';
    codeStart = end;
    i = end;
  }
  if (src.length > codeStart) out.push({ kind: 'code', start: codeStart, end: src.length });
  return out;
}

/**
 * `src` with each comment replaced by a space, and the comments in order. A line comment's text
 * stops before its line break. `null` when a string, a comment or a regex literal does not close.
 * `pipelineCodegen.ts` checks with it that the builder carries every comment of a pipeline.
 */
export function splitComments(src: string): { code: string; comments: string[] } | null {
  const all = pieces(src);
  if (!all) return null;
  let code = '';
  const comments: string[] = [];
  for (const piece of all) {
    const text = src.slice(piece.start, piece.end);
    if (piece.kind === 'line-comment' || piece.kind === 'block-comment') {
      comments.push(text.trimEnd());
      code += ' ';
    } else code += text;
  }
  return { code, comments };
}

/**
 * Whether the last thing in `src` is a line comment, so code written after it on the same line
 * would be part of the comment. False when `src` cannot be scanned.
 */
export function endsInLineComment(src: string): boolean {
  const all = pieces(src);
  if (!all) return false;
  const last = all.findLast((p) => p.kind !== 'code' || src.slice(p.start, p.end).trim() !== '');
  return last?.kind === 'line-comment' && !src.slice(last.end).includes('\n');
}

/**
 * How many elements the array literal in `src` holds, or `null` when `src` is not one array
 * literal the scanner can walk. Holes and a trailing comma count as the engine counts them.
 */
export function countArrayElements(src: string): number | null {
  let i = skipTrivia(src, 0);
  if (i === -1 || src[i] !== '[') return null;
  let depth = 0;
  let count = 0;
  let sawValue = false;
  for (i += 1; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = skipString(src, i);
      if (end === -1) return null;
      i = end - 1;
      sawValue = true;
      continue;
    }
    if (ch === '/') {
      const afterComment = skipComment(src, i);
      if (afterComment === -1) return null;
      if (afterComment !== i) {
        i = afterComment - 1;
        continue;
      }
    }
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    else if (ch === '}' || ch === ')') depth--;
    else if (ch === ']') {
      if (depth === 0) {
        if (sawValue) count++;
        return skipTrivia(src, i + 1) === src.length ? count : null;
      }
      depth--;
    } else if (ch === ',' && depth === 0) {
      if (sawValue) count++;
      sawValue = false;
      continue;
    }
    if (!/\s/.test(ch)) sawValue = true;
  }
  return null;
}
