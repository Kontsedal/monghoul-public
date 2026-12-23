/**
 * The imports between folders that the folder rule forbids, as they stood when the rule came in:
 * one line per edge, `from -> to`, with the number of import statements. A feature imports no
 * other feature, and `platform/`, `data/`, `results/`, `editor/`, `components/` and
 * `primitives/` import no feature.
 *
 * The list only shrinks. `clientBoundaries.client.test.ts` fails on an edge that is not here, on an edge
 * whose count grew, and on an entry whose edge is gone or smaller: lower the entry or delete it in
 * the change that removes the import. Most edges are shared parts that sit in one feature and are
 * used by another, such as the SQL tab's result grid and strip, which the Redis tab reuses. The fix moves the part
 * to the folder both may import (`results/`, `workspace/` or `data/`).
 */
export const FEATURE_EDGES: Record<string, number> = {
  'data -> features/redis': 1,
  'editor -> features/redis': 2,
  'features/clusterMonitor -> features/oidcSignIn': 1,
  'features/commandPalette -> features/redis': 1,
  'features/commandPalette -> features/sidebar': 1,
  'features/footer -> features/aiActivity': 1,
  'features/modals -> features/aiActivity': 5,
  'features/modals -> features/commandPalette': 1,
  'features/modals -> features/databaseMap': 7,
  'features/modals -> features/oidcSignIn': 1,
  'features/modals -> features/redis': 2,
  'features/modals -> features/sidebar': 6,
  'features/modals -> features/sqlQuery': 4,
  'features/modals -> features/userManagement': 3,
  'features/mongodbQuery -> features/aiActivity': 9,
  'features/mongodbQuery -> features/modals': 1,
  'features/oidcSignIn -> features/modals': 1,
  'features/redis -> features/aiActivity': 1,
  'features/redis -> features/mongodbQuery': 4,
  'features/redis -> features/sidebar': 5,
  'features/redis -> features/sqlQuery': 28,
  'features/sidebar -> features/modals': 3,
  'features/sidebar -> features/oidcSignIn': 2,
  'features/sidebar -> features/redis': 1,
  'features/sidebar -> features/tips': 1,
  'features/sqlQuery -> features/aiActivity': 3,
  'features/sqlQuery -> features/databaseMap': 1,
  'features/sqlQuery -> features/mongodbQuery': 10,
  'platform -> features/tips': 1,
  'results -> features/aiActivity': 1,
  'results -> features/modals': 1,
  'results -> features/mongodbQuery': 1,
  'results -> features/sqlQuery': 13
};
