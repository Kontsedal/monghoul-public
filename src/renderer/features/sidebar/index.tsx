/**
 * The sidebar's mount point. The view mounts only while the sidebar is visible, but the controller
 * is a persistent `ctx.attach` child of the root (`app.ensureSidebar()`, synchronous). Hiding
 * suspends it: the 30s status poll stops while its bus listeners stay, so `query.refreshCollection`
 * works while hidden. The `Bound` split keeps the bridge's hooks unconditional; the narrow chevron
 * swaps only the view.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import type { SidebarApi } from '@renderer/features/sidebar/sidebar.controller';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useState } from 'react';
import { MdChevronRight } from 'react-icons/md';
import { useSidebarBridge } from './sidebar.bridge';
import { SidebarView } from './sidebar.view';

const SIDEBAR_NARROW_BREAKPOINT = 120;

export function Sidebar() {
  const app = useRoot<AppApi>();
  // Attach to the persistent Sidebar child (constructed on first show, then reused).
  // `useState` initializer runs once per mount and is idempotent under StrictMode.
  const [api] = useState(() => app.ensureSidebar());
  return <SidebarBound api={api} />;
}

function SidebarBound({ api }: { api: SidebarApi }) {
  const controller = useSidebarBridge(api);
  const { isSmall: isNarrow, containerRef } = useContainerWidth(SIDEBAR_NARROW_BREAKPOINT);

  return (
    <div ref={containerRef} style={{ height: '100%' }}>
      {isNarrow ? (
        <div
          className="flex items-center justify-center h-full"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          <MdChevronRight size={16} />
        </div>
      ) : (
        <SidebarView controller={controller} />
      )}
    </div>
  );
}
