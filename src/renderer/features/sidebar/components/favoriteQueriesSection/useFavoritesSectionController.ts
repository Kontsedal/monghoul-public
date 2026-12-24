import type { SidebarTreeNode } from '@renderer/components/dndShared';
import type { FavoriteQueries } from '@renderer/data/queries/favoriteQueries';
import { useSortableSection } from '../../hooks/useSortableSection';

type FavoriteQuery = FavoriteQueries[number];

interface Connection {
  id: string;
  name: string;
  color?: string;
}

export interface FavoritesSectionControllerProps {
  favoriteQueries: FavoriteQuery[];
  treeNodes: SidebarTreeNode[];
  connections: Connection[];
  searchTerm: string;
  onMoveNode?: (nodeId: string, parentId: string | null, siblingIds: string[]) => void;
}

export function useFavoritesSectionController(props: FavoritesSectionControllerProps) {
  const { favoriteQueries, connections } = props;

  return useSortableSection({
    items: favoriteQueries,
    treeNodes: props.treeNodes,
    searchTerm: props.searchTerm,
    onMoveNode: props.onMoveNode,
    filterFn: (fav, search) => {
      const connection = fav.connectionId
        ? connections.find((c) => c.id === fav.connectionId)
        : undefined;
      // A saved query with no connection matches the connection it lost.
      return (
        fav.name.toLowerCase().includes(search) ||
        connection?.name.toLowerCase().includes(search) ||
        fav.formerConnectionName?.toLowerCase().includes(search) ||
        false
      );
    }
  });
}
