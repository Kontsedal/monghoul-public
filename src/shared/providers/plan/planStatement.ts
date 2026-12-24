/**
 * What the statement says of the relations its plan names. A plan
 * names a table by its alias (SQLite) or without its schema (PostgreSQL without VERBOSE), and an
 * index statement must name the table the query read. These rules take the table's identity from
 * the statement text, and say nothing when the text does not confirm it. Pure. The plan view, the
 * tab's history and the MCP Explain answer all read them.
 */
import { tableItems } from '../sql/sqlRelations';

/**
 * The words a SQLite statement uses for its tables, in lower case: each alias's table, each table
 * named with no alias as itself, and null for a word the statement uses for two tables, or both
 * as an alias and as a table's name, which a plan's name cannot tell apart.
 */
export type SqliteNames = ReadonlyMap<string, string | null>;

/** The words of a SQLite statement for its tables; `undefined` for a statement with none. */
export function sqliteNamesOf(statement: string): SqliteNames | undefined {
  const names = new Map<string, string | null>();
  const put = (word: string, table: string) => {
    const before = names.get(word);
    names.set(word, before === undefined || before === table ? table : null);
  };
  for (const { name, alias } of tableItems(statement)) {
    const table = name.toLowerCase();
    put(alias === undefined ? table : alias.toLowerCase(), table);
  }
  return names.size > 0 ? names : undefined;
}

/**
 * The schema a PostgreSQL index statement may name a plan's relation by:
 * - `{ schema }` when the plan gives it (VERBOSE), or when every item of the statement that names
 *   the relation, with the plan's alias when it has one, gives that one schema;
 * - `{}` when the statement names the relation only without a schema, so the tab's search path
 *   reads it as the query did;
 * - `undefined` when the text does not confirm which table it is: no statement, no item, or items
 *   that disagree. Then no statement names the table.
 */
export function postgresqlRelationSchema(
  relation: { name: string; schema?: string; alias?: string },
  statement: string | undefined
): { schema?: string } | undefined {
  if (relation.schema !== undefined) return { schema: relation.schema };
  if (statement === undefined) return undefined;
  const name = relation.name.toLowerCase();
  const alias = relation.alias?.toLowerCase();
  const items = tableItems(statement).filter((item) => item.name.toLowerCase() === name);
  const byAlias =
    alias === undefined || alias === name
      ? items
      : items.filter((item) => item.alias?.toLowerCase() === alias);
  const matched = byAlias.length > 0 ? byAlias : items;
  if (matched.length === 0) return undefined;
  const schemas = new Set(matched.map((item) => item.schema));
  if (schemas.size !== 1) return undefined;
  const [schema] = schemas;
  return schema === undefined ? {} : { schema };
}
