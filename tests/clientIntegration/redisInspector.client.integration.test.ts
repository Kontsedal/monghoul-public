/**
 * The Redis key inspector on the real sidecar and the Redis fixture: the controllers read the
 * seed's binary value byte for byte, page `str:big` to its 1,100,000 bytes with Load more, stop
 * `hash:big` at the 50,000-row cap with each field once, show `json:doc` with every digit of its
 * 20-digit number, and read `stream:events` with its groups and consumers. Valkey 8, which holds
 * the JSON module.
 *
 * A key this test writes with a 2 s TTL counts down, then reads as gone on Refresh and Close
 * empties the inspector; a list whose type changes between two pages answers `changed` on Load
 * more. Each key has its own name and is deleted at the end.
 *
 * Needs the Redis fixture (`bun run test:redis:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_RD_REQUIRED=1` a fixture that is not up fails the file; without
 * it the file skips.
 */

import { connect } from 'node:net';
import type { RedisBrowserApi } from '@renderer/features/redis/browser/redisBrowser.controller';
import { footerOf, footerText } from '@renderer/features/redis/inspector/redisBrowser.inspector';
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

let harness: IntegrationHarness;
let api: RedisBrowserApi;

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
  const { id } = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'redis',
      name: `rd-inspector-${Math.random().toString(36).slice(2, 8)}`,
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
  const { tab } = await harness.trpc.redisTabs.open.mutate({ connectionId: id, database: 0 });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, {
    label: 'the keys tab in the window'
  });
  const member = harness.root.api.tabs.get(tab.id) as unknown as RedisTabApi;
  member.setActive(true);
  await waitFor(() => member.browser.peek() !== undefined, { label: 'the key browser' });
  const browser = member.browser.peek();
  if (!browser) throw new Error('no key browser');
  api = browser;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await harness.dispose();
  await stopSharedSidecar();
});

/** The commands' RESP form. */
const resp = (args: string[]) =>
  `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;

/**
 * Sends `commands` as the fixture's admin over a plain connection of its own, a second client
 * beside the app's, and fails on an error reply.
 */
function write(...commands: string[][]): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(RD_SERVERS.valkey8.port, rdFixtureHost());
    let reply = '';
    socket.setTimeout(10_000, () => socket.destroy(new Error('the write timed out')));
    socket.on('data', (chunk) => {
      reply += chunk.toString('utf8');
    });
    socket.on('error', reject);
    socket.on('close', () =>
      /(^|\r\n)-/.test(reply) ? reject(new Error(`the write failed: ${reply}`)) : resolve()
    );
    socket.write([['AUTH', ADMIN.user, ADMIN.password], ...commands, ['QUIT']].map(resp).join(''));
  });
}

const RUN = Math.random().toString(36).slice(2, 8);

/** Opens `text` (the display form) in the inspector and waits for its first answer. */
async function open(text: string): Promise<void> {
  // The key before stays on view, read, until this key's answer or the end of the hold: the wait
  // is for a new state, not only for a read one.
  const before = api.inspector.peek();
  api.goToKey(text);
  await waitFor(() => api.inspector.peek() !== before && api.inspector.peek()?.phase === 'done', {
    label: `the read of ${text}`,
    timeoutMs: 30_000
  });
}

/** Load more until the value has no next page, or Load more is off. */
async function loadAll(): Promise<number> {
  let pages = 1;
  while (api.inspectorCanLoadMore.peek()) {
    api.loadMoreInspector();
    await waitFor(() => api.inspector.peek()?.phase === 'done', {
      label: `page ${pages + 1}`,
      timeoutMs: 30_000
    });
    pages++;
  }
  return pages;
}

describe.skipIf(!up)('the Redis key inspector on the real sidecar', () => {
  it('reads a binary value byte for byte and opens it on Hex', async () => {
    await open('bin:\\x00\\xff');
    const value = api.inspectorString.peek();
    expect([...(value?.bytes ?? [])]).toEqual([0xff, 0xfe, 0x00, 0x62, 0x79, 0x74, 0x65, 0x73]);
    expect(value?.binary).toBe(true);
    expect(api.inspectorTab.peek()).toBe('hex');
  }, 60_000);

  it('pages str:big by 1 MiB to its 1,100,000 bytes', async () => {
    await open('str:big');
    const first = api.inspector.peek();
    expect(api.inspectorString.peek()?.bytes.length).toBe(1024 * 1024);
    expect(first?.page?.next).not.toBeNull();
    const part = footerOf(first as never);
    expect(part?.partial).toBe(true);
    expect(footerText(part as NonNullable<typeof part>)).toBe(
      'Loaded 1,048,576 of 1,100,000 bytes'
    );
    expect(await loadAll()).toBe(2);
    const value = api.inspectorString.peek();
    expect(value?.bytes.length).toBe(1_100_000);
    expect(value?.bytes.every((byte) => byte === 0x78)).toBe(true);
    expect(footerOf(api.inspector.peek() as never)?.partial).toBe(false);
  }, 120_000);

  it('stops hash:big at the 50,000-row cap with each field once', async () => {
    await open('hash:big');
    await loadAll();
    const state = api.inspector.peek();
    const rows = state?.value?.shape === 'table' ? state.value.table.rows : [];
    expect(rows.length).toBeGreaterThanOrEqual(50_000);
    expect(new Set(rows.map((row) => row[0])).size).toBe(rows.length);
    expect(state?.page?.next).not.toBeNull();
    const footer = footerOf(state as never);
    expect(footerText(footer as NonNullable<typeof footer>)).toMatch(
      /^Loaded [\d,]+ of 100,000 fields$/
    );
    expect(footer?.capNote).toBe('The inspector stops here: read the rest with redis-cli.');
  }, 300_000);

  it('shows json:doc as a tree and as Raw with every digit', async () => {
    await open('json:doc');
    expect(api.inspector.peek()?.fact?.type).toBe('ReJSON-RL');
    const json = api.inspectorJson.peek();
    expect(json?.cut).toBe(false);
    expect(JSON.stringify(json?.document)).toContain('12345678901234567890');
    const raw = json?.rows.map((row) => row.map((token) => token.text).join('')).join('\n');
    expect(raw).toContain('"big": 12345678901234567890');
    expect(api.inspectorTab.peek()).toBe('tree');
  }, 60_000);

  it('a TTL counts down, the key reads as gone on Refresh, and Close empties it', async () => {
    const key = `so04:${RUN}:otp`;
    await write(['SET', key, '482913', 'PX', '2000']);
    await open(key);
    const read = api.inspector.peek();
    expect(read?.answer).toBe('ok');
    expect(Number(read?.fact?.pttl)).toBeGreaterThan(0);
    expect(Number(read?.fact?.pttl)).toBeLessThanOrEqual(2000);
    await new Promise((done) => setTimeout(done, 2_500));
    api.refreshInspector();
    await waitFor(() => api.inspector.peek()?.phase === 'done', { label: 'the read again' });
    expect(api.inspector.peek()).toMatchObject({ answer: 'gone', fact: { state: 'gone' } });
    api.closeInspector();
    expect(api.inspector.peek()).toBeNull();
  }, 60_000);

  it('a list that turns into a string between two pages answers changed on Load more', async () => {
    const key = `so04:${RUN}:list`;
    try {
      await write(
        ['DEL', key],
        ['RPUSH', key, ...Array.from({ length: 3_000 }, (_, i) => `item${i}`)]
      );
      await open(key);
      expect(api.inspector.peek()?.fact?.type).toBe('list');
      expect(api.inspectorCanLoadMore.peek()).toBe(true);
      await write(['DEL', key], ['SET', key, 'now a string']);
      api.loadMoreInspector();
      await waitFor(() => api.inspector.peek()?.phase === 'done', { label: 'the next page' });
      const state = api.inspector.peek();
      expect(state).toMatchObject({ answer: 'changed', was: 'list', fact: { type: 'string' } });
      expect(state?.value).toBeUndefined();
    } finally {
      await write(['DEL', key]);
    }
  }, 60_000);

  it('reads stream:events with its entries, groups and consumers', async () => {
    await open('stream:events');
    const state = api.inspector.peek();
    if (state?.value?.shape !== 'table') throw new Error('not a table');
    expect(state.value.table.rows.map((row) => row[0])).toEqual(['1-1', '1-2', '1-3']);
    expect(state.value.extra?.groups?.rows.map((row) => row[0])).toEqual(['billing', 'shipping']);
    expect(state.value.extra?.consumers?.rows).toEqual([
      ['billing', 'worker-1', '2', expect.stringMatching(/^\d+$/)]
    ]);
    expect(api.inspectorTab.peek()).toBe('entries');
  }, 60_000);
});
