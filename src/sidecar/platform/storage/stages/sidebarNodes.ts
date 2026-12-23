/**
 * Stage 6, `m04-sidebar-nodes`: the stored sidebar tree, cleaned once. v1's sidebar read synced the
 * tree on every run; from 2.0 the read writes nothing and each item writer keeps its node. So this
 * stage does v1's sync once: it deletes a connections, favorites or pinned node whose item is gone
 * and every duplicate after the first (by sort order, then row), then adds a missing node at the
 * end of its section's root (connections by sort order and creation, the others by creation).
 * Folders are not touched.
 */
import type { Database } from 'bun:sqlite';
import type { MigrationStage } from './stage';

/** Each section, its node type, and its items in the order a new node is added in. */
const SECTIONS = [
  {
    section: 'connections',
    nodeType: 'connection',
    items: 'SELECT id FROM connections ORDER BY sort_order, created_at, rowid'
  },
  {
    section: 'favorites',
    nodeType: 'favorite_query',
    items: 'SELECT id FROM favorite_queries ORDER BY created_at, rowid'
  },
  {
    section: 'pinned',
    nodeType: 'pinned_collection',
    items: 'SELECT id FROM pinned_collections ORDER BY created_at, rowid'
  }
] as const;

/** Adds a root node for each item of each section that has none. Returns how many it added. */
function addMissingNodes(sqlite: Database): number {
  const now = Math.floor(Date.now() / 1000);
  const insert = sqlite.query(
    `INSERT INTO sidebar_tree_nodes
       (id, section, node_type, parent_id, sort_order, name, is_collapsed, item_id, created_at)
     VALUES (?, ?, ?, NULL, ?, NULL, 0, ?, ?)`
  );
  let added = 0;
  for (const { section, nodeType, items } of SECTIONS) {
    const stored = new Set(
      (
        sqlite
          .query('SELECT item_id FROM sidebar_tree_nodes WHERE section = ? AND item_id IS NOT NULL')
          .all(section) as { item_id: string }[]
      ).map((row) => row.item_id)
    );
    const max = sqlite
      .query(
        'SELECT COALESCE(MAX(sort_order), -1) AS max FROM sidebar_tree_nodes WHERE section = ? AND parent_id IS NULL'
      )
      .get(section) as { max: number };
    let next = max.max + 1;
    for (const { id } of sqlite.query(items).all() as { id: string }[]) {
      if (stored.has(id)) continue;
      insert.run(crypto.randomUUID(), section, nodeType, next++, id, now);
      added++;
    }
  }
  return added;
}

export const sidebarNodesStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm04-sidebar-nodes',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const orphans = sqlite
      .query(
        `DELETE FROM sidebar_tree_nodes
         WHERE item_id IS NOT NULL AND (
           (section = 'connections' AND item_id NOT IN (SELECT id FROM connections))
           OR (section = 'favorites' AND item_id NOT IN (SELECT id FROM favorite_queries))
           OR (section = 'pinned' AND item_id NOT IN (SELECT id FROM pinned_collections))
         )`
      )
      .run().changes;
    const duplicates = sqlite
      .query(
        `DELETE FROM sidebar_tree_nodes WHERE rowid IN (
           SELECT rowid FROM (
             SELECT rowid, ROW_NUMBER() OVER (
               PARTITION BY section, item_id ORDER BY sort_order, rowid
             ) AS n
             FROM sidebar_tree_nodes WHERE item_id IS NOT NULL
           ) WHERE n > 1
         )`
      )
      .run().changes;
    const added = addMissingNodes(sqlite);
    return { orphans, duplicates, added };
  }
};
