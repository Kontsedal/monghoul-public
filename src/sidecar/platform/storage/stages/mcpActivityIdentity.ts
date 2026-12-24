/**
 * Stage 8, `m07-mcp-activity-identity`: an assistant's request keeps its operation and its
 * digests on the audit row.
 *
 * It adds four `mcp_activity` columns: `operation_id`, the operation a request belongs to;
 * `submitted_digest`, the fingerprint of what the assistant submitted; `executed_digest`, the
 * digest of the source the user approved; and `modified_by_user`, whether the user changed the
 * source before approving it. The two digests are different encodings, so a row never infers the
 * edit from them. The `ADD COLUMN`s have no default and rewrite no row: an older row reads NULL
 * in all four, because nothing about its operation is known.
 */
import type { MigrationStage } from './stage';

export const mcpActivityIdentityStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm07-mcp-activity-identity',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    sqlite.exec('ALTER TABLE mcp_activity ADD COLUMN operation_id TEXT');
    sqlite.exec('ALTER TABLE mcp_activity ADD COLUMN submitted_digest TEXT');
    sqlite.exec('ALTER TABLE mcp_activity ADD COLUMN executed_digest TEXT');
    sqlite.exec('ALTER TABLE mcp_activity ADD COLUMN modified_by_user INTEGER');
    const { n } = sqlite.query('SELECT count(*) AS n FROM mcp_activity').get() as { n: number };
    return { activityRows: n };
  }
};
