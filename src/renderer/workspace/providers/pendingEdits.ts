/**
 * The pending grid edits of a window's tabs.
 * Each SQL draft's grid draft (`providerQuery.mutation.ts`) registers a port here; the leave guard
 * (`leaveGuard.ts`: a close, a detach, a reattach, a closed detached window) and the Run action
 * (`runSubmissions.ts`) ask it before the tab leaves or runs again.
 *
 * A tab with pending edits asks the user: `Discard changes` drops them and lets the action go on;
 * Cancel keeps them and stops the action. While a review or an apply of the draft runs, the action
 * waits: it stops with a toast, because the outcome of an apply must reach its draft.
 */
import type { ConfirmOptions } from '@renderer/platform/services';

/** What a tab's grid draft gives the window. */
export interface PendingEditsPort {
  count(): number;
  /** A review or an apply of the draft runs. */
  busy(): boolean;
  discard(): void;
}

export interface PendingEditsUi {
  confirm(options: ConfirmOptions): Promise<boolean>;
  toastError(message: string, detail: string): void;
}

export interface PendingEdits {
  /** Registers a tab's draft; the disposer forgets it. */
  register(tabId: string, port: PendingEditsPort): () => void;
  /** Whether the tab has pending edits now: with none, an action goes on at once. */
  has(tabId: string): boolean;
  /**
   * Whether `action` may go on for the tab: no pending edit, or the user chose to discard them.
   * `action` names it in the question, such as `Closing the tab`.
   */
  guard(tabId: string, ui: PendingEditsUi, action: string): Promise<boolean>;
  /**
   * The guard's question with the discard left to the caller: `true` with no pending edit, `false`
   * for Cancel, or the discard to run once the action really starts. The Run action discards only
   * after its send started, so a declined write confirm keeps the draft.
   */
  ask(tabId: string, ui: PendingEditsUi, action: string): Promise<boolean | (() => void)>;
}

export function createPendingEdits(): PendingEdits {
  const ports = new Map<string, PendingEditsPort>();
  const ask: PendingEdits['ask'] = async (tabId, ui, action) => {
    const port = ports.get(tabId);
    const count = port?.count() ?? 0;
    if (!port || count === 0) return true;
    if (port.busy()) {
      ui.toastError(
        `${action} waits for the grid changes`,
        'The changes are in review or being applied. Wait until it ends.'
      );
      return false;
    }
    const pending =
      count === 1
        ? '1 grid change that is not applied'
        : `${count} grid changes that are not applied`;
    const ok = await ui.confirm({
      title: 'Pending Grid Changes',
      message: `This tab has ${pending}. ${action} discards ${count === 1 ? 'it' : 'them'}.`,
      confirmLabel: 'Discard Changes',
      cancelLabel: 'Cancel',
      variant: 'danger'
    });
    return ok ? () => port.discard() : false;
  };
  return {
    register(tabId, port) {
      ports.set(tabId, port);
      return () => {
        if (ports.get(tabId) === port) ports.delete(tabId);
      };
    },
    has(tabId) {
      return (ports.get(tabId)?.count() ?? 0) > 0;
    },
    async guard(tabId, ui, action) {
      const answer = await ask(tabId, ui, action);
      if (typeof answer === 'function') answer();
      return answer !== false;
    },
    ask
  };
}
