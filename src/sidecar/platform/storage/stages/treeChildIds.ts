/**
 * Stage 7, `m04-tree-child-ids`: the saved expansion IDs of the rows under a collection, mapped
 * once to their prefix shape.
 *
 * v1 gave a collection's child rows a suffix after the collection's ID (`<collection ID>:indexes`,
 * `:schema`, `:validation`, `:index:<n>`), so a collection named `x:schema` read as the schema
 * row of `x`. From 2.0 the kind is a prefix (`indexes:<collection ID>`, `index:<n>:<collection
 * ID>`). This stage rewrites `ui_state.expanded_tree_items` with v1's reading, and only for an ID
 * that starts with `collection:`. A database ID never maps, so a database named `foo:schema` keeps
 * its ID. Every other ID stays as it is, in its place.
 *
 * The stage writes a row only when an ID changed. A value that is not a JSON list stays as it is:
 * the JSON column reads text that does not parse as null, as before, and the stage counts it.
 *
 * The rules are copied here and not imported from `@shared/tree/treeChildIds`, so this body never
 * changes after it lands.
 */
import type { Database } from 'bun:sqlite';
import type { MigrationStage } from './stage';

/** v1's child-row suffixes, each with the prefix that replaces it. */
const SUFFIXES = [
  [':indexes', 'indexes:'],
  [':schema', 'schema:'],
  [':validation', 'validation:']
] as const;

/** v1's reading of an index row (`sidebar.previewData.ts` and `treeIdHelpers.ts` at 1.14.1). */
const V1_INDEX_ROW = /^(.+):index:(\d+)$/;

/** The prefix shape of the v1 expansion ID `id`, or `id` when it is no child row. */
function mapId(id: string): string {
  if (!id.startsWith('collection:')) return id;
  for (const [suffix, prefix] of SUFFIXES) {
    if (id.endsWith(suffix)) return `${prefix}${id.slice(0, -suffix.length)}`;
  }
  const index = V1_INDEX_ROW.exec(id);
  return index ? `index:${index[2]}:${index[1]}` : id;
}

/** The stored list `value` read as JSON, or undefined when it is not a list. */
function readList(value: string): unknown[] | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export const treeChildIdsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm04-tree-child-ids',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite: Database) {
    // `rowid` needs its own name: SQLite names it after an INTEGER PRIMARY KEY (`id`).
    const rows = sqlite
      .query(
        'SELECT rowid AS row_id, expanded_tree_items AS items FROM ui_state WHERE expanded_tree_items IS NOT NULL'
      )
      .all() as { row_id: number; items: string }[];
    const update = sqlite.query('UPDATE ui_state SET expanded_tree_items = ? WHERE rowid = ?');
    let mapped = 0;
    let unreadable = 0;
    for (const row of rows) {
      const items = readList(row.items);
      if (!items) {
        unreadable++;
        continue;
      }
      let changed = 0;
      const next = items.map((item) => {
        if (typeof item !== 'string') return item;
        const id = mapId(item);
        if (id !== item) changed++;
        return id;
      });
      if (changed === 0) continue;
      update.run(JSON.stringify(next), row.row_id);
      mapped += changed;
    }
    return { mapped, unreadable };
  }
};
