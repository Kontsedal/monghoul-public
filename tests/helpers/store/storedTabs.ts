/**
 * Tabs no procedure creates any more, as a store from an older version holds them.
 *
 * The app has no `tab.addJSONViewer`: nothing in it opens a JSON viewer tab. A stored one still
 * opens and still reads, so the cases about it seed the row the way the removed route wrote it,
 * through the same `appendTab`.
 */

import type { JSONViewerTab } from '@shared/types';
import { appendTab } from '@sidecar/workspace/tabs/tabLifecycle';
import type { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import type { TestApp } from '../testApp';

export function seedJsonViewerTab(
  app: TestApp,
  params: { title: string; content: string; language?: string }
): Promise<JSONViewerTab> {
  const repository = (
    app.mcpModels.workspaceModel as unknown as { repository: WorkspaceRepository }
  ).repository;
  return appendTab(repository, { panelId: app.defaultPanelId }, (slot) => ({
    ...slot,
    type: 'json-viewer',
    title: params.title,
    content: params.content,
    language: params.language ?? 'json'
  }));
}
