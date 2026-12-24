/**
 * A tab's open transaction: the window opens one, reads its
 * state, commits it and rolls it back. While it is open, the tab's Run runs in it
 * (`providerTabsRun.ts`). Only the user's routes reach a session: MCP's `query_execute` runs
 * outside it, and an assistant's draft cannot open one.
 */
import {
  SQL_SESSION_ERROR_CODES,
  type SqlSessionCommitAnswer,
  type SqlSessionSnapshot
} from '@shared/providers/sql/sqlSession';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { StaleProfileRevisionError } from '../../providers/providerUnavailable';
import type { SqlProviderAdapter, SqlRunSession } from '../../providers/sql/run/sqlProviders';
import { procedure } from '../../trpc';
import type { ProviderTabGuards } from './providerTabsShared';

const tabInput = z.strictObject({ tabId: z.string().min(1) });

/** The refusal of a database or connection change while the tab's transaction is open. */
export const SESSION_MOVE_TEXT =
  "Commit or roll back the tab's open transaction before you change its connection or database.";

/** Auto-commit while the tab's transaction is open. */
const AUTO_WAITS_TEXT = 'Commit or roll back the open transaction first.';

/** The refusal of a session on an engine with none. */
export const NO_SESSION_ENGINE_TEXT = 'This database type has no Manual-commit transactions.';

/** The refusal of a session in an assistant's draft. */
export const NO_SESSION_FOR_ASSISTANT_TEXT =
  "An AI assistant's draft runs each statement on its own: open a new draft to use a transaction.";

/** A session refusal as the route's error. */
export function sessionError(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  if (error instanceof Error && SQL_SESSION_ERROR_CODES.some((known) => known === code)) {
    throw new TRPCError({
      code: code === 'SESSION_NONE' ? 'BAD_REQUEST' : 'CONFLICT',
      message: error.message,
      cause: error
    });
  }
  if (error instanceof StaleProfileRevisionError) {
    throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
  }
  throw error;
}

export function providerTabSessionProcedures(guards: ProviderTabGuards) {
  /** The tab and its engine's session part. */
  async function sessionOf(tabId: string) {
    const { tab, adapter } = await guards.writableTab(tabId);
    const session: SqlRunSession | undefined = (adapter as SqlProviderAdapter).run?.session;
    const run = (adapter as SqlProviderAdapter).run;
    if (!session || !run)
      throw new TRPCError({ code: 'BAD_REQUEST', message: NO_SESSION_ENGINE_TEXT });
    return { tab, run, session };
  }

  return {
    /** The tab's transaction: open, or none with how the last one ended. */
    sessionState: procedure
      .input(tabInput)
      .query(async ({ input }): Promise<SqlSessionSnapshot> => {
        const { session } = await sessionOf(input.tabId);
        return session.snapshot(input.tabId);
      }),

    /**
     * Opens the tab's transaction on its database: a pinned connection and BEGIN (READ ONLY on a
     * read-only profile). A second one of the tab, and a third of the profile, are refused.
     */
    sessionBegin: procedure
      .input(tabInput)
      .mutation(async ({ input }): Promise<SqlSessionSnapshot> => {
        const { tab, run, session } = await sessionOf(input.tabId);
        if (tab.origin === 'mcp') {
          throw new TRPCError({ code: 'FORBIDDEN', message: NO_SESSION_FOR_ASSISTANT_TEXT });
        }
        try {
          const profile = await run.profile(tab.connectionId);
          await session.begin(tab.id, profile, tab.request.database);
        } catch (error) {
          sessionError(error);
        }
        return session.snapshot(tab.id);
      }),

    /**
     * Commits the tab's transaction, after the final recheck of the profile. A COMMIT with no
     * answer is `unknown`, and nothing runs again. A statement that runs refuses it.
     */
    sessionCommit: procedure
      .input(tabInput)
      .mutation(async ({ input }): Promise<SqlSessionCommitAnswer> => {
        const { tab, run, session } = await sessionOf(input.tabId);
        try {
          const profile = await run.profile(tab.connectionId);
          return await session.commit(tab.id, profile, profile.target.revision);
        } catch (error) {
          sessionError(error);
        }
      }),

    /**
     * The tab's commit mode: Manual commit or Auto-commit, kept by the sidecar.
     * An assistant's draft has no Manual commit, and Auto-commit waits for an open transaction.
     */
    sessionMode: procedure
      .input(z.strictObject({ tabId: z.string().min(1), manual: z.boolean() }))
      .mutation(async ({ input }): Promise<SqlSessionSnapshot> => {
        const { tab, session } = await sessionOf(input.tabId);
        if (input.manual && tab.origin === 'mcp') {
          throw new TRPCError({ code: 'FORBIDDEN', message: NO_SESSION_FOR_ASSISTANT_TEXT });
        }
        if (!input.manual && session.snapshot(tab.id).state === 'open') {
          throw new TRPCError({ code: 'CONFLICT', message: AUTO_WAITS_TEXT });
        }
        session.setManual(tab.id, input.manual);
        return session.snapshot(tab.id);
      }),

    /** Rolls the tab's transaction back. A statement that runs refuses it: stop it first. */
    sessionRollback: procedure
      .input(tabInput)
      .mutation(async ({ input }): Promise<SqlSessionSnapshot> => {
        const { tab, session } = await sessionOf(input.tabId);
        try {
          await session.rollback(tab.id);
        } catch (error) {
          sessionError(error);
        }
        return session.snapshot(tab.id);
      })
  };
}
