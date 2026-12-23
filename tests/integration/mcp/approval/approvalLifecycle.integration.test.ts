import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import {
  MCPActivityRepository,
  STALE_PENDING_TEXT
} from '@sidecar/mcp/activity/mcpActivityRepository';
import type { ApprovalBroker } from '@sidecar/mcp/approval/approvalContract';
import { PROTECTION_CHANGED_TEXT } from '@sidecar/mcp/approval/approvalGate';
import {
  currentTransportGeneration,
  endTransportGeneration,
  startTransportGeneration
} from '@sidecar/mcp/transport/transportGeneration';
import * as schema from '@sidecar/platform/storage/schema';
import { callTool, executeQuery, generationOf } from '@tests/helpers/app/mcpV2';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { eq } from 'drizzle-orm';
import { MongoClient } from 'mongodb';

/**
 * What ends a pending approval besides the user: an MCP stop ends the requests of its transport
 * generation, a profile delete rejects every request that targets the profile, and an approved tool
 * rechecks write protection before it runs. The broker is the app runtime's.
 */

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_mcp_lifecycle_test';

let app: TestApp;
let mcp: Client;
let approvalBroker: ApprovalBroker;
let connectionId: string;
const restoreEnv: Array<[string, string | undefined]> = [];

function setEnv(name: string, value: string): void {
  restoreEnv.push([name, process.env[name]]);
  process.env[name] = value;
}

function textOf(result: unknown): string {
  return (result as { content: { text: string }[] }).content[0]?.text ?? '';
}

function jsonOf(result: unknown): { approvalId: string; tabId: string; operationId: string } {
  return JSON.parse(textOf(result));
}

beforeEach(async () => {
  app = await createTestApp(`mcp-lifecycle-${Math.random().toString(36).slice(2, 8)}`);
  approvalBroker = app.runtime.approvalBroker;
  await app.caller.mcp.updateSettings({
    toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
  });
  startTransportGeneration();
  mcp = await app.connectMCP();
  connectionId = seedConnection(app, { name: 'lifecycle-conn', uri: URI });
  setEnv('MONGHOUL_MCP_HOLD_MS', '20');
});

afterEach(async () => {
  for (const [name, value] of restoreEnv.reverse()) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  restoreEnv.length = 0;
  await app.cleanup();
});

// Later files run MCP calls in this process: leave an open generation, as a server start would.
afterAll(() => {
  startTransportGeneration();
});

async function heldDelete(target: string): Promise<string> {
  return jsonOf(await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: target } }))
    .approvalId;
}

/** A gated v2 `query_execute`: `review-required` with the client's operation ID. */
async function heldQuery(
  code: string
): Promise<{ approvalId: string; tabId: string; operationId: string }> {
  return (await executeQuery(mcp, { connectionId, dbName: DB, code, waitMs: 0 })).json;
}

async function settled(approvalId: string): Promise<void> {
  for (let i = 0; i < 300 && approvalBroker.get(approvalId)?.status === 'executing'; i++) {
    await Bun.sleep(10);
  }
}

describe('an MCP stop', () => {
  it('expires the pending approvals of the generation it ends, decided by the system', async () => {
    const doomed = seedConnection(app, { name: 'doomed', uri: URI });
    const held = jsonOf(
      await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } })
    );

    endTransportGeneration(app.operationsModel, approvalBroker);
    await Bun.sleep(5);

    const approval = approvalBroker.get(held.approvalId);
    expect(approval?.status).toBe('expired');
    expect(approval?.decidedBy).toBe('system');
    const polled = await callTool(mcp, 'operation_get', { operationId: held.operationId });
    expect(polled.json.state).toBe('rejected');
    expect(polled.json.error.code).toBe('REVIEW_EXPIRED');
    // Nothing ran: the connection the assistant asked to delete is still there.
    expect((await app.caller.providerProfiles.list()).some((p) => p.id === doomed)).toBe(true);
  });

  it("expires an assistant's query review and releases its operation ID", async () => {
    const held = await heldQuery("db.collection('orders').drop()");
    const operationId = held.operationId;
    expect(approvalBroker.get(held.approvalId)?.operationId).toBe(operationId);

    endTransportGeneration(app.operationsModel, approvalBroker);
    await Bun.sleep(5);

    expect(approvalBroker.get(held.approvalId)?.status).toBe('expired');
    expect(app.runtime.queryRunCoordinator.registry.lookup(operationId)).toEqual({
      kind: 'expired'
    });
  });

  /** A restart inside the call's first await: the wrapper's scope guard reads the settings. */
  function restartDuringTheCall(): { arrivedIn: number; restore: () => void } {
    const arrivedIn = currentTransportGeneration();
    const settings = app.mcpModels.mcpSettings;
    const read = settings.get.bind(settings);
    let restarted = false;
    const spy = spyOn(settings, 'get').mockImplementation(() => {
      if (!restarted) {
        restarted = true;
        startTransportGeneration();
      }
      return read();
    });
    return { arrivedIn, restore: () => spy.mockRestore() };
  }

  it('a request belongs to the generation its call arrived in, not a restart', async () => {
    const doomed = seedConnection(app, { name: 'across', uri: URI });
    const restart = restartDuringTheCall();
    const approvalId = await heldDelete(doomed);
    restart.restore();
    expect(currentTransportGeneration()).toBeGreaterThan(restart.arrivedIn);

    expect(await approvalBroker.expireGeneration(restart.arrivedIn)).toBe(1);
    expect(approvalBroker.get(approvalId)?.status).toBe('expired');
  });

  it('a query review belongs to the generation its call arrived in, too', async () => {
    // The ID's generation comes from server_info, a call of its own: read it before the restart.
    await generationOf(mcp);
    const restart = restartDuringTheCall();
    const held = await heldQuery("db.collection('orders').drop()");
    restart.restore();
    expect(currentTransportGeneration()).toBeGreaterThan(restart.arrivedIn);

    expect(await approvalBroker.expireGeneration(restart.arrivedIn)).toBe(1);
    expect(approvalBroker.get(held.approvalId)?.status).toBe('expired');
  });

  it('leaves the approvals of an earlier generation to that generation', async () => {
    const earlier = await heldDelete(seedConnection(app, { name: 'earlier', uri: URI }));
    startTransportGeneration();

    endTransportGeneration(app.operationsModel, approvalBroker);
    await Bun.sleep(5);

    expect(approvalBroker.get(earlier)?.status).toBe('pending');
  });

  it('leaves a query review the user approved running: it is theirs', async () => {
    const held = await heldQuery(
      "await new Promise((resolve) => setTimeout(resolve, 300)); return 'finished'"
    );
    const approval = approvalBroker.get(held.approvalId);
    const tab = (await app.caller.tab.get({ id: held.tabId })) as QueryTab;
    await app.caller.providerApprovals.approveAndExecute({
      tabId: held.tabId,
      approvalId: held.approvalId,
      operationId: approval?.operationId ?? '',
      expectedDigest: await writeConfirmationDigest({
        connectionId,
        configRevision: approval?.configRevision ?? 1,
        database: DB,
        code: tab.code
      }),
      overrideWriteProtection: false
    });
    expect(approvalBroker.get(held.approvalId)?.status).toBe('executing');

    endTransportGeneration(app.operationsModel, approvalBroker);
    await settled(held.approvalId);

    expect(approvalBroker.get(held.approvalId)?.status).toBe('completed');
    const answer = await callTool(mcp, 'result_get', { operationId: held.operationId });
    expect(answer.json.result.value).toBe('finished');
  });
});

describe('a profile delete', () => {
  it('rejects every pending request that targets the profile, tab-bound or not', async () => {
    const other = seedConnection(app, { name: 'other-conn', uri: URI });
    const byConnection = await heldDelete(connectionId);
    const review = await heldQuery("db.collection('orders').drop()");
    const eager = await app.connectMCP({ enableAll: true });
    await eager.callTool({
      name: 'mongodb_collection_copy',
      arguments: {
        sourceConnectionId: other,
        sourceDbName: DB,
        sourceCollectionName: 'orders',
        targetConnectionId: connectionId,
        targetDbName: DB,
        targetCollectionName: 'copied'
      }
    });
    const copy = (await app.caller.mcp.listPendingApprovals()).find(
      (approval) => approval.toolName === 'mongodb_collection_copy'
    );
    const unrelated = await heldDelete(other);

    await app.caller.providerProfiles.delete({ connectionId, favorites: 'keep' });
    await Bun.sleep(5);

    for (const id of [byConnection, copy?.id ?? '']) {
      expect(approvalBroker.get(id)?.status).toBe('rejected');
      expect(approvalBroker.get(id)?.decidedBy).toBe('system');
    }
    // The review tab closed with the profile, which rejects its review as before.
    expect(approvalBroker.get(review.approvalId)?.status).toBe('rejected');
    expect(approvalBroker.get(unrelated)?.status).toBe('pending');
  });
});

describe('an approved tool rechecks write protection', () => {
  it('runs nothing when the target became protected during the review', async () => {
    const source = seedConnection(app, { name: 'source-conn', uri: URI });
    const mongo = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await mongo.connect();
    try {
      await mongo.db(DB).collection('copied').deleteMany({});
      await mongo.db(DB).collection('origin').deleteMany({});
      await mongo
        .db(DB)
        .collection('origin')
        .insertOne({ n: 1 } as never);

      const eager = await app.connectMCP({ enableAll: true });
      await eager.callTool({
        name: 'mongodb_collection_copy',
        arguments: {
          sourceConnectionId: source,
          sourceDbName: DB,
          sourceCollectionName: 'origin',
          targetConnectionId: connectionId,
          targetDbName: DB,
          targetCollectionName: 'copied'
        }
      });
      const pending = (await app.caller.mcp.listPendingApprovals()).find(
        (approval) => approval.toolName === 'mongodb_collection_copy'
      );
      expect(pending?.writeProtection).toBeUndefined();

      // The user protects the target while the card waits, then approves the card they saw.
      app.db
        .update(schema.connections)
        .set({ writeProtection: { enabled: true } })
        .where(eq(schema.connections.id, connectionId))
        .run();
      await app.caller.mcp.resolveApproval({
        approvalId: pending?.id ?? '',
        decision: 'approved'
      });
      await settled(pending?.id ?? '');

      const polled = await eager.callTool({
        name: 'operation_get',
        arguments: { operationId: pending?.operationId ?? '' }
      });
      expect(textOf(polled)).toContain(PROTECTION_CHANGED_TEXT);
      expect(await mongo.db(DB).collection('copied').countDocuments()).toBe(0);
      // The audit row says so: an error with the text, not a scope denial.
      const row = (await app.mcpModels.mcpActivityModel.list({ limit: 100 })).find(
        (entry) => entry.toolName === 'mongodb_collection_copy'
      );
      expect(row?.outcome).toBe('error');
      expect(row?.error).toContain(PROTECTION_CHANGED_TEXT);
    } finally {
      await mongo.close();
    }
  });
});

/**
 * App shutdown while the assistant holds a review. `gracefulShutdown` in `app.ts` stops MCP (it
 * ends the transport generation, then closes the sessions), stops every operation, disposes the
 * provider runtime and closes the store. A crash or the forced exit does none of that. The next
 * start settles a row that a quit left pending (`expireStalePending`). The harness has no `main()`,
 * so the case runs that startup step itself on the reopened store.
 */
describe('an app shutdown during a held review', () => {
  let fixtureDb: string;
  let mongo: MongoClient;

  beforeEach(async () => {
    fixtureDb = `monghoul_mc08_${Math.random().toString(36).slice(2, 8)}`;
    mongo = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await mongo.connect();
    await mongo
      .db(fixtureDb)
      .collection('fixture')
      .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }] as never[]);
    // The hold outlasts the case.
    setEnv('MONGHOUL_MCP_HOLD_MS', '30000');
  });

  afterEach(async () => {
    await mongo
      .db(fixtureDb)
      .dropDatabase()
      .catch(() => {});
    await mongo.close();
  });

  /**
   * A query review and a gated copy, both held on the wire. Each call is answered as a settled
   * result at once, so a call that the shutdown rejects is never an unhandled rejection.
   */
  async function holdTwo(): Promise<Promise<PromiseSettledResult<unknown>>[]> {
    const query = executeQuery(mcp, {
      connectionId,
      dbName: fixtureDb,
      code: "db.collection('fixture').deleteMany({})",
      waitMs: 30_000
    });
    const copy = mcp.callTool({
      name: 'mongodb_collection_copy',
      arguments: {
        sourceConnectionId: connectionId,
        sourceDbName: fixtureDb,
        sourceCollectionName: 'fixture',
        targetConnectionId: connectionId,
        targetDbName: fixtureDb,
        targetCollectionName: 'copied'
      }
    });
    for (let i = 0; i < 300 && approvalBroker.listPending().length < 2; i++) await Bun.sleep(10);
    expect(
      approvalBroker
        .listPending()
        .map((a) => a.toolName)
        .sort()
    ).toEqual(['mongodb_collection_copy', 'query_execute']);
    return [query, copy].map((call) =>
      call.then(
        (value): PromiseSettledResult<unknown> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseSettledResult<unknown> => ({ status: 'rejected', reason })
      )
    );
  }

  /** Each call settles: an error answer, or a closed transport. Never a success. */
  async function expectSettledWithNoSuccess(
    calls: Promise<PromiseSettledResult<unknown>>[]
  ): Promise<void> {
    const outcomes = await Promise.race([
      Promise.all(calls),
      Bun.sleep(10_000).then(() => 'still waiting' as const)
    ]);
    expect(outcomes).not.toBe('still waiting');
    for (const outcome of outcomes as PromiseSettledResult<unknown>[]) {
      if (outcome.status === 'fulfilled') {
        expect(JSON.stringify(outcome.value)).toMatch(/"isError":true/);
      } else {
        expect(String(outcome.reason)).toMatch(/closed/i);
      }
    }
  }

  async function expectNothingRan(): Promise<void> {
    expect(await mongo.db(fixtureDb).collection('fixture').countDocuments()).toBe(3);
    expect(await mongo.db(fixtureDb).collection('copied').countDocuments()).toBe(0);
  }

  /** The rows of the two held calls on a store opened again, after the startup step. */
  async function rowsAfterRestart(): Promise<{ before: unknown[]; after: unknown[] }> {
    const next = await createTestApp(`mc08-next-${Math.random().toString(36).slice(2, 8)}`, {
      storePath: app.dbPath
    });
    try {
      const read = () =>
        next.sqlite
          .query(
            "SELECT tool_name AS toolName, outcome, error FROM mcp_activity WHERE tool_name IN ('query_execute', 'mongodb_collection_copy') ORDER BY tool_name"
          )
          .all();
      const before = read();
      // The startup step of `app.ts`, before MCP starts.
      await new MCPActivityRepository(next.db).expireStalePending();
      const after = read();
      // The new app holds no request, so nothing can approve the old ones.
      expect(await next.caller.mcp.listPendingApprovals()).toEqual([]);
      return { before, after };
    } finally {
      await next.cleanup();
    }
  }

  it('a graceful shutdown expires the held requests, runs nothing, and the next start shows them expired', async () => {
    const calls = await holdTwo();
    const held = approvalBroker.listPending().map((a) => a.id);

    // `gracefulShutdown`, step by step.
    endTransportGeneration(app.operationsModel, approvalBroker);
    await mcp.close();
    app.operationsModel.stopAll();
    await app.runtime.dispose();
    // The shutdown itself settled both requests, before the store closed.
    for (const id of held) {
      expect(approvalBroker.get(id)).toMatchObject({ status: 'expired', decidedBy: 'system' });
    }
    await Bun.sleep(20);
    app.sqlite.close();

    await expectSettledWithNoSuccess(calls);
    await expectNothingRan();
    const { after } = await rowsAfterRestart();
    expect(after).toEqual([
      expect.objectContaining({ toolName: 'mongodb_collection_copy', outcome: 'expired' }),
      expect.objectContaining({ toolName: 'query_execute', outcome: 'expired' })
    ]);
    await expectNothingRan();
  });

  it('after a crash the waiting calls end with the transport, nothing runs, and the next start expires the rows', async () => {
    const calls = await holdTwo();

    // A crash or the forced exit: the transport drops and the store closes, with no MCP stop.
    await mcp.close();
    app.sqlite.close();

    await expectSettledWithNoSuccess(calls);
    await expectNothingRan();
    const { before, after } = await rowsAfterRestart();
    expect(before).toEqual([
      expect.objectContaining({ toolName: 'mongodb_collection_copy', outcome: 'pending' }),
      expect.objectContaining({ toolName: 'query_execute', outcome: 'pending' })
    ]);
    expect(after).toEqual([
      { toolName: 'mongodb_collection_copy', outcome: 'expired', error: STALE_PENDING_TEXT },
      { toolName: 'query_execute', outcome: 'expired', error: STALE_PENDING_TEXT }
    ]);
    await expectNothingRan();
  });
});

describe('a gated call and a narrowed scope through the app', () => {
  it('a gated call answers with its operation ID, and operation_get shows it', async () => {
    const pending = JSON.parse(
      textOf(await mcp.callTool({ name: 'profile_delete', arguments: { connectionId } }))
    ) as { approvalId: string; operationId?: string };
    expect(pending.operationId).toMatch(/~/);

    const one = (await callTool(mcp, 'operation_get', { operationId: pending.operationId ?? '' }))
      .json as { operationId?: string; approvalId?: string; state?: string };
    expect(one.operationId).toBe(pending.operationId);
    expect(one.approvalId).toBe(pending.approvalId);
    expect(one.state).toBe('awaiting-review');
    const listed = (await callTool(mcp, 'operation_get', {})).json as {
      pending: { approvalId: string; operationId?: string }[];
    };
    expect(
      listed.pending.find((entry) => entry.approvalId === pending.approvalId)?.operationId
    ).toBe(pending.operationId);
  });

  it('a narrower scope saved in the settings rejects the review it no longer allows', async () => {
    const review = await heldQuery("db.collection('orders').find()");
    const other = seedConnection(app, { name: 'lifecycle-other', uri: URI });

    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId: other }] }
    });

    expect(approvalBroker.get(review.approvalId)).toMatchObject({
      status: 'rejected',
      decidedBy: 'system'
    });
  });
});
