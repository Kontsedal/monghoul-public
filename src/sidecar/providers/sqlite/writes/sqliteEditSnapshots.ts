/**
 * SQLite's edit snapshots: the shared store (`sql/writes/sqlEditSnapshots.ts`)
 * with SQLite's capture and its size estimate. The limits (30 minutes, 20 snapshots, 32 MiB), the
 * tokens and the view are the store's. A row keeps its key and a 64-character hash, never its
 * values, so a snapshot stays small.
 */
import { SqlEditSnapshots } from '../../sql/writes/sqlEditSnapshots';
import type { SqliteEditCapture } from './sqliteEditCapture';

/** A rough size: the texts the snapshot holds, two bytes a character, and a fixed part a row. */
function sqliteCaptureSize(capture: SqliteEditCapture): number {
  let chars = JSON.stringify(capture.columns).length + JSON.stringify(capture.insert).length;
  for (const row of capture.rows) {
    chars += 64 + (row.hash?.length ?? 0);
    for (const value of row.key ?? [])
      chars += 'text' in value ? value.text.length : value.hex.length;
  }
  return chars * 2;
}

export class SqliteEditSnapshots extends SqlEditSnapshots<SqliteEditCapture> {
  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    super({ ...options, sizeOf: sqliteCaptureSize });
  }
}
