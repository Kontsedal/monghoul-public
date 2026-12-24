/**
 * The write actions of a SQL tree row: Drop of a table, a view, a materialized view or a schema,
 * Clear All Rows, and Rename. `prepare` builds the statement from the action and the locator,
 * plans it with the draft's validator, refuses a read-only profile and a build with no SQL write,
 * and answers the review MongoDB's confirm shows with a single-use token.
 * `execute` builds and plans the same statement again, consumes the token against the same binding
 * and runs the write through the run coordinator with no tab: one receipt, one `administration`
 * log row from the sidebar, and the catalog's events. The renderer never sends SQL.
 */
import type { SqlTreeActionAnswer, SqlTreeActionTarget } from '@shared/providers/sql/sqlTreeAction';
import { SqlTreeActionRefusal } from '@shared/providers/sql/sqlTreeAction';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { SqlProviderAdapter, SqlRun } from '../../providers/sql/run/sqlProviders';
import { procedure, router } from '../../trpc';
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
import { designProcedures } from './providerDesignActions';

export { ACTION_REVIEW_INVALID_TEXT, ACTION_UNAVAILABLE_TEXT };
/** A tree action on a read-only profile: refused before any confirm. */
export const ACTION_READ_ONLY_TEXT =
  'This connection is read-only. Change its access mode to drop, clear or rename an object.';

const targetInput = z.strictObject({
  connectionId: z.string().min(1),
  action: z.enum(['truncate', 'drop', 'rename']),
  locator: z.unknown(),
  /** A rename's new name; the adapter checks it. */
  newName: z.string().max(256).optional()
});

const executeInput = targetInput.extend({
  operationId: z.string().min(1).max(200),
  /**
   * The token from `prepare`. A drop or a clear is destructive; a rename asks the user
   * only on a write-protected profile, but runs only with a token too.
   */
  writeReviewToken: z.string().uuid()
});

/** The log row's identity of a tree action; a relation's rename names its new name. */
function activityOf(input: z.infer<typeof targetInput>, kind: SqlTreeActionTarget['kind']) {
  const action: 'drop' | 'rename' | 'other' = input.action === 'truncate' ? 'other' : input.action;
  return {
    category: 'administration' as const,
    action,
    source: 'sidebar' as const,
    // `renamedTo` holds a database or a collection: a schema's new name stays in the command.
    ...(action === 'rename' && kind !== 'schema' && input.newName !== undefined
      ? {
          renamedTo:
            kind === 'database' ? { database: input.newName } : { collection: input.newName }
        }
      : {})
  };
}

export function createProviderActionsRouter(deps: ProviderTabsDeps) {
  const guards = providerTabGuards(deps);

  /**
   * The checks `prepare` and `execute` share, in order: a SQL profile this build runs, the
   * engine's tree actions, the statement of the pair, its plan (writes pass), the profile, a
   * build that runs writes, a profile that may write.
   */
  async function plannedAction(input: z.infer<typeof targetInput>) {
    const adapter: SqlProviderAdapter = await guards.requireSqlProfile(input.connectionId);
    const run: SqlRun = adapter.run ?? noRun(adapter);
    if (!adapter.actions) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: `${adapter.displayName} has no tree actions in this build.`
      });
    }
    let target: SqlTreeActionTarget;
    try {
      target = adapter.actions.target(input.action, input.locator, input.newName);
    } catch (error) {
      if (error instanceof SqlTreeActionRefusal) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    }
    const plan = await planOneStatement(guards, run, target.text);
    const profile = await writableProfile(run, input.connectionId, ACTION_READ_ONLY_TEXT);
    // The engine's server check, at prepare and again at execute.
    try {
      await adapter.actions.precheck?.(input.connectionId, input.action, input.locator);
    } catch (error) {
      if (error instanceof SqlTreeActionRefusal) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    }
    return { run, target, plan, profile };
  }

  return router({
    // The table dialogs' designs: their own input, the same checks and token flow.
    ...designProcedures(deps),
    /** The statement and the review MongoDB's confirm shows, with its token. Nothing runs. */
    prepare: procedure.input(targetInput).mutation(async ({ input }): Promise<SqlWriteReview> => {
      const { run, target, plan, profile } = await plannedAction(input);
      if (!deps.writeReviews) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: ACTION_UNAVAILABLE_TEXT });
      }
      const { token, expiresAt } = deps.writeReviews.prepare(
        actionBindingOf(target.subject, plan, target, profile)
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
        database: target.database,
        schema: target.schema
      };
    }),

    /**
     * The action, with the token `prepare` issued: the same statement, built again, runs once
     * through the coordinator. The token is spent before the run, so a second call asks for a new
     * review.
     */
    execute: procedure
      .input(executeInput)
      .mutation(async ({ input }): Promise<SqlTreeActionAnswer> => {
        const { run, target, plan, profile } = await plannedAction(input);
        try {
          requireWriteReview(
            deps.writeReviews,
            input.writeReviewToken,
            actionBindingOf(target.subject, plan, target, profile)
          );
        } catch (error) {
          // The tree has no Run: the draft's "run it again" text would point nowhere.
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: ACTION_REVIEW_INVALID_TEXT,
            cause: error
          });
        }
        const outcome = await run
          .run({
            operationId: input.operationId,
            profile,
            configRevision: profile.target.revision,
            request: {
              version: 1,
              providerId: profile.providerId,
              kind: 'sql',
              database: target.database,
              schema: target.schema,
              text: plan.text,
              parameters: []
            },
            origin: 'user',
            owner: { kind: 'user' },
            authorization: { kind: 'user' },
            policy: run.policyOf(plan, 'user', undefined, true),
            executionOptions: {
              resultLimit: profile.target.config.resultCap,
              timeoutMs: profile.target.config.queryTimeoutMs
            },
            publication: 'query-result',
            activity: activityOf(input, target.kind)
          })
          .catch(runErrorToTRPC);
        if (outcome.state === 'rejected') {
          throw new TRPCError({ code: 'FORBIDDEN', message: outcome.message });
        }
        // An unknown outcome carries its text too: a ClickHouse write that may have changed data
        // says why.
        const result = outcome.result;
        const error =
          result?.status === 'error' || result?.status === 'unknown' ? result.error : undefined;
        return {
          operationId: outcome.operationId,
          status: outcome.status,
          ...(error ? { message: error.message } : {})
        };
      })
  });
}
