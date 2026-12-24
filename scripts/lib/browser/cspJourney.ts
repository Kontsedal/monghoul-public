/**
 * The world and the journey of `csp:check`: what the sidecar holds before the page opens, and the
 * steps the page walks under the policy.
 *
 * The SQLite demo file is the probe's own copy, so its steps may write. The MongoDB, PostgreSQL
 * and Redis fixtures are shared: their steps only read, and each profile is read-only or
 * write-protected. A fixture that does not answer skips its steps, so the journey runs on a
 * machine with no Docker, as in CI.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { encodeTreeId } from '../../../src/renderer/utils/treeIds';
import { postgresqlRevealPath } from '../../../src/shared/providers/postgresql/postgresqlNavigation';
import {
  redisEntryRowId,
  redisResourceRowId
} from '../../../src/shared/providers/redis/redisNavigation';
import { sqliteResourceRowId } from '../../../src/shared/providers/sqlite/sqliteNavigation';
import type { Sidecar } from '../appSidecar';
import { writeSqliteDemo } from '../demoSeeds/sqliteDemo';
import { type ArrangeClient, connectTo, listCollections, listDatabases } from '../video/arrange';
import { connectSqliteFile } from '../video/engines';
import type { CspRunResult } from './cspPolicy';

export const STEP_MS = 45_000;
const test = (id: string) => `[data-testid="${id}"]`;
const menuItem = (id: string) => `[data-testid="menu-item-${id}"] button`;

/** The shared fixtures, as `docs/testing-with-fixtures.md` lists them. */
const MONGO = { port: 27025, database: 'sync_testdb', collection: 'sync_testcollection' };
const POSTGRES = { port: 25432, database: 'monghoul_provider_test', table: 'fixture_info' };
const REDIS = { port: 26380, database: 15 };
/** The fixtures' admin login, from `docker/docker-compose.postgresql-test.yml` and `docker/redis`. */
const FIXTURE_LOGIN = { user: 'monghoul_admin', password: 'monghoul-fixture-admin' };

export interface CspWorld {
  /** The SQLite demo file's root row, `connection:<id>`. */
  sqliteRoot: string;
  sqliteTable: string;
  mongo: { connectionId: string; database: string; collection: string } | null;
  postgresTable: string | null;
  redisBrowse: string | null;
  /** Where the stubbed save dialog puts the chart image. */
  exportPath: string;
  /** The file the stubbed open dialog picks for an import. */
  importPath: string;
}

/** Whether something listens on a loopback port, in 1.5 s at most. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(1_500, () => done(false));
  });
}

const SECRETS = (password: string) => ({
  password: { action: 'set' as const, value: password, persist: true },
  sshPassword: { action: 'keep' as const }
});
const COMMON = { color: null, storeResultDocs: null, writeProtection: null, savePassword: true };

async function arrangePostgres(trpc: ArrangeClient): Promise<string | null> {
  if (!(await listening(POSTGRES.port))) return null;
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'PostgreSQL fixture',
      ...COMMON,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: POSTGRES.port,
        database: POSTGRES.database,
        username: FIXTURE_LOGIN.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: SECRETS(FIXTURE_LOGIN.password)
    }
  });
  await trpc.providerProfiles.connect.mutate({ connectionId: id });
  const path = postgresqlRevealPath(id, {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: POSTGRES.database,
    schema: 'public',
    name: POSTGRES.table
  });
  const [, ...rows] = path.open;
  await trpc.uiState.setProviderNavigation.mutate({ connectionId: id, expanded: rows });
  return path.row;
}

async function arrangeRedis(trpc: ArrangeClient): Promise<string | null> {
  if (!(await listening(REDIS.port))) return null;
  const { id } = await trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'redis',
      name: 'Redis fixture',
      ...COMMON,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: REDIS.port,
        database: REDIS.database,
        username: FIXTURE_LOGIN.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        accessMode: 'read-only',
        keySeparator: ':',
        scanCount: 500,
        databaseFilter: 'with-keys'
      },
      secrets: SECRETS(FIXTURE_LOGIN.password)
    }
  });
  await trpc.providerProfiles.connect.mutate({ connectionId: id });
  const database = redisResourceRowId(id, {
    version: 1,
    providerId: 'redis',
    kind: 'database',
    database: REDIS.database
  });
  await trpc.uiState.setProviderNavigation.mutate({ connectionId: id, expanded: [database] });
  return redisEntryRowId(id, REDIS.database, 'browse');
}

/** The sidecar's profiles and tree, before the page opens. */
export async function arrangeWorld(
  trpc: ArrangeClient,
  sidecar: Sidecar,
  work: string
): Promise<CspWorld> {
  const demo = writeSqliteDemo(join(work, 'shop.sqlite'));
  const sqlite = await connectSqliteFile(trpc, sidecar, { name: 'shop', path: demo.path });
  const expanded = [`connection:${sqlite}`];

  let mongo: CspWorld['mongo'] = null;
  if (await listening(MONGO.port)) {
    const connectionId = await connectTo(trpc, {
      name: 'MongoDB fixture',
      uri: `mongodb://localhost:${MONGO.port}`,
      databases: [MONGO.database],
      writeProtection: { enabled: true }
    });
    await listDatabases(trpc, connectionId);
    await listCollections(trpc, connectionId, MONGO.database);
    expanded.push(
      encodeTreeId('connection', connectionId),
      encodeTreeId('db', connectionId, MONGO.database)
    );
    mongo = { connectionId, database: MONGO.database, collection: MONGO.collection };
  }
  const postgresTable = await arrangePostgres(trpc);
  const redisBrowse = await arrangeRedis(trpc);
  const profiles = await trpc.providerProfiles.list.query();
  for (const profile of profiles) {
    if (profile.providerId !== 'sqlite' && profile.providerId !== 'mongodb') {
      expanded.push(`connection:${profile.id}`);
    }
  }
  await trpc.uiState.updateExpandedTreeItems.mutate({ items: expanded });

  // The first launch after an update: an older version is on record.
  await trpc.system.kvSet.mutate({ key: 'lastSeenVersion', value: PROBE_LAST_SEEN });

  const importPath = join(work, 'products-import.csv');
  writeFileSync(importPath, 'sku,name,price\nSKU-9001,Probe Lamp,12.5\n');
  return {
    sqliteRoot: `connection:${sqlite}`,
    sqliteTable: sqliteResourceRowId(sqlite, {
      version: 1,
      providerId: 'sqlite',
      kind: 'table',
      name: 'products'
    }),
    mongo,
    postgresTable,
    redisBrowse,
    exportPath: join(work, 'chart.png'),
    importPath
  };
}

/** The version the stubbed shell reports: newer than the recorded one, so the notes open. */
export const PROBE_VERSION = '9.9.9';
/** The recorded version the world starts from. */
export const PROBE_LAST_SEEN = '0.0.1';
/**
 * The remote image of the probe's release note. A private address: Load reaches the sidecar,
 * which refuses it at once with no DNS and no network, so the step is quick and repeatable.
 */
export const PROBE_REMOTE_IMAGE = 'https://10.255.255.1/notes.png';
const PIXEL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/**
 * The releases the sidecar reads in place of GitHub's (`MONGHOUL_RELEASES_API` in a source run):
 * the probe version, whose note holds a remote image, a `data:` image and one of the app's own
 * files, and the recorded one.
 */
export function probeReleases(localImage: string): unknown[] {
  return [
    {
      tag_name: `v${PROBE_VERSION}`,
      draft: false,
      body: [
        `Monghoul ${PROBE_VERSION}`,
        '',
        'Probe release notes.',
        '',
        `![remote picture](${PROBE_REMOTE_IMAGE})`,
        '',
        `![data picture](${PIXEL})`,
        '',
        `![local picture](${localImage})`
      ].join('\n')
    },
    { tag_name: `v${PROBE_LAST_SEEN}`, draft: false, body: 'Monghoul 0.0.1' }
  ];
}

/**
 * The shell, for a page in browser mode: the app version and the file dialogs. Installed before
 * the page loads, so the first launch after an update reads its version as the app does. The
 * renderer still boots in browser mode, because `?port=` in the page URL wins. The dialogs answer
 * with a real grant from the sidecar's host route, as the shell does. Every other command is
 * refused.
 */
export async function stubShell(page: Page, sidecar: Sidecar, world: CspWorld) {
  await page.exposeFunction('__cspDialog', async (command: string) => {
    if (command === 'dialog_save') {
      return { path: world.exportPath, grant: await sidecar.grant(world.exportPath, 'write') };
    }
    if (command === 'dialog_open') {
      return { path: world.importPath, grant: await sidecar.grant(world.importPath, 'read') };
    }
    return null;
  });
  await page.addInitScript(`window.__TAURI_INTERNALS__ = {
    invoke: (command) => command === 'plugin:app|version'
      ? Promise.resolve('${PROBE_VERSION}')
      : command.startsWith('dialog_')
        ? window.__cspDialog(command)
        : Promise.reject(new Error('csp:check stubs only the version and the file dialogs, not ' + command)),
    transformCallback: () => 0,
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } }
  };`);
}

type Steps = CspRunResult['steps'];
type Step = (name: string, action: () => Promise<void>) => Promise<boolean>;

/** A step whose fixture is not up: listed, not run, and not a failure. */
function skip(steps: Steps, name: string, why: string): void {
  steps.push({ name, ok: true, skipped: true, detail: why });
}

async function aggregationSteps(page: Page, step: Step, world: CspWorld): Promise<void> {
  const mongo = world.mongo;
  if (!mongo) return;
  const node = test(
    `tree-node-${encodeTreeId('collection', mongo.connectionId, mongo.database, mongo.collection)}`
  );
  const stage = page.locator(test('agg-stage-0'));
  const opened = await step('open a MongoDB collection and the aggregation builder', async () => {
    await page.dblclick(node, { timeout: STEP_MS });
    // The SQL tab keeps its own result viewer mounted and hidden: wait for the visible one.
    await page
      .locator(`${test('result-viewer')}:visible`)
      .first()
      .waitFor({ timeout: STEP_MS });
    // The builder opens the collection's find as stages, so no typing in the query editor. A click
    // while the tab still loads its first page can be lost: click again, three times at most.
    const builder = page.locator(test('agg-builder'));
    for (let attempt = 0; attempt < 3 && !(await builder.isVisible()); attempt++) {
      await page.click(test('query-mode-builder'), { timeout: STEP_MS });
      await builder.waitFor({ timeout: 5_000 }).catch(() => {});
    }
    await builder.waitFor({ timeout: STEP_MS });
    await stage.waitFor({ timeout: STEP_MS });
  });
  if (!opened) return;
  const setBody = async (body: string) => {
    await stage.locator('.monaco-editor').first().click({ timeout: STEP_MS });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(body);
    await page.keyboard.press('Escape');
  };
  await step('pass a valid stage', async () => {
    await setBody('{ _id: -1 }');
    // Past the row's 600 ms debounce and the check module's load.
    await page.waitForTimeout(1_500);
    if ((await stage.textContent())?.includes('Syntax error')) {
      throw new Error('a valid stage was flagged');
    }
  });
  await step('flag a broken stage, parsed with no eval', async () => {
    // A missing value: the editor closes brackets and quotes as they are typed, so an unclosed
    // brace would not stay unclosed.
    await setBody('{ _id: }');
    await stage.getByText('Syntax error').first().waitFor({ timeout: STEP_MS });
  });
  await step('open the Database Map and scan it', async () => {
    await page.click(test(`tree-node-${encodeTreeId('db', mongo.connectionId, mongo.database)}`), {
      button: 'right',
      timeout: STEP_MS
    });
    await page.click(menuItem('database-map'), { timeout: STEP_MS });
    await page.click(test('map-start-scan'), { timeout: STEP_MS });
    // Another map tab may be open behind this one: wait for the visible Scan button.
    await page.locator('button[aria-label="Scan"]:visible').first().waitFor({ timeout: 90_000 });
  });
}

/** The steps that need a fixture, after the SQLite ones. */
export async function fixtureSteps(
  page: Page,
  step: Step,
  steps: Steps,
  world: CspWorld
): Promise<void> {
  if (world.mongo) await aggregationSteps(page, step, world);
  else skip(steps, 'MongoDB: aggregation builder and Database Map', 'no fixture on 27025');

  const pg = world.postgresTable;
  if (pg) {
    await step('open a PostgreSQL table', async () => {
      await page.dblclick(test(`tree-node-${pg}`), { timeout: STEP_MS });
      await page.locator(test('provider-result-grid')).last().waitFor({ timeout: STEP_MS });
    });
  } else skip(steps, 'open a PostgreSQL table', `no fixture on ${POSTGRES.port}`);

  const redis = world.redisBrowse;
  if (redis) {
    await step('browse Redis keys', async () => {
      await page.dblclick(test(`tree-node-${redis}`), { timeout: STEP_MS });
      await page.waitForSelector(test('redis-key-browser'), { timeout: STEP_MS });
    });
  } else skip(steps, 'browse Redis keys', `no fixture on ${REDIS.port}`);
}

/** The chart image the stubbed save dialog received: a PNG file. */
export function exportedPng(world: CspWorld): boolean {
  if (!existsSync(world.exportPath)) return false;
  const head = readFileSync(world.exportPath).subarray(0, 8);
  return head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}
