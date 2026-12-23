/**
 * The Redis console on the real sidecar and the Redis fixture: the window's controllers open a
 * console, save its text through the console lane, run the command at the caret through the Run
 * action, and read the stored result back.
 *
 * - **A read run.** HGETALL of a hash this test writes: the reply, its table, the count, the
 *   chart's numbers, no run mark after.
 * - **A refusal.** KEYS is refused before it is sent: the error panel's words.
 * - **Stop.** A blocked XREAD stops; the result is `cancelled`.
 * - **Retry and a conflict.** Retry runs the same command again at its place; a stale save from
 *   another window conflicts.
 *
 * Valkey 8. Needs the Redis fixture (`bun run test:redis:up`) and `bun run test:client:integration`
 *. With `MONGHOUL_RD_REQUIRED=1` a fixture that is not up fails the file;
 * without it the file skips.
 */

import { connect } from 'node:net';
import type { RedisConsoleApi } from '@renderer/features/redis/console/redisConsole.controller';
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
const RUN = Math.random().toString(36).slice(2, 8);
const HASH = `rdc:${RUN}:views`;

let harness: IntegrationHarness;
let tabId: string;
let api: RedisConsoleApi;

/** The commands' RESP form. */
const resp = (args: string[]) =>
  `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`;

/** Sends `commands` as the fixture's admin on a connection of its own; fails on an error reply. */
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

/** Put the editor's caret at `offset`, as the console's editor reports it. */
function caret(offset: number): void {
  harness.fakes.editorBuffer.reportSql(tabId, {
    selectionStart: offset,
    selectionEnd: offset,
    cursorOffset: offset
  });
}

/** Type `text`, let the lane save it, and put the caret at its start. */
async function type(text: string): Promise<void> {
  api.setText(text);
  caret(0);
  await waitFor(() => api.saveStatus.peek() !== 'saving', { label: 'the console saved' });
}

beforeAll(async () => {
  if (!up) return;
  await write(['HSET', HASH, 'home', '1840', 'pricing', '962', 'docs', '1311']);
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
  const { id } = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'redis',
      name: `rd-console-${RUN}`,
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
  const { tab } = await harness.trpc.redisTabs.openConsole.mutate({
    connectionId: id,
    database: 0
  });
  tabId = tab.id;
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, {
    label: 'the console tab in the window'
  });
  const member = harness.root.api.tabs.get(tab.id) as unknown as RedisTabApi;
  member.setActive(true);
  await waitFor(() => member.console.peek() !== undefined, { label: 'the console' });
  const console = member.console.peek();
  if (!console) throw new Error('no console');
  api = console;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await write(['DEL', HASH]).catch(() => {});
  await harness.dispose();
  await stopSharedSidecar();
});

describe.skipIf(!up)('the Redis console over the fixture', () => {
  it('runs HGETALL at the caret: the reply, its table, the count and the chart numbers', async () => {
    await type(`HGETALL ${HASH}`);
    expect(await api.run()).toBe('ran');
    await waitFor(() => api.outcome.peek().kind === 'success', {
      label: 'the HGETALL reply',
      timeoutMs: 30_000
    });
    const o = api.outcome.peek();
    if (o.kind !== 'success') throw new Error('no reply');
    expect(o.result.command).toBe('HGETALL');
    expect(['map', 'array']).toContain(o.result.reply?.kind);
    expect(o.result.table?.columns.map((column) => column.name)).toEqual(['entry', 'value']);
    // RESP3 answers a map of three entries; the table holds one row a field.
    const rows = (o.result.table?.rows ?? []) as string[][];
    expect(new Map(rows.map(([field, value]) => [field, value]))).toEqual(
      new Map([
        ['home', '1840'],
        ['pricing', '962'],
        ['docs', '1311']
      ])
    );
    expect(api.views.peek()).toEqual(['table', 'tree', 'raw', 'chart']);
    expect(api.view.peek()).toBe('table');
    // The chart reads the counters as numbers. Its chunk loads with the first Chart view
    // (`chartView.load.ts`), and the documents come with it; the view goes back to Table after.
    api.setView('chart');
    await waitFor(() => api.chart.documents.peek().length > 0, { label: 'the chart documents' });
    expect(
      api.chart.documents
        .peek()
        .map((doc) => doc['value'])
        .sort()
    ).toEqual([1311, 1840, 962]);
    api.setView('table');
    await waitFor(() => api.phase.peek() === 'idle', { label: 'no run mark after' });
    expect(api.previous.peek()).toBe(false);
  }, 120_000);

  it('refuses KEYS before it is sent, with the reason in the error panel', async () => {
    await type('KEYS *');
    await api.run();
    await waitFor(() => api.outcome.peek().kind === 'refused', {
      label: 'the KEYS refusal',
      timeoutMs: 30_000
    });
    const o = api.outcome.peek();
    if (o.kind !== 'refused') throw new Error('not refused');
    expect(o.error.code).toBe('STATEMENT_NOT_SUPPORTED');
    expect(o.error.message).toMatch(/SCAN/);
  }, 120_000);

  it('stops a blocked XREAD; the result is cancelled', async () => {
    await type(`XREAD BLOCK 0 STREAMS rdc:${RUN}:none $`);
    const running = api.run();
    await waitFor(() => api.phase.peek() === 'running', { label: 'the XREAD on its way' });
    // The command reaches the server before the Stop.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    api.stop();
    await running;
    await waitFor(() => api.outcome.peek().kind === 'cancelled', {
      label: 'the stopped XREAD',
      timeoutMs: 30_000
    });
    await waitFor(() => api.phase.peek() === 'idle', { label: 'the run ended' });
  }, 120_000);

  it('Retry runs the same command again at its place; a stale save conflicts', async () => {
    await type(`PING\nHLEN ${HASH}`);
    caret(6);
    await api.run();
    await waitFor(
      () => {
        const o = api.outcome.peek();
        return o.kind === 'success' && o.result.command === 'HLEN';
      },
      { label: 'the HLEN reply', timeoutMs: 30_000 }
    );
    const first = api.outcome.peek();
    if (first.kind !== 'success') throw new Error('no reply');
    // The caret moves to PING; Retry still runs HLEN.
    caret(0);
    api.retry();
    await waitFor(
      () => {
        const o = api.outcome.peek();
        return o.kind === 'success' && o.result.operationId !== first.result.operationId;
      },
      { label: 'the retried reply', timeoutMs: 30_000 }
    );
    const again = api.outcome.peek();
    if (again.kind !== 'success') throw new Error('no reply');
    expect(again.result.command).toBe('HLEN');
    expect(again.result.reply).toEqual({ kind: 'integer', text: '3' });
    // Another window saves on the revision this window already moved past.
    const answer = await harness.trpc.redisTabs.saveConsole.mutate({
      tabId,
      expectedRequestRevision: 1,
      text: 'GET other'
    });
    expect(answer.status).toBe('conflict');
  }, 120_000);
});
