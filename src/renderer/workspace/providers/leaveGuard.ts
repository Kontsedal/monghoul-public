/**
 * The leave guard of a tab. A tab leaves its window (a close, a detach, a reattach, a closed
 * detached window) only after the window's save lanes hold nothing unsaved for it. A save that
 * fails or meets another text keeps the tab where it is, keeps the text, and toasts `failure`
 * with the reason.
 *
 * The guard flushes the save lanes and the console lane, so a console's last text saves before
 * its tab leaves. A tab with pending grid edits also asks to discard them first
 * (`pendingEdits.ts`): `action` names the move in the question; a clone, which keeps the source
 * tab, passes none.
 */
import type { AppDeps } from '@renderer/platform/deps';
import { OPEN_TRANSACTION_QUESTION, openSessions } from './openSessions';

export type LeaveDeps = Pick<AppDeps, 'commands' | 'toast' | 'confirm'>;

/** Whether the tab's pending grid edits let `action` go on (a discard, or none). */
function editsAllow(deps: LeaveDeps, tabId: string, action: string): Promise<boolean> {
  return deps.commands.pendingEdits().guard(
    tabId,
    {
      confirm: (options) => deps.confirm.ask(options),
      toastError: (message, detail) => deps.toast.error(message, { detail })
    },
    action
  );
}

/**
 * Whether the tab's open transaction lets a close go on: a transaction that wrote asks
 * Roll back (the default), Commit or Cancel; one with no write, a move and a clone ask nothing.
 */
async function sessionAllows(deps: LeaveDeps, tabId: string, action: string): Promise<boolean> {
  if (!action.startsWith('Closing')) return true;
  const session = openSessions.get(tabId);
  if (!session?.wrote()) return true;
  let commit = false;
  const rollback = await deps.confirm.ask({
    title: OPEN_TRANSACTION_QUESTION.title,
    message: OPEN_TRANSACTION_QUESTION.message,
    confirmLabel: OPEN_TRANSACTION_QUESTION.rollback,
    tertiaryLabel: OPEN_TRANSACTION_QUESTION.commit,
    onTertiary: () => {
      commit = true;
    },
    variant: 'danger'
  });
  if (commit) return session.commit();
  if (rollback) return session.rollback();
  return false;
}

export async function lanesSaved(
  deps: LeaveDeps,
  tabId: string,
  failure: string,
  action?: string
): Promise<boolean> {
  try {
    await deps.commands.saveLanes().flush(tabId);
    await deps.commands.consoleLane().flush(tabId);
  } catch (error) {
    deps.toast.error(failure, { detail: error instanceof Error ? error.message : String(error) });
    return false;
  }
  if (action === undefined) return true;
  return (await editsAllow(deps, tabId, action)) && (await sessionAllows(deps, tabId, action));
}

/**
 * Guard several tabs at once. Answers the tabs that may leave; the others stay, with one toast
 * that names how many stayed.
 */
export async function lanesSavedFor(
  deps: LeaveDeps,
  tabIds: readonly string[],
  failure: (stayed: number) => string
): Promise<string[]> {
  const lanes = deps.commands.saveLanes();
  const consoles = deps.commands.consoleLane();
  const outcomes = await Promise.allSettled(
    tabIds.map((tabId) => Promise.all([lanes.flush(tabId), consoles.flush(tabId)]))
  );
  const leaving: string[] = [];
  let firstReason: unknown;
  let stayed = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') leaving.push(tabIds[index]!);
    else {
      stayed += 1;
      firstReason ??= outcome.reason;
    }
  });
  if (stayed > 0) {
    deps.toast.error(failure(stayed), {
      detail: firstReason instanceof Error ? firstReason.message : String(firstReason)
    });
  }
  // A tab with pending grid edits asks, one tab at a time.
  const allowed: string[] = [];
  for (const tabId of leaving) {
    if (
      (await editsAllow(deps, tabId, 'Closing the tab')) &&
      (await sessionAllows(deps, tabId, 'Closing the tab'))
    ) {
      allowed.push(tabId);
    }
  }
  return allowed;
}
