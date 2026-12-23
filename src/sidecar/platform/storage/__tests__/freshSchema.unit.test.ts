import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { prepareStore, V1_STORE_FILE } from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { structure } from '@tests/helpers/store/sqliteSchema';

/**
 * The head schema: a fresh install creates it directly, and every v1 store reaches the same
 * structure through the stages. A schema change made in `schemaSql.ts` without a stage, or in a
 * stage without `schemaSql.ts`, fails here.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: 'format' | 'seeded' }[];
};
const APP_VERSION = '2.0.0-test';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: Windows may hold a file a finalizer has not released.
    }
  }
});

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fresh-schema-'));
  dirs.push(dir);
  return dir;
}

/** One start through the startup sequence; returns the structure of the store it left. */
function startAndRead(dir: string): {
  structure: Record<string, unknown>;
  ledger: ReturnType<typeof readLedger>;
  workspaces: number;
  panels: number;
} {
  const plan = prepareStore(dir, { stages: STAGES, appVersion: APP_VERSION });
  const sqlite = new Database(plan.dbPath);
  try {
    sqlite.exec('PRAGMA foreign_keys = ON');
    upgradeStore(sqlite, { stages: STAGES, appVersion: APP_VERSION, dataDir: dir, plan });
    const count = (table: string) =>
      (sqlite.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    return {
      structure: structure(sqlite),
      ledger: readLedger(sqlite),
      workspaces: count('workspace'),
      panels: count('panels')
    };
  } finally {
    sqlite.close();
  }
}

const fresh = () => startAndRead(dataDir());

describe('the head schema', () => {
  it('a fresh install creates the head schema with every stage recorded', () => {
    const store = fresh();

    const head = new Database(':memory:');
    createTables(head);
    const { 'table migration_ledger': ledgerTable, ...tables } = store.structure;
    expect(tables).toEqual(structure(head));
    expect(ledgerTable).toBeDefined();
    expect(
      store.ledger?.map((row) => [row.stageId, row.ordinal, row.detectedFormat, row.backupFile])
    ).toEqual(STAGES.map((stage, index) => [stage.id, index + 1, 'fresh', null]));
    // The default workspace and its first panel come in the same transaction.
    expect([store.workspaces, store.panels]).toEqual([1, 1]);
  });

  for (const fixture of manifest.fixtures) {
    it(`${fixture.file} upgraded to head equals a fresh head store`, () => {
      const dir = dataDir();
      const writer = new Database(join(dir, V1_STORE_FILE));
      writer.exec('PRAGMA foreign_keys = OFF');
      writer.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture.file), 'utf8')}\nCOMMIT;`);
      writer.close();

      const upgraded = startAndRead(dir);

      expect(upgraded.structure).toEqual(fresh().structure);
      expect(upgraded.ledger?.map((row) => row.stageId)).toEqual(STAGES.map((stage) => stage.id));
    });
  }
});
