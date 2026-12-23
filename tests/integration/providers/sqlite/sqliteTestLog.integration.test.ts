import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqliteProfileRequest } from '@shared/providers/sqlite/sqliteProfile';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The log row of a SQLite Test Connection on a file in a temporary folder: one `connection.test`
 * row per file test with no step, the host's code for a file that is not a database, no path in the
 * row, and no row for a new file, which the test opens not.
 */

let app: TestApp;
let dir = '';

beforeAll(() => {
  // The route starts a SQLite host from the sidecar's entry: here, the source entry.
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-test-log-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-test-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const seeded = (name: string) => {
  const file = join(dir, name);
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY)');
  db.close();
  return file;
};

function request(file: SqliteProfileRequest['file'], name = 'Local'): SqliteProfileRequest {
  return {
    providerId: 'sqlite',
    name,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
    file
  };
}

const open = (path: string) => ({ grant: app.grant(path, 'read'), intent: 'open' as const });
const test = (file: SqliteProfileRequest['file'], saved: string | null = null) =>
  app.caller.providerProfiles.testSqlite({
    operationId: crypto.randomUUID(),
    profile: request(file),
    saved: saved ? { connectionId: saved } : null
  });

describe('the log row of a SQLite test', () => {
  it('a good file test: success, no step, no path; a new file writes no row', async () => {
    await test(open(seeded('good.db')));
    await test({ grant: app.grant(join(dir, 'later.db'), 'write'), intent: 'create' });
    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      providerId: 'sqlite',
      action: 'test',
      state: 'success',
      connectionId: null,
      targetSnapshot: { kind: 'unsaved-test', providerId: 'sqlite', label: 'Local' }
    });
    expect(rows[0]?.steps).toEqual([]);
    expect(rows[0]?.text).not.toContain(dir.replaceAll('\\', '\\\\'));
    expect(rows[0]?.text).not.toContain('good.db');
  }, 30_000);

  it('a file that is not a database is the connect stage with the host code', async () => {
    const file = join(dir, 'notes.db');
    writeFileSync(file, 'not a database, only some text that is long enough'.repeat(100));
    await rejection(test(open(file)));
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({
      state: 'error',
      error: { phase: 'connect', code: 'SQLITE_NOTADB' }
    });
    expect(row?.error?.message).toBe('This file is not a SQLite database.');
    expect(row?.text).not.toContain(dir.replaceAll('\\', '\\\\'));
  }, 30_000);

  it('a saved test names its profile', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: request(open(seeded('saved.db')), 'Saved')
    });
    await app.caller.providerProfiles.testSqlite({
      operationId: crypto.randomUUID(),
      profile: request(null, 'Saved'),
      saved: { connectionId: id }
    });
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({
      connectionId: id,
      state: 'success',
      targetSnapshot: { kind: 'saved', profileId: id, label: 'Saved' }
    });
  }, 30_000);
});
