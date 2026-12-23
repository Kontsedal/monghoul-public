/**
 * The Theme Editor panel's mount point. `app.view.tsx` mounts it always and the view renders `null`
 * while closed, so the controller (a persistent `ctx.attach` child, `app.ensureThemeEditorPanel()`,
 * synchronous) lives for the app session. The panel's lifecycle hangs off
 * `deps.drawer.isOpen('theme-editor')`: reset on open, revert on close, the unsaved-changes gate
 * and the CSS revert all read it.
 */

import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useState } from 'react';
import { useThemeEditorPanelBridge } from './themeEditorPanel.bridge';
import { ThemeEditorPanelView } from './themeEditorPanel.view';

/** The persistent child's api, derived from the root accessor (no controller import). */
type ThemeEditorPanelApi = ReturnType<AppApi['ensureThemeEditorPanel']>;

export function ThemeEditorPanel(): React.JSX.Element {
  const app = useRoot<AppApi>();
  const [api] = useState(() => app.ensureThemeEditorPanel());
  return <ThemeEditorPanelBound api={api} />;
}

/** Split out so the bridge's hooks are never called conditionally. */
function ThemeEditorPanelBound({ api }: { api: ThemeEditorPanelApi }) {
  const controller = useThemeEditorPanelBridge(api);
  return <ThemeEditorPanelView controller={controller} />;
}
