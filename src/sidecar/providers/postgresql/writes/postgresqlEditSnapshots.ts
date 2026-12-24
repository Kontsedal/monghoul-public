/**
 * PostgreSQL's edit snapshots: the shared store (`sql/writes/sqlEditSnapshots.ts`) with PostgreSQL's
 * capture and its size estimate. The limits, the tokens and the view are the store's.
 */
import {
  type EditSnapshot as SqlEditSnapshot,
  SqlEditSnapshots
} from '../../sql/writes/sqlEditSnapshots';
import type { EditCapture } from './postgresqlEditCapture';

export { EDIT_SNAPSHOT_MAX, EDIT_SNAPSHOT_TTL_MS } from '../../sql/writes/sqlEditSnapshots';

export type EditSnapshot = SqlEditSnapshot<EditCapture>;

/** A rough size: the texts the snapshot holds, two bytes a character, and a fixed part a row. */
function sizeOf(capture: EditCapture): number {
  let chars = JSON.stringify(capture.columns).length + JSON.stringify(capture.insert).length;
  for (const row of capture.rows) {
    chars += row.tableoid.length + row.xmin.length + row.ctid.length + 22 + 64;
    for (const text of row.key) chars += text.length;
  }
  return chars * 2;
}

export class PostgresqlEditSnapshots extends SqlEditSnapshots<EditCapture> {
  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    super({ ...options, sizeOf });
  }
}
