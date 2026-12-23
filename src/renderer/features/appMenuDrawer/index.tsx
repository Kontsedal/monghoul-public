/**
 * App Menu Drawer — attaches the view to the persistent AppMenuDrawer controller. Hosts About +
 * Preferences + the UI debloater in the docked drawer.
 *
 * ATTACH, not construct: the root owns the controller as a persistent `ctx.attach` child
 * (`app.ensureAppMenuDrawer()`) and this view attaches to it by identity. `app.view.tsx` mounts
 * this unconditionally and the `Drawer` shell inside the view returns `null` while the drawer is
 * closed, so the controller is built once per app session and never disposed. Open/close semantics
 * live in the controller's `deps.drawer.isOpen` reads, not in a mount.
 *
 * `ensureAppMenuDrawer()` returns the api synchronously, so there is no null first frame.
 */

import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useState } from 'react';
import { useAppMenuDrawerBridge } from './appMenuDrawer.bridge';
import { AppMenuDrawerView } from './appMenuDrawer.view';

/** The persistent child's api, derived from the root accessor (no controller import). */
type AppMenuDrawerApi = ReturnType<AppApi['ensureAppMenuDrawer']>;

export function AppMenuDrawer(): React.JSX.Element {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureAppMenuDrawer());
  return <AppMenuDrawerBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function AppMenuDrawerBound({ api }: { api: AppMenuDrawerApi }) {
  const controller = useAppMenuDrawerBridge(api);
  return <AppMenuDrawerView controller={controller} />;
}
