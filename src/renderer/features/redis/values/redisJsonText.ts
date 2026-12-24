/**
 * JSON text of a Redis value. The server never parses
 * it, and neither does a number here: `readSqlJson` reads a document losslessly (an integer past
 * 2^53 becomes `{$numberLong: text}`, the tree draws it as a number), and `prettyJsonText`
 * re-indents the text token by token, so every digit stays as the server sent it.
 */
import { readSqlJson } from '@renderer/features/sqlQuery/json/providerJson';

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The document of a JSON text, or null: the text is cut, is not UTF-8, does not parse, repeats a
 * key or nests too deep. A document that is a plain text or number is not shown as a tree.
 */
export function jsonValueOf(bytes: Uint8Array, cut: boolean): unknown | null {
  if (cut) return null;
  let text: string;
  try {
    text = strict.decode(bytes);
  } catch {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  const read = readSqlJson(trimmed);
  return read.ok ? read.value : null;
}

/**
 * JSON text with no white space between its tokens: the strings and the numbers are copied as they
 * are, so every digit stays. The inspector's Edit Value writes a document in this form, so a
 * re-indented text is not a change and does not grow the plan.
 */
export function compactJsonText(text: string): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    const char = text[at] as string;
    if (char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(at, end + 1);
      at = end + 1;
      continue;
    }
    // JSON's white space is these four; the text was parsed before, so no other one is here.
    if (!/[ \t\n\r]/.test(char)) out += char;
    at++;
  }
  return out;
}

/** The indent of one level. */
const INDENT = '  ';

/**
 * JSON text with two spaces a level, from the tokens of `text`: the strings and the numbers are
 * copied as they are. A text that does not parse is re-indented the same way, token by token.
 */
export function prettyJsonText(text: string): string {
  let out = '';
  let depth = 0;
  let at = 0;
  const newline = () => `\n${INDENT.repeat(depth)}`;
  while (at < text.length) {
    const char = text[at] as string;
    if (char === '"') {
      // A string, with its escapes, as it is.
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      out += text.slice(at, end + 1);
      at = end + 1;
      continue;
    }
    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']';
      // An empty object or array stays on one line.
      let next = at + 1;
      while (next < text.length && /\s/.test(text[next] as string)) next++;
      if (text[next] === close) {
        out += char + close;
        at = next + 1;
        continue;
      }
      depth++;
      out += char + newline();
    } else if (char === '}' || char === ']') {
      depth = Math.max(0, depth - 1);
      out += newline() + char;
    } else if (char === ',') {
      out += `,${newline()}`;
    } else if (char === ':') {
      out += ': ';
    } else if (!/\s/.test(char)) {
      out += char;
    }
    at++;
  }
  return out;
}
