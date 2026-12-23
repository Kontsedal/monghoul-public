/**
 * The tree select bound to its editor: each engine's form renders this with the editor its
 * controller holds.
 */
import type { TreeFilterEditor } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.editor';
import { useTreeFilter } from './treeFilter.bridge';
import type { EveryDatabaseLink } from './treeFilterRow';
import { TreeFilterSection } from './treeFilterSection';

export function TreeFilterBound({
  editor,
  everyDatabase
}: {
  editor: TreeFilterEditor;
  everyDatabase?: EveryDatabaseLink;
}) {
  return <TreeFilterSection model={useTreeFilter(editor)} everyDatabase={everyDatabase} />;
}
