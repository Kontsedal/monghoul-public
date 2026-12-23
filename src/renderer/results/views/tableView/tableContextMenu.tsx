import type { MenuSection } from '@renderer/components/menu';
import {
  type ReferenceMenu,
  referenceMenuSection
} from '@renderer/results/components/references/referenceLinks';
import { resultMenuSections } from '@renderer/results/components/resultMenuSections';
import type { ResultActions } from '@renderer/results/resultViewer.actions';
import { headerMenu } from '@renderer/results/resultViewer.headerActions';
import type { ContextData, SortState } from '@renderer/results/views/tableView/tableView.types';

/**
 * The table's two context menus, as functions of what is under the pointer.
 *
 * The rows come from the result actions (`resultViewer.actions.ts`): the target
 * the view captured when the menu opened (`contextData.target`) decides them, and each row runs
 * through the actions' one dispatch. What is left here is the Database Map's reference row, which
 * opens its peek where the menu opened.
 */
export interface TableContextMenuArgs {
  contextData: ContextData | null;
  resultActions: ResultActions | undefined;
  /** The Database Map's references, for Show Referenced Document. */
  referenceMenu?: ReferenceMenu | null;
}

export function buildTableContextMenuSections(args: TableContextMenuArgs): MenuSection[] {
  const { contextData, resultActions, referenceMenu } = args;
  const target = contextData?.target;
  if (!contextData || !target || !resultActions) return [];
  // A value the Database Map calls a reference, first: the same item the tree offers.
  const reference =
    contextData.type === 'cell' && target.kind === 'cell'
      ? referenceMenuSection(contextData.column, contextData.value, referenceMenu)
      : null;
  return resultMenuSections(resultActions.sections(target), reference);
}

export interface TableHeaderMenuArgs {
  headerData: { column: string } | null;
  pinnedColumns: Set<string>;
  togglePinColumn: (column: string) => void;
  autoFitColumn: (column: string) => void;
  /** The loaded rows' sort, as the header shows it. */
  sortState: SortState | null;
  setSort: (column: string, direction: 'asc' | 'desc' | null) => void;
  copyColumnName: (column: string) => void;
}

export function buildTableHeaderMenuSections(args: TableHeaderMenuArgs): MenuSection[] {
  const { headerData, pinnedColumns, togglePinColumn, autoFitColumn, sortState } = args;
  if (!headerData) return [];
  const { column } = headerData;
  return resultMenuSections(
    headerMenu(
      {
        column,
        pinned: pinnedColumns.has(column),
        sort: sortState?.column === column ? sortState.direction : null
      },
      {
        copyName: args.copyColumnName,
        togglePin: togglePinColumn,
        fitWidth: autoFitColumn,
        sort: args.setSort
      }
    )
  );
}
