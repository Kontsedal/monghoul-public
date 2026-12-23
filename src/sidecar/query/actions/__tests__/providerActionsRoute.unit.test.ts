import { describe, expect, it } from 'bun:test';
import { postgresqlRequestSchema } from '@sidecar/providers/postgresql/contract/postgresqlRequestSchema';
import { postgresqlActionTarget } from '@sidecar/providers/postgresql/contract/postgresqlSqlAdapter';
import {
  createSqlProviders,
  type SqlProviderAdapter,
  type SqlRun,
  type SqlRunInput,
  type SqlRunPlan,
  type SqlRunProfile
} from '@sidecar/providers/sql/run/sqlProviders';
import { WriteReviews } from '@sidecar/providers/writes/writeReviews';
import {
  ACTION_READ_ONLY_TEXT,
  ACTION_UNAVAILABLE_TEXT,
  createProviderActionsRouter
} from '@sidecar/query/actions/providerActions';
import { createProviderTabsRouter } from '@sidecar/query/providerTabs/providerTabs';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * The tree actions' routes against a fake run: the rules the live suite does not reach. A build
 * with no SQL write refuses at prepare; a read-only profile refuses before any token; a profile
 * edit between prepare and execute spends nothing and runs nothing; a draft's token never runs a
 * tree action, and a tree action's token never runs a draft. The statement is the real builder's;
 * the plan, the profile and the run are fakes.
 */

type TrpcError = { code: string; message: string };

const TABLE = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'public',
  name: 'orders'
} as const;

const profileOf = (
  revision: number,
  accessMode: 'read-only' | 'read-write' = 'read-write'
): SqlRunProfile => ({
  id: 'pg-1',
  providerId: 'postgresql',
  name: 'Shop',
  target: {
    connectionId: 'pg-1',
    revision,
    config: { resultCap: 1000, queryTimeoutMs: 30_000, accessMode }
  },
  writeProtection: false
});

function build(
  setup: { writeReviews?: WriteReviews; accessMode?: 'read-only' | 'read-write' } = {}
) {
  const runs: SqlRunInput[] = [];
  const state = { revision: 7 };
  const run: SqlRun = {
    // The plan echoes the text it reads: the binding compares it on both calls.
    plan: async (source): Promise<SqlRunPlan> => ({
      text: source,
      sourceStartUtf16: 0,
      sourceEndUtf16: source.length,
      prefixUtf16: 0,
      facts: {
        statementClass: 'ddl',
        command: source.split(' ').slice(0, 2).join(' '),
        destructive: source.startsWith('DROP') || source.startsWith('TRUNCATE')
      }
    }),
    policyOf: () => ({ mode: 'cursor' }),
    reasons: () => [],
    profile: async () => profileOf(state.revision, setup.accessMode),
    run: async (input) => {
      runs.push(input);
      return {
        state: 'completed',
        operationId: input.operationId,
        target: {},
        status: 'success',
        result: { operationId: input.operationId },
        published: true
      } as never;
    }
  };
  const adapter: SqlProviderAdapter = {
    providerId: 'postgresql',
    displayName: 'PostgreSQL',
    requestSchema: postgresqlRequestSchema,
    run,
    actions: { target: postgresqlActionTarget }
  };
  const deps = {
    workspaceModel: {
      getTab: async () => ({
        id: 'tab-1',
        type: 'provider-query',
        connectionId: 'pg-1',
        providerId: 'postgresql',
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: 'public',
          text: 'DROP TABLE IF EXISTS "public"."orders"',
          parameters: []
        },
        requestRevision: 3
      })
    } as never,
    providerOf: async () => 'postgresql' as const,
    sqlProviders: createSqlProviders([adapter]),
    ...(setup.writeReviews ? { writeReviews: setup.writeReviews } : {})
  };
  const actions = createCallerFactory(createProviderActionsRouter(deps))({});
  const tabs = createCallerFactory(createProviderTabsRouter(deps))({});
  return { actions, tabs, runs, state };
}

const target = { connectionId: 'pg-1', action: 'drop' as const, locator: TABLE };

describe('providerActions: the rules outside the live suite', () => {
  it('a server with no review store refuses at prepare and at execute, and runs nothing', async () => {
    const { actions, runs } = build();
    expect(await rejection<TrpcError>(actions.prepare(target))).toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: ACTION_UNAVAILABLE_TEXT
    });
    expect(
      await rejection<TrpcError>(
        actions.execute({
          ...target,
          operationId: 'op-1',
          writeReviewToken: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f'
        })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(runs).toEqual([]);
  });

  it('a read-only profile refuses before any token', async () => {
    const reviews = new WriteReviews();
    const { actions, runs } = build({ writeReviews: reviews, accessMode: 'read-only' });
    expect(await rejection<TrpcError>(actions.prepare(target))).toMatchObject({
      code: 'FORBIDDEN',
      message: ACTION_READ_ONLY_TEXT
    });
    expect(runs).toEqual([]);
  });

  it('a profile edit between prepare and execute runs nothing', async () => {
    const reviews = new WriteReviews();
    const { actions, runs, state } = build({ writeReviews: reviews });
    const review = await actions.prepare(target);
    state.revision = 8;
    expect(
      await rejection<TrpcError>(
        actions.execute({ ...target, operationId: 'op-1', writeReviewToken: review.token })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(runs).toEqual([]);
  });

  it("a draft's token never runs a tree action, and a tree action's token never runs a draft", async () => {
    const reviews = new WriteReviews();
    const { actions, tabs, runs } = build({ writeReviews: reviews });
    // The draft holds the same statement the action builds.
    const draft = await tabs.prepareWriteReview({
      tabId: 'tab-1',
      expectedRequestRevision: 3,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0
    });
    expect(
      await rejection<TrpcError>(
        actions.execute({ ...target, operationId: 'op-1', writeReviewToken: draft.token })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    const action = await actions.prepare(target);
    expect(
      await rejection<TrpcError>(
        tabs.execute({
          tabId: 'tab-1',
          expectedRequestRevision: 3,
          selectionStart: 0,
          selectionEnd: 0,
          cursorOffset: 0,
          operationId: 'op-2',
          writeReviewToken: action.token
        })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(runs).toEqual([]);
  });

  it('a rename runs once with its log row; the token is spent', async () => {
    const reviews = new WriteReviews();
    const { actions, runs } = build({ writeReviews: reviews });
    const rename = {
      connectionId: 'pg-1',
      action: 'rename' as const,
      locator: TABLE,
      newName: 'o2'
    };
    const review = await actions.prepare(rename);
    expect(review.text).toBe('ALTER TABLE "public"."orders" RENAME TO "o2"');
    await actions.execute({ ...rename, operationId: 'op-1', writeReviewToken: review.token });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.activity).toEqual({
      category: 'administration',
      action: 'rename',
      source: 'sidebar',
      renamedTo: { collection: 'o2' }
    });
    expect(
      await rejection<TrpcError>(
        actions.execute({ ...rename, operationId: 'op-2', writeReviewToken: review.token })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(runs).toHaveLength(1);
  });
});
