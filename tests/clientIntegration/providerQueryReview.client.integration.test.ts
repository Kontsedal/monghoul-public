/**
 * An assistant's PostgreSQL read under review, decided in the app: a real MCP client asks for a
 * read under an `ask` policy, the sidecar opens the SQL draft for review, the user edits the SQL in
 * the draft, and the approval through the real controller tree runs the EDITED text under the
 * review's operation ID. The draft shows the result, the asking call answers with it, and the audit
 * row says the user edited the query.
 *
 * Needs the PostgreSQL fixture (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1` a fixture that is not up fails the file; without it the file skips.
 */

import type { MCPPendingApproval } from '@renderer/data/queries/mcp';
import {
  readReviewedTabs,
  UNDER_REVIEW_RUN_HINT,
  UNDER_REVIEW_TARGET_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import { connectMcp, type McpDriver } from '@tests/clientIntegration/mcpClient';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

/** A live window long enough for the decision below, as `mcpApprovals.client.integration.test.ts` holds it. */
const HOLD_MS = 8_000;
const TTL_MS = 30_000;

let harness: IntegrationHarness;
let mcp: McpDriver;
let connectionId: string;

function activity() {
  return harness.root.api.ensureMcpActivity();
}

beforeAll(async () => {
  if (!up) return;
  harness = await createIntegrationHarness({
    env: {
      MONGHOUL_MCP_HOLD_MS: String(HOLD_MS),
      MONGHOUL_MCP_APPROVAL_TTL_MS: String(TTL_MS)
    }
  });
  const created = await harness.trpc.providerProfiles.create.mutate({
    profile: {
      providerId: 'postgresql',
      name: 'Review PG',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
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
  connectionId = created.id;
  // The spine holds the queue, as the corner stack builds it at start-up.
  activity();
  mcp = await connectMcp(harness, {
    toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
  });
}, 240_000);

afterAll(async () => {
  if (!up) return;
  await mcp?.close();
  await harness?.dispose();
});

describe.skipIf(!up)("an assistant's SQL read under review", () => {
  it('runs the SQL the user edited in the draft, under the review ID, and says it was edited', async () => {
    const generation = JSON.parse(await mcp.call('server_info')).runtimeGeneration as string;
    const operationId = `${generation}.pg-review-1`;
    const call = mcp.callRaw('query_execute', {
      operationId,
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: FIXTURE_DATABASE,
        schema: null,
        text: 'SELECT 1 AS asked',
        parameters: []
      }
    });

    await waitFor(() => activity().pending.peek().length === 1, { label: 'the review' });
    const approval = activity().pending.peek()[0] as MCPPendingApproval;
    expect(approval.kind).toBe('query');
    const tabId = approval.tabId as string;
    expect(tabId).toBeTruthy();

    // The review's draft is in the tree with the assistant's SQL; the user edits it there.
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, { label: 'the draft' });
    const member = harness.root.api.tabs.get(tabId) as unknown as ProviderQueryApi;
    member.setActive(true);
    await waitFor(() => member.request.peek()?.text === 'SELECT 1 AS asked', {
      label: 'the draft record'
    });
    member.onTextChange('SELECT 2 AS edited');

    await activity().approve(approval.id);

    // The asking call answers with the run of the edited text, named by its draft.
    const answer = await call;
    expect(answer.isError).toBe(false);
    const body = JSON.parse(answer.text);
    expect(['completed', 'accepted']).toContain(body.state);
    expect(body.tabId).toBe(tabId);

    // The draft shows that result: the edited SQL ran, not the asked one.
    await waitFor(() => member.outcome.peek().kind === 'success', {
      label: 'the result in the draft',
      timeoutMs: 30_000
    });
    const outcome = member.outcome.peek();
    if (outcome.kind !== 'success') throw new Error('no result');
    expect(outcome.result.operationId).toBe(operationId);
    expect(tabularOf(outcome.result)?.columns.map((column) => column.name)).toEqual(['edited']);
    expect(tabularOf(outcome.result)?.rows).toEqual([['2']]);

    // The audit row of the review says the user edited what the assistant sent.
    await waitForServer(
      async () => {
        const rows = await harness.trpc.mcp.getActivity.query({ limit: 50 });
        return rows.some(
          (row) =>
            (row as { operationId?: string }).operationId === operationId &&
            (row as { modifiedByUser?: boolean }).modifiedByUser === true
        );
      },
      { label: 'the edited audit row' }
    );
  }, 120_000);

  /**
   * The parts of the review both engines share: while it waits, Run and its key run nothing and the
   * target is locked; a declined review says so on the tab, and Copy to new query opens the text on
   * screen in a new draft of the user's own.
   */
  it('locks Run and the target while the review waits; a declined one copies to a new draft', async () => {
    const generation = JSON.parse(await mcp.call('server_info')).runtimeGeneration as string;
    const call = mcp.callRaw('query_execute', {
      operationId: `${generation}.pg-review-2`,
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: FIXTURE_DATABASE,
        schema: null,
        text: 'SELECT 3 AS asked',
        parameters: []
      }
    });

    await waitFor(() => activity().pending.peek().length === 1, { label: 'the review' });
    const approval = activity().pending.peek()[0] as MCPPendingApproval;
    const tabId = approval.tabId as string;
    expect(approval.presentation?.title).toMatch(/^Run a read \(SELECT\) on Review PG \/ /);
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, { label: 'the draft' });
    const member = harness.root.api.tabs.get(tabId) as unknown as ProviderQueryApi;
    member.setActive(true);
    await waitFor(() => member.request.peek()?.text === 'SELECT 3 AS asked', {
      label: 'the draft record'
    });

    expect(readReviewedTabs().value.has(tabId)).toBe(true);
    expect(member.toolbar.isExecuteDisabled.peek()).toBe(true);
    expect(member.toolbar.runTitle.peek()).toBe(UNDER_REVIEW_RUN_HINT);
    expect(member.toolbar.targetLockReason.peek()).toBe(UNDER_REVIEW_TARGET_HINT);
    // The Run key, the palette and the tab strip go through the window's Run action.
    expect(await harness.root.api.runs().execute(tabId)).toBe('notRun');

    member.onTextChange('SELECT 4 AS mine');
    await activity().reject(approval.id);
    const answer = await call;
    expect(answer.text).toContain('REVIEW_REJECTED');

    await waitFor(() => activity().reviewEndNotes.peek()[tabId] === 'declined', {
      label: 'the declined note'
    });
    expect(readReviewedTabs().value.has(tabId)).toBe(false);
    expect(member.toolbar.isExecuteDisabled.peek()).toBe(false);

    const before = new Set(Object.keys((await harness.trpc.workspace.getShell.query()).tabMeta));
    expect(await activity().copyToNewQuery(tabId)).toBe(true);
    await waitForServer(
      async () => {
        const shell = await harness.trpc.workspace.getShell.query();
        const added = Object.keys(shell.tabMeta).filter((id) => !before.has(id));
        if (added.length !== 1) return false;
        const copy = await harness.trpc.tab.get.query({ id: added[0] as string });
        return (
          copy?.type === 'provider-query' &&
          copy.connectionId === connectionId &&
          copy.request.text === 'SELECT 4 AS mine' &&
          copy.origin !== 'mcp'
        );
      },
      { label: 'the copy in a new draft' }
    );
  }, 120_000);
});
