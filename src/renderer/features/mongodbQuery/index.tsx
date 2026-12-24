/**
 * The query tab's mount point. It attaches to the member the root's `ctx.collection(tabs)` owns
 * (`useTabMember<QueryTabApi>(tabId)`), so a cross-panel move remounts this view onto the same
 * member and its state survives; `TabPanel` keeps it mounted for the tab's life in
 * `stableContentTabs`. `initialActive` comes from the collection factory, and `isActive` is pushed
 * in by the bridge. `api` is `null` until the member exists; the `Bound` split keeps the bridge's
 * hooks unconditional.
 */

import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { useQueryTabBridge } from './queryTab.bridge';
import { QueryTabView } from './queryTab.view';

export const Executor = ({ tabId, isActive }: { tabId: string; isActive?: boolean }) => {
  const api = useTabMember<QueryTabApi>(tabId);
  if (api === null) return null;
  return <QueryTabBound api={api} tabId={tabId} isActive={isActive} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function QueryTabBound({
  api,
  tabId,
  isActive
}: {
  api: QueryTabApi;
  tabId: string;
  isActive?: boolean;
}) {
  const controller = useQueryTabBridge(api, { tabId, isActive });
  return <QueryTabView controller={controller} tabId={tabId} />;
}

export default Executor;
