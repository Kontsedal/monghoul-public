import { afterEach, describe, expect, it } from 'bun:test';
import type { RunAuthorization } from '@shared/providers/queryRun';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import type { ConnectionData, QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { createApprovalBroker } from '@sidecar/mcp/approval/approvalBroker';
import {
  APPROVED_RUN_FAILED_TEXT,
  CHANGED_QUERY_TEXT,
  createProviderApprovalsRouter,
  NO_REVIEW_TEXT,
  TARGET_CHANGED_TEXT
} from '@sidecar/providers/assistant/providerApprovals';
import {
  type CommandRunInput,
  createCommandProviders
} from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import type { ConnectionService } from '@sidecar/providers/mongodb/catalog/connectionService';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import { REDIS_OVERRIDE_NOT_TICKED_TEXT } from '@sidecar/providers/redis/assistant/redisApprovals';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import type { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';
import { MCP_SCOPE_TEXT } from '@sidecar/providers/run/runAuthorization';
import { createSqlProviders } from '@sidecar/providers/sql/run/sqlProviders';
import { createCallerFactory } from '@sidecar/trpc';
import type { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { rejection } from '@tests/helpers/rejection';

/**
 * The branches of `providerApprovals.approveAndExecute` a real app cannot reach on demand: a claim
 * for another tab or ID, a review settled while the route awaited the tab and the digest, and a run
 * that throws instead of settling. approvalFlow drives the rest through the wire.
 */

const CONNECTION = { id: 'conn-1', name: 'Local', configRevision: 1 } as unknown as ConnectionData;
const TAB = {
  id: 'tab-1',
  type: 'query',
  connectionId: 'conn-1',
  dbName: 'shop',
  code: 'db.orders.find()'
} as unknown as QueryTab;

interface Harness {
  approve: (input: {
    tabId?: string;
    approvalId: string;
    operationId?: string;
    expectedDigest?: string;
  }) => Promise<unknown>;
  runs: unknown[];
}

function harness(
  options: {
    onTabRead?: () => Promise<void>;
    run?: () => Promise<unknown>;
    tab?: Partial<QueryTab>;
    /** The coordinator's RunAuthorization check; absent allows every run. */
    authorize?: (authorization: RunAuthorization) => string | undefined;
  } = {}
) {
  const runs: unknown[] = [];
  const router = createProviderApprovalsRouter({
    // A MongoDB test: no SQL engine.
    sqlProviders: createSqlProviders([]),
    workspaceModel: {
      // The route reads the tab's kind first: a MongoDB query tab here.
      getTab: async () => ({ ...TAB, ...options.tab }),
      getQueryTab: async () => {
        await options.onTabRead?.();
        return { ...TAB, ...options.tab };
      }
    } as unknown as WorkspaceModel,
    connectionService: { getById: async () => CONNECTION } as unknown as ConnectionService,
    queryRunCoordinator: {
      authorize: (authorization: RunAuthorization) => options.authorize?.(authorization),
      run: (input: unknown) => {
        runs.push(input);
        return options.run ? options.run() : new Promise(() => undefined);
      }
    } as unknown as QueryRunCoordinator,
    approvalBroker
  });
  const caller = createCallerFactory(router)({}) as unknown as {
    approveAndExecute: (input: Record<string, unknown>) => Promise<unknown>;
  };
  const approve: Harness['approve'] = async (input) =>
    caller.approveAndExecute({
      tabId: input.tabId ?? 'tab-1',
      approvalId: input.approvalId,
      operationId: input.operationId ?? 'op-review',
      expectedDigest:
        input.expectedDigest ??
        (await writeConfirmationDigest({
          connectionId: 'conn-1',
          configRevision: 1,
          database: 'shop',
          code: TAB.code
        })),
      overrideWriteProtection: false
    });
  return { approve, runs } satisfies Harness;
}

async function review(): Promise<string> {
  const { approval } = await approvalBroker.request({
    kind: 'query',
    toolName: 'query_execute',
    risk: 'destructive',
    sessionId: null,
    summary: 'An AI client wants to run a query.',
    argsPreview: {},
    rawArgs: { n: Math.random() },
    tabId: 'tab-1',
    connectionId: 'conn-1',
    dbName: 'shop',
    operationId: 'op-review',
    configRevision: 1
  });
  return approval.id;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The broker the router's deps carry, as the runtime's would be. */
const approvalBroker = createApprovalBroker();

describe('providerApprovals.approveAndExecute', () => {
  afterEach(() => approvalBroker.clearForTests());

  it('a review AI Access no longer allows is refused before the claim, stays pending and runs nothing', async () => {
    const approvalId = await review();
    const asked: RunAuthorization[] = [];
    const h = harness({
      authorize: (authorization) => {
        asked.push(authorization);
        return MCP_SCOPE_TEXT;
      }
    });

    const error = await rejection<Error & { code: string }>(h.approve({ approvalId }));

    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(MCP_SCOPE_TEXT);
    expect(asked).toEqual([
      {
        kind: 'mcp',
        toolName: 'query_execute',
        scope: { connectionId: 'conn-1', database: 'shop' }
      }
    ]);
    expect(h.runs).toHaveLength(0);
    expect(approvalBroker.get(approvalId)?.status).toBe('pending');
  });

  it('marks the claim edited when the approved code differs from the submitted one', async () => {
    const { approval } = await approvalBroker.request({
      kind: 'query',
      toolName: 'query_execute',
      risk: 'destructive',
      sessionId: null,
      summary: 'An AI client wants to run a query.',
      argsPreview: {},
      rawArgs: { n: 'edited' },
      tabId: 'tab-1',
      connectionId: 'conn-1',
      dbName: 'shop',
      operationId: 'op-review',
      configRevision: 1,
      // A fingerprint of another encoding: never compared with the executed digest.
      submittedDigest: 'fingerprint-of-the-submission',
      reviewDigest: await writeConfirmationDigest({
        connectionId: 'conn-1',
        configRevision: 1,
        database: 'shop',
        code: 'db.orders.find({ before: true })'
      })
    });
    const claims: Array<{ modifiedByUser: boolean }> = [];
    const claimQuery = approvalBroker.claimQuery;
    approvalBroker.claimQuery = (id, claim) => {
      claims.push(claim);
      return claimQuery(id, claim);
    };
    try {
      await harness().approve({ approvalId: approval.id });
    } finally {
      approvalBroker.claimQuery = claimQuery;
    }
    expect(claims[0]?.modifiedByUser).toBe(true);
  });

  it('marks an unedited claim not edited, whatever the submission fingerprint', async () => {
    const { approval } = await approvalBroker.request({
      kind: 'query',
      toolName: 'query_execute',
      risk: 'destructive',
      sessionId: null,
      summary: 'An AI client wants to run a query.',
      argsPreview: {},
      rawArgs: { n: 'unedited' },
      tabId: 'tab-1',
      connectionId: 'conn-1',
      dbName: 'shop',
      operationId: 'op-review',
      configRevision: 1,
      submittedDigest: 'fingerprint-of-the-submission',
      reviewDigest: await writeConfirmationDigest({
        connectionId: 'conn-1',
        configRevision: 1,
        database: 'shop',
        code: TAB.code
      })
    });
    const claims: Array<{ modifiedByUser: boolean }> = [];
    const claimQuery = approvalBroker.claimQuery;
    approvalBroker.claimQuery = (id, claim) => {
      claims.push(claim);
      return claimQuery(id, claim);
    };
    try {
      await harness().approve({ approvalId: approval.id });
    } finally {
      approvalBroker.claimQuery = claimQuery;
    }
    expect(claims[0]?.modifiedByUser).toBe(false);
  });

  it('claims with the digest it checked, for the audit row', async () => {
    const approvalId = await review();
    const claims: unknown[] = [];
    const claimQuery = approvalBroker.claimQuery;
    approvalBroker.claimQuery = (id, claim) => {
      claims.push(claim);
      return claimQuery(id, claim);
    };
    try {
      await harness().approve({ approvalId });
    } finally {
      approvalBroker.claimQuery = claimQuery;
    }

    const expected = await writeConfirmationDigest({
      connectionId: 'conn-1',
      configRevision: 1,
      database: 'shop',
      code: TAB.code
    });
    expect(claims).toEqual([{ modifiedByUser: false, executedDigest: expected }]);
  });

  it('a review AI Access allows runs under the authorization it checked', async () => {
    const approvalId = await review();
    const h = harness({ authorize: () => undefined });

    await h.approve({ approvalId });

    expect(h.runs).toHaveLength(1);
    expect((h.runs[0] as { authorization: RunAuthorization }).authorization).toEqual({
      kind: 'mcp',
      toolName: 'query_execute',
      scope: { connectionId: 'conn-1', database: 'shop' }
    });
  });

  it('finds no review for another tab or another operation ID, and runs nothing', async () => {
    const approvalId = await review();
    const h = harness();

    const otherTab = await rejection<Error & { code: string }>(
      h.approve({ approvalId, tabId: 'tab-2' })
    );
    const otherId = await rejection<Error & { code: string }>(
      h.approve({ approvalId, operationId: 'op-other' })
    );
    const unknown = await rejection<Error & { code: string }>(h.approve({ approvalId: 'nope' }));

    for (const error of [otherTab, otherId, unknown]) {
      expect(error.code).toBe('NOT_FOUND');
      expect(error.message).toBe(NO_REVIEW_TEXT);
    }
    expect(h.runs).toHaveLength(0);
    expect(approvalBroker.get(approvalId)?.status).toBe('pending');
  });

  it('a review rejected while the route read the tab is not claimed, and nothing runs', async () => {
    const approvalId = await review();
    const h = harness({
      onTabRead: async () => {
        await approvalBroker.resolve(approvalId, 'rejected', 'user');
      }
    });

    const error = await rejection<Error & { code: string }>(h.approve({ approvalId }));

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe(NO_REVIEW_TEXT);
    expect(h.runs).toHaveLength(0);
    expect(approvalBroker.get(approvalId)?.status).toBe('rejected');
  });

  it('a review another approve claimed meanwhile answers accepted and runs once', async () => {
    const approvalId = await review();
    let second: Promise<unknown> | undefined;
    const h = harness({
      onTabRead: async () => {
        if (second) return;
        second = h.approve({ approvalId });
        await second;
      }
    });

    expect(await h.approve({ approvalId })).toEqual({
      state: 'accepted',
      operationId: 'op-review'
    });
    expect(h.runs).toHaveLength(1);
    expect(approvalBroker.get(approvalId)?.status).toBe('executing');
  });

  it('a tab switched to another connection or database answers a conflict and runs nothing', async () => {
    const approvalId = await review();

    for (const tab of [{ connectionId: 'conn-2' }, { dbName: 'prod' }]) {
      const h = harness({ tab });
      // The digest matches the switched tab, as the renderer computes it from the tab record.
      const error = await rejection<Error & { code: string }>(
        h.approve({
          approvalId,
          expectedDigest: await writeConfirmationDigest({
            connectionId: tab.connectionId ?? 'conn-1',
            configRevision: 1,
            database: tab.dbName ?? 'shop',
            code: TAB.code
          })
        })
      );
      expect(error.code).toBe('CONFLICT');
      expect(error.message).toBe(TARGET_CHANGED_TEXT);
      expect(h.runs).toHaveLength(0);
    }
    expect(approvalBroker.get(approvalId)?.status).toBe('pending');
  });

  it('a second approve after the claim answers accepted and runs nothing more', async () => {
    const approvalId = await review();
    const h = harness();

    const first = await h.approve({ approvalId });
    const second = await h.approve({ approvalId });

    expect(second).toEqual(first);
    expect(h.runs).toHaveLength(1);
  });

  it('a claimed run that was cancelled settles the review failed', async () => {
    const approvalId = await review();
    const h = harness({
      run: async () => ({
        state: 'completed',
        operationId: 'op-review',
        status: 'cancelled',
        result: { error: 'Operation cancelled', executedAt: '2026-10-08T00:00:00.000Z' },
        published: true
      })
    });

    await h.approve({ approvalId });
    await drain();

    expect(approvalBroker.get(approvalId)?.status).toBe('failed');
    expect(JSON.stringify(approvalBroker.getResult(approvalId))).toContain('Operation cancelled');
  });

  it('a digest of other code answers a conflict and claims nothing', async () => {
    const approvalId = await review();
    const h = harness();

    const error = await rejection<Error & { code: string }>(
      h.approve({ approvalId, expectedDigest: 'a'.repeat(64) })
    );

    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe(CHANGED_QUERY_TEXT);
    expect(h.runs).toHaveLength(0);
    expect(approvalBroker.get(approvalId)?.status).toBe('pending');
  });

  it('a run that throws settles the review failed with a fixed text, never its message', async () => {
    const approvalId = await review();
    const h = harness({
      run: async () => {
        throw new Error('connect ECONNREFUSED db.internal.example:27017');
      }
    });

    await h.approve({ approvalId });
    await drain();

    const approval = approvalBroker.get(approvalId);
    expect(approval?.status).toBe('failed');
    const answer = JSON.stringify(approvalBroker.getResult(approvalId));
    expect(answer).toContain(APPROVED_RUN_FAILED_TEXT);
    expect(answer).not.toContain('db.internal.example');
  });
});

describe("providerApprovals.approveAndExecute, a Redis console's review", () => {
  afterEach(() => approvalBroker.clearForTests());

  const REDIS_TAB = {
    id: 'tab-1',
    type: 'redis',
    connectionId: 'rd-1',
    providerId: 'redis',
    database: '0',
    view: 'console',
    origin: 'mcp',
    console: { text: 'SET k v', requestRevision: 1 }
  } as unknown as RedisTab;

  /** The route over the real Redis adapter, on a write-protected profile. */
  function redisRoute() {
    const runs: CommandRunInput[] = [];
    const [adapter] = redisCommandAdaptersOf(providerRegistry, {
      profile: async () => ({
        id: 'rd-1',
        providerId: 'redis',
        name: 'Sessions',
        target: {
          connectionId: 'rd-1',
          revision: 1,
          config: { queryTimeoutMs: 6000, accessMode: 'read-write' }
        },
        writeProtection: true
      }),
      read: async (_profile, request) =>
        request.commands.map(
          () => ({ kind: 'simple', bytes: new TextEncoder().encode('none') }) as RedisReply
        ),
      run: (input) => {
        runs.push(input);
        return new Promise(() => undefined);
      }
    });
    const router = createProviderApprovalsRouter({
      sqlProviders: createSqlProviders([]),
      commandProviders: createCommandProviders(adapter ? [adapter] : []),
      workspaceModel: { getTab: async () => REDIS_TAB } as unknown as WorkspaceModel,
      connectionService: {} as unknown as ConnectionService,
      queryRunCoordinator: { authorize: () => undefined } as unknown as QueryRunCoordinator,
      approvalBroker
    });
    const caller = createCallerFactory(router)({}) as unknown as {
      approveAndExecute: (input: Record<string, unknown>) => Promise<unknown>;
    };
    const approve = async (approvalId: string, overrideWriteProtection: boolean) =>
      caller.approveAndExecute({
        tabId: 'tab-1',
        approvalId,
        operationId: 'op-review',
        expectedDigest: await writeConfirmationDigest({
          connectionId: 'rd-1',
          configRevision: 1,
          database: '0',
          code: 'SET k v'
        }),
        overrideWriteProtection,
        expectedRequestRevision: 1
      });
    return { approve, runs };
  }

  it("passes the card's tick to the claim: a protected write runs only with it", async () => {
    const { approval } = await approvalBroker.request({
      kind: 'query',
      toolName: 'query_execute',
      risk: 'write',
      sessionId: null,
      summary: 'An AI assistant wants to run a write (SET) on Sessions / db0.',
      argsPreview: {},
      rawArgs: { n: 'redis' },
      tabId: 'tab-1',
      connectionId: 'rd-1',
      dbName: '0',
      operationId: 'op-review',
      configRevision: 1,
      writeProtection: { connectionName: 'Sessions', target: '0', scope: 'database' }
    });
    const route = redisRoute();

    const error = await rejection<Error & { code: string }>(route.approve(approval.id, false));
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(REDIS_OVERRIDE_NOT_TICKED_TEXT);
    expect(route.runs).toHaveLength(0);
    expect(approvalBroker.get(approval.id)?.status).toBe('pending');

    expect(await route.approve(approval.id, true)).toEqual({
      state: 'accepted',
      operationId: 'op-review'
    });
    expect(route.runs[0]?.policy).toMatchObject({ commandClass: 'write', reviewed: true });
  });
});
