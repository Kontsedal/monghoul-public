/**
 * The Redis key browser on the real sidecar and the Redis fixture: the tab's controllers scan
 * database 0 to its end with the seed's binary keys, group them by `:`, read a binary key typed in
 * Go to key with its size, and save no key in the tab's row; on database 1 (200,000 keys) Stop
 * keeps the keys so far and Scan more goes on from the cursor.
 *
 * Needs the Redis fixture (`bun run test:redis:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_RD_REQUIRED=1` a fixture that is not up fails the file; without
 * it the file skips.
 */
import type { RedisBrowserApi } from '@renderer/features/redis/browser/redisBrowser.controller';
import type { RedisTabApi } from '@renderer/features/redis/redisTab.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await redisFixtureUp();
const ADMIN = RD_FIXTURE_USERS.admin;
const b64 = (bytes: number[]) => Buffer.from(bytes).toString('base64');

let harness: IntegrationHarness;

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await harness.dispose();
  await stopSharedSidecar();
});

/** A Valkey 8 profile for the fixture's admin, with the `:` separator. */
async function profile(): Promise<string> {
  const { id } = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'redis',
      name: `rd-browser-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: rdFixtureHost(),
        port: RD_SERVERS.valkey8.port,
        database: 0,
        username: ADMIN.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        accessMode: 'read-write',
        keySeparator: ':',
        scanCount: 500,
        databaseFilter: 'with-keys'
      },
      secrets: {
        password: { action: 'set', value: ADMIN.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** The key browser of `database`, as Browse keys opens it, and its tab's ID. */
async function browser(
  connectionId: string,
  database: number
): Promise<{ api: RedisBrowserApi; tabId: string }> {
  const { tab } = await harness.trpc.redisTabs.open.mutate({ connectionId, database });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, {
    label: 'the keys tab in the window'
  });
  const member = harness.root.api.tabs.get(tab.id) as unknown as RedisTabApi;
  member.setActive(true);
  await waitFor(() => member.browser.peek() !== undefined, { label: 'the key browser' });
  const api = member.browser.peek();
  if (!api) throw new Error('no key browser');
  return { api, tabId: tab.id };
}

const idle = (api: RedisBrowserApi) => api.scan.peek().phase === 'idle';

describe.skipIf(!up)('the Redis key browser on the real sidecar', () => {
  it('scans db0 to its end, groups by :, reads a typed binary key, and saves no key', async () => {
    const connectionId = await profile();
    const { api, tabId } = await browser(connectionId, 0);

    // One scan to the end.
    api.startScan();
    await waitFor(() => idle(api) && api.scan.peek().cursor === '0' && api.scan.peek().started, {
      label: 'the scan of db0',
      timeoutMs: 60_000
    });
    const { keys } = api.scan.peek();
    expect(new Set(keys).size).toBe(keys.length);
    // `bin:\x00\xff` from the seed, byte for byte.
    const binary = b64([0x62, 0x69, 0x6e, 0x3a, 0x00, 0xff]);
    expect(keys).toContain(binary);
    expect(api.line.peek().text).toMatch(/^Scan complete\. [\d,]+ keys? loaded\.$/);

    api.setListMode('grouped');
    const groups = api.items.peek().flatMap((item) => (item.kind === 'group' ? [item.label] : []));
    expect(groups).toContain('bin');
    expect(groups).toContain('str');

    // Go to key of a binary key, with its size.
    api.goToKey('bin:\\x00\\xff');
    await waitFor(() => api.inspector.peek()?.phase === 'done', {
      label: 'the inspector read',
      timeoutMs: 30_000
    });
    const read = api.inspector.peek();
    expect(read?.base64).toBe(binary);
    expect(read?.fact?.state).toBe('ok');
    expect(read?.fact?.size?.count).toMatch(/^\d+$/);

    // The row holds the filter bar, never a key.
    await waitFor(() => api.listMode.peek() === 'grouped', { label: 'the mode' });
    const row = (await harness.trpc.tab.get.query({ id: tabId })) as {
      keys?: Record<string, unknown>;
    };
    expect(Object.keys(row.keys ?? {}).sort()).toEqual(['listMode', 'pattern']);
  }, 120_000);

  it('db1: Stop keeps the keys so far, and Scan more goes on from the cursor', async () => {
    const connectionId = await profile();
    const { api } = await browser(connectionId, 1);
    api.startScan();
    await waitFor(() => api.scan.peek().phase === 'scanning', { label: 'the scan starts' });
    api.stop();
    await waitFor(() => idle(api), { label: 'the stop', timeoutMs: 60_000 });
    const stopped = api.scan.peek();
    expect(stopped.cursor).not.toBe('0');
    const before = stopped.keys.length;
    api.scanMore();
    await waitFor(() => idle(api) && api.scan.peek().keys.length > before, {
      label: 'Scan more',
      timeoutMs: 60_000
    });
    const after = api.scan.peek().keys;
    expect(new Set(after).size).toBe(after.length);
  }, 120_000);
});
