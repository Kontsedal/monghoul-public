/**
 * The checks a tree action and a table dialog's design share, in one order: the plan of the one
 * statement (writes pass), the profile, a runtime with the engine's run and review tokens, a
 * profile that may write. Each failure is the TRPC error the renderer shows.
 */
import { TRPCError } from '@trpc/server';
import {
  SqlSelectionError,
  StaleProfileRevisionError,
  StatementNotSupportedError
} from '../../providers/providerUnavailable';
import type { SqlRun } from '../../providers/sql/run/sqlProviders';
import type { providerTabGuards } from '../providerTabs/providerTabsShared';

/** An engine whose run, or whose review tokens, this runtime does not have. */
export const ACTION_UNAVAILABLE_TEXT = 'This action is not available here.';
export { ACTION_REVIEW_INVALID_TEXT } from '@shared/providers/sql/sqlTreeAction';

type Guards = ReturnType<typeof providerTabGuards>;

/**
 * The plan of `text` as one statement, with writes allowed. Two statements are refused. A table
 * dialog passes `maintenance: 'all'`: VACUUM and CREATE INDEX CONCURRENTLY are the user's own
 * action there, with the statement in view, as in a draft. A tree action passes none.
 */
export async function planOneStatement(
  guards: Guards,
  run: SqlRun,
  text: string,
  maintenance?: 'all'
) {
  try {
    return await guards.parsed(() =>
      run.plan(
        text,
        { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
        { explain: false, parameters: [], writes: true, ...(maintenance ? { maintenance } : {}) }
      )
    );
  } catch (error) {
    if (error instanceof SqlSelectionError || error instanceof StatementNotSupportedError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
    }
    throw error;
  }
}

/**
 * The profile of a write from the tree: refused when its revision is stale, or when its access
 * mode is read-only (`readOnlyText`).
 */
export async function writableProfile(run: SqlRun, connectionId: string, readOnlyText: string) {
  const profile = await run.profile(connectionId).catch((error: unknown) => {
    if (error instanceof StaleProfileRevisionError) {
      throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
    }
    throw error;
  });
  if (profile.target.config.accessMode === 'read-only') {
    throw new TRPCError({ code: 'FORBIDDEN', message: readOnlyText });
  }
  return profile;
}
