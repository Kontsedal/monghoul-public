import type { SidebarTreeNode } from '@renderer/components/dndShared';
import type { PinnedResource } from '@renderer/features/sidebar/sidebar.resourcePins';
import { useSortableSection } from '../../hooks/useSortableSection';

interface PinnedCollection {
  id: string;
  connectionId: string;
  dbName: string;
  collectionName: string;
  folderId?: string;
}

interface Connection {
  id: string;
  name: string;
  color?: string;
}

export interface PinnedSectionControllerProps {
  pinnedCollections: PinnedCollection[];
  /** Other engines' pins, such as PostgreSQL's and Redis's, from their `pinned_resource` nodes. */
  resourcePins?: readonly PinnedResource[];
  treeNodes: SidebarTreeNode[];
  connections: Connection[];
  searchTerm: string;
  onMoveNode?: (nodeId: string, parentId: string | null, siblingIds: string[]) => void;
}

export function usePinnedSectionController(props: PinnedSectionControllerProps) {
  const { pinnedCollections, connections, resourcePins = [] } = props;

  return useSortableSection<PinnedCollection | PinnedResource>({
    items: [...pinnedCollections, ...resourcePins],
    treeNodes: props.treeNodes,
    searchTerm: props.searchTerm,
    onMoveNode: props.onMoveNode,
    filterFn: (p, search) => {
      if ('displayName' in p) {
        return (
          p.displayName.toLowerCase().includes(search) ||
          p.connectionName.toLowerCase().includes(search)
        );
      }
      const connection = connections.find((c) => c.id === p.connectionId);
      return (
        p.collectionName.toLowerCase().includes(search) ||
        p.dbName.toLowerCase().includes(search) ||
        connection?.name.toLowerCase().includes(search) ||
        false
      );
    }
  });
}
