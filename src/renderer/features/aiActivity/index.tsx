/**
 * The AI Activity drawer's mount point. It attaches: `approvalPresence.tsx` always renders and
 * calls `ensureMcpActivity()` first, and this uses the same `useState(() => …)` shape so mount
 * order does not matter. `app.view.tsx` always mounts it; the `Drawer` shell renders `null` while
 * shut, and the open state lives in `DrawerContext` (`deps.drawer`).
 */
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useCommand } from '@renderer/keybindings/useKeybindings';
import { useState } from 'react';
import { useMcpActivityDrawerBridge } from './mcpActivityDrawer.bridge';
import { McpActivityDrawerView } from './mcpActivityDrawer.view';

/** The persistent child's api, derived from the root accessor (no controller import). */
type McpActivityApi = ReturnType<AppApi['ensureMcpActivity']>;

export function McpActivityDrawer(): React.JSX.Element {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureMcpActivity());
  return <McpActivityDrawerBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function McpActivityDrawerBound({ api }: { api: McpActivityApi }) {
  const controller = useMcpActivityDrawerBridge(api);

  /**
   * The keyboard way in: the chord opens the panel on its first waiting row, and declines (returns
   * `false`) when nothing waits, so the key stays free. But "nothing waits" differs from "not
   * loaded yet": a restored approval emits no arrival event, so the chord is the one way to reach
   * it, and it must not refuse during the first `mcp.listPendingApprovals` read. While loading, it
   * opens the drawer with no focus and consumes itself; the approval appears when the list arrives.
   */
  useCommand('mcp.focusApprovals', () => {
    const first = controller.pending[0];
    if (first) {
      api.openDrawer(first.approval.id);
      return undefined;
    }
    if (controller.isQueueLoading) {
      api.openDrawer();
      return undefined;
    }
    return false;
  });

  return <McpActivityDrawerView controller={controller} />;
}
