/**
 * The table dialogs' writes: Create Table, Add Column, Create Index, a ClickHouse skip index's
 * build, and the maintenance rows. The renderer sends a design, never SQL.
 * `prepareDesign` builds the one statement with the shared builder, plans it, checks that the plan
 * is the builder's command, refuses a read-only profile, and answers the review with a single-use
 * token. `executeDesign` builds and plans it again, spends the token and runs it through the run
 * coordinator with no tab, as a tree action runs (`providerActions.ts`).
 *
 * The builder writes raw type, default and condition text, so three checks hold it to one
 * statement: the builder's fragment check, the one-statement plan and the command check here.
 */

import { SQL_MAINTENANCE_MS } from '@shared/providers/sql/sqlLimits';
import { SqlTreeActionRefusal } from '@shared/providers/sql/sqlTreeAction';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import {
  designCommandMatches,
  designStatement
} from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  DesignTarget,
  TableDesign,
  TableDesignAction
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { sha256Hex } from '@shared/sha256';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { SqlRun } from '../../providers/sql/run/sqlProviders';
import { procedure } from '../../trpc';
import {
  noRun,
  type ProviderTabsDeps,
  providerTabGuards
} from '../providerTabs/providerTabsShared';
import { actionBindingOf, requireWriteReview } from '../providerWriteReview';
import { runErrorToTRPC } from '../runErrors';
import {
  ACTION_REVIEW_INVALID_TEXT,
  ACTION_UNAVAILABLE_TEXT,
  planOneStatement,
  writableProfile
} from './providerActionChecks';
import { tableDesignSchema } from './tableDesignSchema';

/** A design on a read-only profile: refused before any review. */
export const DESIGN_READ_ONLY_TEXT =
  'This connection is read-only. Change its access mode to create or change a table.';
/** A design of another engine than the connection's. */
const DESIGN_ENGINE_TEXT = 'This change is for another kind of database.';

/** The guard for raw fragments: the plan is not the one statement the builder makes. */
function designCommandText(command: string): string {
  return `The change does not make one ${command} statement. Check the types and expressions.`;
}

/**
 * The actions that can run long: an index build, a skip index's build and the maintenance rows.
 * They get the maintenance time limit, as a draft's command outside a transaction does,
 * because a CREATE INDEX CONCURRENTLY cut at the query limit leaves an INVALID index.
 */
const LONG_ACTIONS: ReadonlySet<TableDesignAction> = new Set([
  'create-index',
  'materialize-index',
  'analyze',
  'vacuum',
  'optimize'
]);

/** The log row's action of a design. */
const ACTIVITY_ACTIONS: Record<TableDesignAction, 'create' | 'index' | 'other'> = {
  'create-table': 'create',
  'add-column': 'other',
  'create-index': 'index',
  'materialize-index': 'index',
  analyze: 'other',
  vacuum: 'other',
  optimize: 'other'
};

/** The answer of a design's run: its outcome, the server's text and its notices. */
export interface SqlDesignAnswer {
  operationId: string;
  status: 'success' | 'error' | 'cancelled' | 'unknown' | 'rejected';
  message?: string;
  /** The server's notices, such as the INVALID index a stopped CONCURRENTLY build left. */
  notices?: string[];
}

const designInput = z.strictObject({
  connectionId: z.string().min(1),
  design: tableDesignSchema
});

const designExecuteInput = designInput.extend({
  operationId: z.string().min(1).max(200),
  writeReviewToken: z.string().uuid()
});

/** The database and schema a design's request runs in. SQLite has one file, `main`. */
function placeOf(target: DesignTarget): { database: string; schema: string | null } {
  if (target.providerId === 'postgresql') {
    return { database: target.database, schema: target.schema };
  }
  if (target.providerId === 'clickhouse') return { database: target.database, schema: null };
  return { database: 'main', schema: null };
}

export function designProcedures(deps: ProviderTabsDeps) {
  const guards = providerTabGuards(deps);

  /** The checks of both calls, in order. */
  async function plannedDesign(input: z.infer<typeof designInput>) {
    const design: TableDesign = input.design;
    const adapter = await guards.requireSqlProfile(input.connectionId);
    const run: SqlRun = adapter.run ?? noRun(adapter);
    if (design.target.providerId !== adapter.providerId) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: DESIGN_ENGINE_TEXT });
    }
    const built = designStatement(design);
    if (!built.ok) {
      const first = built.problems[0];
      throw new TRPCError({ code: 'BAD_REQUEST', message: first?.message ?? 'Check the fields.' });
    }
    const plan = await planOneStatement(guards, run, built.text, 'all');
    if (!designCommandMatches(design.target.providerId, plan.facts.command, built.command)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: designCommandText(built.command) });
    }
    const profile = await writableProfile(run, input.connectionId, DESIGN_READ_ONLY_TEXT);
    try {
      await adapter.actions?.designPrecheck?.(input.connectionId);
    } catch (error) {
      if (error instanceof SqlTreeActionRefusal) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    }
    const place = placeOf(design.target);
    // The text digest binds the statement; the subject binds the action and the whole design.
    const subject = `${design.action}:${sha256Hex(JSON.stringify(design))}`;
    return { run, plan, profile, place, subject, design };
  }

  /** The run of a design, after the route expects it. */
  async function runDesign(input: z.infer<typeof designExecuteInput>): Promise<SqlDesignAnswer> {
    const { run, plan, profile, place, subject, design } = await plannedDesign(input);
    // A Stop while the route planned the design: nothing went to the server.
    if (deps.earlyStops?.has(input.operationId)) {
      return { operationId: input.operationId, status: 'cancelled' };
    }
    try {
      requireWriteReview(
        deps.writeReviews,
        input.writeReviewToken,
        actionBindingOf(subject, plan, place, profile)
      );
    } catch (error) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: ACTION_REVIEW_INVALID_TEXT,
        cause: error
      });
    }
    const queryTimeoutMs = profile.target.config.queryTimeoutMs;
    const long = plan.facts.noTransaction === true || LONG_ACTIONS.has(design.action);
    const outcome = await run
      .run({
        operationId: input.operationId,
        profile,
        configRevision: profile.target.revision,
        request: {
          version: 1,
          providerId: profile.providerId,
          kind: 'sql',
          database: place.database,
          schema: place.schema,
          text: plan.text,
          parameters: []
        },
        origin: 'user',
        owner: { kind: 'user' },
        authorization: { kind: 'user' },
        policy: run.policyOf(plan, 'user', undefined, true),
        executionOptions: {
          resultLimit: profile.target.config.resultCap,
          timeoutMs: long ? Math.max(SQL_MAINTENANCE_MS, queryTimeoutMs) : queryTimeoutMs
        },
        publication: 'query-result',
        activity: {
          category: 'administration',
          action: ACTIVITY_ACTIONS[design.action],
          source: 'sidebar'
        }
      })
      .catch(runErrorToTRPC);
    if (outcome.state === 'rejected') {
      throw new TRPCError({ code: 'FORBIDDEN', message: outcome.message });
    }
    const result = outcome.result;
    const error =
      result?.status === 'error' || result?.status === 'unknown' ? result.error : undefined;
    const notices = (result?.notices ?? []).map((notice) => notice.message);
    return {
      operationId: outcome.operationId,
      status: outcome.status,
      ...(error ? { message: error.message } : {}),
      ...(notices.length > 0 ? { notices } : {})
    };
  }

  return {
    /** The statement and the review the confirm shows, with its token. Nothing runs. */
    prepareDesign: procedure
      .input(designInput)
      .mutation(async ({ input }): Promise<SqlWriteReview> => {
        const { run, plan, profile, place, subject } = await plannedDesign(input);
        if (!deps.writeReviews) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: ACTION_UNAVAILABLE_TEXT });
        }
        const { token, expiresAt } = deps.writeReviews.prepare(
          actionBindingOf(subject, plan, place, profile)
        );
        const reasons = run.reasons(plan);
        return {
          token,
          expiresAt,
          text: plan.text,
          command: plan.facts.command,
          statementClass: plan.facts.statementClass === 'ddl' ? 'ddl' : 'dml',
          reasons: reasons.map((reason) => reason.code),
          reasonLabels: reasons.map((reason) => reason.label),
          writeProtected: profile.writeProtection,
          connectionName: profile.name,
          database: place.database,
          schema: place.schema
        };
      }),

    /**
     * Stop a design's run: a run that registered stops, and a run the route still plans stops
     * before it goes out. False for an unknown or ended run.
     */
    stopDesign: procedure
      .input(z.strictObject({ operationId: z.string().min(1).max(200) }))
      .mutation(({ input }) => ({ stopped: deps.stopRun?.(input.operationId) ?? false })),

    /**
     * The design, with the token `prepareDesign` issued: the same statement runs once. The route
     * expects its run while it plans it, so a Stop in that time is kept. Over a slow link the
     * plan and the server check take time, and a Stop would otherwise find no run.
     */
    executeDesign: procedure
      .input(designExecuteInput)
      .mutation(async ({ input }): Promise<SqlDesignAnswer> => {
        deps.earlyStops?.expect(input.operationId);
        try {
          return await runDesign(input);
        } finally {
          // A Stop after the route ended finds nothing to keep.
          deps.earlyStops?.take(input.operationId);
        }
      })
  };
}
