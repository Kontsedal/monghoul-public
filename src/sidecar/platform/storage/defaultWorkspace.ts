/**
 * The workspace row and its first panel, for a store that has no workspace row.
 *
 * A fresh install writes them in the transaction that creates its schema (`storeStartup.ts`), and
 * the `AppDatabase` constructor writes them on a store that reached the head schema without them,
 * such as a v1 store that was never opened past its first table. One writer for both, so the
 * two cannot drift.
 *
 * Raw SQL through `sqlite.query`, whose statements `close()` finalizes: the fresh install renames
 * its file right after the close, and Windows refuses to rename a file a statement still holds.
 * The values are what the Drizzle tables store: `layout` as JSON text (`jsonColumn`), and the two
 * timestamps as whole seconds (`integer` in `timestamp` mode).
 *
 * The two inserts are one transaction. On the existing-store path nothing else wraps them, and a
 * failed panel insert would leave a workspace row that names a panel with no row. Inside the fresh
 * install's own transaction, `sqlite.transaction` uses a savepoint.
 */
import type { Database } from 'bun:sqlite';

/** Writes the default workspace when none exists, and returns its panel ID, or null. */
export function ensureDefaultWorkspace(sqlite: Database): string | null {
  if (sqlite.query('SELECT 1 FROM workspace LIMIT 1').get() !== null) return null;

  const panelId = crypto.randomUUID();
  const seconds = Math.floor(Date.now() / 1000);
  sqlite.transaction(() => {
    sqlite
      .query(
        'INSERT INTO workspace (layout, active_panel_id, created_at, updated_at) VALUES (?, ?, ?, ?)'
      )
      .run(JSON.stringify({ type: 'panel', panelId }), panelId, seconds, seconds);
    sqlite
      .query('INSERT INTO panels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(panelId, 'Panel 1', seconds, seconds);
  })();
  return panelId;
}
