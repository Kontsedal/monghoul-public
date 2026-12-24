import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkLedger,
  type LedgerRow,
  readLedger,
  runStages
} from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { StoreStartupError } from '@sidecar/platform/storage/storeErrors';

/**
 * The migration ledger and its runner. The stages here are test stages over an in-memory or
 * temporary store; the real list is checked by its IDs.
 */

/** The IDs that have landed, in order. A new stage appends here; nothing else may change. */
const FROZEN_STAGE_IDS = [
  'v1-baseline',
  'm01-connections-identity',
  'm01-favorites-set-null',
  'm02-favorites-former-name',
  'm04-mongodb-catalog-listings',
  'm04-sidebar-nodes',
  'm04-tree-child-ids',
  'm07-mcp-activity-identity',
  'm07-mcp-tools-to-review',
  'm07-tabs-drop-page-size',
  'p01-connections-provider-config',
  'p01-provider-catalog',
  'p01-saved-work-variants',
  'p01-operation-logs-activity',
  'p01-legacy-log-redaction',
  'p04-write-receipt-indexes',
  'ch04-provider-descriptions',
  'ed04-auto-saved-splits',
  'sc09-transaction-receipts',
  'sa06-catalog-page-order',
  'sn05-redis-tab-type',
  'bl01-favorite-view-columns',
  'ms01-mongodb-stage-edits',
  'sv01-favorite-saved-by'
];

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

function stage(id: string, body: (sqlite: Database) => void): MigrationStage {
  return {
    id,
    rebuilds: () => [],
    drops: { columns: [], tables: [] },
    apply(sqlite) {
      body(sqlite);
      return { ran: id };
    }
  };
}

const createTable = (name: string) => (sqlite: Database) =>
  sqlite.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY)`);

const run = (sqlite: Database, stages: readonly MigrationStage[], extra = {}) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:v1.14.0',
    backupFile: 'monghoul.db',
    now: () => 1_700_000_000_000,
    ...extra
  });

const row = (stageId: string, ordinal: number, extra: Partial<LedgerRow> = {}): LedgerRow => ({
  stageId,
  ordinal,
  appVersion: '2.0.0',
  appliedAt: 1,
  detectedFormat: 'fresh',
  backupFile: null,
  details: null,
  ...extra
});

describe('the stage list', () => {
  it('starts with the frozen IDs in order', () => {
    expect(STAGES.slice(0, FROZEN_STAGE_IDS.length).map((s) => s.id)).toEqual(FROZEN_STAGE_IDS);
  });

  it('gives every stage an ID in the ID form, once', () => {
    const ids = STAGES.map((s) => s.id);
    for (const id of ids) {
      expect({
        id,
        // A lower-case hyphenated slug. The landed IDs keep their form: the list above pins them.
        ok: /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id)
      }).toEqual({
        id,
        ok: true
      });
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('runStages', () => {
  it('applies the stages in list order, each with its ledger row', () => {
    const sqlite = new Database(':memory:');
    const stages = [
      stage('m01-first', createTable('first')),
      stage('m01-second', createTable('second')),
      stage('m01-third', createTable('third'))
    ];

    expect(run(sqlite, stages, { runDetails: { keptTables: ['extra'] } })).toEqual([
      'm01-first',
      'm01-second',
      'm01-third'
    ]);

    expect(readLedger(sqlite)).toEqual([
      row('m01-first', 1, {
        appVersion: '2.0.0-test',
        appliedAt: 1_700_000_000_000,
        detectedFormat: 'v1:v1.14.0',
        backupFile: 'monghoul.db',
        // The run's own findings go into the first row it writes, with the stage's own details.
        details: JSON.stringify({ keptTables: ['extra'], ran: 'm01-first' })
      }),
      row('m01-second', 2, {
        appVersion: '2.0.0-test',
        appliedAt: 1_700_000_000_000,
        detectedFormat: 'v1:v1.14.0',
        backupFile: 'monghoul.db',
        details: JSON.stringify({ ran: 'm01-second' })
      }),
      row('m01-third', 3, {
        appVersion: '2.0.0-test',
        appliedAt: 1_700_000_000_000,
        detectedFormat: 'v1:v1.14.0',
        backupFile: 'monghoul.db',
        details: JSON.stringify({ ran: 'm01-third' })
      })
    ]);
  });

  it('applies no stage and writes nothing on a second start', () => {
    const sqlite = new Database(':memory:');
    const stages = [
      stage('m01-first', createTable('first')),
      stage('m01-second', createTable('second'))
    ];
    run(sqlite, stages);
    const changes = () => (sqlite.query('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();

    expect(run(sqlite, stages)).toEqual([]);
    expect(changes()).toBe(before);
  });

  it('leaves no ledger row and no change of a stage that throws', () => {
    const sqlite = new Database(':memory:');
    const failing = stage('m01-failing', (db) => {
      db.exec('CREATE TABLE half_done (id INTEGER)');
      throw new Error('stage failed');
    });

    let stop: StoreStartupError | null = null;
    try {
      run(sqlite, [stage('m01-first', createTable('first')), failing]);
    } catch (error) {
      stop = error as StoreStartupError;
    }
    expect([stop?.code, stop?.backupFile, stop?.message]).toEqual([
      'STORE_STAGE_FAILED',
      'monghoul.db',
      'Migration stage m01-failing failed and changed nothing: stage failed.'
    ]);
    expect(readLedger(sqlite)?.map((r) => r.stageId)).toEqual(['m01-first']);
    expect(
      sqlite.query("SELECT name FROM sqlite_master WHERE name = 'half_done'").get()
    ).toBeNull();
    expect(sqlite.inTransaction).toBe(false);
  });

  it('ends the stop with one full stop when the message has its own', () => {
    for (const [thrown, ending] of [
      ['the copy does not hold every row.', 'the copy does not hold every row.'],
      ['the copy does not hold every row.  ', 'the copy does not hold every row.'],
      ['no such table: tabs', 'no such table: tabs.']
    ] as const) {
      const sqlite = new Database(':memory:');
      const failing = stage('m01-failing', () => {
        throw new Error(thrown);
      });
      let stop: StoreStartupError | null = null;
      try {
        run(sqlite, [failing]);
      } catch (error) {
        stop = error as StoreStartupError;
      }
      expect(stop?.message).toBe(
        `Migration stage m01-failing failed and changed nothing: ${ending}`
      );
      expect(stop?.message.endsWith('..')).toBe(false);
    }
  });

  it('passes a stop of its own through as it is', () => {
    const sqlite = new Database(':memory:');
    const own = new StoreStartupError('STORE_SHAPE_CONFLICT', 'the stage says why');
    const failing = stage('m01-failing', () => {
      throw own;
    });
    expect(() => run(sqlite, [failing])).toThrow(own);
  });

  it('does not record a stage twice when another sidecar recorded it while this one waited', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-race-'));
    dirs.push(dir);
    const path = join(dir, 'store.db');
    const ours = new Database(path);
    const theirs = new Database(path);
    const target = stage('m01-shared', () => undefined);
    // The other sidecar records the same stage after our first ledger read and before our claim
    // takes the write lock; `rebuilds` runs in between.
    const racing: MigrationStage = {
      ...target,
      rebuilds() {
        run(theirs, [target]);
        return [];
      }
    };

    expect(run(ours, [racing])).toEqual([]);
    expect(readLedger(ours)?.map((r) => r.stageId)).toEqual(['m01-shared']);
    ours.close();
    theirs.close();
  });
});

describe('checkLedger', () => {
  const stages = [stage('v1-baseline', () => undefined), stage('m01-second', () => undefined)];

  it('counts the stages a valid ledger records', () => {
    expect(checkLedger([row('v1-baseline', 1)], stages, tmpdir())).toBe(1);
    expect(checkLedger([row('v1-baseline', 1), row('m01-second', 2)], stages, tmpdir())).toBe(2);
  });

  it('stops on an empty ledger table, which the runner never leaves', () => {
    expect(() => checkLedger([], stages, tmpdir())).toThrow(
      expect.objectContaining({ code: 'STORE_SHAPE_CONFLICT' })
    );
  });

  it('stops before any change on a known stage at another place, or a gap', () => {
    for (const rows of [[row('m01-second', 1)], [row('v1-baseline', 2)]]) {
      expect(() => checkLedger(rows, stages, tmpdir())).toThrow(
        expect.objectContaining({ code: 'STORE_UNKNOWN_STAGE' })
      );
    }
  });

  it('names the newest unknown version and the oldest unknown backup, while that file exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-unknown-'));
    dirs.push(dir);
    const rows = [
      row('v1-baseline', 1),
      row('m01-second', 2),
      row('m09-future', 3, { appVersion: '2.3.0', backupFile: 'backups/older.db' }),
      row('m10-future', 4, { appVersion: '2.4.0', backupFile: 'backups/newer.db' })
    ];
    const stopOf = () => {
      try {
        checkLedger(rows, stages, dir);
      } catch (error) {
        return error as StoreStartupError;
      }
      throw new Error('checkLedger did not stop');
    };

    // The backup file is gone (retention, or a user deleted it): none returns to this version.
    expect([stopOf().code, stopOf().appVersion, stopOf().backupFile]).toEqual([
      'STORE_UNKNOWN_STAGE',
      '2.4.0',
      null
    ]);
    mkdirSync(join(dir, 'backups'));
    writeFileSync(join(dir, 'backups', 'older.db'), '');
    expect([stopOf().appVersion, stopOf().backupFile]).toEqual(['2.4.0', 'backups/older.db']);
    expect(stopOf().message).toContain('m10-future');
  });
});
