/**
 * The old and new value of a JSON cell's edit as the two sides of MongoDB's Document Diff window.
 * The review of the draft offers it, so a one-key change in a
 * long value is easy to see. Pure.
 *
 * Each side is the cell's exact text, laid out one member a line: `indentJsonText` changes only
 * the white space outside strings, so every number keeps its digits, every key its place and
 * every string its escapes. A text it cannot lay out (not JSON) stays as it is.
 */

/** The window's props for the two sides: `Before` and `After`, labelled by the column. */
export interface JsonValueDiff {
  title: string;
  rows: { json: string; labels: Record<string, string | null> }[];
  labelFields: { value: string; label: string }[];
  defaultLabel: string;
}

/** The label field that names a side. */
const SIDE = 'Side';

/**
 * The text laid out two spaces a level, one member or item a line, with `": "` after a key; an
 * empty object or array stays `{}` or `[]`. Only white space outside strings changes. A text
 * that is not JSON stays as it is.
 */
export function indentJsonText(text: string): string {
  // The parse only checks the grammar: its numbers are never used, so no digit is lost.
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  let out = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  const newline = () => `\n${'  '.repeat(depth)}`;
  /** The next character after `from` that is not white space. */
  const nextSolid = (from: number) => {
    for (let j = from; j < text.length; j++) if (!/\s/.test(text[j]!)) return text[j];
    return undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      if (nextSolid(i + 1) === close) {
        out += ch + close;
        i = text.indexOf(close, i + 1);
        continue;
      }
      depth++;
      out += ch + newline();
    } else if (ch === '}' || ch === ']') {
      depth--;
      if (depth < 0) return text;
      out += newline() + ch;
    } else if (ch === ',') {
      out += `,${newline()}`;
    } else if (ch === ':') {
      out += ': ';
    } else {
      out += ch;
    }
  }
  return depth === 0 && !inString ? out : text;
}

/** The two sides of a JSON cell's edit, for the Document Diff window. */
export function jsonValueDiff(column: string, before: string, after: string): JsonValueDiff {
  const side = (json: string, name: string) => {
    const labels: Record<string, string | null> = Object.create(null);
    labels[SIDE] = name;
    return { json: indentJsonText(json), labels };
  };
  return {
    title: `Value Diff: ${column}`,
    rows: [side(before, 'Before'), side(after, 'After')],
    labelFields: [{ value: SIDE, label: SIDE }],
    defaultLabel: SIDE
  };
}
