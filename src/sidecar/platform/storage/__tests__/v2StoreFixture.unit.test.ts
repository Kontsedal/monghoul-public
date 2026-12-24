import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The 2.0 store fixture: the store the 2.0 code wrote. It matches its hash, its ledger is the ten
 * 2.0 stages, it is served, and it holds each kind of data only 2.0 code writes.
 */

const ROOT = REPO_ROOT;
const DIR = join(ROOT, 'tests', 'fixtures', 'v2Stores');

interface Entry {
  file: string;
  ref: string;
  lastStage: string;
  secrets: string;
  input: { file: string; sha256: string };
  sha256: string;
  written: string[];
  counts: Record<string, number>;
}

const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')) as {
  generatorSha256: string;
  generatorFiles: string[];
  packages: Record<string, { ref: string; installed: string | null }>;
  fixtures: Entry[];
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function load(entry: Entry): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(DIR, entry.file), 'utf8')}\nCOMMIT;`);
  return sqlite;
}

const one = <T>(sqlite: Database, sql: string, ...params: string[]) =>
  sqlite.query(sql).get(...params) as T;

describe('the 2.0 store fixture', () => {
  const entry = manifest.fixtures.find((f) => f.file === 'v2.0-mg01.sql') as Entry;

  it('names the generator that made it: its files hash as the manifest says, and its packages', () => {
    // The generator hashes its files joined by a newline (`scripts/v2-store-fixture.ts`).
    const generator = manifest.generatorFiles
      .map((file) => readFileSync(join(ROOT, file), 'utf8'))
      .join('\n');
    expect(sha256(generator)).toBe(manifest.generatorSha256);
    expect(Object.keys(manifest.packages)).toContain('drizzle-orm');
    for (const [name, versions] of Object.entries(manifest.packages)) {
      expect({ name, installed: typeof versions.installed }).toEqual({ name, installed: 'string' });
    }
  });

  it('matches its hash, and its input matches the v1 fixture it names', () => {
    expect(entry).toBeDefined();
    expect(sha256(readFileSync(join(DIR, entry.file), 'utf8'))).toBe(entry.sha256);
    expect(sha256(readFileSync(join(ROOT, entry.input.file), 'utf8'))).toBe(entry.input.sha256);
  });

  it('holds the ten 2.0 stages in its ledger, is served, and has no broken reference', () => {
    const sqlite = load(entry);
    const ledger = sqlite
      .query('SELECT stage_id, app_version FROM migration_ledger ORDER BY ordinal')
      .all() as { stage_id: string; app_version: string }[];
    expect(ledger.map((row) => row.stage_id)).toEqual(STAGES.slice(0, 10).map((s) => s.id));
    expect(ledger.at(-1)?.stage_id).toBe(entry.lastStage);
    expect(new Set(ledger.map((row) => row.app_version))).toEqual(new Set(['2.0.0-rc.1']));
    expect(
      JSON.parse(
        one<{ value: string }>(sqlite, "SELECT value FROM kv WHERE key = 'startup.served'").value
      )
    ).toMatchObject({ count: 1 });
    expect(sqlite.query('PRAGMA foreign_key_check').all()).toEqual([]);
    sqlite.close();
  });

  it('holds the row counts the manifest lists', () => {
    const sqlite = load(entry);
    for (const [table, count] of Object.entries(entry.counts)) {
      expect({
        table,
        n: one<{ n: number }>(sqlite, `SELECT count(*) AS n FROM ${table}`).n
      }).toEqual({ table, n: count });
    }
    sqlite.close();
  });

  it('holds each kind of data only 2.0 code writes', () => {
    const sqlite = load(entry);
    // Catalog listings of a database 1.x never listed, with a view and a validated collection.
    expect(
      sqlite
        .query(
          "SELECT listing, database, collection, state FROM mongodb_catalog_listings WHERE database = 'analytics' ORDER BY listing"
        )
        .all()
    ).toEqual([
      { listing: 'collections', database: 'analytics', collection: '', state: 'complete' },
      { listing: 'indexes', database: 'analytics', collection: 'events', state: 'complete' }
    ]);
    expect(
      one<{ n: number }>(
        sqlite,
        "SELECT count(*) AS n FROM collections WHERE name = 'daily_totals' AND type = 'view'"
      ).n
    ).toBe(1);
    // The pin and its node, through the 2.0 pin owner.
    const pin = one<{ id: string }>(
      sqlite,
      "SELECT id FROM pinned_collections WHERE db_name = 'analytics' AND collection_name = 'events'"
    );
    expect(
      one<{ n: number }>(
        sqlite,
        "SELECT count(*) AS n FROM sidebar_tree_nodes WHERE section = 'pinned' AND item_id = ?",
        pin.id
      ).n
    ).toBe(1);
    // The favorite the 2.0 delete kept: no profile, the former name.
    expect(
      one<Record<string, unknown>>(
        sqlite,
        "SELECT connection_id, former_connection_name FROM favorite_queries WHERE name = 'LDAP users'"
      )
    ).toEqual({ connection_id: null, former_connection_name: 'Fixture LDAP' });
    expect(
      one<{ n: number }>(
        sqlite,
        "SELECT count(*) AS n FROM connections WHERE id = 'fixture-conn-ldap'"
      ).n
    ).toBe(0);
    // The v2 tab result: its operation and its run target.
    const result = JSON.parse(
      one<{ result: string }>(
        sqlite,
        "SELECT result FROM tab_results WHERE tab_id = 'fixture-v2-tab-run'"
      ).result
    );
    expect(result).toMatchObject({
      operationId: 'fixture-op-tab-run',
      runTarget: { connectionId: 'fixture-conn-scram', database: 'shop' }
    });
    // The MCP audit row with the v2 identity columns.
    expect(
      one<Record<string, unknown>>(
        sqlite,
        'SELECT operation_id, submitted_digest, executed_digest, modified_by_user FROM mcp_activity WHERE operation_id IS NOT NULL'
      )
    ).toEqual({
      operation_id: 'fixture-op-mcp',
      submitted_digest: 'sha256:fixture-submitted',
      executed_digest: 'sha256:fixture-executed',
      modified_by_user: 1
    });
    // The 2.0 log rows in the shapes the 2.0 writers stored: a query with its
    // stripped response, the full local paths of a transfer, a failure that names a folder.
    const rows = sqlite
      .query(
        `SELECT operation_type, status, origin, error, result_metadata,
           query_response IS NOT NULL AS has_response
         FROM operation_logs WHERE created_at >= 1792000000 ORDER BY created_at`
      )
      .all() as {
      operation_type: string;
      status: string;
      origin: string;
      error: string | null;
      result_metadata: string | null;
      has_response: number;
    }[];
    expect(rows.map((row) => [row.operation_type, row.status, row.origin])).toEqual([
      ['query', 'success', 'user'],
      ['create', 'success', 'user'],
      ['export', 'success', 'user'],
      ['export', 'error', 'user'],
      ['query', 'success', 'mcp'],
      ['import', 'cancelled', 'user']
    ]);
    expect(rows.map((row) => row.has_response)).toEqual([1, 0, 0, 0, 1, 0]);
    expect(JSON.parse(rows[2]?.result_metadata ?? '{}')).toEqual({
      documentCount: 2,
      filePath: '/home/fixture/exports/orders.json',
      format: 'json'
    });
    expect(rows[3]?.error).toBe(
      "EACCES: permission denied, open '/home/fixture/exports/locked/orders.csv'"
    );
    expect(rows[5]).toMatchObject({ error: null });
    expect(JSON.parse(rows[5]?.result_metadata ?? '{}')).toEqual({
      dirPath: '/home/fixture/dumps/shop',
      format: 'json'
    });
    // The profile of a provider no build registers.
    expect(
      one<Record<string, unknown>>(
        sqlite,
        "SELECT provider_id FROM connections WHERE id = 'fixture-conn-future'"
      )
    ).toEqual({ provider_id: 'test-kv' });
    sqlite.close();
  });
});
