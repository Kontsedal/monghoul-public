/** The shape of one migration stage. The list is `migrationStages.ts`. */
import type { Database } from 'bun:sqlite';

/** What a stage records in its ledger row: names and counts only, never a row value or a secret. */
export type StageDetails = Record<string, unknown>;

export interface MigrationStage {
  /** The fixed ID the ledger records: `<package>-<slug>` in lower case, or `v1-baseline`. */
  id: string;
  /**
   * The tables the body rebuilds on this store (`rebuildTable.ts`). The runner turns foreign keys
   * off around such a stage and checks them before commit, and inspection refuses an unknown
   * column in these tables.
   */
  rebuilds(sqlite: Database): string[];
  /**
   * The rebuilt tables whose rebuild carries a column no release creates (`carryUnknown`).
   * Inspection keeps such a column in these tables instead of stopping, unless another pending
   * stage rebuilds the table without carrying.
   */
  carries?: readonly string[];
  /**
   * The columns (`table.column`) and the tables the body drops. Inspection reads the columns, so
   * an index on one of them stops startup before the copy; the body counts what it drops.
   */
  drops: { columns: readonly string[]; tables: readonly string[] };
  /**
   * The body. It runs inside the runner's transaction and opens none of its own, and it is
   * synchronous: the driver needs `BEGIN ... COMMIT` with no `await` between.
   *
   * An error it throws reaches the user: its message goes into the `STARTUP_FAILED` line and onto
   * the failure screen. So the message names tables, columns, stages and counts only,
   * never a row value, a URI or a secret. SQLite's own messages name constraints, not values.
   */
  apply(sqlite: Database): StageDetails | undefined;
}
