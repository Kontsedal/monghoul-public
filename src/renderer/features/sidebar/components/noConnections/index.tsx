/**
 * The Sidebar's empty state. It attaches: `sidebarController` owns it as a 0-or-1 `ctx.collection`
 * on `hasConnections`, the value `sidebar.view.tsx` branches on, so it is built when the list
 * empties and disposed (with its five optimistic overrides) when a connection lands. The api is a
 * prop, not `useRoot().ensureSidebar()`, so a child cannot construct its parent (its bridge test
 * shows why). `api` is never `null` while this renders: both read the same computed.
 */

import type { NoConnectionsApi } from '@renderer/features/sidebar/sidebar.types';
import { useNoConnectionsBridge } from './noConnections.bridge';
import { NoConnectionsView } from './noConnections.view';

export function NoConnections({
  api,
  onAddConnection
}: {
  api: NoConnectionsApi | null;
  onAddConnection: () => void;
}) {
  if (api === null) return null;
  return <NoConnectionsBound api={api} onAddConnection={onAddConnection} />;
}

/** Split out so the bridge's hooks are never called conditionally past the guard. */
function NoConnectionsBound({
  api,
  onAddConnection
}: {
  api: NoConnectionsApi;
  onAddConnection: () => void;
}) {
  const controller = useNoConnectionsBridge(api, onAddConnection);
  return <NoConnectionsView controller={controller} />;
}
