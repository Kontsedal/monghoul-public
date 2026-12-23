/**
 * ClickHouse identifier quoting and the Browse statement. A name keeps its spelling inside backticks, with a backslash before
 * each backslash and backtick, so a dot, a space or a Unicode letter stays the name's own.
 */
import type { ClickhouseLocator, ClickhouseObjectKind } from './clickhouseLocator';

/** The rows Browse reads. */
const CLICKHOUSE_BROWSE_ROWS = 100;

/** The escapes ClickHouse writes in a quoted name (`writeAnyEscapedString`). */
const ESCAPES: Record<string, string> = {
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  '0': '\0'
};

/**
 * The name a plain word or a quoted name stands for: backticks or double quotes off, the escapes
 * read (`\``, `\\`, `\n`, a doubled quote). Null for text that is no one name, such as an
 * expression.
 */
export function unquoteClickhouseIdentifier(item: string): string | null {
  const text = item.trim();
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(text)) return text;
  const quote = text[0];
  if (text.length < 2 || (quote !== '`' && quote !== '"') || !text.endsWith(quote)) return null;
  let out = '';
  const inner = text.slice(1, -1);
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i] as string;
    if (char === '\\') {
      const next = inner[i + 1];
      if (next === undefined) return null;
      out += ESCAPES[next] ?? next;
      i++;
    } else if (char === quote) {
      if (inner[i + 1] !== quote) return null;
      out += quote;
      i++;
    } else {
      out += char;
    }
  }
  return out;
}

export function quoteClickhouseIdentifier(name: string): string {
  return `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``;
}

/** `database`.`name`, quoted. */
export function qualifiedClickhouseName(
  locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>
): string {
  return `${quoteClickhouseIdentifier(locator.database)}.${quoteClickhouseIdentifier(locator.name)}`;
}

/** The draft Browse opens: the object's first rows, in the server's order. */
export function clickhouseBrowseSql(
  locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>
): string {
  return `SELECT * FROM ${qualifiedClickhouseName(locator)} LIMIT ${CLICKHOUSE_BROWSE_ROWS}`;
}
