import type { LayoutNode } from '@shared/types';
import type { TestApp } from '../testApp';

/**
 * Panel and window calls for tests. The renderer reaches panels through `tab.*`, `workspace.*` and
 * `window.*` routes, and the AI tools reach them through the workspace model. The routes
 * `panel.split`, `panel.remove`, `panel.getTabs`, `window.getDetached` and `workspace.updateLayout`
 * were removed, so a test that needs the call makes it here.
 */

/** Split a panel through the model method the `panel_split` AI tool calls (not its checks). */
export function splitPanel(
  app: TestApp,
  input: {
    panelId: string;
    direction: 'horizontal' | 'vertical';
    newPanelId?: string;
    placement?: 'before' | 'after';
  }
) {
  return app.mcpModels.workspaceModel.splitPanel(
    input.panelId,
    input.direction,
    input.newPanelId,
    input.placement
  );
}

/** Close a panel through the model method the `panel_remove` AI tool calls (not its checks). */
export function removePanel(app: TestApp, input: { panelId: string }) {
  return app.mcpModels.workspaceModel.removePanel(input.panelId);
}

/** The tabs of one panel, in order. */
export function panelTabs(app: TestApp, input: { panelId: string }) {
  return app.workspaceRepo.getPanelTabs(input.panelId);
}

/** The detached windows. */
export function detachedWindows(app: TestApp) {
  return app.mcpModels.workspaceModel.getDetachedWindows();
}

/** Replace the main window's layout tree. */
export function updateLayout(app: TestApp, input: { layout: LayoutNode }) {
  return app.workspaceRepo.updateLayout(input.layout);
}
