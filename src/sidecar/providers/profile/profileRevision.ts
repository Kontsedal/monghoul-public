/**
 * Which MongoDB profile edits raise the configuration revision, classed per stored column. A
 * display or view column keeps the revision. Every other column holds something a client reads when
 * it connects or a run reads when it starts, so a change raises the revision once and marks the old
 * revision's resources and snapshots stale.
 *
 * A doubtful column is classed on the safe side:
 * - `replicaSetName`, `connectionType` and `readPreference` are client options
 *   (`mongoClientOptions.ts`).
 * - `host`, `port`, `defaultDatabase` and `connectionMode` are the form's copy of the endpoint;
 *   they change with the URI.
 * - `timeout` sets `serverSelectionTimeoutMS` and `socketTimeoutMS`, so the client is rebuilt; it
 *   stays a policy field.
 * - `autoExplain` and `autoRunOnOpen` are policy.
 * - `autoSchemaAnalysis` and `schemaSampleSize` affect only background analysis and the sidebar
 *   (view).
 * - `stageEdits` only decides whether the window stages edits; each write names the revision, so it
 *   is view and an open result stays editable.
 */

export type ProfileColumnClass = 'display' | 'view' | 'config';

/** Drizzle column names of `connections` that a profile edit writes, with their class. */
export const MONGODB_PROFILE_COLUMNS: Readonly<Record<string, ProfileColumnClass>> = {
  name: 'display',
  color: 'display',
  filterConfig: 'view',
  autoSchemaAnalysis: 'view',
  schemaSampleSize: 'view',
  stageEdits: 'view',
  uri: 'config',
  connectionMode: 'config',
  host: 'config',
  port: 'config',
  defaultDatabase: 'config',
  connectionType: 'config',
  replicaSetName: 'config',
  readPreference: 'config',
  sshConfig: 'config',
  sslConfig: 'config',
  authConfig: 'config',
  timeout: 'config',
  resultCap: 'config',
  autoExplain: 'config',
  autoRunOnOpen: 'config',
  writeProtection: 'config',
  storeResultDocs: 'config'
};

/** Whether a write that changed `columns` raises the revision. An unlisted column does: the safe side. */
export function bumpsMongoRevision(columns: readonly string[]): boolean {
  return columns.some((column) => {
    const kind = MONGODB_PROFILE_COLUMNS[column];
    return kind !== 'display' && kind !== 'view';
  });
}

/**
 * The configuration columns no client reads: a run or a tab reads them when it starts, so they
 * make snapshots stale, not clients. `timeout` is not here, because it is a client option.
 */
const RUN_POLICY_COLUMNS = new Set([
  'resultCap',
  'autoExplain',
  'autoRunOnOpen',
  'writeProtection',
  'storeResultDocs'
]);

/**
 * Whether a write that changed `columns` changes what a client is opened with, so the profile's
 * clients and tunnels close. A run policy edit raises the revision and keeps
 * them: a running query goes on. An unlisted column changes the client: the safe side.
 */
export function changesMongoClient(columns: readonly string[]): boolean {
  return columns.some((column) => {
    const kind = MONGODB_PROFILE_COLUMNS[column];
    return kind !== 'display' && kind !== 'view' && !RUN_POLICY_COLUMNS.has(column);
  });
}
