/**
 * A SQL grid edit through the real sidecar: a draft reads one table, stages a cell, reviews and
 * applies; the row changes on the server and the draft is done. A row another session changed after
 * the read rolls the batch back, names its row and keeps the draft. The review's choice is the fake
 * `mutationReview` service at the `ctx.deps` seam.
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;

let harness: IntegrationHarness;
let connectionId: string;

async function admin(sql: string) {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)) as unknown as { rows: Record<string, unknown>[] };
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  await admin(`DROP SCHEMA IF EXISTS se_client CASCADE;
    CREATE SCHEMA se_client;
    CREATE TABLE se_client.items (id integer PRIMARY KEY, note text);
    INSERT INTO se_client.items VALUES (1, 'a'), (2, 'b');
    GRANT USAGE ON SCHEMA se_client TO monghoul_writer;
    GRANT ALL ON se_client.items TO monghoul_writer;`);
  harness = await createIntegrationHarness();
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Edit PG',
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
  await admin('DROP SCHEMA IF EXISTS se_client CASCADE');
});

/** A draft of the table, run, with its edit facts read. */
async function editableRead(): Promise<ProviderQueryApi> {
  const text = 'SELECT * FROM se_client.items ORDER BY id';
  const tab = await harness.trpc.providerTabs.create.mutate({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, { label: 'the member' });
  const member = harness.root.api.tabs.get(tab.id) as unknown as ProviderQueryApi;
  member.setActive(true);
  await waitFor(() => member.request.peek()?.text === text, { label: 'the record' });
  harness.fakes.editorBuffer.reportSql(tab.id, {
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0
  });
  member.run();
  await waitFor(() => member.outcome.peek().kind === 'success', {
    label: 'the read',
    timeoutMs: 30_000
  });
  await waitFor(() => member.mutation.facts.peek()?.editable === true, {
    label: 'the edit facts',
    timeoutMs: 15_000
  });
  return member;
}

const tokenAt = (member: ProviderQueryApi, row: number) => {
  const facts = member.mutation.facts.peek();
  if (!facts?.editable) throw new Error('not editable');
  return facts.rowTokens[row]!;
};

describe.skipIf(!up)('a SQL grid edit through the sidecar', () => {
  it('stages a cell, reviews, applies, and the row changes on the server', async () => {
    const member = await editableRead();
    const spent = tokenAt(member, 0);
    expect(member.mutation.setCell(spent, 'c1', { kind: 'value', text: 'mine' })).toBeNull();
    harness.fakes.mutationReview.answers.push('apply');
    await member.review.review();
    expect(harness.fakes.mutationReview.shown.at(-1)?.changes[0]).toMatchObject({
      kind: 'update',
      target: 'id = 1',
      cells: [
        {
          column: 'note',
          before: { kind: 'value', text: 'a' },
          after: { kind: 'value', text: 'mine' }
        }
      ]
    });
    // The draft's read runs again after the commit.
    expect(member.review.outcome.peek()).toEqual({
      kind: 'committed',
      count: '1',
      refreshed: true
    });
    expect(member.mutation.count.peek()).toBe(0);
    expect((await admin('SELECT note FROM se_client.items WHERE id = 1')).rows).toEqual([
      { note: 'mine' }
    ]);
    // The read's tokens are spent; the read it ran again has new ones.
    await waitFor(
      () => {
        const facts = member.mutation.facts.peek();
        return facts?.editable === true && facts.rowTokens[0] !== spent;
      },
      { label: 'the read runs again with new tokens', timeoutMs: 15_000 }
    );
    expect(member.review.outcome.peek()).toEqual({
      kind: 'committed',
      count: '1',
      refreshed: true
    });
  }, 60_000);

  it('a row another session changed rolls the batch back, names it and keeps the draft', async () => {
    const member = await editableRead();
    member.mutation.setCell(tokenAt(member, 1), 'c1', { kind: 'value', text: 'late' });
    await admin("UPDATE se_client.items SET note = 'theirs' WHERE id = 2");
    harness.fakes.mutationReview.answers.push('apply');
    await member.review.review();
    expect(member.review.outcome.peek()).toMatchObject({
      kind: 'rolled-back',
      conflict: true,
      row: 'id = 2',
      // The sidecar's text, which names the cause.
      message:
        'This row changed or is no longer available, so nothing was applied. Run the query again to edit.'
    });
    expect(member.mutation.count.peek()).toBe(1);
    expect((await admin('SELECT note FROM se_client.items WHERE id = 2')).rows).toEqual([
      { note: 'theirs' }
    ]);
  }, 60_000);
});
