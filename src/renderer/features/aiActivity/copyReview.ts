/**
 * `Copy to new query` of a review that ended with nothing run: the tab's query as this window
 * shows it, in a new tab of the user's own, on the same connection, database and schema. The new
 * tab is a plain user query: it carries no approval and runs only when the user runs it. The
 * review's tab stays as it is.
 *
 * Both engines, one action: a MongoDB tab copies its code, and a SQL draft copies its request
 * with the text and the values this window shows. The text is copied as it is, with no format,
 * as a clone keeps its text.
 */

import { errorMessage } from '@renderer/data/mutations';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { AppDeps } from '@renderer/platform/deps';

/** The copy's title: the clone's shape (`tabLifecycle.ts`, `cloneTab`). */
const copyTitle = (title: string) => `${title} (copy)`;

/** Opens the copy; false when the tab could not be read or the copy was not made. */
export async function copyReviewToNewQuery(
  deps: Pick<AppDeps, 'trpc' | 'toast' | 'editorBuffer' | 'commands'>,
  tabId: string
): Promise<boolean> {
  const record = await readTab(deps, tabId);
  // The live buffer first: the user may have edited the assistant's query before it ended.
  const code = deps.editorBuffer.getCode(tabId);
  try {
    if (record?.type === 'query' && !record.payloadUnavailable) {
      await deps.trpc.tab.addQuery.mutate({
        connectionId: record.connectionId,
        dbName: record.dbName,
        code: code ?? record.code,
        title: copyTitle(record.title),
        insertAfterTabId: tabId,
        ...(record.readPreference ? { readPreference: record.readPreference } : {})
      });
      return true;
    }
    if (record?.type === 'provider-query' && !record.unavailable) {
      const shown = deps.commands.saveLanes().shownRequest(tabId);
      await deps.trpc.providerTabs.create.mutate({
        connectionId: record.connectionId,
        title: copyTitle(record.title),
        request: {
          ...record.request,
          text: code ?? shown?.text ?? record.request.text,
          parameters: shown?.parameters ?? record.request.parameters
        }
      });
      return true;
    }
  } catch (error) {
    deps.toast.error('The query could not be copied', {
      detail: errorMessage(error, 'Unknown error')
    });
    return false;
  }
  deps.toast.error('The query could not be copied', {
    detail: 'Its tab could not be read. Copy the text from the editor instead.'
  });
  return false;
}

async function readTab(deps: Pick<AppDeps, 'trpc'>, tabId: string) {
  const cached = bindFor(deps.trpc, tabGetQuery).peek(tabId);
  if (cached) return cached;
  try {
    return await deps.trpc.tab.get.query({ id: tabId });
  } catch {
    return null;
  }
}
