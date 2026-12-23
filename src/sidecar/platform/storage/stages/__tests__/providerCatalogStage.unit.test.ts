import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { providerCatalogStage } from '@sidecar/platform/storage/stages/providerCatalog';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';

/**
 * The stage `p01-provider-catalog`: the four provider tables, created empty, with their keys,
 * CHECKs, defaults and cascades, and nothing else changed.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = providerCatalogStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);
const TABLES = [
  'provider_catalog_scopes',
  'provider_pins',
  'provider_resources',
  'provider_write_receipts'
];

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const run = (sqlite: Database, stages: readonly MigrationStage[] = THROUGH) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.1.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

function beforeStage(fixture: string): Database {
  const sqlite = load(fixture);
  run(sqlite, EARLIER);
  return sqlite;
}

/** A store at the head of this stage, with one profile and its provider rows. */
function withRows(): Database {
  const sqlite = beforeStage(SEEDED[0] as string);
  run(sqlite);
  sqlite.exec(`
    INSERT INTO connections (id, provider_id, name, created_at, updated_at)
      VALUES ('pg1', 'postgresql', 'Postgres', 1, 1);
    INSERT INTO provider_resources (id, connection_id, provider_id, config_revision, locator_version,
      locator_key, locator, parent_key, kind, name, metadata, observed_at)
      VALUES ('pr:1', 'pg1', 'postgresql', 1, 1, 'k1', '{}', 'root', 'database', 'shop', '{}', 1);
    INSERT INTO provider_catalog_scopes (connection_id, config_revision, parent_key, filter_key,
      filter, listing_generation, coverage, observed_at)
      VALUES ('pg1', 1, 'root', 'f1', '[1,[],false]', 1, 'complete', 1);
    INSERT INTO provider_pins (id, connection_id, provider_id, locator_version, locator_key,
      locator, display_name, created_at)
      VALUES ('pin1', 'pg1', 'postgresql', 1, 'k1', '{}', 'shop', 1);
    INSERT INTO provider_write_receipts (operation_id, connection_id, provider_id, request_digest,
      submitted_digest, requester_id, target_connection_id, config_revision, target_database,
      origin, phase, created_at, updated_at)
      VALUES ('op1', 'pg1', 'postgresql', 'd1', 's1', 'user:local', 'pg1', 1, 'shop', 'user',
        'committed', 1, 1);
  `);
  return sqlite;
}

const all = (sqlite: Database, sql: string) => sqlite.query(sql).all() as Record<string, unknown>[];
const fails = (sqlite: Database, sql: string) => {
  try {
    sqlite.exec(sql);
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('p01-provider-catalog', () => {
  it('follows the connections stage, rebuilds nothing and drops nothing', () => {
    expect(STAGES[INDEX - 1]?.id).toBe('p01-connections-provider-config');
    expect(providerCatalogStage.rebuilds(new Database(':memory:'))).toEqual([]);
    expect(providerCatalogStage.drops).toEqual({ columns: [], tables: [] });
  });

  for (const fixture of ALL) {
    it(`${fixture}: creates the four empty tables and changes nothing else`, () => {
      const sqlite = beforeStage(fixture);
      const before = structure(sqlite);

      expect(run(sqlite)).toEqual([STAGE_ID]);

      const after = structure(sqlite);
      const added = Object.keys(after).filter((key) => !(key in before));
      expect(added.sort()).toEqual([
        'index idx_provider_resources_parent',
        ...TABLES.map((table) => `table ${table}`)
      ]);
      // Every table and index that was there keeps its structure.
      for (const key of Object.keys(before)) {
        if (key !== 'table migration_ledger') expect(after[key]).toEqual(before[key]);
      }
      for (const table of TABLES) {
        expect(all(sqlite, `SELECT count(*) AS n FROM ${table}`)).toEqual([{ n: 0 }]);
      }
      expect(JSON.parse(readLedger(sqlite)?.at(-1)?.details ?? '{}')).toEqual({
        created: [
          'provider_resources',
          'provider_catalog_scopes',
          'provider_pins',
          'provider_write_receipts'
        ]
      });
    });
  }

  it('the four tables equal the head schema', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    // This stage and the later ones: sc09 adds a receipt column.
    run(sqlite, STAGES);
    const head = new Database(':memory:');
    createTables(head);
    const upgraded = structure(sqlite);
    const fresh = structure(head);
    for (const key of [
      ...TABLES.map((table) => `table ${table}`),
      'index idx_provider_resources_parent'
    ]) {
      expect({ key, shape: upgraded[key] }).toEqual({ key, shape: fresh[key] });
    }
  });

  it('a deleted profile deletes its resources, scopes and pins and keeps its receipts', () => {
    const sqlite = withRows();

    sqlite.exec("DELETE FROM connections WHERE id = 'pg1'");

    for (const table of ['provider_resources', 'provider_catalog_scopes', 'provider_pins']) {
      expect({ table, rows: all(sqlite, `SELECT 1 FROM ${table}`) }).toEqual({ table, rows: [] });
    }
    expect(
      all(
        sqlite,
        'SELECT operation_id, connection_id, target_connection_id FROM provider_write_receipts'
      )
    ).toEqual([{ operation_id: 'op1', connection_id: null, target_connection_id: 'pg1' }]);

    // A new profile with the same ID does not take the receipt back: connection_id stays NULL, and
    // the authority check reads it, not the target.
    sqlite.exec(
      "INSERT INTO connections (id, provider_id, name, created_at, updated_at) VALUES ('pg1', 'postgresql', 'Again', 2, 2)"
    );
    expect(all(sqlite, 'SELECT connection_id FROM provider_write_receipts')).toEqual([
      { connection_id: null }
    ]);
  });

  it('a pin stays when its cached resource goes (no foreign key between them)', () => {
    const sqlite = withRows();

    sqlite.exec('DELETE FROM provider_resources');

    expect(all(sqlite, 'SELECT id FROM provider_pins')).toEqual([{ id: 'pin1' }]);
  });

  it('each CHECK and key refuses a value outside it', () => {
    const sqlite = withRows();
    const refusals = [
      'UPDATE provider_resources SET config_revision = 0',
      'UPDATE provider_catalog_scopes SET config_revision = 0',
      "UPDATE provider_catalog_scopes SET coverage = 'unknown'",
      'UPDATE provider_write_receipts SET modified_by_user = 2',
      "UPDATE provider_write_receipts SET origin = 'system'",
      "UPDATE provider_write_receipts SET phase = 'done'",
      'UPDATE provider_write_receipts SET config_revision = 0',
      `INSERT INTO provider_resources (id, connection_id, provider_id, config_revision,
         locator_version, locator_key, locator, parent_key, kind, name, metadata, observed_at)
         VALUES ('pr:2', 'pg1', 'postgresql', 1, 1, 'k1', '{}', 'root', 'database', 'x', '{}', 1)`,
      `INSERT INTO provider_pins (id, connection_id, provider_id, locator_version, locator_key,
         locator, display_name, created_at)
         VALUES ('pin2', 'pg1', 'postgresql', 1, 'k1', '{}', 'x', 1)`,
      `INSERT INTO provider_catalog_scopes (connection_id, config_revision, parent_key, filter_key,
         filter, listing_generation, coverage, observed_at)
         VALUES ('pg1', 1, 'root', 'f1', '[1,[],false]', 2, 'partial', 2)`,
      `INSERT INTO provider_catalog_scopes (connection_id, config_revision, parent_key, filter_key,
         listing_generation, coverage, observed_at)
         VALUES ('pg1', 1, 'root', 'f2', 2, 'partial', 2)`,
      `INSERT INTO provider_pins (id, connection_id, provider_id, locator_version, locator_key,
         locator, display_name, created_at)
         VALUES ('pin3', 'gone', 'postgresql', 1, 'k3', '{}', 'x', 1)`
    ];
    for (const sql of refusals)
      expect({ sql, refused: fails(sqlite, sql) !== null }).toEqual({ sql, refused: true });
    // Each phase and origin the contract names is taken.
    for (const phase of [
      'registered',
      'executing',
      'commit-pending',
      'not-dispatched',
      'committed',
      'rolled-back',
      'unknown'
    ]) {
      expect(fails(sqlite, `UPDATE provider_write_receipts SET phase = '${phase}'`)).toBeNull();
    }
    expect(fails(sqlite, "UPDATE provider_write_receipts SET origin = 'mcp'")).toBeNull();
    for (const coverage of ['partial', 'complete', 'stale']) {
      expect(
        fails(sqlite, `UPDATE provider_catalog_scopes SET coverage = '${coverage}'`)
      ).toBeNull();
    }
  });

  it('the defaults: a resource is not stale, a pin sorts first, a receipt is not edited', () => {
    const sqlite = withRows();
    expect(all(sqlite, 'SELECT stale FROM provider_resources')).toEqual([{ stale: 0 }]);
    expect(all(sqlite, 'SELECT sort_order FROM provider_pins')).toEqual([{ sort_order: 0 }]);
    expect(all(sqlite, 'SELECT modified_by_user FROM provider_write_receipts')).toEqual([
      { modified_by_user: 0 }
    ]);
  });

  it('a store that already holds one of the tables stops the stage, which changes nothing', () => {
    // Each table in its full head shape, so only the plain CREATE TABLE can refuse it.
    const head = new Database(':memory:');
    createTables(head);
    for (const table of TABLES) {
      const sqlite = beforeStage(SEEDED[0] as string);
      const { sql } = head
        .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table) as { sql: string };
      sqlite.exec(sql);
      const before = structure(sqlite);
      let stop: StoreStartupError | null = null;
      try {
        run(sqlite);
      } catch (error) {
        stop = error as StoreStartupError;
      }
      expect({ table, code: stop?.code }).toEqual({ table, code: 'STORE_STAGE_FAILED' });
      expect(structure(sqlite)).toEqual(before);
      expect(readLedger(sqlite)?.map((row) => row.stageId)).toEqual(EARLIER.map((s) => s.id));
    }
  });

  it('runs once: a second start applies nothing', () => {
    const sqlite = beforeStage(SEEDED[0] as string);
    run(sqlite);
    const after = structure(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(structure(sqlite)).toEqual(after);
  });
});
