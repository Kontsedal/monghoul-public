/**
 * The cluster-monitor tab's mount point. It attaches to the collection-owned member
 * (`useTabMember<ClusterMonitorApi>(tabId)`), so a cross-panel move keeps its history buffer,
 * elapsed timer and poll interval. `api` is `null` until the member exists; the `Bound` split keeps
 * the bridge's hooks out of that conditional. `SlowQueries` has its own wrapper in
 * `slowQueries.tsx`, because importing it from here into the view would make a cycle.
 */

import type { ClusterMonitorApi } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import type { ClusterMonitorProps } from '@renderer/features/clusterMonitor/clusterMonitor.types';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { useClusterMonitorBridge } from './clusterMonitor.bridge';
import { ClusterMonitorView } from './clusterMonitor.view';

export function ClusterMonitor({ tabId, isActive }: ClusterMonitorProps) {
  const api = useTabMember<ClusterMonitorApi>(tabId);

  if (api === null) return null;
  return <ClusterMonitorBound api={api} tabId={tabId} isActive={isActive} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ClusterMonitorBound({
  api,
  tabId,
  isActive
}: {
  api: ClusterMonitorApi;
  tabId: string;
  isActive?: boolean;
}) {
  const controller = useClusterMonitorBridge(api, { tabId, isActive });
  return <ClusterMonitorView controller={controller} />;
}

export default ClusterMonitor;
