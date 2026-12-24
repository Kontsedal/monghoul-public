/**
 * Which part of a MongoDB profile a client is opened with.
 *
 * The configuration revision rises on any configuration edit, also one no client reads: the result
 * cap, the run policy, write protection, result storage (`profileRevision.ts`). A pooled client
 * that a newer revision would replace for such an edit would be closed under a running query for
 * nothing. So the pools compare this key too: a caller with a newer revision and the same key
 * adopts the client, and only a different key replaces it.
 */
import { createHash } from 'node:crypto';
import type { ConnectionData } from '@shared/connectionTypes';

/**
 * The `ConnectionData` fields no client reads: identity, display, view, policy and cached data. Every
 * other field counts, also one added later: the safe side is a client that opens again.
 */
const NOT_CLIENT_FIELDS = new Set<string>([
  'id',
  'configRevision',
  'name',
  'color',
  'dbFilterMode',
  'filteredDatabases',
  'collectionFilterMode',
  'filteredCollections',
  'childFilters',
  'autoSchemaAnalysis',
  'schemaSampleSize',
  'resultCap',
  'autoExplain',
  'autoRunOnOpen',
  'writeProtection',
  'storeResultDocs',
  'stageEdits',
  'serverVersion',
  'folderId'
]);

/**
 * A digest of the fields a client is opened with. Two reads of one profile with the same key open
 * the same client. The digest holds no secret in readable form.
 */
export function clientConfigKey(connection: ConnectionData): string {
  const fields = Object.entries(connection)
    .filter(([field, value]) => !NOT_CLIENT_FIELDS.has(field) && value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
