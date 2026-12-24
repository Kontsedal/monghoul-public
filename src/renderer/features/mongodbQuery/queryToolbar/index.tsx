/**
 * The query toolbar's mount point. It attaches to the query member's `queryToolbar` child
 * (`useTabMember(tabId)`). Only the active tab renders a toolbar view, but every open tab's child
 * controller persists, so state survives a tab switch and a panel move; the record arrives as a
 * handed-down signal, so the toolbar and editor share one subscription. `member` is `null` before
 * the collection member exists; the `Bound` split keeps the bridge's hooks unconditional.
 */
import { useValue } from '@kontsedal/olas-react';
import type { QueryTabApi } from '@renderer/features/mongodbQuery/queryTab.controller';
import type { QueryToolbarApi } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { useQueryToolbarBridge } from './queryToolbar.bridge';
import { QueryToolbarView } from './queryToolbar.view';

interface QueryToolbarProps {
  tabId: string;
  className?: string;
}

export const QueryToolbar = ({ tabId, className = '' }: QueryToolbarProps) => {
  const member = useTabMember<QueryTabApi>(tabId);
  if (member === null) return null;
  return <QueryToolbarGate member={member} className={className} />;
};

/**
 * No toolbar for a tab a newer version saved: it cannot run, and a
 * target change would be a write the repository refuses. The tab view shows the notice instead.
 */
function QueryToolbarGate({ member, className }: { member: QueryTabApi; className: string }) {
  const record = useValue(member.queryTab);
  if (record?.payloadUnavailable) return null;
  return <QueryToolbarBound api={member.queryToolbar} className={className} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function QueryToolbarBound({ api, className }: { api: QueryToolbarApi; className: string }) {
  const controller = useQueryToolbarBridge(api);
  const connectionId = useValue(api.connectionId);
  const dbName = useValue(api.dbName);
  return (
    <QueryToolbarView
      controller={controller}
      connectionId={connectionId}
      dbName={dbName}
      className={className}
    />
  );
}
