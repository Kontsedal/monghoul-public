/**
 * The items of each sidebar section, in their own order: the order a read adds placeholders in.
 * Every row of every provider, unfiltered: a node is the only place an
 * item's folder placement lives, so an item the read did not see would lose its folder.
 */
import type { SidebarTreeNode } from '../../shared/tree/sidebarTypes';

type Section = SidebarTreeNode['section'];

export interface SidebarItemSources {
  connectionService: { allIds(): Promise<string[]> };
  favoriteQueriesModel: { getAll(): Promise<{ id: string }[]> };
  pinnedCollectionsModel: { getAll(): Promise<{ id: string }[]> };
  /**
   * The PostgreSQL pins. MCP passes none, so its sidebar read shows no PostgreSQL pin.
   */
  postgresqlPins?: { ids(): string[] };
}

export async function sectionItemIds(
  sources: SidebarItemSources,
  section: Section
): Promise<string[]> {
  if (section === 'connections') return sources.connectionService.allIds();
  if (section === 'favorites')
    return (await sources.favoriteQueriesModel.getAll()).map((f) => f.id);
  const mongo = (await sources.pinnedCollectionsModel.getAll()).map((p) => p.id);
  return [...mongo, ...(sources.postgresqlPins?.ids() ?? [])];
}
