/**
 * Stage 15, `p01-legacy-log-redaction`: the operation logs written before 2.1 keep no credential
 * and no folder.
 *
 * 2.1 reads a legacy row through the activity API: its `query_code` is the request a detail shows
 * and the text a search reads, and its `error` is the stored message. Early 1.x builds stored a
 * query's text with its credentials, and an error or a transfer's metadata with the full local
 * path. The new writers redact before they store, and a search runs in SQL over the
 * stored text, so the old rows are redacted where they are stored, once:
 * - `query_code` through `redactQueryText`, the redaction of every MongoDB query a row keeps;
 * - `error` through `redactQueryText` and `withoutFolders`, as the owner's stored message;
 * - the `filePath` and `dirPath` of `result_metadata` cut to their base names.
 *
 * A row the redaction does not change is not written. A metadata value that is not a JSON object
 * stays as it is: the decoder reads it as unavailable. The rows of the new owner
 * (`activity_version` set) are not touched. The ledger row counts the rows read and the rows
 * changed, never a value.
 */
import { redactQueryText } from '@shared/query/queryRedaction';
import { baseName, withoutFolders } from '../../../operations/activity/transferFacts';
import type { MigrationStage } from './stage';

interface LegacyRow {
  id: string;
  query_code: string | null;
  error: string | null;
  result_metadata: string | null;
}

const PATH_KEYS = ['filePath', 'dirPath'] as const;

/** The metadata with its paths cut to base names, or undefined when nothing changes. */
function redactedMetadata(text: string | null): string | undefined {
  if (text === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  let changed = false;
  for (const key of PATH_KEYS) {
    const path = record[key];
    if (typeof path !== 'string') continue;
    const name = baseName(path) ?? '';
    if (name !== path) {
      record[key] = name;
      changed = true;
    }
  }
  return changed ? JSON.stringify(record) : undefined;
}

export const legacyLogRedactionStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'p01-legacy-log-redaction',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite) {
    const rows = sqlite
      .query(
        `SELECT id, query_code, error, result_metadata FROM operation_logs
         WHERE activity_version IS NULL
           AND (query_code IS NOT NULL OR error IS NOT NULL OR result_metadata IS NOT NULL)`
      )
      .all() as LegacyRow[];
    const update = sqlite.query(
      'UPDATE operation_logs SET query_code = ?, error = ?, result_metadata = ? WHERE id = ?'
    );
    let changed = 0;
    for (const row of rows) {
      const code = row.query_code === null ? null : redactQueryText(row.query_code);
      const error = row.error === null ? null : withoutFolders(redactQueryText(row.error));
      const metadata = redactedMetadata(row.result_metadata);
      if (code === row.query_code && error === row.error && metadata === undefined) continue;
      update.run(code, error, metadata ?? row.result_metadata, row.id);
      changed += 1;
    }
    return { logs: rows.length, redacted: changed };
  }
};
