import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { legacyLogRedactionStage } from '@sidecar/platform/storage/stages/legacyLogRedaction';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `p01-legacy-log-redaction`: a row written before 2.1 keeps no credential in its query
 * or its error, and no folder in its error or its transfer metadata. A row of the new owner and a
 * value the stage cannot read stay as they are.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string }[];
};

function store(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  return sqlite;
}

function legacy(
  sqlite: Database,
  id: string,
  values: { code?: string | null; error?: string | null; metadata?: string | null }
) {
  sqlite
    .query(
      `INSERT INTO operation_logs (id, operation_type, query_code, error, result_metadata,
        duration_ms, status, created_at) VALUES (?, 'export', ?, ?, ?, 1, 'success', 1)`
    )
    .run(id, values.code ?? null, values.error ?? null, values.metadata ?? null);
}

const row = (sqlite: Database, id: string) =>
  sqlite
    .query('SELECT query_code, error, result_metadata FROM operation_logs WHERE id = ?')
    .get(id) as { query_code: string | null; error: string | null; result_metadata: string | null };

describe('p01-legacy-log-redaction', () => {
  it('redacts the query, the error and the metadata paths of a legacy row', () => {
    const sqlite = store();
    legacy(sqlite, 'L1', {
      code: "db.createUser({user: 'a', pwd: 'OldSecret', roles: []})",
      error: "ENOENT: open 'C:\\Users\\Alice\\Private\\dump.json' (mongodb://admin:hunter2@h)",
      metadata: JSON.stringify({
        filePath: 'C:\\Users\\Alice\\out.json',
        dirPath: '/home/a/dumps',
        count: 3
      })
    });
    const details = legacyLogRedactionStage.apply(sqlite);
    const after = row(sqlite, 'L1');
    expect(after.query_code).toBe("db.createUser({user: 'a', pwd: '[redacted]', roles: []})");
    expect(after.error).not.toContain('Alice');
    expect(after.error).not.toContain('hunter2');
    expect(after.error).toContain('dump.json');
    expect(JSON.parse(after.result_metadata ?? '{}')).toEqual({
      filePath: 'out.json',
      dirPath: 'dumps',
      count: 3
    });
    expect(details).toEqual({ logs: 1, redacted: 1 });
  });

  it('writes no row it does not change, and leaves new rows and unreadable metadata', () => {
    const sqlite = store();
    legacy(sqlite, 'clean', { code: 'db.orders.find({})', metadata: '{"count":1}' });
    legacy(sqlite, 'broken', { metadata: '{not json' });
    legacy(sqlite, 'array', { metadata: '["C:\\\\a\\\\b.json"]' });
    sqlite.exec(
      `INSERT INTO operation_logs (id, operation_type, query_code, duration_ms, status, created_at,
        activity_version, category, action) VALUES
        ('new', 'query', 'connect("mongodb://admin:kept@h")', 1, 'success', 1, 1, 'query', 'execute')`
    );
    const before = sqlite.query('SELECT * FROM operation_logs ORDER BY id').all();
    expect(legacyLogRedactionStage.apply(sqlite)).toEqual({ logs: 3, redacted: 0 });
    expect(sqlite.query('SELECT * FROM operation_logs ORDER BY id').all()).toEqual(before);
  });

  it('runs once over every v1 fixture at the end of the stage list, and a second run changes nothing', () => {
    // Only stages that leave the operation logs alone come after it.
    const at = STAGES.findIndex((stage) => stage.id === 'p01-legacy-log-redaction');
    expect(STAGES.slice(at + 1).map((stage) => stage.id)).toEqual([
      'p04-write-receipt-indexes',
      'ch04-provider-descriptions',
      'ed04-auto-saved-splits',
      'sc09-transaction-receipts',
      'sa06-catalog-page-order',
      'sn05-redis-tab-type',
      'bl01-favorite-view-columns',
      'ms01-mongodb-stage-edits',
      'sv01-favorite-saved-by'
    ]);
    for (const { file } of manifest.fixtures) {
      const sqlite = new Database(':memory:');
      sqlite.exec('PRAGMA foreign_keys = OFF');
      sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, file), 'utf8')}\nCOMMIT;`);
      sqlite.exec('PRAGMA foreign_keys = ON');
      runStages(sqlite, {
        stages: STAGES,
        appVersion: '2.1.0-test',
        detectedFormat: 'v1:unmatched',
        backupFile: 'monghoul.db'
      });
      const ledger = readLedger(sqlite)?.find(
        (entry) => entry.stageId === legacyLogRedactionStage.id
      );
      expect(ledger, file).toBeDefined();
      const logs = (sqlite.query('SELECT count(*) AS n FROM operation_logs').get() as { n: number })
        .n;
      const before = sqlite.query('SELECT * FROM operation_logs ORDER BY id').all();
      expect(legacyLogRedactionStage.apply(sqlite)?.['redacted'], file).toBe(0);
      expect(sqlite.query('SELECT * FROM operation_logs ORDER BY id').all(), file).toEqual(before);
      expect(before).toHaveLength(logs);
      sqlite.close();
    }
  });
});
