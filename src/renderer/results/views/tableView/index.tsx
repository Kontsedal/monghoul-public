/**
 * ATTACH, not construct: the controller is a member of `resultViewerController`'s `views`
 * collection, keyed by view type and sourced off `currentView`, so it is built when the user picks
 * Table and disposed when they leave it. Switching away and back resets sort, column order, widths
 * and pins.
 *
 * The seed props (`data` / `currentPage` / `pageSize` / `isSmall` / `initialPinnedColumns` /
 * `initialTableConfig`) are read once by the collection factory; the bridge keeps them live
 * thereafter. `isSmall` is the one the hub has to carry — see `setIsSmall` on the hub's controller.
 */

import type { DraftMarks } from '@renderer/results/values/mongoDraftMarks';
import type { TableViewApi } from '@renderer/results/views/tableView/tableView.controller';
import type { TableViewProps } from '@renderer/results/views/tableView/tableView.types';
import type { MongoEditApi } from '../../components/edit/mongoEditLayer';
import { useTableViewBridge } from './tableView.bridge';
import { TableViewView } from './tableView.view';

export type { TableViewApi };

/**
 * `editLayer` is MongoDB's value edit for the anchored editor's layer. It goes to the view only,
 * past the bridge: the layer reads the edit's state itself. So do `draftMarks`, the marks of the
 * staged edits, which only the rows read.
 */
type TableViewEntryProps = TableViewProps & {
  editLayer?: MongoEditApi | undefined;
  draftMarks?: DraftMarks | undefined;
};

export const TableView = ({
  api,
  ...props
}: { api: TableViewApi | null } & TableViewEntryProps) => {
  // `null` only in the frame before the member enters the collection — the hub renders this
  // from the same `currentView` the source reads, so in practice they arrive together.
  if (api === null) return null;
  return <TableViewBound api={api} {...props} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function TableViewBound({
  api,
  editLayer,
  draftMarks,
  ...props
}: { api: TableViewApi } & TableViewEntryProps) {
  const controller = useTableViewBridge(api, props);
  return <TableViewView controller={controller} editLayer={editLayer} draftMarks={draftMarks} />;
}
