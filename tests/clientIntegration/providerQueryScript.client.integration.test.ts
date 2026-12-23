/**
 * Run script of a PostgreSQL draft through the real sidecar: the script's summary with its kept
 * grids, a stop at the first error and On error Continue, the script's one review in MongoDB's
 * confirm, and Stop during a statement with the progress of the script.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;

let harness: IntegrationHarness;
let connectionId: string;

async function admin(sql: string): Promise<unknown[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  await admin(`
DROP SCHEMA IF EXISTS ud124_client CASCADE;
CREATE SCHEMA ud124_client;
CREATE TABLE ud124_client.items (id integer PRIMARY KEY);
INSERT INTO ud124_client.items VALUES (1), (2), (3);
GRANT USAGE ON SCHEMA ud124_client TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ud124_client TO ${WRITER.user};
`);
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Script PG',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  connectionId = created.id;
}, 180_000);

afterAll(async () => {
  if (!up) return;
  await harness.dispose();
  await stopSharedSidecar();
  await admin('DROP SCHEMA IF EXISTS ud124_client CASCADE');
});

async function openDraft(text: string): Promise<ProviderQueryApi> {
  const tab = await harness.trpc.providerTabs.create.mutate({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: 'ud124_client',
      text,
      parameters: []
    }
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, { label: 'the member' });
  const member = harness.root.api.tabs.get(tab.id) as unknown as ProviderQueryApi;
  member.setActive(true);
  await waitFor(() => member.request.peek()?.text === text, { label: 'the record' });
  return member;
}

/** The statuses of the shown script's steps, once a summary of `operationId` other than `after`. */
async function scriptEnd(member: ProviderQueryApi, after?: string): Promise<string[]> {
  await waitFor(
    () => {
      const result = member.script.result.peek();
      return result !== null && result.operationId !== after && member.phase.peek() === 'idle';
    },
    { label: 'the script', timeoutMs: 30_000 }
  );
  return member.script.steps.peek().map((step) => step.status);
}

const count = async () =>
  ((await admin('SELECT count(*)::int AS n FROM ud124_client.items'))[0] as { n: number }).n;

describe.skipIf(!up)('Run script of a PostgreSQL draft', () => {
  it('runs every statement and opens on its first grid; Statements and the grids are tabs', async () => {
    const member = await openDraft(
      'SELECT id FROM items ORDER BY id; UPDATE items SET id = id + 100 WHERE id = 1; SELECT count(*) AS n FROM items'
    );
    await member.script.run();
    expect(await scriptEnd(member)).toEqual(['success', 'success', 'success']);
    expect(member.outcome.peek().kind).toBe('success');
    expect(member.script.tabs.peek().map((tab) => tab.id)).toEqual([
      'statements',
      'result:0',
      'result:1'
    ]);
    expect(member.script.activeTab.peek()).toBe('result:0');
    expect(member.grid.displayColumns.peek().map((column) => column.name)).toEqual(['id']);
    member.script.selectTab('result:1');
    expect(member.grid.displayColumns.peek().map((column) => column.name)).toEqual(['n']);
    expect(member.script.counts.peek()).toBe('3 of 3 statements succeeded');
    expect(member.script.steps.peek()[1]).toMatchObject({ command: 'UPDATE', rows: '1' });
    expect(harness.fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);
  });

  it('stops at the first error, and On error Continue runs the statements after it', async () => {
    const member = await openDraft('SELECT 1; SELECT * FROM no_such_table; SELECT 2');
    await member.script.run();
    expect(await scriptEnd(member)).toEqual(['success', 'error', 'skipped']);
    const failed = member.outcome.peek();
    expect(failed.kind).toBe('error');
    expect('error' in failed && failed.error.message).toMatch(/^Statement 2 of the script: /);
    expect(member.script.activeTab.peek()).toBe('statements');

    const first = member.script.result.peek()?.operationId;
    member.script.setOnError('continue');
    await member.script.run();
    expect(await scriptEnd(member, first)).toEqual(['success', 'error', 'success']);
  });

  it('asks one review for a script with a destructive write; Cancel runs no statement', async () => {
    const member = await openDraft('SELECT 1; DELETE FROM items');
    const asked = harness.fakes.confirm.asked.length;
    harness.fakes.confirm.answer = false;
    await member.script.run();
    expect(harness.fakes.confirm.asked).toHaveLength(asked + 1);
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Destructive Write',
      message:
        'This script runs 2 statements, and 1 of them write. At least one can drop data or change every row. Run it anyway?',
      confirmLabel: 'Run All Anyway'
    });
    expect(member.script.result.peek()).toBeNull();
    const before = await count();
    expect(before).toBeGreaterThan(0);

    harness.fakes.confirm.answer = true;
    await member.script.run();
    expect(await scriptEnd(member)).toEqual(['success', 'success']);
    expect(await count()).toBe(0);
  });

  it('Stop during a statement ends the script; the area said which statement ran', async () => {
    const member = await openDraft('SELECT 1; SELECT pg_sleep(20); SELECT 2');
    const run = member.script.run();
    await waitFor(() => member.script.progress.peek() === 'Statement 2 of 3', {
      label: 'the progress',
      timeoutMs: 15_000
    });
    member.stop();
    await run;
    expect(await scriptEnd(member)).toEqual(['success', 'cancelled', 'skipped']);
    expect(member.outcome.peek().kind).toBe('cancelled');
  });

  it("Manual commit runs Run all in the tab's transaction, which stops at an error and saves nothing until a rollback or commit", async () => {
    const member = await openDraft(
      'INSERT INTO items VALUES (900); SELECT * FROM no_such_table; INSERT INTO items VALUES (901)'
    );
    const before = await count();
    member.script.setOnError('continue');
    member.session.setManual(true);
    expect(member.script.onError.peek()).toBe('stop');
    await member.script.run();
    expect(await scriptEnd(member)).toEqual(['success', 'error', 'skipped']);
    await vi.waitFor(() => expect(member.session.open.peek()).toBe(true));
    expect(await count()).toBe(before);
    await member.session.rollback();
    expect(member.session.open.peek()).toBe(false);
    expect(await count()).toBe(before);

    const first = member.script.result.peek()?.operationId;
    member.session.setManual(false);
    await member.script.run();
    expect(await scriptEnd(member, first)).toEqual(['success', 'error', 'success']);
    expect(await count()).toBe(before + 2);
  });
});
