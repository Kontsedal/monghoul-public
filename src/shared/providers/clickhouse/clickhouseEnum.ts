/**
 * A ClickHouse enum type's labels. The grid's cell editor and the
 * SQL editor's completion read them from the column's type text. Pure.
 */

const ESCAPED: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '0': '\0',
  b: '\b',
  f: '\f',
  a: '\x07',
  v: '\v',
  e: '\x1b'
};

/**
 * The text of a quoted ClickHouse string as the server reads it:
 * `\n`, `\t` and the other control escapes, `\xHH`, and any other escaped character as itself.
 */
export function clickhouseUnescape(quoted: string): string {
  return quoted.replace(/\\(x[0-9A-Fa-f]{2}|.)/gs, (_, code: string) =>
    code.length === 3 && code[0] === 'x'
      ? String.fromCharCode(Number.parseInt(code.slice(1), 16))
      : (ESCAPED[code] ?? code)
  );
}

/** The most labels an enum gives, as PostgreSQL's (`PG_ENUM_LABELS_MAX`). */
export const CLICKHOUSE_ENUM_LABELS_MAX = 500;

/** The type under `LowCardinality` and `Nullable`, in any order; aggregate wrappers stay. */
export function editBaseType(type: string): string {
  let text = type.trim();
  for (;;) {
    const match = /^(?:LowCardinality|Nullable)\((.*)\)$/s.exec(text);
    if (!match) return text;
    text = (match[1] as string).trim();
  }
}

/**
 * The labels of an `Enum8` or `Enum16` type text, in its order, or null when the text is no enum,
 * does not parse, or has more than `CLICKHOUSE_ENUM_LABELS_MAX` labels. The type text must be
 * unwrapped first (`editBaseType`): an `Array(Enum8(...))` gives null.
 */
export function enumLabelsOf(type: string): string[] | null {
  const body = /^Enum(?:8|16)?\((.*)\)$/s.exec(type)?.[1];
  if (body === undefined) return null;
  const labels = [...body.matchAll(/'((?:[^'\\]|\\.)*)'\s*=\s*-?\d+/gs)].map((match) =>
    clickhouseUnescape(match[1] ?? '')
  );
  return labels.length > 0 && labels.length <= CLICKHOUSE_ENUM_LABELS_MAX ? labels : null;
}

/** The labels of a column type, through `LowCardinality` and `Nullable`. */
export const clickhouseEnumLabels = (type: string): string[] | null =>
  enumLabelsOf(editBaseType(type));
