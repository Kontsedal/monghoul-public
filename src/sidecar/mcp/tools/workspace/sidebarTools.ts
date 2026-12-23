import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import { sectionItemIds } from '../../../sidebar/sidebarItems';
import { profileNotFound } from '../../answers/toolAnswers';
import type { MCPToolContext } from '../../mcpToolContext';

export function registerSidebarTools(server: MCPServer, deps: MCPToolContext) {
  const { connectionService, uiStateModel, sidebarTreeModel, scope } = deps;

  /** Which item IDs of a section the scope shows. */
  async function allowedItemIds(section: string): Promise<(itemId: string) => boolean> {
    if (section === 'connections') return (itemId) => scope.allowsConnection(itemId);
    if (!scope.isRestricted()) return () => true;
    const rows =
      section === 'favorites'
        ? scope.filterFavorites(await deps.favoriteQueriesModel.getAll())
        : scope.filterRows(await deps.pinnedCollectionsModel.getAll());
    const ids = new Set(rows.map((row) => row.id));
    return (itemId) => ids.has(itemId);
  }

  /**
   * The navigate, expand and collapse tools broadcast a renderer event and return. A model that
   * gets a success for a connection that does not exist concludes the connection is real and keeps
   * building on it, so the connection is checked first.
   *
   * Only the CONNECTION is checked. A database or collection name that Monghoul has not synced yet
   * is still a legitimate target — revealing it is what these tools are for — so validating those
   * would refuse the ordinary case.
   */
  async function missingConnection(connectionId: string) {
    if (await connectionService.getById(connectionId)) return null;
    return profileNotFound(`Connection ${connectionId} not found`);
  }

  // The deepest name given is what it reveals.
  server.tool(
    'sidebar_reveal',
    'Navigate the sidebar to a connection, a database (add dbName) or a collection (add dbName and collectionName): expands the parents, syncs data if needed, scrolls to the node, and highlights it briefly. Also ensures the sidebar is visible.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().optional().describe('Database name'),
      collectionName: z.string().optional().describe('Collection name (requires dbName)')
    },
    async ({ connectionId, dbName, collectionName }) => {
      if (collectionName !== undefined && dbName === undefined) {
        return { content: [{ type: 'text', text: 'collectionName needs dbName.' }], isError: true };
      }
      const missing = await missingConnection(connectionId);
      if (missing) return missing;
      broadcastEvent({ type: 'sidebar:show' });
      if (dbName === undefined) {
        broadcastEvent({ type: 'navigate-to-connection', payload: { connectionId } });
        return { content: [{ type: 'text', text: 'Navigated to connection' }] };
      }
      if (collectionName === undefined) {
        broadcastEvent({ type: 'navigate-to-database', payload: { connectionId, dbName } });
        return { content: [{ type: 'text', text: 'Navigated to database' }] };
      }
      broadcastEvent({
        type: 'navigate-to-collection',
        payload: { connectionId, dbName, collectionName }
      });
      return { content: [{ type: 'text', text: 'Navigated to collection' }] };
    }
  );

  server.tool(
    'sidebar_set_expanded',
    'Expand (expanded: true) or collapse (expanded: false) a connection, database, or collection node in the sidebar tree. An expand syncs data from the server if needed. Specify connectionId alone for a connection, add dbName for a database, add collectionName for a collection.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().optional().describe('Database name'),
      collectionName: z.string().optional().describe('Collection name (requires dbName)'),
      expanded: z.boolean().describe('true to expand the node, false to collapse it')
    },
    async ({ connectionId, dbName, collectionName, expanded }) => {
      const missing = await missingConnection(connectionId);
      if (missing) return missing;
      broadcastEvent({
        type: expanded ? 'sidebar:expand' : 'sidebar:collapse',
        payload: { connectionId, dbName, collectionName }
      });
      return { content: [{ type: 'text', text: expanded ? 'Node expanded' : 'Node collapsed' }] };
    }
  );

  server.tool(
    'sidebar_set_visible',
    'Toggle the sidebar visibility, or explicitly show/hide it. The state is persisted across sessions.',
    {
      action: z
        .enum(['toggle', 'show', 'hide'])
        .optional()
        .describe('Action to perform (default: toggle)')
    },
    async ({ action }) => {
      if (action === 'show') {
        await uiStateModel.setSidebarVisible(true);
      } else if (action === 'hide') {
        await uiStateModel.setSidebarVisible(false);
      } else {
        const current = await uiStateModel.getSidebarVisible();
        await uiStateModel.setSidebarVisible(!current);
      }

      const eventType =
        action === 'show' ? 'sidebar:show' : action === 'hide' ? 'sidebar:hide' : 'sidebar:toggle';
      broadcastEvent({ type: eventType } as Parameters<typeof broadcastEvent>[0]);
      return { content: [{ type: 'text', text: `Sidebar ${action || 'toggled'}` }] };
    }
  );

  const sidebarSectionEnum = z
    .enum(['favorites', 'pinned', 'connections'])
    .describe(
      'Sidebar section: "favorites" (saved queries), "pinned" (pinned collections), "connections" (connection list)'
    );

  server.tool(
    'sidebar_tree_get',
    'List all nodes (folders and items) in a sidebar section. Returns [{id, section, nodeType, parentId, sortOrder, name, isCollapsed, itemId, createdAt}]. nodeType is "folder" for folders, or "connection"/"favorite_query"/"pinned_collection" for items. Folders have name set and itemId null; items have itemId set (referencing the actual connection/favorite/pinned collection ID) and name null. Use parentId to build the tree hierarchy — null means root level.',
    { section: sidebarSectionEnum },
    async ({ section }) => {
      // The read the sidebar shows, which writes nothing.
      const nodes = await sidebarTreeModel.project(section, await sectionItemIds(deps, section));
      // An item node outside the scope is dropped, with the rule of the section's own list tool:
      // a connection by its ID, a favorite by `favorite_list`'s rule, a pin by its connection and
      // database. Folders stay.
      const allowed = await allowedItemIds(section);
      const visible = nodes.filter((node) => !node.itemId || allowed(node.itemId));
      return { content: [{ type: 'text', text: JSON.stringify(visible) }] };
    }
  );

  server.tool(
    'sidebar_folder_create',
    'Create a new folder in a sidebar section. Folders can contain items and other folders. Returns the created folder node. Use parentId to nest inside an existing folder.',
    {
      section: sidebarSectionEnum,
      name: z.string().min(1).max(100).describe('Folder name'),
      parentId: z
        .string()
        .nullable()
        .optional()
        .describe('Parent folder ID to nest inside, or null/omit for root level')
    },
    async ({ section, name, parentId }) => {
      try {
        const folder = await sidebarTreeModel.createFolder(section, name, parentId);
        broadcastEvent({ type: 'sidebarFolders:invalidate' });
        return { content: [{ type: 'text', text: JSON.stringify(folder) }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to create folder: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'sidebar_folder_rename',
    'Rename an existing sidebar folder.',
    {
      id: z.string().describe('Folder node ID'),
      name: z.string().min(1).max(100).describe('New folder name')
    },
    async ({ id, name }) => {
      try {
        await sidebarTreeModel.renameFolder(id, name);
        broadcastEvent({ type: 'sidebarFolders:invalidate' });
        return { content: [{ type: 'text', text: 'Folder renamed' }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to rename folder: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'sidebar_node_remove',
    'Remove a folder or item node from the sidebar tree. When removing a folder, its children are moved to the root level (not deleted). Removing an item node only removes its tree position — the underlying connection/favorite/pinned collection is NOT deleted.',
    { id: z.string().describe('Node ID to remove') },
    async ({ id }) => {
      try {
        await sidebarTreeModel.removeNode(id);
        broadcastEvent({ type: 'sidebarFolders:invalidate' });
        return { content: [{ type: 'text', text: 'Node removed' }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to remove node: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'sidebar_node_move',
    'Move a sidebar node (folder or item) to a different parent folder, or to root level. After moving, provide siblingIds to set the order of all children in the target parent. siblingIds must include ALL node IDs that share the same parentId (including the moved node), in the desired display order.',
    {
      id: z.string().describe('Node ID to move'),
      parentId: z
        .string()
        .nullable()
        .describe('Target parent folder ID, or null to move to root level'),
      siblingIds: z
        .array(z.string())
        .describe(
          'Ordered array of ALL sibling node IDs in the target parent (including the moved node), in desired display order'
        )
    },
    async ({ id, parentId, siblingIds }) => {
      try {
        // One transaction, as the sidebar's own drop.
        await sidebarTreeModel.moveAndReorder(id, parentId, siblingIds);
        broadcastEvent({ type: 'sidebarFolders:invalidate' });
        return { content: [{ type: 'text', text: 'Node moved and siblings reordered' }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to move node: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'sidebar_node_reorder',
    'Reorder children within a parent in the sidebar tree. Provide the node IDs of all siblings under the same parent in the desired display order. This only changes sort order, not parent assignment — use sidebar_node_move to change parents.',
    {
      nodeIds: z
        .array(z.string())
        .min(1)
        .describe('Ordered array of sibling node IDs in desired display order')
    },
    async ({ nodeIds }) => {
      try {
        await sidebarTreeModel.reorderChildren(nodeIds);
        broadcastEvent({ type: 'sidebarFolders:invalidate' });
        return { content: [{ type: 'text', text: 'Nodes reordered' }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to reorder nodes: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'sidebar_folder_set_collapsed',
    'Expand or collapse a sidebar folder. Collapsed folders hide their children in the UI.',
    {
      id: z.string().describe('Folder node ID'),
      collapsed: z.boolean().describe('true to collapse (hide children), false to expand')
    },
    async ({ id, collapsed }) => {
      try {
        await sidebarTreeModel.toggleCollapsed(id, collapsed);
        broadcastEvent({ type: 'sidebarFolders:invalidate' });
        return {
          content: [{ type: 'text', text: `Folder ${collapsed ? 'collapsed' : 'expanded'}` }]
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to toggle folder: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );
}
