import z from 'zod';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import { procedure, router } from '../trpc';
import type { FavoriteQueriesModel } from './favoriteQueriesModel';
import type { PinnedCollectionsModel } from './pinnedCollectionsModel';
import { sectionItemIds } from './sidebarItems';
import type { SidebarTreeModel } from './sidebarTreeModel';

const sectionEnum = z.enum(['favorites', 'pinned', 'connections']);

export interface SidebarTreeDeps {
  sidebarTreeModel: SidebarTreeModel;
  connectionService: ConnectionService;
  favoriteQueriesModel: FavoriteQueriesModel;
  pinnedCollectionsModel: PinnedCollectionsModel;
  /** The PostgreSQL pins of the pinned section. */
  postgresqlPins?: { ids(): string[] };
}

export function createSidebarTreeRouter(deps: SidebarTreeDeps) {
  const { sidebarTreeModel } = deps;

  return router({
    /**
     * A section's nodes. The read writes nothing: orphans and duplicates are left out and an
     * item with no node shows as a placeholder.
     */
    getBySection: procedure
      .input(z.object({ section: sectionEnum }))
      .query(async (req) =>
        sidebarTreeModel.project(req.input.section, await sectionItemIds(deps, req.input.section))
      ),

    createFolder: procedure
      .input(
        z.object({
          section: sectionEnum,
          name: z.string().min(1).max(100),
          parentId: z.string().nullable().optional()
        })
      )
      .mutation((req) => {
        return sidebarTreeModel.createFolder(req.input.section, req.input.name, req.input.parentId);
      }),

    removeNode: procedure
      .input(z.object({ id: z.string() }))
      .mutation((req) => sidebarTreeModel.removeNode(req.input.id)),

    renameFolder: procedure
      .input(z.object({ id: z.string(), name: z.string().min(1).max(100) }))
      .mutation((req) => sidebarTreeModel.renameFolder(req.input.id, req.input.name)),

    toggleCollapsed: procedure
      .input(z.object({ id: z.string(), collapsed: z.boolean() }))
      .mutation((req) => sidebarTreeModel.toggleCollapsed(req.input.id, req.input.collapsed)),

    /**
     * Move a node to a new parent and reorder the target parent's children — ONE atomic write. Two
     * awaited model calls instead lets two quick drops interleave their statements, leaving two
     * rows sharing a `sortOrder` after which the tree's order is whatever SQLite happens to return
     * (`sidebarTreeRepository.moveAndReorder`).
     */
    moveNode: procedure
      .input(
        z.object({
          id: z.string(),
          parentId: z.string().nullable(),
          siblingIds: z.array(z.string())
        })
      )
      .mutation((req) =>
        sidebarTreeModel.moveAndReorder(req.input.id, req.input.parentId, req.input.siblingIds)
      )
  });
}
