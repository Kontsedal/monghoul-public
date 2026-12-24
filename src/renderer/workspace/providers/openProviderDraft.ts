/**
 * Browse: open a relation's SELECT draft. Each open makes a new draft, as a MongoDB collection
 * opens a new query tab each time: an open draft of the same relation is not reused.
 * `providerTabs.create` describes the relation once and
 * runs nothing; the new draft runs once when it shows. Then the draft's editor takes the
 * focus, now or when it mounts. A ClickHouse object opens its draft the same way.
 */

import type { AppDeps } from '@renderer/platform/deps';
import { markTabAsFreshlyCreated } from '@renderer/utils/freshTabs';
import type { DraftSourceLocator } from '@shared/providers/providerTab';

export async function openProviderDraft(
  deps: Pick<AppDeps, 'trpc' | 'toast' | 'editorBuffer'>,
  connectionId: string,
  relation: DraftSourceLocator,
  /**
   * A detached window's palette opens the draft in the main window: the sidecar's
   * push tells the main window to run it, because a mark here stays in this webview.
   */
  options: { inMainWindow?: boolean } = {}
): Promise<string | null> {
  try {
    // The SELECT is formatted before the tab exists, so the run on open runs that text.
    const { id: tabId } = await deps.trpc.providerTabs.create.mutate({
      connectionId,
      browse: relation,
      format: true,
      ...(options.inMainWindow ? { autorun: true as const } : {})
    });
    // A new Browse draft runs once when it shows, as a MongoDB tab from the tree.
    if (!options.inMainWindow) markTabAsFreshlyCreated(tabId);
    deps.editorBuffer.requestFocus(tabId);
    return tabId;
  } catch (error) {
    deps.toast.error('Could not open the query', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

/**
 * The palette's Mod+Enter on a table or a view: the same SELECT
 * draft as Browse, which runs nothing. It is Browse's call without the fresh mark, so the draft
 * waits for the user's Run.
 */
export async function openSqlDraft(
  deps: Pick<AppDeps, 'trpc' | 'toast' | 'editorBuffer'>,
  connectionId: string,
  relation: DraftSourceLocator
): Promise<string | null> {
  try {
    const { id: tabId } = await deps.trpc.providerTabs.create.mutate({
      connectionId,
      browse: relation,
      format: true
    });
    deps.editorBuffer.requestFocus(tabId);
    return tabId;
  } catch (error) {
    deps.toast.error('Could not open the query', {
      detail: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}
