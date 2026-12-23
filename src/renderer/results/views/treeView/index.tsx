/**
 * ## ATTACH, not construct
 *
 * `resultViewerController` owns this controller as a member of its `views` collection, keyed by
 * view type and sourced off `currentView` — the same value the hub's view switches on — so it is
 * built when the user picks Tree and disposed when they leave it. Switching away and back
 * therefore resets the expanded paths and key-column width.
 *
 * The seed props (`data` / `currentPage` / `pageSize` / `initialTreeConfig`) are read once by the
 * collection factory; the bridge keeps them live thereafter.
 */

import type { DraftMarks } from '@renderer/results/values/mongoDraftMarks';
import type {
  TreeViewApi,
  TreeViewProps
} from '@renderer/results/views/treeView/treeView.controller';
import type { MongoEditApi } from '../../components/edit/mongoEditLayer';
import { useTreeViewBridge } from './treeView.bridge';
import { TreeViewView } from './treeView.view';

export type { TreeViewApi };

/**
 * `editLayer` is MongoDB's value edit for the anchored editor's layer. It goes to the
 * view only, past the bridge: the layer reads the edit's state itself. So does `isSmall`, the
 * density the layer's field takes: the tree's rows have one height.
 */
type TreeViewEntryProps = TreeViewProps & {
  editLayer?: MongoEditApi | undefined;
  /** The marks of the staged edits: only the rows read them. */
  draftMarks?: DraftMarks | undefined;
  isSmall?: boolean;
};

export const TreeView = ({ api, ...props }: { api: TreeViewApi | null } & TreeViewEntryProps) => {
  // `null` only in the frame before the member enters the collection — the hub renders this
  // from the same `currentView` the source reads, so in practice they arrive together.
  if (api === null) return null;
  return <TreeViewBound api={api} {...props} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function TreeViewBound({
  api,
  editLayer,
  draftMarks,
  isSmall = false,
  ...props
}: { api: TreeViewApi } & TreeViewEntryProps) {
  const controller = useTreeViewBridge(api, props);
  return (
    <TreeViewView
      controller={controller}
      editLayer={editLayer}
      draftMarks={draftMarks}
      isSmall={isSmall}
    />
  );
}
