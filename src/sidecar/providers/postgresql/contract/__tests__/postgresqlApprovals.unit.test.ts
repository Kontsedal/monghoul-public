import { describe, expect, it } from 'bun:test';
import type { MCPApprovalSummary } from '@shared/mcp/mcpApprovals';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import type { PostgresqlRunDeps } from '@sidecar/providers/postgresql/contract/postgresqlRunPlan';
import { postgresqlSqlRun } from '@sidecar/providers/postgresql/contract/postgresqlSqlAdapter';
import type {
  PostgresqlRunInput,
  PostgresqlRunProfile
} from '@sidecar/providers/postgresql/run/postgresqlExecutor';
import { selectPostgresqlStatement } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { BOUND_ERROR_TEXT } from '@sidecar/providers/run/operationResults';
import {
  approveSqlReview,
  EDIT_MADE_DESTRUCTIVE_TEXT,
  EDIT_WRITES_PROTECTED_TEXT,
  EDIT_WRITES_READ_ONLY_TEXT
} from '@sidecar/providers/sql/sqlApprovals';

/**
 * The atomic approval of an assistant's PostgreSQL read: every check before the claim leaves the
 * review pending and runs nothing; the claim and the run's registration have nothing awaited
 * between them; the run is the user's, logged as MCP, under the review's operation ID, with the
 * draft's stored request and cap. The live cases are in `postgresqlMcpReads.integration.test.ts`.
 */

const TEXTS = { stale: 'stale', changed: 'changed', targetChanged: 'target', noReview: 'gone' };

const TAB = {
  id: 'tab-1',
  type: 'provider-query',
  connectionId: 'pg-1',
  providerId: 'postgresql',
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database: 'shop',
    schema: 'sales',
    text: 'SELECT id FROM orders',
    parameters: []
  },
  requestRevision: 3,
  resultLimit: 25
} as unknown as ProviderQueryTab;

const APPROVAL = {
  id: 'ap-1',
  kind: 'query',
  status: 'pending',
  tabId: 'tab-1',
  operationId: 'GEN.op-1',
  connectionId: 'pg-1',
  dbName: 'shop',
  configRevision: 4
} as unknown as MCPApprovalSummary;

const PROFILE = {
  id: 'pg-1',
  target: { revision: 4, config: { queryTimeoutMs: 30_000, resultCap: 1000 } }
} as unknown as PostgresqlRunProfile;

const digestOf = (tab: ProviderQueryTab, configRevision = 4) =>
  sqlReviewDigest({
    connectionId: tab.connectionId,
    configRevision,
    database: tab.request.database,
    schema: tab.request.schema,
    text: tab.request.text,
    resultLimit: tab.resultLimit,
    parameters: tab.request.parameters
  });

function harness(
  options: {
    denied?: string;
    profile?: () => Promise<PostgresqlRunProfile>;
    /** The run's outcome: an error result, one of a run with the user's values, or a throw. */
    outcome?: 'error' | 'bound-error' | 'throw';
    /** Whether the build runs SQL writes; on when absent. */
    /** The destructive reasons of a statement, as the analysis gives them. */
    reasons?: (statement: unknown) => string[];
    /** The allowlist's answer for the edited text. */
    namedScope?: (text: string) => string | null;
  } = {}
) {
  const runs: PostgresqlRunInput[] = [];
  const claims: Array<{ modifiedByUser: boolean; executedDigest?: string }> = [];
  const settled: unknown[] = [];
  let claimAnswer: { claimed: boolean; approval?: MCPApprovalSummary } = { claimed: true };
  const deps = {
    ...(options.namedScope ? { namedScope: options.namedScope } : {}),
    queryRunCoordinator: { authorize: () => options.denied },
    approvalBroker: {
      claimQuery: (_id: string, claim: { modifiedByUser: boolean; executedDigest?: string }) => {
        claims.push(claim);
        return { claimed: claimAnswer.claimed, approval: claimAnswer.approval };
      },
      settleClaimedQuery: async (_id: string, run: unknown) => {
        settled.push(run);
      }
    },
    // The draft engine's run: PostgreSQL's.
    run: postgresqlSqlRun({
      ...(options.reasons === undefined
        ? {}
        : { reasons: options.reasons as PostgresqlRunDeps['reasons'] }),
      select: selectPostgresqlStatement,
      profile: options.profile ?? (async () => PROFILE),
      run: async (input: PostgresqlRunInput) => {
        runs.push(input);
        if (options.outcome === 'throw') throw new Error('host db.internal:5432 refused');
        const failed = options.outcome === 'error' || options.outcome === 'bound-error';
        return {
          state: 'completed' as const,
          operationId: input.operationId,
          target: { providerId: 'postgresql', connectionId: 'pg-1', configRevision: 4 },
          status: failed ? ('error' as const) : ('success' as const),
          result: (options.outcome === 'bound-error'
            ? {
                executionTimeMs: 3,
                requestDigest: 'digest-of-values',
                boundValues: true,
                error: { message: 'invalid input syntax for type integer: "s3cret"' }
              }
            : failed
              ? { executionTimeMs: 3, error: { message: 'relation "x" does not exist' } }
              : { executionTimeMs: 3 }) as never,
          published: true
        };
      }
    })
  };
  return {
    deps,
    runs,
    claims,
    settled,
    loseClaim: (approval: MCPApprovalSummary) => {
      claimAnswer = { claimed: false, approval };
    }
  };
}

async function approve(
  h: ReturnType<typeof harness>,
  patch: { tab?: Partial<ProviderQueryTab>; approval?: Partial<MCPApprovalSummary> } = {},
  expected: { digest?: string; revision?: number; override?: boolean } = {}
) {
  const tab = { ...TAB, ...patch.tab } as ProviderQueryTab;
  return approveSqlReview(
    h.deps as never,
    {
      approval: { ...APPROVAL, ...patch.approval } as MCPApprovalSummary,
      tab,
      operationId: 'GEN.op-1',
      expectedDigest: expected.digest ?? (await digestOf(tab)),
      expectedRequestRevision: expected.revision ?? tab.requestRevision,
      overrideWriteProtection: expected.override ?? false
    },
    TEXTS
  );
}

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return { code: (error as { code?: string }).code, message: (error as Error).message };
  }
  throw new Error('expected a refusal');
};

describe('approveSqlReview', () => {
  it('claims once and runs the stored request as the user, logged as MCP, under the review ID', async () => {
    const h = harness();
    expect(await approve(h)).toEqual({ state: 'accepted', operationId: 'GEN.op-1' });
    expect(h.claims).toEqual([{ modifiedByUser: false, executedDigest: await digestOf(TAB) }]);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({
      operationId: 'GEN.op-1',
      tabId: 'tab-1',
      configRevision: 4,
      origin: 'mcp',
      owner: { kind: 'user' },
      authorization: { kind: 'mcp', scope: { connectionId: 'pg-1', database: 'shop' } },
      request: { text: 'SELECT id FROM orders', schema: 'sales' },
      executionOptions: { resultLimit: 25, timeoutMs: 30_000 },
      reviewClaim: true
    });
    expect(h.runs[0]?.policy).toMatchObject({ logOrigin: 'mcp', requestRevision: 3 });
    await Bun.sleep(0);
    expect(h.settled).toHaveLength(1);
  });

  it('binds the values the user approved; a value edited since the card is an edit', async () => {
    const request = {
      ...TAB.request,
      text: 'SELECT id FROM orders WHERE id = $1',
      parameters: [{ name: '1', typeOid: null, text: '7' }]
    };
    const tab = { ...TAB, request } as ProviderQueryTab;
    const shown = await digestOf(tab);
    const h = harness();
    await approve(h, { tab: { request }, approval: { reviewDigest: shown } });
    expect(h.runs[0]?.request.parameters).toEqual([{ name: '1', typeOid: null, text: '7' }]);
    expect(h.claims).toEqual([{ modifiedByUser: false, executedDigest: shown }]);
    // The user typed another value in the strip before Approve.
    const edited = harness();
    const changed = { ...request, parameters: [{ name: '1', typeOid: null, text: '8' }] };
    await approve(edited, { tab: { request: changed }, approval: { reviewDigest: shown } });
    expect(edited.runs[0]?.request.parameters).toEqual([{ name: '1', typeOid: null, text: '8' }]);
    expect(edited.claims[0]?.modifiedByUser).toBe(true);
    // Its digest holds the user's value, and operation_get would show it: the broker gets none.
    // An edit with no value keeps its digest.
    expect(edited.claims[0]).toEqual({ modifiedByUser: true });
    const plain = harness();
    await approve(plain, { approval: { reviewDigest: 'f'.repeat(64) } });
    expect(plain.claims[0]?.executedDigest).toBe(await digestOf(TAB));
    // A card computed over the old values does not approve the new ones.
    const stale = harness();
    expect(
      await refusal(approve(stale, { tab: { request: changed } }, { digest: shown }))
    ).toMatchObject({ code: 'CONFLICT' });
    expect(stale.runs).toEqual([]);
  });

  it('an edited text that reads outside the allowlist is refused before the claim', async () => {
    const asked: string[] = [];
    const h = harness({
      namedScope: (text) => {
        asked.push(text);
        return text.includes('private') ? 'Out of MCP scope: it reads database "private".' : null;
      }
    });
    const request = { ...TAB.request, text: 'SELECT id FROM private.orders' };
    expect(await refusal(approve(h, { tab: { request } }))).toEqual({
      code: 'FORBIDDEN',
      message: 'Out of MCP scope: it reads database "private".'
    });
    expect(h.claims).toEqual([]);
    expect(h.runs).toEqual([]);
    expect(asked).toEqual(['SELECT id FROM private.orders']);
    await approve(h);
    expect(h.runs).toHaveLength(1);
  });

  it('marks an approval the user edited, with the digest of what ran', async () => {
    const h = harness();
    await approve(h, { approval: { reviewDigest: 'f'.repeat(64) } });
    expect(h.claims[0]?.modifiedByUser).toBe(true);
  });

  it('refuses before the claim, and runs nothing, for each changed precondition', async () => {
    // A write runs; a form the allowlist refuses does not.
    const refusedForm = { ...TAB.request, text: 'SELECT 1 FOR UPDATE' };
    const two = { ...TAB.request, text: 'SELECT 1; SELECT 2' };
    const cases: Array<
      [
        string,
        Parameters<typeof harness>[0],
        Parameters<typeof approve>[1],
        Parameters<typeof approve>[2],
        string
      ]
    > = [
      ['a moved draft', {}, { tab: { connectionId: 'pg-2' } }, {}, 'CONFLICT'],
      [
        'another database',
        {},
        { tab: { request: { ...TAB.request, database: 'x' } } },
        {},
        'CONFLICT'
      ],
      ['a stale request revision', {}, {}, { revision: 2 }, 'CONFLICT'],
      // The client's digest names the captured revision, so only the revision check refuses it.
      [
        'a stale profile revision',
        {},
        { approval: { configRevision: 3 } },
        { digest: await digestOf(TAB, 3) },
        'CONFLICT'
      ],
      // The row cap is in the digest: an approval of another cap is not this one.
      [
        'another row cap',
        {},
        {},
        { digest: await digestOf({ ...TAB, resultLimit: 50 } as ProviderQueryTab) },
        'CONFLICT'
      ],
      // The schema too.
      [
        'another schema',
        {},
        {},
        {
          digest: await digestOf({
            ...TAB,
            request: { ...TAB.request, schema: 'public' }
          } as ProviderQueryTab)
        },
        'CONFLICT'
      ],
      ['a draft this build cannot read', {}, { tab: { unavailable: 'version' } }, {}, 'NOT_FOUND'],
      ['a revoked scope', { denied: 'Out of MCP scope' }, {}, {}, 'FORBIDDEN'],
      ['a changed digest', {}, {}, { digest: '0'.repeat(64) }, 'CONFLICT'],
      ['an edit to a refused form', {}, { tab: { request: refusedForm } }, {}, 'BAD_REQUEST'],
      ['two statements', {}, { tab: { request: two } }, {}, 'BAD_REQUEST']
    ];
    for (const [name, options, patch, expected, code] of cases) {
      const h = harness(options);
      const outcome = await refusal(approve(h, patch, expected));
      expect({ name, code: outcome.code, claims: h.claims.length, runs: h.runs.length }).toEqual({
        name,
        code,
        claims: 0,
        runs: 0
      });
    }
  });

  it('settles the review with the run error, and with a fixed text when the run throws', async () => {
    const failed = harness({ outcome: 'error' });
    await approve(failed);
    await Bun.sleep(0);
    expect(failed.settled[0]).toMatchObject({
      outcome: 'error',
      error: 'relation "x" does not exist'
    });
    const threw = harness({ outcome: 'throw' });
    await approve(threw);
    await Bun.sleep(0);
    // The thrown message may name a host, so the assistant reads a fixed text.
    expect(threw.settled[0]).toMatchObject({
      outcome: 'error',
      error: 'The approved query failed. Check the app log.'
    });
  });

  it("settles a run with the user's values with the fixed text and no digest", async () => {
    const h = harness({ outcome: 'bound-error' });
    await approve(h);
    await Bun.sleep(0);
    const settled = JSON.stringify(h.settled[0]);
    expect(settled).not.toContain('s3cret');
    expect(settled).not.toContain('digest-of-values');
    expect(h.settled[0]).toMatchObject({ outcome: 'error', error: BOUND_ERROR_TEXT });
  });

  it('asks for the password before the claim', async () => {
    const h = harness({
      profile: async () => {
        throw new PasswordRequiredError('pg-1');
      }
    });
    expect(await refusal(approve(h))).toMatchObject({
      message: expect.stringContaining('password')
    });
    expect(h.claims).toHaveLength(0);
  });

  it('answers the run of a claim that already happened, and starts no second run', async () => {
    const h = harness();
    h.loseClaim({ ...APPROVAL, status: 'executing' } as MCPApprovalSummary);
    expect(await approve(h)).toEqual({ state: 'accepted', operationId: 'GEN.op-1' });
    expect(h.runs).toHaveLength(0);
    const gone = harness();
    gone.loseClaim({ ...APPROVAL, status: 'rejected' } as MCPApprovalSummary);
    expect(await refusal(approve(gone))).toMatchObject({ code: 'CONFLICT', message: 'gone' });
  });
});

describe('the edited text of an approved review', () => {
  const edited = (text: string) => ({ tab: { request: { ...TAB.request, text } } });
  const protectedProfile = async () =>
    ({ ...PROFILE, writeProtection: true }) as unknown as PostgresqlRunProfile;
  const NOTICE = { connectionName: 'Shop', target: 'shop', scope: 'database' as const };

  it('an edit that makes the text destructive needs a destructive card; nothing is claimed', async () => {
    const h = harness();
    expect(await refusal(approve(h, edited('DELETE FROM orders')))).toEqual({
      code: 'BAD_REQUEST',
      message: EDIT_MADE_DESTRUCTIVE_TEXT
    });
    expect(h.claims).toEqual([]);
    expect(h.runs).toEqual([]);
    // Under a destructive card the user's approval is the review of the destructive write.
    const destructive = {
      ...edited('DELETE FROM orders'),
      approval: { risk: 'destructive' as const }
    };
    expect(await approve(h, destructive)).toEqual({ state: 'accepted', operationId: 'GEN.op-1' });
    expect(h.runs[0]?.policy).toMatchObject({ statementClass: 'dml', reviewed: true });
  });

  it('a destructive card covers only the reasons it names: a DELETE card does not cover a DROP', async () => {
    const h = harness({
      reasons: (statement) =>
        JSON.stringify(statement).includes('DropStmt') ? ['drop'] : ['no-where']
    });
    const card = { risk: 'destructive' as const, destructiveHints: ['every row (no WHERE)'] };
    expect(await refusal(approve(h, { ...edited('DROP TABLE orders'), approval: card }))).toEqual({
      code: 'BAD_REQUEST',
      message: EDIT_MADE_DESTRUCTIVE_TEXT
    });
    expect(h.claims).toEqual([]);
    // The same reason as the card: the approval is its review.
    expect(await approve(h, { ...edited('DELETE FROM orders'), approval: card })).toEqual({
      state: 'accepted',
      operationId: 'GEN.op-1'
    });
  });

  it("a write on a protected profile needs the card's notice, and the override counts only with it", async () => {
    const h = harness({ profile: protectedProfile });
    const insert = edited('INSERT INTO orders VALUES (1)');
    // No notice on the card: refused before the claim, even with the override sent.
    expect(await refusal(approve(h, insert, { override: true }))).toEqual({
      code: 'BAD_REQUEST',
      message: EDIT_WRITES_PROTECTED_TEXT
    });
    expect(h.claims).toEqual([]);
    // With the notice: the override ticked is the review; not ticked, the executor refuses it.
    const noticed = { ...insert, approval: { writeProtection: NOTICE } };
    await approve(h, noticed, { override: true });
    expect(h.runs[0]?.policy).toMatchObject({ reviewed: true });
    await approve(h, noticed);
    expect(h.runs[1]?.policy).toMatchObject({ reviewed: false });
  });

  it('a read-only profile and a build that runs no SQL write refuse a write; a read passes', async () => {
    const readOnly = harness({
      profile: async () =>
        ({
          ...PROFILE,
          target: {
            ...PROFILE.target,
            config: { ...PROFILE.target.config, accessMode: 'read-only' }
          }
        }) as unknown as PostgresqlRunProfile
    });
    expect(await refusal(approve(readOnly, edited('INSERT INTO orders VALUES (1)')))).toEqual({
      code: 'BAD_REQUEST',
      message: EDIT_WRITES_READ_ONLY_TEXT
    });
    expect(readOnly.claims).toEqual([]);
  });
});
