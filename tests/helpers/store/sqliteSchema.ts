import type { Database } from 'bun:sqlite';

export type TableColumns = Record<string, Record<string, string>>;
export type TableChecks = Record<string, string[]>;

export interface SqliteSchemaDump {
  columns: TableColumns;
  checks: TableChecks;
}

/**
 * The CHECK constraints in a CREATE TABLE statement, normalised.
 *
 * `PRAGMA table_info` does not report them (it answers type, nullability and default and nothing
 * else), so a CHECK that drifts between the real schema and the test helper is invisible to a
 * column-by-column diff, and every integration test would then run against a schema the app does
 * not have: a `tabs` CHECK that rejects one tab type, say.
 */
export function extractChecks(ddl: string): string[] {
  const found: string[] = [];
  const pattern = /\bCHECK\s*\(/gi;
  let match = pattern.exec(ddl);
  while (match !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    while (i < ddl.length && depth > 0) {
      if (ddl[i] === '(') depth += 1;
      else if (ddl[i] === ')') depth -= 1;
      i += 1;
    }
    found.push(ddl.slice(match.index, i).replace(/\s+/g, ' ').trim());
    pattern.lastIndex = i;
    match = pattern.exec(ddl);
  }
  return found.sort();
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Everything about a schema that carries meaning, independent of column order: per table the
 * columns (type, NOT NULL, default, primary-key position), foreign keys and CHECKs, and per index
 * its table, uniqueness, columns and partial WHERE.
 *
 * `dumpSqliteSchema` below reports only the columns and the CHECKs.
 */
export function structure(sqlite: Database): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const tables = sqlite
    .query("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string; sql: string }[];
  for (const table of tables) {
    const columns = (
      sqlite.query(`PRAGMA table_info(${quote(table.name)})`).all() as {
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }[]
    )
      .map((c) => `${c.name} ${c.type} notnull=${c.notnull} default=${c.dflt_value} pk=${c.pk}`)
      .sort();
    const foreignKeys = (
      sqlite.query(`PRAGMA foreign_key_list(${quote(table.name)})`).all() as {
        table: string;
        from: string;
        to: string;
        on_update: string;
        on_delete: string;
      }[]
    )
      .map((f) => `${f.from} -> ${f.table}.${f.to} update=${f.on_update} delete=${f.on_delete}`)
      .sort();
    // A UNIQUE constraint lives in an automatic index; it is named by position, so it is compared
    // by its columns.
    const uniques = (
      sqlite.query(`PRAGMA index_list(${quote(table.name)})`).all() as {
        name: string;
        origin: string;
      }[]
    )
      .filter((i) => i.origin === 'u')
      .map((i) =>
        (sqlite.query(`PRAGMA index_info(${quote(i.name)})`).all() as { name: string }[])
          .map((c) => c.name)
          .join(',')
      )
      .sort();
    out[`table ${table.name}`] = {
      columns,
      foreignKeys,
      uniques,
      checks: extractChecks(table.sql).sort()
    };
  }
  const indexes = sqlite
    .query(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'"
    )
    .all() as { name: string; tbl_name: string; sql: string | null }[];
  for (const index of indexes) {
    const unique = (
      sqlite.query(`PRAGMA index_list(${quote(index.tbl_name)})`).all() as {
        name: string;
        unique: number;
      }[]
    ).find((i) => i.name === index.name)?.unique;
    const columns = (
      sqlite.query(`PRAGMA index_info(${quote(index.name)})`).all() as { name: string }[]
    ).map((c) => c.name);
    const where =
      /\bWHERE\b(.*)$/is
        .exec(index.sql ?? '')?.[1]
        ?.replace(/\s+/g, ' ')
        .trim() ?? null;
    out[`index ${index.name}`] = { table: index.tbl_name, unique, columns, where };
  }
  return out;
}

/**
 * The connection pragmas a store can differ on. `AppDatabase` sets four of them; the others are
 * read so that a pragma the app starts to set fails the parity test until the helper sets it too.
 */
const CONNECTION_PRAGMAS = [
  'journal_mode',
  'foreign_keys',
  'busy_timeout',
  'journal_size_limit',
  'synchronous',
  'auto_vacuum',
  'cache_size',
  'temp_store',
  'recursive_triggers',
  'secure_delete',
  'locking_mode',
  'cell_size_check',
  'defer_foreign_keys',
  'ignore_check_constraints',
  'trusted_schema'
];

/** The value of each pragma in `CONNECTION_PRAGMAS` on this connection. */
export function pragmas(sqlite: Database): Record<string, unknown> {
  return Object.fromEntries(
    CONNECTION_PRAGMAS.map((name) => {
      const row = sqlite.query(`PRAGMA ${name}`).get() as Record<string, unknown> | null;
      return [name, row ? Object.values(row)[0] : null];
    })
  );
}

/** Columns (type / nullability / default) and CHECK constraints for every user table. */
export function dumpSqliteSchema(sqlite: Database): SqliteSchemaDump {
  const tables = sqlite
    .query<{ name: string; sql: string | null }, []>(
      "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    )
    .all();

  const columns: TableColumns = {};
  const checks: TableChecks = {};
  for (const { name, sql } of tables) {
    const info = sqlite
      .query<{ name: string; type: string; notnull: number; dflt_value: string | null }, []>(
        `PRAGMA table_info("${name}")`
      )
      .all();
    columns[name] = Object.fromEntries(
      info.map((c) => [
        c.name,
        `${c.type.toUpperCase()} notnull=${c.notnull} default=${c.dflt_value ?? 'NULL'}`
      ])
    );
    checks[name] = extractChecks(sql ?? '');
  }
  return { columns, checks };
}
