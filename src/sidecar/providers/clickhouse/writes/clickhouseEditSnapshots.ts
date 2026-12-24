/**
 * ClickHouse's edit snapshots: the shared store
 * (`sql/writes/sqlEditSnapshots.ts`) with ClickHouse's capture and its size estimate. The limits (30
 * minutes, 20 snapshots, 32 MiB), the tokens and the view are the store's. One result is at most
 * `SQL_RESULT_PAYLOAD_BYTES` of cells, so one snapshot stays well under the store's bound.
 */
import { SqlEditSnapshots } from '../../sql/writes/sqlEditSnapshots';
import type { ClickhouseEditCapture } from './clickhouseEditCapture';

/** A rough size: the texts the snapshot holds, two bytes a character, and a fixed part a row. */
function clickhouseCaptureSize(capture: ClickhouseEditCapture): number {
  let chars =
    JSON.stringify(capture.columns).length +
    JSON.stringify(capture.insert).length +
    JSON.stringify(capture.attributes).length;
  for (const row of capture.rows) {
    chars += 64;
    for (const text of row.key) chars += text.length;
    for (const cell of row.cells) chars += typeof cell === 'string' ? cell.length : 4;
  }
  return chars * 2;
}

export class ClickhouseEditSnapshots extends SqlEditSnapshots<ClickhouseEditCapture> {
  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    super({ ...options, sizeOf: clickhouseCaptureSize });
  }
}
