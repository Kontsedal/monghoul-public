import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { checkClickhouseDemo, SEED_VERSION } from '../clickhouseDemo';

/**
 * The ClickHouse demo server's check against a fake server: no answer, no seed, another seed, a
 * missing or stray database, an unfinished seed, and the whole seed. A guard keeps the demo off the
 * test fixture's ports and its seed's marker on this checkout's version. The seed's shape: the
 * writer's tables for each ClickHouse write, and its grants.
 */

const ROOT = REPO_ROOT;

/** What the fake server answers, by the statement it gets. */
const state = {
  version: SEED_VERSION as string | null,
  /** The login is refused (Code 516). */
  refused: false,
  databases: [
    'INFORMATION_SCHEMA',
    'default',
    'demo',
    'demo_archive',
    'demo_drop_me',
    'demo_scratch',
    'information_schema',
    'system'
  ],
  events: '3000000'
};

let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const query = await request.text();
      if (state.refused) {
        return new Response('Code: 516. DB::Exception: u: Authentication failed.', { status: 403 });
      }
      if (query.includes('demo.demo_info')) {
        if (state.version === null) {
          return new Response('Code: 60. DB::Exception: Table demo.demo_info does not exist.', {
            status: 404
          });
        }
        return new Response(`${state.version}\n`);
      }
      if (query.includes('system.databases'))
        return new Response(`${state.databases.join('\n')}\n`);
      if (query.includes('demo.events')) return new Response(`${state.events}\n`);
      return new Response('', { status: 400 });
    }
  });
});
afterAll(() => server.stop(true));

const target = () => ({ url: `http://127.0.0.1:${server.port}`, user: 'u', password: 'p' });

async function checked(): Promise<{ ok: boolean; said: string }> {
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line));
  });
  try {
    return { ok: await checkClickhouseDemo(target()), said: lines.join('\n') };
  } finally {
    log.mockRestore();
  }
}

describe('the ClickHouse demo check', () => {
  it('passes for the whole seed', async () => {
    expect(await checked()).toEqual({
      ok: true,
      said: '✅ The ClickHouse demo server holds the seed (demo, demo_archive, demo_scratch).'
    });
  });

  it('passes when the writer dropped or renamed demo_drop_me', async () => {
    const whole = state.databases;
    for (const writers of [[], ['demo_renamed']]) {
      state.databases = ['default', 'demo', 'demo_archive', 'demo_scratch', 'system', ...writers];
      expect((await checked()).ok).toBe(true);
    }
    state.databases = whole;
  });

  it('a refused login is an error, not a missing seed', async () => {
    state.refused = true;
    const answer = await checked();
    state.refused = false;
    expect(answer.ok).toBe(false);
    expect(answer.said).toContain('does not answer as the seed made it');
    expect(answer.said).toContain('Code: 516');
    expect(answer.said).not.toContain('seed version');
  });

  it('fails for no server, no seed, another seed, a missing or stray database, and a cut seed', async () => {
    const down = await checkClickhouseDemo({ ...target(), url: 'http://127.0.0.1:1' });
    expect(down).toBe(false);
    state.version = null;
    expect(await checked()).toMatchObject({
      ok: false,
      said: expect.stringContaining('seed version none')
    });
    state.version = '0';
    expect(await checked()).toMatchObject({
      ok: false,
      said: expect.stringContaining('seed version 0')
    });
    state.version = SEED_VERSION;
    state.databases = ['default', 'demo', 'system'];
    expect(await checked()).toMatchObject({
      ok: false,
      said: expect.stringContaining('lacks: demo_archive')
    });
    state.databases = ['default', 'demo', 'demo_archive', 'system'];
    expect(await checked()).toMatchObject({
      ok: false,
      said: expect.stringContaining('lacks: demo_scratch')
    });
    state.databases = ['default', 'demo', 'demo_archive', 'demo_scratch', 'mine', 'system'];
    expect(await checked()).toMatchObject({ ok: false, said: expect.stringContaining('mine') });
    state.databases = ['default', 'demo', 'demo_archive', 'demo_scratch', 'system'];
    state.events = '1000000';
    expect(await checked()).toMatchObject({
      ok: false,
      said: expect.stringContaining('did not finish')
    });
    state.events = '3000000';
  });
});

describe("the demo's guard", () => {
  it("uses none of the test fixture's ports, and its marker is this checkout's seed version", () => {
    const compose = readFileSync(join(ROOT, 'docker/docker-compose.demo.yml'), 'utf8');
    for (const port of ['28263', '28264', '28268', '28269', '28222']) {
      expect(compose).not.toContain(port);
    }
    expect(compose).toContain('127.0.0.1:58099:8123');
    const seed = join(ROOT, 'docker/clickhouse-demo/initdb');
    const marker = readFileSync(join(seed, '90-marker.sql'), 'utf8');
    expect(marker).toContain(`('seed_version', '${SEED_VERSION}')`);
    // The marker runs last: the healthcheck reads it as the sign the seed finished.
    expect(readdirSync(seed).sort().at(-1)).toBe('90-marker.sql');
  });
});

/** A seed file's text with its `--` comments removed. */
function seedSql(name: string): string {
  const text = readFileSync(join(ROOT, 'docker/clickhouse-demo/initdb', name), 'utf8');
  return text.replace(/--.*$/gm, '');
}

/** The statement of the seed that makes `table`, up to its `;`. */
function createOf(sql: string, table: string): string {
  const at = sql.indexOf(`CREATE TABLE ${table}`);
  expect(at).toBeGreaterThan(-1);
  return sql.slice(at, sql.indexOf(';', at));
}

describe("the seed's shape for the writes", () => {
  const writes = seedSql('45-writes.sql');
  const users = seedSql('50-users.sql');

  it('has a table for each ClickHouse write the app makes', () => {
    // A key and a partition column: the grid edits the other columns.
    expect(createOf(writes, 'demo_scratch.orders')).toMatch(/PARTITION BY .*\s+ORDER BY id/);
    // Rows that share a key are read only.
    expect(writes).toMatch(/INSERT INTO demo_scratch\.visits VALUES\s+\(1,[^;]+\(1,/);
    expect(createOf(writes, 'demo_scratch.profiles')).toContain('ReplacingMergeTree(version)');
    expect(createOf(writes, 'demo_scratch.sales')).toContain('PROJECTION');
    // The import's table starts empty.
    createOf(writes, 'demo_scratch.import_target');
    expect(writes).not.toContain('INSERT INTO demo_scratch.import_target');
    createOf(writes, 'demo_scratch.big_log');
    expect(writes).toContain('CREATE VIEW demo_scratch.open_orders');
    // The database the writer may drop holds nothing.
    expect(writes).toContain('CREATE DATABASE demo_drop_me');
    expect(writes).not.toMatch(/demo_drop_me\.\w/);
  });

  it('gives the writer the grants of each write in its databases, and a drop limit big_log passes', () => {
    expect(users).toMatch(/SETTINGS max_table_size_to_drop = 1000000;/);
    const scratch = /GRANT ([^;]+) ON demo_scratch\.\* TO demo_writer;/.exec(users)?.[1] ?? '';
    for (const grant of [
      'SELECT',
      'INSERT',
      'ALTER UPDATE',
      'ALTER DELETE',
      'ALTER ADD COLUMN',
      'CREATE TABLE',
      'CREATE VIEW',
      'DROP TABLE',
      'DROP VIEW',
      'TRUNCATE',
      'DROP DATABASE'
    ]) {
      expect(scratch).toContain(grant);
    }
    // Rename of a database needs CREATE DATABASE and INSERT on the new name.
    for (const database of ['demo_drop_me', 'demo_renamed']) {
      const grants = new RegExp(`GRANT ([^;]+) ON ${database}[.][*] TO demo_writer;`).exec(users);
      for (const grant of ['INSERT', 'CREATE DATABASE', 'DROP DATABASE']) {
        expect(grants?.[1]).toContain(grant);
      }
    }
    // The writer changes no table of the shop.
    expect(users).not.toMatch(/(INSERT|ALTER|DROP|TRUNCATE)[^;]* ON demo\.\*/);
  });
});
