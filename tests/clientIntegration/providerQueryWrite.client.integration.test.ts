/**
 * A destructive SQL write through the real sidecar: the draft's Run asks MongoDB's confirm with
 * the statement and the reasons, sends nothing on Cancel, and runs once on Execute Anyway with the
 * token the sidecar issued.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import { tabularOf } from '@shared/providers/sql/sqlResult';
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
DROP SCHEMA IF EXISTS sd_client CASCADE;
CREATE SCHEMA sd_client;
CREATE TABLE sd_client.items (id integer PRIMARY KEY);
INSERT INTO sd_client.items VALUES (1), (2), (3);
GRANT USAGE ON SCHEMA sd_client TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sd_client TO ${WRITER.user};
`);
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Write PG',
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
  await admin('DROP SCHEMA IF EXISTS sd_client CASCADE');
});

async function openDraft(text: string): Promise<ProviderQueryApi> {
  const tab = await harness.trpc.providerTabs.create.mutate({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: 'sd_client',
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

const count = async () =>
  ((await admin('SELECT count(*)::int AS n FROM sd_client.items'))[0] as { n: number }).n;

describe.skipIf(!up)('a destructive write asks first', () => {
  it("Cancel in MongoDB's confirm sends nothing; Execute Anyway runs it once", async () => {
    const member = await openDraft('DELETE FROM items');
    const asked = harness.fakes.confirm.asked.length;
    harness.fakes.confirm.answer = false;
    member.run();
    await waitFor(() => harness.fakes.confirm.asked.length === asked + 1, {
      label: 'the confirm',
      timeoutMs: 15_000
    });
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Destructive Write',
      confirmLabel: 'Execute Anyway',
      variant: 'danger',
      note: 'Result caps do not limit the rows a write changes.',
      protection: {
        kind: 'destructive',
        connectionName: 'Write PG',
        dbName: FIXTURE_DATABASE,
        schemaName: 'sd_client',
        operations: ['every row (no WHERE)'],
        statement: 'DELETE FROM items'
      }
    });
    await waitFor(() => member.phase.peek() === 'idle', { label: 'idle', timeoutMs: 10_000 });
    expect(await count()).toBe(3);
    expect(member.outcome.peek().kind).toBe('never');

    harness.fakes.confirm.answer = true;
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the write',
      timeoutMs: 30_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'success') throw new Error('no write');
    expect(outcome.result).toMatchObject({ writeOutcome: 'committed', affectedRows: '3' });
    expect(await count()).toBe(0);
    expect(harness.fakes.toasts.filter((t) => t.level === 'error')).toEqual([]);
  });

  it('a write with RETURNING shows its rows and its count, and offers no rerun', async () => {
    const member = await openDraft('INSERT INTO items VALUES (10), (11) RETURNING id');
    member.run();
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the write',
      timeoutMs: 30_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'success') throw new Error('no write');
    expect(outcome.result).toMatchObject({
      statementClass: 'dml',
      writeOutcome: 'committed',
      affectedRows: '2',
      command: 'INSERT'
    });
    expect(tabularOf(outcome.result)?.rows).toEqual([['10'], ['11']]);
    // A rerun of a write is another write: no window, no Refresh Results.
    expect(member.grid.pager.peek()).toBeNull();
    expect(member.grid.rerunAvailable.peek()).toBe(false);
  });
});
