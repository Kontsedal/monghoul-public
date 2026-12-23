/**
 * A ClickHouse draft on the real sidecar and the ClickHouse fixture: the draft's toolbar lists the
 * profile's databases and no schema, Run reads up to the cap with the server's read rows and
 * bytes, Explain shows the plan in the Explain view's ClickHouse branch, Stop ends a slow read,
 * and the grid asks for the result's edit facts, which refuse this read with their reason.
 *
 * Needs the ClickHouse fixture (`bun run test:clickhouse:up`) and `bun run test:client:integration`
 *. With `MONGHOUL_CH_REQUIRED=1`, as CI sets it, a fixture that is not up
 * fails the file; without it the file skips.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { providerQueryController } from '@renderer/features/sqlQuery/providerQuery.controller';
import { RESULT_EDIT_REFUSAL_TEXT } from '@shared/providers/sql/sqlEdit';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chAdmin,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type DraftApi = CtrlApi<typeof providerQueryController>;

const up = await clickhouseFixtureUp();
const READER = CH_FIXTURE_USERS.reader;
/** A read that runs for minutes and sends no row until it ends. */
const SLOW = 'SELECT count() FROM numbers(100000000000) WHERE sipHash64(number) = 0';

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

/** A ClickHouse profile on 26.8 for the fixture's reader, read only. */
async function profile(): Promise<string> {
  const { id } = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'clickhouse',
      name: `ch-draft-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: chFixtureHost(),
        port: CH_SERVERS.ch268.port,
        database: CH_FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: READER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** A draft of `text` on the profile, and its member in the window. */
async function draft(connectionId: string, text: string): Promise<DraftApi> {
  const tab = await harness.trpc.providerTabs.create.mutate({
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  await waitFor(() => harness.root.api.tabs.get(tab.id) !== undefined, {
    label: 'the draft in the window'
  });
  const member = harness.root.api.tabs.get(tab.id) as unknown as DraftApi;
  member.setActive(true);
  await waitFor(() => member.request.peek()?.text === text, { label: 'the draft request' });
  return member;
}

describe.skipIf(!up)('a ClickHouse draft on the real sidecar', () => {
  it('lists the databases, runs to the cap, explains, stops, and the grid says why it cannot edit', async () => {
    const connectionId = await profile();
    // The target picker reads the catalog cache only, which the sidebar fills when the user opens
    // the profile; this listing is that open.
    await harness.trpc.providerCatalog.listChildren.query({
      connectionId,
      providerId: 'clickhouse',
      parent: null,
      pageSize: 100,
      refresh: true,
      showSystem: false
    } as never);
    const api = await draft(
      connectionId,
      'SELECT number, toString(number) AS s FROM numbers(5000)'
    );

    await waitFor(() => api.databases.peek().includes('monghoul_ch_other'), {
      label: "the profile's databases",
      timeoutMs: 30_000
    });
    expect(api.databases.peek()).toContain(CH_FIXTURE_DATABASE);
    expect(api.toolbar.hasSchemas.peek()).toBe(false);

    api.run();
    await waitFor(() => api.outcome.peek().kind === 'success', {
      label: 'the read',
      timeoutMs: 30_000
    });
    const read = api.outcome.peek();
    if (read.kind !== 'success') throw new Error('no result');
    const payload = tabularOf(read.result);
    expect(payload?.rows).toHaveLength(1000);
    expect(payload?.completeness.reason).toBe('row-limit');
    expect(payload?.columns.map((column) => column.typeName)).toEqual(['UInt64', 'String']);
    expect(read.result.serverStats?.readRows).toMatch(/^\d+$/);

    // The grid's edit facts.
    // ClickHouse's grid asks for the facts as PostgreSQL's does. A read of a table function on a
    // read-only profile is refused, and the cell says the server's reason.
    await waitFor(() => api.mutation.facts.peek() !== null, {
      label: 'the edit facts',
      timeoutMs: 30_000
    });
    const facts = api.mutation.facts.peek();
    if (!facts || facts.editable) throw new Error('the read should not be editable');
    expect(api.edit.start(0, 'c1')).toBe(RESULT_EDIT_REFUSAL_TEXT[facts.refusal]);

    const operation = read.result.operationId;
    api.explain();
    await waitFor(
      () => {
        const o = api.outcome.peek();
        return o.kind === 'success' && o.result.operationId !== operation;
      },
      { label: 'the plan', timeoutMs: 30_000 }
    );
    // The plan's reader loads with the first plan (`providerQuery.planMember.ts`).
    await waitFor(() => api.plan.plan.peek() !== null, { label: 'the plan reader' });
    expect(api.plan.view.peek()).toBe('plan');

    api.onTextChange(SLOW);
    await new Promise((resolve) => setTimeout(resolve, 600));
    api.run();
    await waitFor(() => api.phase.peek() === 'running', { label: 'the slow read on its way' });
    // The KILL confirms a stop only for a query the server lists, and a run is `running` here
    // before its request reaches the server. A fixed wait lost that race under load, and the
    // stop then read `client-disconnected`, which is the honest answer for a query not yet
    // listed. So the Stop waits for the server to list it.
    await waitForServer(
      async () =>
        Number(
          await chAdmin(
            'ch268',
            "SELECT count() FROM system.processes WHERE query LIKE '%sipHash64(number) = 0%' AND query NOT LIKE '%system.processes%'"
          )
        ) > 0,
      { label: 'the slow read listed by the server', timeoutMs: 30_000 }
    );
    api.stop();
    await waitFor(() => api.outcome.peek().kind === 'cancelled', {
      label: 'the stopped read',
      timeoutMs: 30_000
    });
    const stopped = api.outcome.peek();
    if (stopped.kind !== 'cancelled') throw new Error('not stopped');
    expect(stopped.result.cancellation).toEqual({
      reason: 'user',
      confirmation: 'server-confirmed'
    });
  }, 120_000);
});
