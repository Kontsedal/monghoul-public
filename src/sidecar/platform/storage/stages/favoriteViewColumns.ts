/**
 * Stage 22, `bl01-favorite-view-columns`: a favorite's view columns hold their JSON once.
 *
 * `pinned_columns`, `chart_config`, `table_config` and `tree_config` are JSON columns
 * (`jsonColumn`), and the favorites repository wrote `JSON.stringify(value)` into them, so the
 * column held a JSON string whose text was the JSON: `"[\"a\"]"` for `["a"]`. Every release did,
 * 1.x too. The repository now writes the value itself, and this stage unwraps each stored value
 * once: a JSON string whose text is a JSON array or object becomes that text. A value that is not
 * JSON, a string whose text is not an array or an object, and every other value stay as they are.
 * The ledger row counts the values changed per column, never a value. The body is frozen.
 */
import type { MigrationStage } from './stage';

const COLUMNS = {
  pinnedColumns: 'pinned_columns',
  chartConfig: 'chart_config',
  tableConfig: 'table_config',
  treeConfig: 'tree_config'
} as const;

/**
 * The rows whose value is a JSON string holding a JSON array or object. CASE nests each test, so
 * `json_type` never reads text that `json_valid` refused (it raises "malformed JSON").
 */
const unwrapSql = (column: string) =>
  `UPDATE favorite_queries SET ${column} = json_extract(${column}, '$')
   WHERE CASE WHEN json_valid(${column}) THEN
           CASE WHEN json_type(${column}) = 'text' THEN
             CASE WHEN json_valid(json_extract(${column}, '$'))
               THEN json_type(json_extract(${column}, '$')) IN ('array', 'object')
               ELSE 0 END
           ELSE 0 END
         ELSE 0 END`;

export const favoriteViewColumnsStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'bl01-favorite-view-columns',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const changed: Record<string, number> = {};
    for (const [key, column] of Object.entries(COLUMNS)) {
      changed[key] = sqlite.query(unwrapSql(column)).run().changes;
    }
    return changed;
  }
};
