/**
 * Stage 18, `ed04-auto-saved-splits`: a tab keeps only a split the user dragged.
 *
 * Older builds saved a MongoDB query tab's editor split on every layout, so a tab nobody dragged
 * stored the default 35, 55 or 60. A tab now saves a drag only, and a tab with no split fits the
 * editor to its code. Reading the three values as "no split" in the view would also drop a real
 * drag that rounds to one of them. This stage removes `editorSplitSize` from each tab whose value
 * is 35, 55 or 60, once, so every stored split is a drag from now on. A tab whose `data` is not
 * JSON stays as it is. The ledger row counts the tabs changed, never a value.
 */
import type { MigrationStage } from './stage';

export const autoSavedSplitsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'ed04-auto-saved-splits',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const changed = sqlite
      .query(
        `UPDATE tabs SET data = json_remove(data, '$.editorSplitSize')
         WHERE json_valid(data) AND json_extract(data, '$.editorSplitSize') IN (35, 55, 60)`
      )
      .run().changes;
    return { tabs: changed };
  }
};
