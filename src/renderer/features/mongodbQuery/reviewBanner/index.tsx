/**
 * The review banner's mount point, the third face of `mcpActivityController`. It attaches under
 * both roots (both expose `ensureMcpActivity()`, and detached windows render query tabs too), so
 * the root is typed structurally, not as `AppApi`, as in `features/footer/components/zoom/useZoom.ts`. `QueryTabView` mounts
 * it for every query tab, and it renders `null` unless the tab has a pending approval or an
 * undismissed expiry note.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { MCPActivityApi } from '@renderer/features/aiActivity/mcpActivity.controller';
import { useState } from 'react';
import { useReviewBannerBridge } from './reviewBanner.bridge';
import { ReviewBannerView } from './reviewBanner.view';

/** Both roots expose this accessor; nothing here cares which one built the tree. */
interface McpActivityRoot {
  ensureMcpActivity: () => MCPActivityApi;
}

export function ReviewBanner({
  tabId,
  kind = 'query',
  edited = false
}: {
  tabId: string;
  /** A Redis console's banner has no copy. */
  kind?: 'query' | 'redis-console';
  /** A Redis console's own word on an edit: its card's preview is redacted. */
  edited?: boolean;
}): React.JSX.Element {
  const root = useRoot<McpActivityRoot>();
  const [api] = useState(() => root.ensureMcpActivity());
  return <ReviewBannerBound api={api} tabId={tabId} kind={kind} edited={edited} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ReviewBannerBound({
  api,
  tabId,
  kind,
  edited
}: {
  api: MCPActivityApi;
  tabId: string;
  kind: 'query' | 'redis-console';
  edited: boolean;
}) {
  const controller = useReviewBannerBridge(api, tabId, kind, edited);
  return <ReviewBannerView controller={controller} />;
}
