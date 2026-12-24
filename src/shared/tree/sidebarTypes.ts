// The sidebar tree node, shared by the sidecar and the renderer. `sidebar/SidebarTreeRepository`
// re-exports it for the sidecar and `shared/types` for the renderer.

export type SidebarTreeNode = {
  id: string;
  section: 'favorites' | 'pinned' | 'connections';
  /** `pinned_resource`: a PostgreSQL pin (`provider_pins`). */
  nodeType: 'folder' | 'connection' | 'favorite_query' | 'pinned_collection' | 'pinned_resource';
  parentId: string | null;
  sortOrder: number;
  name: string | null;
  isCollapsed: boolean;
  itemId: string | null;
  createdAt: string;
};
