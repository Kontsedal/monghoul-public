import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type { ApprovalBroker } from '@sidecar/mcp/approval/approvalContract';
import { subscribe } from '@sidecar/platform/eventBus';
import { ProviderBusyError } from '@sidecar/providers/providerUnavailable';
import { activityRows } from '@tests/helpers/app/activityRows';
import { callTool, executeQuery, newOperationId } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_mcp_approval_test';

/**
 * The approval loop end to end: a real MCP client on one side, the tRPC caller the renderer uses
 * on the other, and the module-singleton broker in between — which is the whole point. The tool
 * that asks and the click that answers meet only through the broker, not through DI, so nothing
 * short of driving both ends proves a decision reaches the operation it was made about.
 *
 * The windows are shrunk with the same env knobs the broker reads at call time. They are set per
 * CASE rather than per file because the two halves need opposite values: the inline path needs a
 * hold long enough to click inside, and the poll path needs one short enough not to wait through.
 */
describe('MCP approvals', () => {
  let app: TestApp;
  /** The app runtime's broker. */
  let approvalBroker: ApprovalBroker;
  let mcp: Client;
  let connectionId: string;
  const restoreEnv: Array<[string, string | undefined]> = [];

  function setEnv(name: string, value: string): void {
    restoreEnv.push([name, process.env[name]]);
    process.env[name] = value;
  }

  beforeEach(async () => {
    app = await createTestApp(`mcp-approvals-${Math.random().toString(36).slice(2, 8)}`);
    approvalBroker = app.runtime.approvalBroker;
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'approval-conn', uri: URI });
  });

  afterEach(async () => {
    for (const [name, value] of restoreEnv.reverse()) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    restoreEnv.length = 0;
    await app.cleanup();
  });

  /** Poll the queue the renderer polls, rather than reaching into the broker. */
  async function waitForPending(): Promise<{ id: string; tabId?: string; toolName: string }> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const pending = await app.caller.mcp.listPendingApprovals();
      const first = pending[0];
      if (first) return first;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('No approval was raised');
  }

  /** The connections router exposes a list, not a by-id read — this is the existence check. */
  async function connectionExists(id: string): Promise<boolean> {
    return (await app.caller.providerProfiles.list()).some((profile) => profile.id === id);
  }

  function textOf(result: unknown): string {
    return ((result as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? '').trim();
  }

  /** The digest of what the review shows: the tab's stored code, as the card sends it. */
  async function reviewDigest(tabId: string): Promise<string> {
    const approval = approvalBroker.findByTabId(tabId);
    const tab = (await app.caller.tab.get({ id: tabId })) as QueryTab;
    return writeConfirmationDigest({
      connectionId: tab.connectionId,
      configRevision: approval?.configRevision ?? 1,
      database: tab.dbName,
      code: tab.code
    });
  }

  /**
   * Approve a query review the way the card does: one claim that runs it under the review's own
   * operation ID. Waits for the run to settle the review.
   */
  async function approveAndRun(
    held: { approvalId: string; tabId: string },
    options: { expectedDigest?: string; override?: boolean } = {}
  ) {
    const approval = approvalBroker.get(held.approvalId);
    const accepted = await app.caller.providerApprovals.approveAndExecute({
      tabId: held.tabId,
      approvalId: held.approvalId,
      operationId: approval?.operationId ?? '',
      expectedDigest: options.expectedDigest ?? (await reviewDigest(held.tabId)),
      overrideWriteProtection: options.override ?? false
    });
    for (let i = 0; i < 300 && approvalBroker.get(held.approvalId)?.status === 'executing'; i++) {
      await Bun.sleep(10);
    }
    return accepted;
  }

  function jsonOf(result: unknown): any {
    return JSON.parse(textOf(result));
  }

  /** `operation_get` by the operation ID a call answered with. */
  async function operationGet(operationId: string, client: Client = mcp) {
    return callTool(client, 'operation_get', { operationId });
  }

  /** `result_get` by operation ID: the envelope, whose `result` is the native payload. */
  async function resultGet(operationId: string) {
    return callTool(mcp, 'result_get', { operationId });
  }

  /** A gated `query_execute`: the v2 answer, `review-required` while the user reviews it. */
  async function askQuery(code: string, extra: { connectionId?: string; dbName?: string } = {}) {
    return (
      await executeQuery(mcp, {
        connectionId: extra.connectionId ?? connectionId,
        dbName: extra.dbName ?? DB,
        code,
        waitMs: 0
      })
    ).json;
  }

  // The inline path — the AI is still holding the call when the user answers

  it('runs the operation and answers the original call when the user approves in time', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
    const doomed = seedConnection(app, { name: 'doomed', uri: URI });

    const call = mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } });
    const pending = await waitForPending();
    expect(pending.toolName).toBe('profile_delete');

    expect(
      await app.caller.mcp.resolveApproval({ approvalId: pending.id, decision: 'approved' })
    ).toMatchObject({ applied: true });

    // The REAL result of the tool, on the call the AI made — not a receipt for a decision.
    const result = await call;
    expect((result as { isError?: boolean }).isError).not.toBe(true);
    expect(textOf(result)).toContain('deleted');
    expect(await connectionExists(doomed)).toBe(false);
    expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
  });

  it('an approved profile_delete keeps the connection’s favorites, with no connection', async () => {
    // The foreign key is ON DELETE SET NULL on this path too.
    setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
    const doomed = seedConnection(app, { name: 'doomed', uri: URI });
    const kept = await app.caller.favoriteQueries.add({
      name: 'Kept',
      connectionId: doomed,
      dbName: 'shop',
      code: 'db.orders.find()'
    });

    const sent: string[] = [];
    const off = subscribe((event) => sent.push(event.type));
    const call = mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } });
    const pending = await waitForPending();
    await app.caller.mcp.resolveApproval({ approvalId: pending.id, decision: 'approved' });
    await call;
    off();
    // One set of delete events, from the service; the tool sends none of its own.
    expect(sent.filter((type) => type.endsWith(':invalidate') && !type.startsWith('mcp'))).toEqual([
      'providerProfiles:invalidate'
    ]);

    expect(await connectionExists(doomed)).toBe(false);
    const favorites = await app.caller.favoriteQueries.getAll();
    expect(favorites.map((f) => [f.id, f.connectionId, f.code])).toEqual([
      [kept.id, undefined, 'db.orders.find()']
    ]);
    // The tool deletes through the profile service with 'keep', so the
    // favorite remembers the deleted connection's name.
    expect(
      app.sqlite.query('SELECT former_connection_name AS name FROM favorite_queries').all()
    ).toEqual([{ name: 'doomed' }]);
  });

  it('answers isError and touches nothing when the user rejects', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
    const spared = seedConnection(app, { name: 'spared', uri: URI });

    const call = mcp.callTool({ name: 'profile_delete', arguments: { connectionId: spared } });
    const pending = await waitForPending();
    await app.caller.mcp.resolveApproval({ approvalId: pending.id, decision: 'rejected' });

    const result = await call;
    expect((result as { isError?: boolean }).isError).toBe(true);
    const answer = jsonOf(result);
    expect(answer.status).toBe('rejected');
    // The model must be told this is a decision, not a hiccup.
    expect(answer.message).toContain('do not retry');
    expect(await connectionExists(spared)).toBe(true);
  });

  // The poll path — the hold window closed first

  it('converts to a pending approval, then hands the stored result to operation_get', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    const doomed = seedConnection(app, { name: 'later', uri: URI });

    const held = await mcp.callTool({
      name: 'profile_delete',
      arguments: { connectionId: doomed }
    });
    const answer = jsonOf(held);
    expect((held as { isError?: boolean }).isError).not.toBe(true);
    expect(answer.status).toBe('pending_approval');
    expect(answer.approvalId).toBeString();
    expect(answer.operationId).toBeString();
    expect(answer.message).toContain('operation_get');
    // Nothing ran while it waited.
    expect(await connectionExists(doomed)).toBe(true);

    const polled = await operationGet(answer.operationId);
    expect(polled.json.state).toBe('awaiting-review');
    expect(polled.json.approvalId).toBe(answer.approvalId);

    await app.caller.mcp.resolveApproval({ approvalId: answer.approvalId, decision: 'approved' });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const collected = await operationGet(answer.operationId);
    expect(collected.text).toContain('deleted');
    expect(await connectionExists(doomed)).toBe(false);

    // Read twice, run once: the stored result is a record, not a trigger.
    const again = await operationGet(answer.operationId);
    expect(again.text).toBe(collected.text);
  });

  it('lists what is waiting when operation_get is called with no id', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    const doomed = seedConnection(app, { name: 'listed', uri: URI });
    await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } });

    const listed = jsonOf(await mcp.callTool({ name: 'operation_get', arguments: {} }));

    expect(listed.pending).toHaveLength(1);
    expect(listed.pending[0].toolName).toBe('profile_delete');
    expect(listed.pending[0].summary).toContain('call profile_delete');
    // Compact on purpose: `argsPreview` carries the submitted query code verbatim, and a listing
    // of 25 pending plus 20 recent approvals would be a quarter of a megabyte the model mostly
    // wrote itself. Ask for one by id to get the whole of it.
    expect(listed.pending[0].argsPreview).toBeUndefined();
    expect(listed.tip).toContain('operation_get');
  });

  /**
   * The listing holds the assistant's own requests only. A run and a copy that the user started
   * over tRPC are app operations, and they stay out of it while they run.
   */
  it('operation_get with no id lists only MCP requests, not the runs and copies of the user', async () => {
    const db = `monghoul_mt42_${Math.random().toString(36).slice(2, 8)}`;
    const mongo = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await mongo.connect();
    let userRun: Promise<unknown> = Promise.resolve();
    try {
      await mongo
        .db(db)
        .collection('source')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);

      // The user's run: a slow query in a tab, still running while the listing is read.
      const tab = await app.caller.tab.addQuery({
        connectionId,
        dbName: db,
        code: "await sleep(1500); return db.collection('source').countDocuments()",
        title: 'user run',
        panelId: app.defaultPanelId
      });
      const userRunId = `mt42-user-run-${Math.random().toString(36).slice(2, 8)}`;
      userRun = app.caller.tab.execute({ id: tab.id, operationId: userRunId });
      userRun.catch(() => {});
      // The user's copy: an app operation in the operation tray.
      const userCopyId = `mt42-user-copy-${Math.random().toString(36).slice(2, 8)}`;
      await app.caller.export.exportToCollection({
        sourceConnectionId: connectionId,
        sourceDbName: db,
        sourceCollectionName: 'source',
        targetConnectionId: connectionId,
        targetDbName: db,
        targetCollectionName: 'copied',
        operationId: userCopyId
      });

      // The assistant's request: one review.
      const review = await askQuery("db.collection('source').deleteMany({})", { dbName: db });
      expect(review.state).toBe('review-required');

      const listed = (await callTool(mcp, 'operation_get', {})).json as {
        pending: { operationId?: string; toolName: string }[];
        recent: { operationId?: string; toolName: string }[];
      };
      // The user's run was in flight, and the copy is registered: the listing could see both.
      expect(app.runtime.queryRunCoordinator.registry.lookup(userRunId).kind).toBe('active');
      expect(app.operationsModel.getAll().some((operation) => operation.id === userCopyId)).toBe(
        true
      );

      expect(listed.pending.map((entry) => entry.operationId)).toEqual([review.operationId]);
      expect(listed.recent.map((entry) => entry.operationId)).toEqual([review.operationId]);
      expect(listed.pending[0]?.toolName).toBe('query_execute');
      const text = JSON.stringify(listed);
      expect(text).not.toContain(userRunId);
      expect(text).not.toContain(userCopyId);

      await app.caller.mcp.resolveApproval({ approvalId: review.approvalId, decision: 'rejected' });
    } finally {
      // The run ends before the cleanup closes the store.
      await userRun.catch(() => {});
      await mongo
        .db(db)
        .dropDatabase()
        .catch(() => {});
      await mongo.close();
    }
  });

  // Expiry

  it('auto-rejects on the TTL, tells the AI to stop, and says so on the event bus', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '5000');
    setEnv('MONGHOUL_MCP_APPROVAL_TTL_MS', '60');
    const spared = seedConnection(app, { name: 'timeout', uri: URI });

    const seen: string[] = [];
    const unsubscribe = subscribe((event) => seen.push(event.type));

    try {
      const result = await mcp.callTool({
        name: 'profile_delete',
        arguments: { connectionId: spared }
      });

      expect((result as { isError?: boolean }).isError).toBe(true);
      const answer = jsonOf(result);
      expect(answer.status).toBe('expired');
      expect(answer.operationId).toBeString();
      expect(await connectionExists(spared)).toBe(true);
      expect(seen).toContain('mcp:approval-expired');

      const polled = await operationGet(answer.operationId);
      expect(polled.isError).toBe(true);
      expect(polled.json.state).toBe('rejected');
      expect(polled.json.error.code).toBe('REVIEW_EXPIRED');
    } finally {
      unsubscribe();
    }
  });

  it('gives a definitive answer for an id it has never held', async () => {
    const unknown = await operationGet('from-a-previous-life');

    expect(unknown.isError).toBe(true);
    expect(unknown.json.state).toBe('unknown');
    expect(unknown.json.error.code).toBe('OPERATION_UNKNOWN');
    expect(unknown.json.error.message).toContain('restarted');
  });

  // query_execute — the tab-shaped approval

  describe('query_execute', () => {
    let client: MongoClient;

    beforeAll(async () => {
      client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
      await client.connect();
      await client
        .db(DB)
        .dropDatabase()
        .catch(() => {});
      await client
        .db(DB)
        .collection('orders')
        .insertMany([{ n: 1 }, { n: 2 }] as never[]);
    });

    afterAll(async () => {
      // Each app's cleanup disposes its runtime, and with it the pool.
      await client
        .db(DB)
        .dropDatabase()
        .catch(() => {});
      await client.close();
    });

    /**
     * The approved half. The broker never runs a query itself: the approve's claim does, in the
     * user's sandbox, so what the AI gets on approval is "poll the operation".
     */
    it('creates a reviewable tab, and reports the result once the app runs it', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      const held = await askQuery("db.collection('orders').countDocuments()");
      expect(held.state).toBe('review-required');
      expect(held.tabId).toBeString();
      expect(held.approvalId).toBeString();
      // The client's own ID names the review.
      expect(approvalBroker.get(held.approvalId)?.operationId).toBe(held.operationId);

      // Polling the OPERATION, which is what the tool's own instructions tell the model to do.
      const whileWaiting = await operationGet(held.operationId);
      expect(whileWaiting.json.state).toBe('awaiting-review');
      expect(whileWaiting.json.approvalId).toBe(held.approvalId);
      expect((await resultGet(held.operationId)).json.state).toBe('awaiting-review');

      // The approve claims the review and runs it in one server step.
      const accepted = await approveAndRun(held);
      expect(accepted.state).toBe('accepted');
      expect(accepted.operationId).toBe(held.operationId);

      const done = await resultGet(held.operationId);
      expect(done.json.payloadAvailability).toBe('live');
      expect(done.json.result.value).toBe(2);
      expect((await operationGet(held.operationId)).json).toMatchObject({
        state: 'completed',
        outcome: 'success'
      });
    });

    /**
     * The one-call flow: a client that waits gets the run's result on the call that asked, once the
     * user approves inside the hold.
     */
    it('answers completed on the asking call when the user approves within the hold', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
      const call = executeQuery(mcp, {
        connectionId,
        dbName: DB,
        code: "db.collection('orders').countDocuments()",
        waitMs: 20000
      });
      const pending = await waitForPending();
      const approval = approvalBroker.get(pending.id);
      await approveAndRun({ approvalId: pending.id, tabId: approval?.tabId ?? '' });

      const { json: answer } = await call;
      expect(answer.state).toBe('completed');
      expect(answer.outcome).toBe('success');
      expect(answer.result.result.value).toBe(2);
    });

    /**
     * The retry. A client told to poll that calls the tool again must not cost the user a second
     * card and a second review tab holding identical code for one intent. A retry names its
     * operation: the same ID and the same request attach to the waiting review before any tab is
     * created.
     */
    it('reuses the waiting approval and its review tab when a query is asked for twice', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');
      const call = {
        connectionId,
        dbName: DB,
        code: "db.collection('orders').countDocuments()",
        title: 'Repeated',
        operationId: await newOperationId(mcp),
        waitMs: 0
      };

      const first = (await executeQuery(mcp, call)).json;
      const tabsAfterFirst = (await app.caller.tab.search({})).length;

      const second = (await executeQuery(mcp, call)).json;

      expect(second.state).toBe('review-required');
      expect(second.operationId).toBe(first.operationId);
      expect(second.approvalId).toBe(first.approvalId);
      expect(second.tabId).toBe(first.tabId);
      expect((await app.caller.tab.search({})).length).toBe(tabsAfterFirst);
      expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(1);
      // One operation, one row — the retry performed nothing of its own to record.
      expect(await app.mcpModels.mcpActivityModel.list({ toolName: 'query_execute' })).toHaveLength(
        1
      );

      // Another request under the same ID is a conflict, and opens nothing.
      const other = await executeQuery(mcp, { ...call, code: "db.collection('orders').drop()" });
      expect(other.isError).toBe(true);
      expect(other.json.error.code).toBe('REQUEST_CONFLICT');
      expect((await app.caller.tab.search({})).length).toBe(tabsAfterFirst);
    });

    /**
     * The end-to-end acceptance check: approve, run through the ordinary user path, and both
     * halves of the attribution land — the operation log says the query was AI-authored, and the
     * audit row that was opened when the AI asked is closed by the run that answered it.
     */
    it('attributes an approved run to the AI and closes its audit row with the result', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      const held = await askQuery("db.collection('orders').countDocuments()");
      await approveAndRun(held);

      // The query's row; the open of its connection is a `connection` row.
      const [log] = await activityRows(app.caller.operationLogs, { categories: ['query'] });
      expect(log?.origin).toBe('mcp');
      expect(log?.requestPreview).toContain('countDocuments');

      const [row] = await app.mcpModels.mcpActivityModel.list({ toolName: 'query_execute' });
      expect(row?.outcome).toBe('success');
      expect(row?.approvalDecision).toBe('approved');
      expect(row?.operationLogId).toBe(log?.logId ?? '');
    });

    /**
     * A user often rejects a query in order to read it, fix it and run it themselves. The review's
     * operation says it was rejected; the user's own run is the tab's latest operation, which the
     * AI reads through `tab_get`.
     */
    it('returns the real result of a rejected tab the user ran anyway', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      const held = await askQuery("db.collection('orders').countDocuments()");
      await app.caller.mcp.resolveApproval({
        approvalId: held.approvalId,
        decision: 'rejected'
      });
      await app.caller.tab.execute({ id: held.tabId, operationId: 'op-user-ran-it' });

      expect((await operationGet(held.operationId)).json.error.code).toBe('REVIEW_REJECTED');
      const tab = await callTool(mcp, 'tab_get', { tabId: held.tabId });
      expect(tab.json.latestOperationId).toBe('op-user-ran-it');
      const polled = await resultGet(tab.json.latestOperationId);
      expect(polled.isError).toBe(false);
      expect(polled.json.result.value).toBe(2);
    });

    // The atomic claim.

    async function heldQuery(code = "db.collection('orders').countDocuments()") {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');
      return (await askQuery(code)) as { approvalId: string; tabId: string; operationId: string };
    }

    const logCount = async () =>
      (await activityRows(app.caller.operationLogs, { categories: ['query'] })).length;

    it("an approved query runs in the user's sandbox: the network globals stay", async () => {
      const held = await heldQuery(
        "(() => { try { const pending = fetch('http://198.51.100.1/'); pending.catch(() => {}); return 'reached' } catch (e) { return e.message } })()"
      );
      await approveAndRun(held);
      expect((await resultGet(held.operationId)).json.result.value).toBe('reached');
    });

    it('two approves run the query once and answer with the same operation', async () => {
      const held = await heldQuery();
      const digest = await reviewDigest(held.tabId);
      const before = await logCount();
      const [first, second] = await Promise.all([
        approveAndRun(held, { expectedDigest: digest }),
        approveAndRun(held, { expectedDigest: digest })
      ]);
      expect(second.operationId).toBe(first.operationId);
      expect((await logCount()) - before).toBe(1);
    });

    it('runs the code the user edited before approving, and records that it was edited', async () => {
      const held = await heldQuery();
      await app.caller.tab.setCode({
        id: held.tabId,
        code: "db.collection('orders').countDocuments({ n: 1 })"
      });
      await approveAndRun(held);
      expect(approvalBroker.get(held.approvalId)?.modifiedByUser).toBe(true);
      expect((await resultGet(held.operationId)).json.result.value).toBe(1);
      // The client reads the edit too, with both digests.
      const state = (await callTool(mcp, 'operation_get', { operationId: held.operationId })).json;
      expect(state.review).toMatchObject({ approvalId: held.approvalId, modifiedByUser: true });
      expect(state.review.submittedDigest).toBeString();
      expect(state.review.executedDigest).toBeString();
      expect(state.review.executedDigest).not.toBe(state.review.submittedDigest);
    });

    it('an unedited approve records no edit', async () => {
      const held = await heldQuery();
      await approveAndRun(held);
      expect(approvalBroker.get(held.approvalId)?.modifiedByUser).toBe(false);
    });

    it('a code change after the review was read answers a conflict and runs nothing', async () => {
      const held = await heldQuery();
      const reviewed = await reviewDigest(held.tabId);
      await app.caller.tab.setCode({ id: held.tabId, code: "db.collection('orders').drop()" });
      const before = await logCount();

      const error = await rejection<{ code: string; message: string }>(
        approveAndRun(held, { expectedDigest: reviewed })
      );
      expect(error.code).toBe('CONFLICT');
      expect(error.message).toContain('changed after you reviewed it');
      expect(approvalBroker.get(held.approvalId)?.status).toBe('pending');
      expect(await logCount()).toBe(before);
    });

    it('a profile change after the request makes the review stale', async () => {
      const held = await heldQuery();
      const digest = await reviewDigest(held.tabId);
      app.sqlite
        .query('UPDATE connections SET config_revision = config_revision + 1 WHERE id = ?')
        .run(connectionId);

      const error = await rejection<{ code: string; message: string }>(
        approveAndRun(held, { expectedDigest: digest })
      );
      expect(error.code).toBe('CONFLICT');
      expect(error.message).toContain('settings changed after the assistant asked');
    });

    it('result_get and operation_get answer the claimed run after the user reruns the tab', async () => {
      const held = await heldQuery();
      await approveAndRun(held);
      await client
        .db(DB)
        .collection('orders')
        .insertOne({ n: 3 } as never);
      await app.caller.tab.execute({ id: held.tabId, operationId: 'op-user-rerun' });
      await client.db(DB).collection('orders').deleteOne({ n: 3 });

      expect((await resultGet(held.operationId)).json.result.value).toBe(2);
      expect((await operationGet(held.operationId)).json).toMatchObject({
        state: 'completed',
        outcome: 'success'
      });
      // The tab's latest operation is the user's rerun, a different one.
      expect((await callTool(mcp, 'tab_get', { tabId: held.tabId })).json.latestOperationId).toBe(
        'op-user-rerun'
      );
    });

    it('a direct Run of a tab under review fails and runs nothing', async () => {
      const held = await heldQuery();
      const before = await logCount();
      const error = await rejection<{ code: string; message: string }>(
        app.caller.tab.execute({ id: held.tabId, operationId: 'op-direct' })
      );
      expect(error.code).toBe('FORBIDDEN');
      expect(error.message).toContain('waiting for your review');
      expect(await logCount()).toBe(before);
    });

    it('workspace_update cannot change a tab under review', async () => {
      const held = await heldQuery();
      const answer = await mcp.callTool({
        name: 'workspace_update',
        arguments: { tabId: held.tabId, code: "db.collection('orders').drop()" }
      });
      expect((answer as { isError?: boolean }).isError).toBe(true);
      expect(textOf(answer)).toContain('under the user');
      const tab = (await app.caller.tab.get({ id: held.tabId })) as QueryTab;
      expect(tab.code).toContain('countDocuments');
    });

    it('resolveApproval cannot approve a query review', async () => {
      const held = await heldQuery();
      expect(
        await app.caller.mcp.resolveApproval({ approvalId: held.approvalId, decision: 'approved' })
      ).toEqual({ applied: false, status: 'pending' });
      expect(approvalBroker.get(held.approvalId)?.status).toBe('pending');
    });

    it('result_get answers a failed claimed run, not a later good run of the tab', async () => {
      const held = await heldQuery(
        "db.collection('orders').countDocuments(); throw new Error('boom')"
      );
      await approveAndRun(held);
      expect(approvalBroker.get(held.approvalId)?.status).toBe('failed');
      await app.caller.tab.setCode({
        id: held.tabId,
        code: "db.collection('orders').countDocuments()"
      });
      await app.caller.tab.execute({ id: held.tabId, operationId: 'op-user-good-rerun' });
      expect(
        ((await app.caller.tab.get({ id: held.tabId })) as QueryTab).result?.error
      ).toBeUndefined();

      const answer = await resultGet(held.operationId);
      expect(answer.json.result.error).toContain('boom');
    });

    it('a review refused at capacity releases the ID it reserved', async () => {
      // The race the capacity check cannot see: the queue fills while the review tab is made.
      const capacity = spyOn(approvalBroker, 'hasCapacity').mockReturnValue(true);
      const request = spyOn(approvalBroker, 'request').mockImplementation(async () => ({
        approval: { id: 'refused', status: 'rejected' } as never,
        rejectedAtCapacity: true,
        coalesced: false
      }));
      const reserve = spyOn(app.runtime.queryRunCoordinator, 'reserveClientReview');
      const release = spyOn(app.runtime.queryRunCoordinator, 'releaseReview');
      try {
        const answer = await heldQuery("db.collection('orders').countDocuments({ capacity: 1 })");
        const reserved = reserve.mock.calls[0]?.[0] as string;
        expect(reserved).toBe(answer.operationId);
        expect((answer as unknown as { error: { code: string } }).error.code).toBe(
          'REVIEW_QUEUE_FULL'
        );
        expect(release).toHaveBeenCalledWith(reserved);
        expect(app.runtime.queryRunCoordinator.registry.lookup(reserved)).toEqual({
          kind: 'expired'
        });
      } finally {
        capacity.mockRestore();
        request.mockRestore();
        reserve.mockRestore();
        release.mockRestore();
      }
    });

    it('a full operation registry refuses the review before any tab opens', async () => {
      const before = (await app.mcpModels.workspaceModel.getAllTabs()).length;
      const reserve = spyOn(
        app.runtime.queryRunCoordinator,
        'reserveClientReview'
      ).mockImplementation(() => {
        throw new ProviderBusyError();
      });
      try {
        setEnv('MONGHOUL_MCP_HOLD_MS', '20');
        const answer = await executeQuery(mcp, {
          connectionId,
          dbName: DB,
          code: "db.collection('orders').drop()"
        });
        expect(answer.isError).toBe(true);
        expect(answer.json.state).toBe('rejected');
        expect(answer.json.error.code).toBe('PROVIDER_BUSY');
        expect(answer.json.error.message).toContain('Too many operations');
        expect((await app.mcpModels.workspaceModel.getAllTabs()).length).toBe(before);
      } finally {
        reserve.mockRestore();
      }
    });

    it('a rejected review releases its operation ID: a claim of it finds nothing', async () => {
      const held = await heldQuery();
      const operationId = held.operationId;
      expect(approvalBroker.get(held.approvalId)?.operationId).toBe(operationId);
      await app.caller.mcp.resolveApproval({ approvalId: held.approvalId, decision: 'rejected' });
      const error = await rejection<{ code: string }>(
        app.caller.providerApprovals.approveAndExecute({
          tabId: held.tabId,
          approvalId: held.approvalId,
          operationId,
          expectedDigest: await reviewDigest(held.tabId),
          overrideWriteProtection: false
        })
      );
      expect(error.code).toBe('CONFLICT');
      expect(app.runtime.queryRunCoordinator.registry.lookup(operationId).kind).toBe('expired');
    });

    /** The plan's edge table promises detached-close = reject, and that path bypasses removeTab. */
    it('rejects the approval when the review tab is closed with its detached window', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      const held = await askQuery("db.collection('orders').drop()");
      const detached = await app.mcpModels.workspaceModel.detachTab(held.tabId);
      expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(1);

      await app.mcpModels.workspaceModel.closeDetachedWindow(detached?.id ?? '');

      expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
      const polled = await operationGet(held.operationId);
      expect(polled.json.state).toBe('rejected');
      expect(polled.json.error.code).toBe('REVIEW_REJECTED');
    });

    it('tells the AI to stop polling a query that was rejected', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      const held = await askQuery("db.collection('orders').deleteMany({})");
      await app.caller.mcp.resolveApproval({
        approvalId: held.approvalId,
        decision: 'rejected'
      });

      const polled = await operationGet(held.operationId);

      expect(polled.isError).toBe(true);
      expect(polled.json.state).toBe('rejected');
      expect(polled.json.error.code).toBe('REVIEW_REJECTED');
      expect(polled.json.error.message).toContain('Do not retry');
      expect(await client.db(DB).collection('orders').countDocuments()).toBe(2);
    });

    /** Closing the tab IS the rejection — otherwise the AI polls a tab that no longer exists. */
    it('rejects the approval when the user closes the review tab', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      const held = await askQuery("db.collection('orders').drop()");
      expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(1);

      await app.caller.tab.remove({ id: held.tabId });

      expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
      const polled = await operationGet(held.operationId);
      expect(polled.json.state).toBe('rejected');
      expect(polled.json.error.code).toBe('REVIEW_REJECTED');
    });

    it('names the destructive methods it found in the code on the approval', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '20');

      await askQuery(
        "await db.collection('orders').deleteMany({}); return db.collection('orders').drop();"
      );

      const [approval] = await app.caller.mcp.listPendingApprovals();
      expect(approval?.destructiveHints).toContain('deleteMany');
      expect(approval?.destructiveHints).toContain('drop');
      expect(approval?.connectionName).toBe('approval-conn');
      expect(approval?.dbName).toBe(DB);
    });
  });

  // Ordering and mechanics

  /**
   * Scope is the outer gate, and it has to stay there. An allowlist is a settled decision no click
   * should be able to overrule, and a card would name the very target the scope exists to hide.
   */
  it('lets the access scope refuse before an approval is ever raised', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20000');
    const hidden = seedConnection(app, { name: 'hidden', uri: URI });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: null }] }
    });

    const result = await mcp.callTool({
      name: 'profile_delete',
      arguments: { connectionId: hidden }
    });

    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toContain('Out of MCP scope');
    expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
    expect(await connectionExists(hidden)).toBe(true);
  });

  it('sends progress while it holds, but only to a client that asked for it', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '300');
    setEnv('MONGHOUL_MCP_PROGRESS_MS', '30');
    const doomed = seedConnection(app, { name: 'progress', uri: URI });

    const pings: Array<{ progress: number; message?: string }> = [];
    await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } }, undefined, {
      onprogress: (progress) => pings.push(progress)
    });

    expect(pings.length).toBeGreaterThan(0);
    expect(pings[0]?.message).toContain('profile_delete');
  });

  /** The cap is checked before the review tab exists — a refusal must not leave one behind. */
  it('leaves no orphan review tab when the pending cap refuses a query', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '10');
    for (let i = 0; i < 25; i++) {
      const spare = seedConnection(app, { name: `qcap-${i}`, uri: URI });
      await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: spare } });
    }
    const tabsBefore = (await app.caller.tab.search({})).length;

    const refused = await executeQuery(mcp, { connectionId, dbName: 'anything', code: '1' });

    expect(refused.isError).toBe(true);
    expect(refused.json.error.code).toBe('REVIEW_QUEUE_FULL');
    expect(refused.json.tabId).toBeUndefined();
    expect((await app.caller.tab.search({})).length).toBe(tabsBefore);
  });

  /**
   * The same collapse on the generic gate, where there is no tab — one card, and the retry gets
   * the real result of the one execution rather than a second one or an empty answer.
   */
  it('collapses a repeated tool call into the approval already waiting', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    const doomed = seedConnection(app, { name: 'retried', uri: URI });
    const args = { name: 'profile_delete', arguments: { connectionId: doomed } };

    const first = jsonOf(await mcp.callTool(args));
    const second = jsonOf(await mcp.callTool(args));

    expect(second.status).toBe('pending_approval');
    expect(second.approvalId).toBe(first.approvalId);
    // The retry names the operation it joined, so polling either answer reaches the one request.
    expect(second.operationId).toBe(first.operationId);
    expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(1);

    await app.caller.mcp.resolveApproval({ approvalId: first.approvalId, decision: 'approved' });
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Both callers converge on the one execution, and it happened exactly once.
    const collected = await operationGet(first.operationId);
    expect(collected.json?.state).not.toBe('awaiting-review');
    expect(collected.text).toContain('deleted');
    expect(await connectionExists(doomed)).toBe(false);
  });

  it('refuses past the pending cap rather than queueing without bound', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '10');
    for (let i = 0; i < 25; i++) {
      const spare = seedConnection(app, { name: `cap-${i}`, uri: URI });
      await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: spare } });
    }
    expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(25);

    const overflow = seedConnection(app, { name: 'cap-overflow', uri: URI });
    const refused = await mcp.callTool({
      name: 'profile_delete',
      arguments: { connectionId: overflow }
    });

    expect((refused as { isError?: boolean }).isError).toBe(true);
    expect(jsonOf(refused).message).toContain('waiting');
    expect(await app.caller.mcp.listPendingApprovals()).toHaveLength(25);
  });

  /**
   * Write protection RAISES THE BAR rather than refusing: a refusal would mean a protected
   * connection could never be written to by an assistant at all. What can only be proven from here
   * is the wiring: that the notice reaches the approval the renderer will render, and that the two
   * rules holding the bar up survive a real settings record.
   *
   * The card's half (Approve inert until the override is ticked) is `approvalCard.view.client.test.tsx`.
   */
  describe('a write-protected target', () => {
    let locked: string;

    beforeEach(() => {
      locked = seedConnection(app, {
        name: 'locked-conn',
        uri: URI,
        writeProtection: { enabled: true }
      });
    });

    async function heldLockedDelete() {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');
      const mongo = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
      await mongo.connect();
      await mongo.db(DB).collection('guarded_claim').deleteMany({});
      await mongo
        .db(DB)
        .collection('guarded_claim')
        .insertOne({ n: 1 } as never);
      const held = (await askQuery("db.collection('guarded_claim').deleteMany({})", {
        connectionId: locked
      })) as { approvalId: string; tabId: string };
      const count = async () => mongo.db(DB).collection('guarded_claim').countDocuments();
      return { held, count, close: () => mongo.close() };
    }

    it('the claim with the ticked override writes to a protected target', async () => {
      const { held, count, close } = await heldLockedDelete();
      await approveAndRun(held, { override: true });
      expect(await count()).toBe(0);
      expect(approvalBroker.get(held.approvalId)?.status).toBe('completed');
      await close();
    });

    it('the claim without the tick writes nothing, and the review fails', async () => {
      const { held, count, close } = await heldLockedDelete();
      await approveAndRun(held, { override: false });
      expect(await count()).toBe(1);
      expect(approvalBroker.get(held.approvalId)?.status).toBe('failed');
      await close();
    });

    it('raises an approval carrying the protection, naming connection and target apart', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');

      await askQuery('db.anything.deleteMany({})', { connectionId: locked });

      const waiting = await waitForPending();
      const full = (await app.caller.mcp.listPendingApprovals()).find((a) => a.id === waiting.id);
      expect(full?.writeProtection).toEqual({
        connectionName: 'locked-conn',
        target: DB,
        scope: 'database'
      });
    });

    /**
     * RULE 1, and it cannot be seen anywhere but here: a user who set the database tier to
     * `allow` was answering "do I want to be interrupted for ordinary writes", which is not an
     * answer about the connection they marked protected.
     */
    it('asks anyway when the policy says allow', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });

      await askQuery('db.anything.drop()', { connectionId: locked });

      const waiting = await waitForPending();
      expect(waiting.toolName).toBe('query_execute');
    });

    /**
     * RULE 3: turning tabs off cannot reach a protected target either.
     *
     * The setting is read strictly BELOW the gate, so this should be structurally impossible, which
     * is exactly why it is pinned here. A user who turns tabs off is saying "stop interrupting me
     * for ordinary queries", and the review tab for a write into a connection they marked protected
     * is not one of those. Both halves are asserted: an approval is waiting, and it has a real tab
     * to be read in.
     */
    it('opens the review tab anyway when query tabs are turned off', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
        skipQueryTabs: true
      });

      await askQuery('db.anything.deleteMany({})', { connectionId: locked });

      const waiting = await waitForPending();
      const full = (await app.caller.mcp.listPendingApprovals()).find((a) => a.id === waiting.id);
      expect(full?.writeProtection).toEqual({
        connectionName: 'locked-conn',
        target: DB,
        scope: 'database'
      });
      // The card points at a tab the user can actually read the query in — an approval with no
      // tab would be a decision about code nobody can see.
      expect(full?.tabId).toBeString();
      expect(await app.caller.tab.get({ id: full?.tabId as string })).toBeTruthy();
    });

    /**
     * And the counterpart, so the case above is about protection rather than about the setting
     * doing nothing: the same policy, the same switch, an UNPROTECTED connection — no approval,
     * and no tab either.
     */
    it('runs a destructive query tablessly on an unprotected connection', async () => {
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' },
        skipQueryTabs: true
      });

      const before = (app.sqlite.query('SELECT COUNT(*) AS n FROM tabs').get() as { n: number }).n;
      await executeQuery(mcp, { connectionId, dbName: DB, code: 'db.anything.deleteMany({})' });

      expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
      expect((app.sqlite.query('SELECT COUNT(*) AS n FROM tabs').get() as { n: number }).n).toBe(
        before
      );
    });

    /** The same policy, without protection, runs straight through — otherwise rule 1 proves nothing. */
    it('does not ask on an unprotected connection under the same allow policy', async () => {
      await app.caller.mcp.updateSettings({
        toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
      });

      await executeQuery(mcp, { connectionId, dbName: DB, code: 'db.anything.deleteMany({})' });

      expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
    });

    /**
     * A read still raises an approval — `query_execute` is database-tier and the policy is `ask`,
     * so every query asks. What it must NOT carry is the protection notice: the card would then
     * demand an override tick for a `find()`, which is the fastest way to make the tick reflexive
     * and therefore worthless.
     */
    /**
     * The GENERIC WRAPPER's half, and it is a different code path from everything above.
     * `query_execute` gates itself — its registrar owns the ask branch and applies the two rules
     * by hand. Every other tool is gated by `instrumentTool` in `mcpServer.ts`, which has to
     * force `ask` and thread the notice into `ApprovalGateInput` on its own. Nothing else here
     * touches that path, and a live client could not reach `mongodb_collection_copy` to check it.
     */
    it('carries the protection through the generic wrapper too, for a copy', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');
      const eager = await app.connectMCP({ enableAll: true });

      await eager.callTool({
        name: 'mongodb_collection_copy',
        arguments: {
          sourceConnectionId: connectionId,
          sourceDbName: DB,
          sourceCollectionName: 'anything',
          targetConnectionId: locked,
          targetDbName: DB,
          targetCollectionName: 'copied'
        }
      });

      const waiting = await waitForPending();
      const full = (await app.caller.mcp.listPendingApprovals()).find((a) => a.id === waiting.id);
      expect(waiting.toolName).toBe('mongodb_collection_copy');
      // Down to the collection, because a copy names one — unlike a query, which names a database.
      expect(full?.writeProtection).toEqual({
        connectionName: 'locked-conn',
        target: `${DB}.copied`,
        scope: 'collection'
      });
    });

    /** The direction, through the wrapper: copying OUT of a protected connection is untouched. */
    it('attaches no notice to a copy OUT of the protected connection', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');
      const eager = await app.connectMCP({ enableAll: true });

      await eager.callTool({
        name: 'mongodb_collection_copy',
        arguments: {
          sourceConnectionId: locked,
          sourceDbName: DB,
          sourceCollectionName: 'anything',
          targetConnectionId: connectionId,
          targetDbName: DB,
          targetCollectionName: 'copied_out'
        }
      });

      const waiting = await waitForPending();
      const full = (await app.caller.mcp.listPendingApprovals()).find((a) => a.id === waiting.id);
      expect(full?.writeProtection).toBeUndefined();
    });

    it('attaches no protection notice to a read on the same protected connection', async () => {
      setEnv('MONGHOUL_MCP_HOLD_MS', '10');

      await askQuery('db.anything.find({}).limit(1)', { connectionId: locked });

      const waiting = await waitForPending();
      const full = (await app.caller.mcp.listPendingApprovals()).find((a) => a.id === waiting.id);
      expect(full).toBeDefined();
      expect(full?.writeProtection).toBeUndefined();
    });
  });

  it('settles every outstanding approval when MCP is switched off', async () => {
    setEnv('MONGHOUL_MCP_HOLD_MS', '20');
    const doomed = seedConnection(app, { name: 'disabled', uri: URI });
    const held = jsonOf(
      await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } })
    );

    await app.caller.mcp.updateSettings({ enabled: false });

    expect(await app.caller.mcp.listPendingApprovals()).toEqual([]);
    const polled = await operationGet(held.operationId);
    expect(polled.json.state).toBe('rejected');
    expect(polled.json.error.code).toBe('REVIEW_EXPIRED');
    expect(await connectionExists(doomed)).toBe(true);
  });
});
