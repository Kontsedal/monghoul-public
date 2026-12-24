/**
 * The approval loop end to end: a real MCP client, blocked on a real hold window, released by
 * the real controller tree. No fake transport, no stubbed broker, no simulated click.
 *
 * This is the only layer where the *point* of the feature is observable. The unit tests prove
 * the controller's optimism and the views' rendering; the server suite
 * (`tests/integration/mcp/approval/approvalFlow.integration.test.ts`) proves the broker's lifecycle. Neither can
 * answer the question the feature exists for: **does approving in the app make the AI's call
 * return the real result?**
 *
 * Three mechanics, all of them load-bearing:
 *
 *  1. **The hold window is shrunk through the ENVIRONMENT, not a mock.** The broker reads
 *     `MONGHOUL_MCP_HOLD_MS` / `MONGHOUL_MCP_APPROVAL_TTL_MS` at call time, so
 *     `createIntegrationHarness({ env })` boots a sidecar whose live window is seconds rather
 *     than 55 of them. It is still the real hold: the client is genuinely blocked, and an
 *     approval that lands inside it is answered inline.
 *  2. **The policy is set the way the user sets it**: `mcp.updateSettings({ toolPolicy })`
 *     through the app's own tRPC, before the client connects. `mcpClient.ts` defaults to
 *     all-allow, so every case here passes `destructive: 'ask'` explicitly.
 *  3. **The call is NOT awaited while the decision is made.** `callRaw(...)` is held as a
 *     promise, the tree is polled until the approval reaches `pending`, the decision is made on
 *     the controller, and only then is the promise awaited. Awaiting first would deadlock the
 *     case against its own hold window.
 *
 * Mechanisms (`BRANCHES.md`): **M** for the MCP client, **S** for the queue and the audit trail,
 * **E** for the rejection, which is a real server-side outcome rather than a client seam.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) for the `query_execute` case and
 * `bun run test:client:integration`.
 */

import type { MCPPendingApproval } from '@renderer/data/queries/mcp';
import {
  readReviewedTabs,
  UNDER_REVIEW_RUN_HINT,
  UNDER_REVIEW_TARGET_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import type { QueryToolbarApi } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller';
import { UNDER_REVIEW_TEXT } from '@sidecar/query/previewProcedures';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  waitFor
} from '@tests/clientIntegration/harness';
import { connectMcp, type McpDriver } from '@tests/clientIntegration/mcpClient';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const COLLECTION = 'orders';

/**
 * Long enough that a decision made by the next `waitFor` tick still lands INSIDE the live
 * window on a loaded CI runner (the inline-answer branch), short enough that a case which
 * fails to decide fails in seconds rather than a minute.
 */
const HOLD_MS = 8_000;
const TTL_MS = 30_000;

let fixture: SeededCollection;
let harness: IntegrationHarness;
let mcp: McpDriver;
let target: ConnectedCollection;

/** The approval spine — the same instance every surface in the app attaches to. */
function activity() {
  return harness.root.api.ensureMcpActivity();
}

const pending = (): readonly MCPPendingApproval[] => activity().pending.peek();

/**
 * Read the seeded collection straight from Mongo. The point of a write case is what is in the
 * DATABASE afterwards, and asking the app would only prove the app agrees with itself.
 */
async function readDocs(): Promise<Record<string, unknown>[]> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await client.db(fixture.dbName).collection(COLLECTION).find({}).toArray();
  } finally {
    await client.close();
  }
}

/** Wait until exactly one approval is queued, and hand it over. */
async function waitForApproval(label: string): Promise<MCPPendingApproval> {
  await waitFor(() => pending().length === 1, { label });
  const approval = pending()[0];
  if (!approval) throw new Error(`no approval after waiting for ${label}`);
  return approval;
}

beforeAll(async () => {
  fixture = await seedDatabase('mcpapprovals', {
    [COLLECTION]: [
      { _id: 'o1', region: 'eu', archived: false },
      { _id: 'o2', region: 'us', archived: false }
    ]
  });
  // The shrunk window. `env` implies an isolated sidecar, which this needs anyway: the
  // whole file runs against one gating policy.
  harness = await createIntegrationHarness({
    env: {
      MONGHOUL_MCP_HOLD_MS: String(HOLD_MS),
      MONGHOUL_MCP_APPROVAL_TTL_MS: String(TTL_MS)
    }
  });
  target = await arrangeConnection(harness, {
    label: 'mcp-approvals',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  // Construct the spine before the first gated call: it is what holds the queue, and in the app
  // the corner stack constructs it at start-up.
  activity();
  mcp = await connectMcp(harness, {
    toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
  });
  await mcp.enable(['logs']);
}, 240_000);

afterAll(async () => {
  await mcp?.close();
  await harness?.dispose();
  await fixture?.drop();
});

describe('a gated tool call, decided in the app', () => {
  it('returns the real result to the client when the approval is granted', async () => {
    // `activity_clear` is destructive and needs no connection, so what this case measures
    // is the gate and nothing else.
    const call = mcp.callRaw('activity_clear');

    const approval = await waitForApproval('the approval to reach the queue');
    expect(approval.risk).toBe('destructive');
    expect(approval.toolName).toBe('activity_clear');
    expect(approval.kind).toBe('tool');
    // Everything a card renders came from the sidecar, unbuilt by the client.
    expect(approval.summary.length).toBeGreaterThan(0);
    expect(approval.holdUntil).toBeGreaterThan(approval.requestedAt);

    await activity().approve(approval.id);

    // The blocked call answers with the tool's own result — not a "pending" placeholder.
    const answer = await call;
    expect(answer.isError).toBe(false);
    expect(answer.text.toLowerCase()).not.toContain('pending');

    // And the queue empties on the server's own say-so.
    await waitFor(() => pending().length === 0, { label: 'the queue to empty' });
  }, 90_000);

  it('tells the client no when the request is rejected', async () => {
    const call = mcp.callRaw('activity_clear');
    const approval = await waitForApproval('the second approval');

    await activity().reject(approval.id);

    const answer = await call;
    // A rejection is an `isError` answer carrying "do not retry" — the AI has to learn it was
    // refused, which is the whole failure of the old review mode.
    expect(answer.isError).toBe(true);
    expect(answer.text.toLowerCase()).toContain('reject');

    await waitFor(() => pending().length === 0, { label: 'the queue to empty after a rejection' });
  }, 90_000);

  it('records the decision in the audit trail', async () => {
    // The drawer's feed and the Logs modal's AI view both read this; here it is proof the
    // decision was persisted with its latency, not just answered.
    const rows = await harness.trpc.mcp.getActivity.query({ limit: 50 });
    const decided = rows.filter((row) => row.approvalDecision !== undefined);

    expect(decided.some((row) => row.approvalDecision === 'approved')).toBe(true);
    expect(decided.some((row) => row.approvalDecision === 'rejected')).toBe(true);
    expect(decided.every((row) => row.riskClass === 'destructive')).toBe(true);
  }, 60_000);
});

describe('the review banner’s flow — query_execute', () => {
  it('queues an approval against a tab, then claims and runs it in one server call', async () => {
    const completed: string[] = [];
    const off = harness.root.api.events.queryExecuteComplete.on(({ tabId }) => {
      completed.push(tabId);
    });

    // A destructive query: `query_execute` is destructive whatever the code says, and the
    // method scan is what puts the chips on the banner.
    const call = mcp.callRaw(
      'query_execute',
      await mcp.queryArgs(
        target.connectionId,
        fixture.dbName,
        `db.collection('${COLLECTION}').updateMany({}, { $set: { archived: true } })`
      )
    );

    const approval = await waitForApproval('the query approval');
    // What makes this row a BANNER: it names a tab, and the banner selects by exactly that.
    expect(approval.kind).toBe('query');
    expect(approval.tabId).toBeTruthy();
    expect(approval.connectionId).toBe(target.connectionId);
    const tabId = approval.tabId as string;
    // The tab exists in the tree already — the review tab an assistant's request creates.
    await waitFor(() => harness.root.api.tabs.items.peek().some((item) => item.key === tabId), {
      label: 'the review tab'
    });

    await activity().approve(approval.id);

    // The AI's side: the claimed run's answer on the asking call, or `accepted` when the
    // run outlasts the wait; either names the tab.
    const answer = await call;
    expect(answer.isError).toBe(false);
    const body = JSON.parse(answer.text);
    expect(['completed', 'accepted']).toContain(body.state);
    expect(body.tabId).toBe(tabId);

    // The app's side: the approve claimed the review and the server ran it under the review's
    // own operation ID, with write protection and the user sandbox; the
    // result came back on the push.
    await waitFor(() => completed.includes(tabId), { label: 'tab:execute-complete for the tab' });
    off();

    // The write actually happened, which is what "approve" was supposed to mean.
    const docs = await readDocs();
    expect(docs.filter((doc) => doc['archived'] === true)).toHaveLength(2);
  }, 120_000);

  it('leaves a rejected query tab open, with nothing run, and a note that copies it', async () => {
    const call = mcp.callRaw(
      'query_execute',
      await mcp.queryArgs(
        target.connectionId,
        fixture.dbName,
        `db.collection('${COLLECTION}').deleteMany({})`
      )
    );

    const approval = await waitForApproval('the rejected query approval');
    const tabId = approval.tabId as string;

    // While the review waits, Run and its key run nothing and the target is locked.
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, { label: 'the tab' });
    const toolbar = (
      harness.root.api.tabs.get(tabId) as unknown as { queryToolbar: QueryToolbarApi }
    ).queryToolbar;
    expect(readReviewedTabs().value.has(tabId)).toBe(true);
    expect(toolbar.isExecuteDisabled.peek()).toBe(true);
    expect(toolbar.runTitle.peek()).toBe(UNDER_REVIEW_RUN_HINT);
    expect(toolbar.targetLockReason.peek()).toBe(UNDER_REVIEW_TARGET_HINT);
    expect(await harness.root.api.runs().execute(tabId)).toBe('notRun');

    await activity().reject(approval.id);

    const answer = await call;
    expect(answer.isError).toBe(true);

    // The tab STAYS — a rejected AI query is usually one the user wants to read and edit.
    expect(harness.root.api.tabs.items.peek().some((item) => item.key === tabId)).toBe(true);
    // And nothing was deleted.
    expect(await readDocs()).toHaveLength(2);

    // The tab says the user declined it, and Copy to new query opens its code in a new query
    // tab of the user's own, on the same connection and database.
    await waitFor(() => activity().reviewEndNotes.peek()[tabId] === 'declined', {
      label: 'the declined note'
    });
    expect(toolbar.isExecuteDisabled.peek()).toBe(false);
    const before = new Set(Object.keys((await harness.trpc.workspace.getShell.query()).tabMeta));
    expect(await activity().copyToNewQuery(tabId)).toBe(true);
    const shell = await harness.trpc.workspace.getShell.query();
    const added = Object.keys(shell.tabMeta).filter((id) => !before.has(id));
    expect(added).toHaveLength(1);
    const copy = await harness.trpc.tab.get.query({ id: added[0] as string });
    expect(copy).toMatchObject({
      type: 'query',
      connectionId: target.connectionId,
      dbName: fixture.dbName,
      code: `db.collection('${COLLECTION}').deleteMany({})`
    });
    expect((copy as { origin?: string }).origin).not.toBe('mcp');
    // Nothing ran in the copy either.
    expect(await readDocs()).toHaveLength(2);
  }, 120_000);

  // Explain evaluates the code, so a write in it ran before the approval.
  it('runs no Explain of a query under review: nothing is written and the review still waits', async () => {
    const code = `(await db.collection('${COLLECTION}').insertOne({ _id: 'r9', marker: 'r9' }), db.collection('${COLLECTION}').find())`;
    const call = mcp.callRaw(
      'query_execute',
      await mcp.queryArgs(target.connectionId, fixture.dbName, code)
    );
    const approval = await waitForApproval('the explained query approval');
    const tabId = approval.tabId as string;
    await waitFor(() => harness.root.api.tabs.get(tabId) !== undefined, { label: 'the tab' });
    const toolbar = (
      harness.root.api.tabs.get(tabId) as unknown as { queryToolbar: QueryToolbarApi }
    ).queryToolbar;

    // The renderer: Explain is off with Run's hint, and a click that gets through sends nothing.
    expect(readReviewedTabs().value.has(tabId)).toBe(true);
    expect(toolbar.isExplainDisabled.peek()).toBe(true);
    expect(toolbar.explainTitle.peek()).toBe(UNDER_REVIEW_RUN_HINT);
    await toolbar.onExplain();

    // The sidecar: a preview of the tab is refused before any code is evaluated.
    await expect(
      harness.trpc.tab.executePreview.mutate({
        connectionId: target.connectionId,
        dbName: fixture.dbName,
        code,
        explain: true,
        explainVerbosity: 'executionStats',
        tabId
      })
    ).rejects.toThrow(UNDER_REVIEW_TEXT);

    expect((await readDocs()).some((doc) => doc['_id'] === 'r9')).toBe(false);
    // The approval is not settled: it still waits, and the decline below is what ends it.
    expect(pending().map((item) => item.id)).toEqual([approval.id]);
    expect(pending()[0]?.status).toBe('pending');

    await activity().reject(approval.id);
    expect((await call).isError).toBe(true);
    expect((await readDocs()).some((doc) => doc['_id'] === 'r9')).toBe(false);
  }, 120_000);
});
