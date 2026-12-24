/**
 * A ClickHouse value as SQL text for the grid's statements (a mutation cannot take a bound
 * parameter). Pure. Each value is checked against its column's type; text that is no value of the
 * type gives null and the caller refuses. An 8 to 64-bit integer is bare and a string is quoted
 * with ClickHouse's escapes; every other type, 128 and 256-bit integers and floats included, is
 * `CAST('<text>' AS <type>)`, because a bare number is read as a Float64 first and loses digits or
 * rounds twice.
 */
import { LONE_SURROGATE, textRefusal, unwrapType } from '../transfer/clickhouseImportStatements';

const ESCAPES: Record<string, string> = {
  '\\': '\\\\',
  "'": "\\'",
  '\0': '\\0',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f'
};

/** A string literal: the text in single quotes, each quote, backslash and control escaped. */
export function stringLiteral(text: string): string {
  return `'${text.replace(/[\\'\0\n\r\t\b\f]/g, (char) => ESCAPES[char] ?? char)}'`;
}

/** The types a literal is written for: the ones a key or an edit takes. */
const CAST_TYPES =
  /^(?:Float32|Float64|Decimal\d*\(.*\)|Bool|Date|Date32|DateTime|DateTime\('.*'\)|DateTime64\(.*\)|UUID|IPv4|IPv6|Enum(?:8|16)?\(.*\))$/s;

/** The SQL text of a value of `type`, or null when `text` is not a value of the type. */
export function valueLiteral(type: string, text: string): string | null {
  if (LONE_SURROGATE.test(text)) return null;
  const base = unwrapType(type);
  if (textRefusal('value', base, text) !== null) return null;
  if (/^U?Int(?:8|16|32|64)$/.test(base)) return text;
  if (/^U?Int(?:128|256)$/.test(base)) return `CAST(${stringLiteral(text)} AS ${type})`;
  if (base === 'String' || /^FixedString\(\d+\)$/.test(base)) return stringLiteral(text);
  if (CAST_TYPES.test(base)) return `CAST(${stringLiteral(text)} AS ${type})`;
  return null;
}
