/**
 * A SQLite store as SQL text: every CREATE statement as the store holds it, then every row.
 *
 * The v1 store fixtures (`scripts/v1-store-fixtures.ts`) are committed in this form rather than as
 * binary `.db` files, so a review can read what a fixture holds and a diff shows what changed. The
 * CREATE text is copied verbatim from `sqlite_master`, because the text itself is evidence: a
 * table that v1 rebuilt reads `CREATE TABLE "tabs"` and one it created reads `CREATE TABLE tabs`.
 *
 * SQLite's own `quote()` writes each value, so the storage class survives (an integral REAL stays
 * REAL, a BLOB stays a BLOB, an integer above 2^53 keeps its digits).
 */
import type { Database } from 'bun:sqlite';

function quoteName(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The store as SQL text. Rows are in key order, so the same store always gives the same text. */
export function dumpSqliteAsSql(sqlite: Database): string {
  const objects = sqlite
    .query(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, name"
    )
    .all() as { type: string; name: string; sql: string }[];
  const out: string[] = [];
  for (const object of objects) out.push(`${object.sql};`);
  for (const object of objects) {
    if (object.type !== 'table') continue;
    const columns = (
      sqlite.query(`PRAGMA table_info(${quoteName(object.name)})`).all() as { name: string }[]
    ).map((column) => quoteName(column.name));
    const order = /\bWITHOUT\s+ROWID\b/i.test(object.sql) ? '1' : 'rowid';
    const rows = sqlite
      .query(
        `SELECT ${columns.map((c) => `quote(${c})`).join(', ')} FROM ${quoteName(object.name)} ORDER BY ${order}`
      )
      .values() as string[][];
    for (const row of rows) {
      out.push(
        `INSERT INTO ${quoteName(object.name)} (${columns.join(', ')}) VALUES (${row.join(', ')});`
      );
    }
  }
  const hasSequence = sqlite
    .query("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'")
    .get();
  if (hasSequence) {
    const sequences = sqlite
      .query('SELECT quote(name), quote(seq) FROM sqlite_sequence ORDER BY name')
      .values() as [string, string][];
    for (const [name, seq] of sequences) {
      out.push(`INSERT INTO sqlite_sequence (name, seq) VALUES (${name}, ${seq});`);
    }
  }
  return `${out.join('\n')}\n`;
}
