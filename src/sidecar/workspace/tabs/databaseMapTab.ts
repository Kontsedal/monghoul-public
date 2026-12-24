/**
 * The Database Map's open, split out of `workspaceModel.ts`. The model calls it under its write
 * lock, so the search and the add are under one take of the lock and two opens cannot both add a
 * map.
 */
import type { DatabaseMapTab } from '@shared/types';
import type { WorkspaceRepository } from '../workspaceRepository';
import { appendTab } from './tabLifecycle';

export interface OpenDatabaseMapParams {
  id?: string;
  connectionId: string;
  dbName: string;
  title: string;
  panelId?: string;
  selectedCollection?: string;
  source?: 'user' | 'mcp';
  /** Open without focus (the scan offer): a new tab joins its panel, an open one stays put. */
  background?: boolean;
}

/**
 * Open the Database Map of a database, or bring its open tab to the front. There is one map per
 * database, so a second open is a focus and the answer says which it was. A `background` open
 * focuses nothing.
 */
export async function openDatabaseMap(
  repository: WorkspaceRepository,
  activate: (tabId: string) => Promise<void>,
  params: OpenDatabaseMapParams
): Promise<{ tab: DatabaseMapTab; existed: boolean }> {
  const [open] = await repository.searchTabs({
    status: 'active',
    type: 'database-map',
    connectionId: params.connectionId,
    dbName: params.dbName,
    limit: 1
  });
  if (open) {
    if (!params.background) await activate(open.id);
    const tab = await repository.getTab(open.id);
    if (tab?.type === 'database-map') return { tab, existed: true };
  }
  const tab = await appendTab(repository, params, (slot) => ({
    ...slot,
    type: 'database-map' as const,
    title: params.title,
    connectionId: params.connectionId,
    dbName: params.dbName,
    ...(params.selectedCollection ? { selectedCollection: params.selectedCollection } : {}),
    ...(params.source === 'mcp' ? { origin: 'mcp' as const } : {})
  }));
  return { tab, existed: false };
}
