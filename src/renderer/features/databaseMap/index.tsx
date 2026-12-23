/**
 * The Database Map tab's mount point. It ATTACHES to the collection-owned
 * `databaseMapController` via `useTabMember<DatabaseMapApi>(tabId)`.
 *
 * `api` is `null` until the member is in the collection, so nothing paints in between; the `Bound`
 * split keeps the bridge's hooks out of that conditional.
 */

import type { DatabaseMapApi } from '@renderer/features/databaseMap/databaseMap.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { useDatabaseMapBridge } from './databaseMap.bridge';
import { DatabaseMapView } from './databaseMap.view';

interface DatabaseMapProps {
  tabId: string;
  isActive?: boolean;
}

function DatabaseMap({ tabId, isActive }: DatabaseMapProps) {
  const api = useTabMember<DatabaseMapApi>(tabId);
  if (api === null) return null;
  return <DatabaseMapBound api={api} isActive={isActive} />;
}

function DatabaseMapBound({ api, isActive }: { api: DatabaseMapApi; isActive?: boolean }) {
  const controller = useDatabaseMapBridge(api, { isActive });
  return <DatabaseMapView controller={controller} />;
}

export default DatabaseMap;
