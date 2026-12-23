/**
 * Names from the database as JavaScript string literals in generated code, for the renderer and
 * the sidecar alike. A snippet's placeholder is filled by `snippetPlaceholder.ts` instead, because
 * there the name goes inside a literal the snippet already opened.
 *
 * A collection name and a field path are the database's data. Between unescaped quotes, a quote
 * in a name would end the literal and the rest of the name would run as code, in a statement the
 * inline edit and the delete run without showing it. A name with no character that needs an
 * escape keeps its plain single-quoted form; any other name is a JSON string literal, which
 * escapes every such character.
 *
 * Two more kinds of character take the escaped form. A lone surrogate would become U+FFFD when the
 * tab's code is saved as UTF-8, and JSON escapes it. U+2028 and U+2029 are valid in a literal, but
 * the editor shows them as line breaks, and JSON leaves them as they are, so they are escaped here.
 */

const BACKSLASH = String.fromCharCode(92);

/** A line or paragraph separator, or a surrogate with no partner. */
const UNSAFE_AS_IS =
  /[\u2028\u2029]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const UNSAFE_AS_IS_ALL = new RegExp(UNSAFE_AS_IS.source, 'g');

/** Whether `text` holds a character a single-quoted literal cannot hold as it is. */
function needsEscape(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "'" || char === BACKSLASH || code < 0x20) return true;
  }
  return UNSAFE_AS_IS.test(text);
}

/** `text` as a JavaScript string literal that evaluates to `text`. */
export function stringLiteral(text: string): string {
  if (!needsEscape(text)) return `'${text}'`;
  return JSON.stringify(text).replace(
    UNSAFE_AS_IS_ALL,
    (char) => `${BACKSLASH}u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/** `db.collection(<name>)`, with the name as a literal. */
export function collectionCall(collectionName: string): string {
  return `db.collection(${stringLiteral(collectionName)})`;
}
