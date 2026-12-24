import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SqlGenerateField } from '@shared/providers/sql/sqlGenerate';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { activityRows } from '@tests/helpers/app/activityRows';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Generate Data into a SQLite file through the routes: the facts of a table with a rowid alias, a
 * unique text, a foreign key to a parent with rows, a BOOLEAN, a date and a BLOB; 1,200 rows that
 * keep every constraint, in batches; a count up of a unique integer from its maximum; one log row a
 * run.
 */

let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let count = 0;

beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-generate-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run('CREATE TABLE region (code TEXT PRIMARY KEY, n INTEGER)');
  db.run("INSERT INTO region VALUES ('eu', 1), ('us', 2), ('ap', 3)");
  db.run(`CREATE TABLE facts (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    region TEXT NOT NULL REFERENCES region (code),
    active BOOLEAN,
    born DATE,
    raw BLOB,
    seq INTEGER UNIQUE,
    CHECK (length(email) > 0)
  )`);
  db.run("INSERT INTO facts (email, region, seq) VALUES ('first@x', 'eu', 41)");
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-generate-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${++count}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

async function profile() {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Generate ${++count}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

const table = (name: string) => ({
  version: 1 as const,
  providerId: 'sqlite' as const,
  kind: 'table' as const,
  name
});

const valuesOf = (sql: string) => {
  const db = new Database(file, { safeIntegers: true });
  try {
    return db.query(sql).values() as unknown[][];
  } finally {
    db.close();
  }
};

async function settled(operationId: string) {
  for (let i = 0; i < 600; i++) {
    const row = app.operationsModel.getAll().find((operation) => operation.id === operationId);
    if (row && row.status !== 'running') return row;
    await Bun.sleep(50);
  }
  throw new Error(`${operationId} did not settle`);
}

async function generate(
  connectionId: string,
  name: string,
  rows: number,
  change: (fields: SqlGenerateField[]) => SqlGenerateField[] = (fields) => fields
) {
  const description = await app.caller.sqlGenerate.describe({ connectionId, locator: table(name) });
  const fields = change(description.fields);
  const review = await app.caller.sqlGenerate.prepare({
    connectionId,
    locator: table(name),
    fields,
    count: rows
  });
  const operationId = `generate-${++count}`;
  await app.caller.sqlGenerate.start({
    connectionId,
    locator: table(name),
    operationId,
    fields,
    count: rows,
    fingerprint: description.table.fingerprint,
    writeReviewToken: review.token
  });
  return settled(operationId);
}

describe('Generate Data into SQLite', () => {
  it("reads the table's facts: types, keys, the parent sample, the CHECK and the maximum", async () => {
    const connectionId = await profile();
    const { table: facts } = await app.caller.sqlGenerate.describe({
      connectionId,
      locator: table('facts')
    });
    expect(facts.engine).toBe('sqlite');
    const byName = Object.fromEntries(facts.columns.map((column) => [column.name, column]));
    expect(byName['id']).toMatchObject({ hasDefault: true, unique: true, inKey: true });
    expect(byName['email']).toMatchObject({ unique: true, value: { kind: 'text' } });
    expect(byName['active']?.value).toMatchObject({ kind: 'integer', min: '0', max: '1' });
    expect(byName['born']?.value.kind).toBe('date');
    expect(byName['raw']?.value.kind).toBe('unsupported');
    expect(byName['seq']).toMatchObject({ unique: true, maximum: '41' });
    expect(facts.checkCount).toBe(1);
    expect(facts.foreignKeys).toHaveLength(1);
    expect(facts.foreignKeys[0]).toMatchObject({
      columns: ['region'],
      parent: { schema: 'main', name: 'region' },
      parentColumns: ['code']
    });
    expect([...(facts.foreignKeys[0]?.sample ?? [])].sort()).toEqual([['ap'], ['eu'], ['us']]);
  });

  it('writes 1,200 rows that keep every constraint, with one log row a run', async () => {
    const connectionId = await profile();
    // The BLOB column has no generator: it stays out of the INSERT.
    const done = await generate(connectionId, 'facts', 1200, (fields) =>
      fields.map((field) =>
        field.column === 'raw' ? { ...field, node: { ...field.node, enabled: false } } : field
      )
    );
    expect(done.status).toBe('completed');
    expect(
      valuesOf('SELECT count(*), count(DISTINCT email), count(DISTINCT seq) FROM facts')
    ).toEqual([[1201n, 1201n, 1201n]]);
    expect(valuesOf('SELECT count(*) FROM facts f JOIN region r ON r.code = f.region')).toEqual([
      [1201n]
    ]);
    expect(
      valuesOf('SELECT count(*) FROM facts WHERE active IS NOT NULL AND active NOT IN (0, 1)')
    ).toEqual([[0n]]);
    // A date is SQLite's date text, which date() reads back the same.
    expect(
      valuesOf('SELECT count(*) FROM facts WHERE born IS NOT NULL AND date(born) IS NOT born')
    ).toEqual([[0n]]);
    expect(valuesOf('SELECT count(born) > 0 FROM facts')).toEqual([[1n]]);
    // The unique integer counts up from the maximum it read.
    expect(valuesOf('SELECT min(seq) FROM facts WHERE id > 1')).toEqual([[42n]]);
    const rows = await activityRows(app.operationLogsModel, {
      categories: ['transfer'],
      actions: ['generate'],
      mode: 'all'
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe('success');
  });

  it('a unique DATETIME steps a second; a parent named in another case has its sample', async () => {
    const db = new Database(file);
    db.run('CREATE TABLE stamps (at DATETIME PRIMARY KEY)');
    db.run("INSERT INTO stamps VALUES ('2024-01-05 10:00:00')");
    db.run('CREATE TABLE kids (id INTEGER PRIMARY KEY, r TEXT NOT NULL REFERENCES Region)');
    db.close();
    const connectionId = await profile();
    expect((await generate(connectionId, 'stamps', 300)).status).toBe('completed');
    expect(
      valuesOf(
        "SELECT count(DISTINCT at), min(at) > '2024-01-05 10:00:00' FROM stamps WHERE rowid > 1"
      )
    ).toEqual([[300n, 1n]]);
    const { table: kids } = await app.caller.sqlGenerate.describe({
      connectionId,
      locator: table('kids')
    });
    expect([...(kids.foreignKeys[0]?.sample ?? [])].sort()).toEqual([['ap'], ['eu'], ['us']]);
  });
});
