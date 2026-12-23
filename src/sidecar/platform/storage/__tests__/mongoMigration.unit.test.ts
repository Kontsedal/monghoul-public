import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import {
  assertProfileIdentities,
  connectionsIdentityStage
} from '@sidecar/platform/storage/stages/connectionsIdentity';
import { v1BaselineStage } from '@sidecar/platform/storage/stages/v1Baseline';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';
import { decodeProfileIdentity } from '@sidecar/providers/profile/profileIdentity';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m01-connections-identity` on the v1 fixtures: every v1 profile becomes MongoDB at
 * revision 1, and nothing else in a profile row moves.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string; tag?: string }[];
};
const SEEDED = manifest.fixtures.filter((f) => f.kind === 'seeded').map((f) => f.file);
const ALL = manifest.fixtures.map((f) => f.file);

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

/** The stages up to this one. The cases stop here, so a later stage cannot change what they see. */
const THROUGH = STAGES.slice(0, STAGES.indexOf(connectionsIdentityStage) + 1);

const run = (sqlite: Database, stages = THROUGH) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

const profiles = (sqlite: Database) =>
  sqlite.query('SELECT * FROM connections ORDER BY id').all() as Record<string, unknown>[];

describe('m01-connections-identity on the v1 fixtures', () => {
  it('the stage is second in the list, after v1-baseline', () => {
    expect(STAGES.map((stage) => stage.id).slice(0, 2)).toEqual([
      'v1-baseline',
      'm01-connections-identity'
    ]);
    expect(connectionsIdentityStage.rebuilds(new Database(':memory:'))).toEqual([]);
  });

  for (const fixture of ALL) {
    it(`${fixture}: every v1 profile becomes mongodb at revision 1`, () => {
      const sqlite = load(fixture);
      const count = (sqlite.query('SELECT COUNT(*) AS n FROM connections').get() as { n: number })
        .n;

      run(sqlite);

      expect(
        sqlite
          .query(
            'SELECT provider_id, config_revision, COUNT(*) AS n FROM connections GROUP BY 1, 2'
          )
          .all()
      ).toEqual(count === 0 ? [] : [{ provider_id: 'mongodb', config_revision: 1, n: count }]);
      const row = readLedger(sqlite)?.find((r) => r.stageId === 'm01-connections-identity');
      expect(JSON.parse(row?.details ?? '{}')).toEqual({ profiles: count });
    });
  }

  for (const fixture of SEEDED) {
    it(`${fixture}: connection IDs, names and envelopes stay byte-identical`, () => {
      const sqlite = load(fixture);
      run(sqlite, [v1BaselineStage]);
      const before = profiles(sqlite);
      expect(before.length).toBeGreaterThan(0);

      run(sqlite);

      // Every column the baseline left, byte for byte; the stage only adds its two.
      const after = profiles(sqlite).map(
        ({ provider_id: _p, config_revision: _r, ...rest }) => rest
      );
      expect(after).toEqual(before);
    });
  }

  it('runs once: a second start applies nothing and changes no profile', () => {
    const sqlite = load(SEEDED[0] as string);
    run(sqlite);
    const before = profiles(sqlite);

    expect(run(sqlite)).toEqual([]);
    expect(profiles(sqlite)).toEqual(before);
  });

  it('a store that already has provider_id stops the stage, and the stage changes nothing', () => {
    const sqlite = load(SEEDED[0] as string);
    run(sqlite, [v1BaselineStage]);
    sqlite.exec('ALTER TABLE connections ADD COLUMN provider_id TEXT');
    const before = profiles(sqlite);

    let error: StoreStartupError | undefined;
    try {
      run(sqlite);
    } catch (thrown) {
      error = thrown as StoreStartupError;
    }

    expect(error?.code).toBe('STORE_STAGE_FAILED');
    expect(error?.message).toContain('m01-connections-identity');
    expect(profiles(sqlite)).toEqual(before);
    expect(readLedger(sqlite)?.map((r) => r.stageId)).toEqual(['v1-baseline']);
  });
});

describe('the profile identity decoder', () => {
  it('decodes a provider and a revision of at least 1', () => {
    expect(decodeProfileIdentity({ provider_id: 'mongodb', config_revision: 1 })).toEqual({
      providerId: 'mongodb',
      configRevision: 1
    });
    // A provider this build does not register is still an identity.
    expect(decodeProfileIdentity({ provider_id: 'test-kv', config_revision: 4 })).toEqual({
      providerId: 'test-kv',
      configRevision: 4
    });
  });

  it('refuses an empty or absent provider and a revision that is not a whole number of at least 1', () => {
    for (const row of [
      { provider_id: '', config_revision: 1 },
      { provider_id: null, config_revision: 1 },
      { provider_id: 7, config_revision: 1 },
      { provider_id: 'mongodb', config_revision: 0 },
      { provider_id: 'mongodb', config_revision: 1.5 },
      { provider_id: 'mongodb', config_revision: '1' },
      { provider_id: 'mongodb', config_revision: null }
    ]) {
      expect(decodeProfileIdentity(row)).toBeNull();
    }
  });

  it('the stage check names counts, never a row, and passes only mongodb at revision 1', () => {
    const sqlite = new Database(':memory:');
    sqlite.exec('CREATE TABLE connections (id TEXT, provider_id TEXT, config_revision INTEGER)');
    sqlite.exec("INSERT INTO connections VALUES ('secret-id-1', 'mongodb', 1)");
    expect(assertProfileIdentities(sqlite)).toBe(1);

    sqlite.exec("INSERT INTO connections VALUES ('secret-id-2', 'test-kv', 1)");
    sqlite.exec("INSERT INTO connections VALUES ('secret-id-3', 'mongodb', 2)");
    let message = '';
    try {
      assertProfileIdentities(sqlite);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('2 of 3 profile rows did not decode as mongodb at revision 1');
  });
});
