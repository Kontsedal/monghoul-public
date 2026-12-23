/**
 * A PostgreSQL map node's key and the SQL a reference opens. Pure.
 *
 * A key is `schema.name`, each part bare when it is a plain lower-case name and quoted otherwise
 * (`"Reporting"."Monthly Sales"`), so a dot outside quotes always splits the two parts and a key
 * reads back to its relation. The SQL a reference opens names its relation and columns quoted and
 * its values as escape-string literals, which mean the same text whatever
 * `standard_conforming_strings` says; it never runs until the user runs it.
 */
import { quoteIdentifier } from './postgresqlDescription';

/** A name part of a node key: bare when it is a plain lower-case name, else quoted. */
export function mapIdentifier(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : quoteIdentifier(name);
}

export const nodeKey = (schema: string, name: string) =>
  `${mapIdentifier(schema)}.${mapIdentifier(name)}`;

/** One part of a key from `at`: its name and where the next part starts, or `null`. */
function partAt(key: string, at: number): { name: string; next: number } | null {
  if (key[at] !== '"') {
    const dot = key.indexOf('.', at);
    const end = dot < 0 ? key.length : dot;
    const name = key.slice(at, end);
    return /^[a-z_][a-z0-9_]*$/.test(name) ? { name, next: end } : null;
  }
  let name = '';
  let i = at + 1;
  while (i < key.length) {
    if (key[i] === '"') {
      if (key[i + 1] === '"') {
        name += '"';
        i += 2;
        continue;
      }
      return { name, next: i + 1 };
    }
    name += key[i];
    i += 1;
  }
  return null;
}

/** The relation of a node key, or `null` for a text that is not one. */
export function parseNodeKey(key: string): { schema: string; name: string } | null {
  const schema = partAt(key, 0);
  if (!schema || key[schema.next] !== '.') return null;
  const name = partAt(key, schema.next + 1);
  if (!name || name.next !== key.length) return null;
  return { schema: schema.name, name: name.name };
}

/** A text value as an escape-string literal: `E'it''s'`, a backslash doubled. */
export function sqlLiteral(text: string): string {
  return `E'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}

/** The rows of a relation whose columns hold the values, limited, as a reference opens them. */
export function rowsWhereSql(
  key: string,
  columns: readonly string[],
  values: readonly string[],
  limit: number
): string | null {
  const relation = parseNodeKey(key);
  if (!relation || columns.length === 0 || columns.length !== values.length) return null;
  const where = columns
    .map((column, i) => `${quoteIdentifier(column)} = ${sqlLiteral(values[i] as string)}`)
    .join('\n  AND ');
  return [
    'SELECT *',
    `FROM ${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`,
    `WHERE ${where}`,
    `LIMIT ${limit}`
  ].join('\n');
}
