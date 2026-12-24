/**
 * The Sidebar's two pure projections, outside the controller so `computed`s can call them and they
 * keep their own tests. `buildTreeNodes` builds the tree (no stable-identity wrapper needed: a
 * `computed` re-runs only when a signal it reads is written); `buildPreviewData` builds the hover
 * card's payload (the 600ms timer and `hoveredNode` stay in the controller, DOM reads in the
 * bridge). The tree is data (`sidebar.rows.ts`): this file decides what a row shows,
 * `features/sidebar/rows/sidebarTreeNodes.tsx` draws it.
 */
import type { Connection } from './providerTrees/mongodb/sidebar.mongoRowParts';
import {
  buildConnectionNode as buildMongoConnectionNode,
  type MongoRowsBuild
} from './providerTrees/mongodb/sidebar.mongoRows';
import type { TreeRowExtras } from './rows/sidebar.rowExtras';
import {
  type FolderActions,
  type SidebarRow,
  type StatusLine,
  statusRow
} from './rows/sidebar.rows';

export type { TreeRowActions, TreeRowExtras } from './rows/sidebar.rowExtras';

interface SidebarTreeNode {
  id: string;
  nodeType: string;
  name?: string | null;
  parentId?: string | null;
  sortOrder: number;
  isCollapsed?: boolean | null;
  itemId?: string | null;
}

export interface TreeNodesResult {
  nodes: SidebarRow[];
  matchCount: number;
  /** What Enter does on each status line, by the status row's id. */
  statusActions: Map<string, () => void>;
}

const NO_STATUS_ACTIONS: Map<string, () => void> = new Map();

export const buildTreeNodes = (
  connections: Connection[],
  loadingKeys: Set<string>,
  searchTerm = '',
  treeNodes: SidebarTreeNode[] = [],
  connectionStatuses: Record<string, 'online' | 'offline'> = {},
  folderActions?: FolderActions,
  editingFolderId?: string | null,
  extras?: TreeRowExtras
): TreeNodesResult => {
  const normalizedSearch = searchTerm.toLowerCase().trim();
  let matchCount = 0;
  const statusActions = extras ? new Map<string, () => void>() : NO_STATUS_ACTIONS;
  const providerRoots = extras?.providerRoots;

  /** Another provider's root, with its status actions; it counts as a match while filtering. */
  const providerRootOf = (profileId: string): SidebarRow | null => {
    const root = providerRoots?.get(profileId);
    if (!root) return null;
    for (const [id, run] of root.statusActions) statusActions.set(id, run);
    if (normalizedSearch) matchCount++;
    return root.row;
  };

  /**
   * The status line for one list, or nothing. None while filtering: the filter's own count says
   * what matched, and a line about a list the filter is narrowing would describe the wrong list.
   */
  const statusChild = (parentId: string, line: StatusLine | null): SidebarRow[] => {
    if (!extras || !line || normalizedSearch) return [];
    const first = line.actions[0];
    const node = statusRow(parentId, line);
    if (first) statusActions.set(node.id, first.run);
    return [node];
  };

  const mongoRows: MongoRowsBuild = {
    loadingKeys,
    connectionStatuses,
    extras,
    normalizedSearch,
    countMatches: (count) => {
      matchCount += count;
    },
    statusChild
  };
  const buildConnectionNode = (connection: Connection): SidebarRow | null =>
    buildMongoConnectionNode(connection, mongoRows);

  // Folder nodes from tree
  const folderNodes = treeNodes.filter((n) => n.nodeType === 'folder');

  // When searching, show flat list (no folder grouping)
  if (normalizedSearch || folderNodes.length === 0) {
    // Use tree node ordering for connections when we have tree nodes
    const orderedConnections = connections;
    if (!normalizedSearch && treeNodes.length > 0) {
      const connNodes = treeNodes
        .filter((n) => n.nodeType === 'connection')
        .sort((a, b) => a.sortOrder - b.sortOrder);
      const orderedByTree = connNodes
        .map((n) => connections.find((c) => c.id === n.itemId) ?? n.itemId)
        .filter(Boolean) as (Connection | string)[];
      // Include any connections not yet in tree (newly added)
      const inTree = new Set(connNodes.map((n) => n.itemId));
      const notInTree = connections.filter((c) => !inTree.has(c.id));
      const rows = [...orderedByTree, ...notInTree].map((entry) =>
        typeof entry === 'string' ? providerRootOf(entry) : buildConnectionNode(entry)
      );
      const shown = new Set(connNodes.map((n) => n.itemId));
      for (const [profileId] of providerRoots ?? []) {
        if (!shown.has(profileId)) rows.push(providerRootOf(profileId));
      }
      return { nodes: rows.filter(Boolean) as SidebarRow[], matchCount, statusActions };
    }
    const nodes = orderedConnections.map(buildConnectionNode).filter(Boolean) as SidebarRow[];
    for (const [profileId] of providerRoots ?? []) {
      const root = providerRootOf(profileId);
      if (root) nodes.push(root);
    }
    return { nodes, matchCount, statusActions };
  }

  // Build tree: folders + connections interleaved by sortOrder
  const getChildTreeNodes = (parentId: string | null) =>
    treeNodes
      .filter((n) => (n.parentId ?? null) === parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder);

  const buildFolderedNodes = (parentId: string | null): SidebarRow[] => {
    const children = getChildTreeNodes(parentId);
    const result: SidebarRow[] = [];

    for (const node of children) {
      if (node.nodeType === 'folder') {
        const childTreeNodeList = buildFolderedNodes(node.id);
        const isEditing = editingFolderId === node.id;
        result.push({
          id: `folder:${node.id}`,
          label: isEditing
            ? {
                kind: 'folderEditor',
                initialName: node.name || '',
                onCommit: (name) => folderActions?.onCommitRenameFolder?.(node.id, name),
                onCancel: () => folderActions?.onCancelRenameFolder?.()
              }
            : { kind: 'text', text: node.name || '' },
          title: node.name || '',
          icon: { kind: 'folder', open: !node.isCollapsed },
          expandable: true,
          // A folder never sticks, so its connection and database can. See `TreeNode.stickyLevel`.
          stickyLevel: null,
          children: childTreeNodeList,
          suffix: folderActions
            ? { folder: { folderId: node.id, actions: folderActions } }
            : undefined
        });
      } else if (node.nodeType === 'connection' && node.itemId) {
        const connection = connections.find((c) => c.id === node.itemId);
        if (connection) {
          const connNode = buildConnectionNode(connection);
          if (connNode) result.push(connNode);
        } else {
          const root = providerRootOf(node.itemId);
          if (root) result.push(root);
        }
      }
    }

    return result;
  };

  const nodes = buildFolderedNodes(null);

  // Safety net: append any connections not covered by tree nodes
  const renderedConnectionIds = new Set<string>();
  const collectRendered = (items: SidebarRow[]) => {
    for (const item of items) {
      if (item.id.startsWith('connection:')) {
        renderedConnectionIds.add(item.id.replace('connection:', ''));
      }
      if (item.children) collectRendered(item.children);
    }
  };
  collectRendered(nodes);
  for (const conn of connections) {
    if (!renderedConnectionIds.has(conn.id)) {
      const connNode = buildConnectionNode(conn);
      if (connNode) nodes.push(connNode);
    }
  }
  for (const [profileId] of providerRoots ?? []) {
    if (renderedConnectionIds.has(profileId)) continue;
    const root = providerRootOf(profileId);
    if (root) nodes.push(root);
  }

  return { nodes, matchCount, statusActions };
};

export * from './preview/sidebar.previewData';
