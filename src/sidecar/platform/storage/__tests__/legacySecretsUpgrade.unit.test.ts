import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { MCPSettingsRepository } from '@sidecar/mcp/access/mcpSettingsRepository';
import { createSecretsProvider } from '@sidecar/platform/secrets/secrets';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import * as schema from '@sidecar/platform/storage/schema';
import {
  markStoreServed,
  prepareStore,
  V2_STORE_FILE
} from '@sidecar/platform/storage/storeStartup';
import { upgradeStore } from '@sidecar/platform/storage/storeUpgrade';
import { createSecretsFallback } from '@sidecar/providers/profile/secretsFallback';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * A store that keeps its secrets with no credential store, as a Linux desktop without a Secret
 * Service does, upgrades with every password still readable, and the launch after the upgrade still
 * saves new ones. A change that made such a store ask for its passwords again, or stop saving
 * them, would lose the user's work on an upgrade.
 *
 * The input is `tests/fixtures/v2Stores/v2.0-mg01.sql`, which the 2.0 code wrote in the `legacy`
 * state. The routes from each v1 store are in `upgradeMatrix.unit.test.ts`.
 */

const FIXTURE = join(REPO_ROOT, 'tests/fixtures/v2Stores/v2.0-mg01.sql');
const NO_KEY = { key: null, source: 'none', fingerprint: null } as const;

const dirs: string[] = [];
const open: Database[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close(false);
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: Windows may hold a file a finalizer has not released.
    }
  }
});

/** The 2.0 store in a data folder, upgraded by every stage of this build, as a launch does. */
function upgradedStore(): Database {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-secrets-upgrade-'));
  dirs.push(dir);
  const seed = new Database(join(dir, V2_STORE_FILE));
  seed.exec('PRAGMA foreign_keys = OFF');
  seed.exec(`BEGIN;\n${readFileSync(FIXTURE, 'utf8')}\nCOMMIT;`);
  seed.close();

  const plan = prepareStore(dir, { stages: STAGES, appVersion: '3.0.0-test' });
  const sqlite = new Database(plan.dbPath);
  open.push(sqlite);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON');
  upgradeStore(sqlite, { stages: STAGES, appVersion: '3.0.0-test', dataDir: dir, plan });
  markStoreServed(sqlite);
  return sqlite;
}

/** The secrets provider a launch with no credential store builds, from the store's own rows. */
function launchWithNoKey(sqlite: Database) {
  const row = sqlite.query('SELECT device_id, secret_key_id FROM ui_state WHERE id = 1').get() as {
    device_id: string;
    secret_key_id: string | null;
  };
  return createSecretsProvider({
    getDeviceId: async () => row.device_id,
    getStoredFingerprint: async () => row.secret_key_id,
    keyInfo: NO_KEY
  });
}

describe('a store with no credential store, across an upgrade', () => {
  it('stays in the legacy state and can still save a secret', async () => {
    const secrets = await launchWithNoKey(upgradedStore())();
    expect([secrets.state, secrets.canWriteSecrets]).toEqual(['legacy', true]);
  });

  it('keeps storing passwords with reduced protection, with no question and no choice row', async () => {
    const sqlite = upgradedStore();
    const kv = new Map<string, string>();
    const fallback = createSecretsFallback({
      getSecrets: launchWithNoKey(sqlite),
      kv: { get: (key) => kv.get(key) ?? null, set: (key, value) => void kv.set(key, value) },
      sqlite: () => sqlite,
      hold: () => {}
    });
    expect([await fallback.mode(), await fallback.storesPasswords(), kv.size]).toEqual([
      'stored',
      true,
      0
    ]);
  });

  it('reads every saved password, the SSH one, the AWS secret and the MCP token', async () => {
    const sqlite = upgradedStore();
    const secrets = launchWithNoKey(sqlite);
    const db = drizzle(sqlite, { schema });

    const connections = await new ConnectionsRepository(db, secrets).getAll();
    const scram = connections.find((c) => c.id === 'fixture-conn-scram');
    const aws = connections.find((c) => c.id === 'fixture-conn-aws');
    const mcp = await new MCPSettingsRepository(db, secrets).get();

    expect({
      password: scram?.password,
      ssh: scram?.sshConfig?.password,
      aws: aws?.awsSecretAccessKey,
      mcpUnreadable: mcp.tokenUnreadable === true,
      mcpToken: mcp.token.length > 0
    }).toEqual({
      password: 'fixture-password-a',
      ssh: 'fixture-ssh-secret',
      aws: 'fixture-aws-secret',
      mcpUnreadable: false,
      mcpToken: true
    });
  });
});
