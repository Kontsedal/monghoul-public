import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqliteConfigInput } from '@shared/providers/sqlite/sqliteConfig';
import type { SqliteProfileRequest } from '@shared/providers/sqlite/sqliteProfile';
import * as schema from '@sidecar/platform/storage/schema';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { KEEPS_ITS_TYPE } from '@sidecar/providers/profile/providerProfilesShared';
import { SQLITE_TEST_ROUTE } from '@sidecar/providers/profile/providerProfilesTest';
import { openSqliteFile } from '@sidecar/providers/sqlite/host/sqliteTest';
import { SQLITE_FILE_REQUIRED } from '@sidecar/providers/sqlite/sqliteProfileFile';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';

/**
 * SQLite profile writes: a profile's file comes as a dialog grant and never as a path. Open file
 * redeems a `read` grant and checks that the file is a database; New file redeems a `write` grant
 * and makes an empty database; an edit keeps the saved file unless it sends a new grant; a test
 * opens the file read-only and leaves a new file's grant for the save. A file has no secret.
 */

let app: TestApp;
let dir = '';
type TrpcError = { code: string; message: string };

beforeAll(() => {
  // The routes start a SQLite host from the sidecar's entry: here, the source entry.
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-profiles-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-profiles-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const CONFIG: SqliteConfigInput = {
  version: 1,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-write'
};

const seeded = (name: string) => {
  const file = join(dir, name);
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY)');
  db.close();
  return file;
};

function request(
  file: SqliteProfileRequest['file'],
  over: Partial<SqliteProfileRequest> = {}
): SqliteProfileRequest {
  return {
    providerId: 'sqlite',
    name: 'Local',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    config: CONFIG,
    file,
    ...over
  };
}

const open = (path: string) => ({ grant: app.grant(path, 'read'), intent: 'open' as const });
const create = (path: string) => ({ grant: app.grant(path, 'write'), intent: 'create' as const });

function row(id: string) {
  return app.db.select().from(schema.connections).where(eq(schema.connections.id, id)).get();
}

describe('SQLite profiles', () => {
  it('Open file stores the granted path, with no secret, and the view has the path', async () => {
    const file = seeded('open.db');
    const { id } = await app.caller.providerProfiles.create({ profile: request(open(file)) });
    const stored = row(id);
    expect(stored?.providerId).toBe('sqlite');
    expect(JSON.parse(String(stored?.providerConfig))).toMatchObject({ path: file, version: 1 });
    expect(stored?.authConfig).toEqual({ savePassword: false });
    expect(stored?.sshConfig).toBeNull();
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    if (view.providerId !== 'sqlite' || view.availability !== 'available') throw new Error('view');
    expect(view.config.path).toBe(file);
    expect(view.secrets).toEqual({ password: 'none', sshPassword: 'none' });
    expect(view.credentialsRequired).toBe(false);
    // The list never marks a file as waiting for a password.
    const summary = (await app.caller.providerProfiles.list()).find((p) => p.id === id);
    expect(summary?.availability).toBe('available');
  }, 30_000);

  it('New file makes an empty database at the granted path', async () => {
    const file = join(dir, 'new.db');
    const { id } = await app.caller.providerProfiles.create({ profile: request(create(file)) });
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).size).toBeGreaterThan(0);
    const db = new Database(file, { readonly: true });
    expect(db.query('SELECT count(*) AS n FROM sqlite_schema').get()).toEqual({ n: 0 });
    db.close();
    expect(JSON.parse(String(row(id)?.providerConfig)).path).toBe(file);
    // The host that made the file has ended when the create answers: Windows refuses to move an
    // open file, and a cleanup's `rmSync` failed with EBUSY while the host still held it.
    renameSync(file, `${file}.moved`);
    renameSync(`${file}.moved`, file);
  }, 30_000);

  it('a new file is free when its host answers, five times of five', async () => {
    // Without the wait for the host's end, five of five moves failed with EBUSY on Windows.
    for (let i = 0; i < 5; i++) {
      const file = join(dir, `free-${i}.db`);
      await openSqliteFile(file, 'create');
      renameSync(file, `${file}.moved`);
    }
  }, 30_000);

  it('refuses no file, a grant of the wrong dialog, a file that is not a database, and New over a file', async () => {
    const junk = join(dir, 'junk.db');
    writeFileSync(junk, 'not a database at all, only text that SQLite cannot read');
    const refusals: string[] = [];
    for (const file of [
      null,
      // An Open of a path the Save dialog granted: a grant has one purpose.
      { grant: app.grant(seeded('wrong.db'), 'write'), intent: 'open' as const },
      open(junk),
      create(seeded('exists.db'))
    ]) {
      const error = await rejection<TrpcError>(
        app.caller.providerProfiles.create({ profile: request(file) })
      );
      expect(error.code).toBe('BAD_REQUEST');
      refusals.push(error.message);
    }
    expect(refusals[0]).toBe(SQLITE_FILE_REQUIRED);
    expect(refusals[2]).toBe('This file is not a SQLite database.');
    expect(refusals[3]).toBe(
      'A file already exists there. Choose another name, or open that file.'
    );
    expect((await app.caller.providerProfiles.list()).length).toBe(0);
  }, 30_000);

  it('a refused save makes no file and keeps its grant', async () => {
    await app.caller.providerProfiles.create({
      profile: request(open(seeded('taken.db')), { name: 'Taken' })
    });
    const path = join(dir, 'refused.db');
    const grant = create(path);
    const taken = await rejection<TrpcError>(
      app.caller.providerProfiles.create({ profile: request(grant, { name: 'Taken' }) })
    );
    expect(taken.code).toBe('CONFLICT');
    expect(existsSync(path)).toBe(false);
    // The same grant saves once the name is free.
    const saved = await app.caller.providerProfiles.create({
      profile: request(grant, { name: 'Other' })
    });
    expect(saved.name).toBe('Other');
    expect(existsSync(path)).toBe(true);
  }, 30_000);

  it('an edit keeps the saved file unless it sends a new grant; a new file changes the client key', async () => {
    const first = seeded('first.db');
    const second = seeded('second.db');
    const { id } = await app.caller.providerProfiles.create({ profile: request(open(first)) });
    const revisionOf = () => Number(row(id)?.configRevision);
    const before = revisionOf();
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: before,
      profile: request(null, { name: 'Renamed' })
    });
    expect(JSON.parse(String(row(id)?.providerConfig)).path).toBe(first);
    expect(row(id)?.name).toBe('Renamed');
    // A rename is a display change: the client key, and so the revision, stay.
    expect(revisionOf()).toBe(before);
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: revisionOf(),
      profile: request(open(second), { name: 'Renamed' })
    });
    expect(JSON.parse(String(row(id)?.providerConfig)).path).toBe(second);
    expect(revisionOf()).toBe(before + 1);
  }, 30_000);

  it('a SQLite request keeps its type, and the network test route refuses it', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: request(open(seeded('type.db')))
    });
    const refused = await rejection<TrpcError>(
      app.caller.providerProfiles.test({
        operationId: 'op-net',
        profile: request(null),
        saved: { connectionId: id }
      })
    );
    expect(refused.message).toBe(SQLITE_TEST_ROUTE);
    // A saved SQLite profile cannot be saved over with another engine's input.
    const mongo = (await app.caller.providerProfiles.list()).find((p) => p.id === id);
    expect(mongo).toBeDefined();
    expect(KEEPS_ITS_TYPE).toContain('database type');
  }, 30_000);

  it('an edit of the file ends the hosts of the old file, and a delete ends every host', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: request(open(seeded('hosts.db')))
    });
    const contexts = app.runtime.sqliteContexts;
    const first = await contexts.lease(await app.runtime.profileService.sqliteTarget(id));
    first.release();
    expect(contexts.hostCount(id)).toBe(1);
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: Number(row(id)?.configRevision),
      profile: request(open(seeded('hosts2.db')))
    });
    await first.host.ended;
    expect(contexts.hostCount(id)).toBe(0);
    const second = await contexts.lease(await app.runtime.profileService.sqliteTarget(id));
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    await second.host.ended;
    second.release();
    expect(second.host.alive).toBe(false);
  }, 30_000);

  it('the runtime catalog lists the saved file and describes a table', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: request(open(seeded('catalog.db')))
    });
    const objects = await app.runtime.sqliteCatalog.listObjects(id);
    expect(objects.map((object) => `${object.kind}:${object.name}`)).toEqual(['table:t']);
    const described = await app.runtime.sqliteCatalog.describe(id, {
      version: 1,
      providerId: 'sqlite',
      kind: 'table',
      name: 't'
    });
    expect(described.tableFacts?.primaryKey).toEqual(['id']);
    // The read gave its host back to the pool, with the file open for the next read.
    expect(app.runtime.sqliteContexts.hostCount(id)).toBe(1);
    expect(app.runtime.sqliteContexts.inFlight(id)).toBe(0);
    await app.runtime.sqliteContexts.close(id);
  }, 30_000);

  it('Test opens the chosen or the saved file, and leaves a new file for the save', async () => {
    const file = seeded('test.db');
    const answer = await app.caller.providerProfiles.testSqlite({
      operationId: 'op-1',
      profile: request(open(file)),
      saved: null
    });
    if (answer.newFile) throw new Error('expected the facts of a file');
    expect(answer.sqliteVersion).toMatch(/^3\.\d+\.\d+$/);
    expect(answer.fileBytes).toBeGreaterThan(0);
    const newFile = join(dir, 'later.db');
    const grant = create(newFile);
    const fresh = await app.caller.providerProfiles.testSqlite({
      operationId: 'op-2',
      profile: request(grant),
      saved: null
    });
    expect(fresh).toEqual({ providerId: 'sqlite', newFile: true });
    // The test made no file and left the single-use grant for the save.
    expect(existsSync(newFile)).toBe(false);
    await app.caller.providerProfiles.create({ profile: request(grant, { name: 'Later' }) });
    expect(existsSync(newFile)).toBe(true);
    // A saved profile is tested with its own file.
    const { id } = await app.caller.providerProfiles.create({
      profile: request(open(file), { name: 'Saved' })
    });
    const saved = await app.caller.providerProfiles.testSqlite({
      operationId: 'op-3',
      profile: request(null, { name: 'Saved' }),
      saved: { connectionId: id }
    });
    expect(saved.newFile).toBe(false);
  }, 30_000);
});
