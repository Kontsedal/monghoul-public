import type { MenuSection } from '@renderer/components/menu';
import { resultMenuSections } from '@renderer/results/components/resultMenuSections';
import type { ResultActions, ResultMenuTarget } from '@renderer/results/resultViewer.actions';
import { isExpandable } from '@renderer/results/values/extendedJSONValues';
import type { ContextData } from '@renderer/results/views/treeView/treeView.types';
import {
  type ReferenceMenu,
  referenceMenuSection
} from '../../components/references/referenceLinks';

/**
 * What a right-click in the tree offers, as a function of the node under the pointer.
 *
 * The rows come from the result actions (`resultViewer.actions.ts`): the target
 * the view captured when the menu opened (`contextData.target`) decides them, and each row runs
 * through the actions' one dispatch. What is left here is the Database Map's reference row.
 */

/**
 * A tree path's field path inside its document: `doc[3].meta.tier` and a single document's
 * `.meta.tier` are both `meta.tier`.
 */
const fieldPathOf = (path: string): string => path.replace(/^doc\[\d+\]\.?/, '').replace(/^\./, '');

/** The target of a tree row: its document, and the field when the row is one. */
export function treeMenuTarget(actions: ResultActions, data: ContextData): ResultMenuTarget {
  const row = { index: data.documentIndex, document: data.document };
  if (data.type === 'document') return actions.target('document', { row });
  return actions.target('field', {
    row,
    field: {
      path: fieldPathOf(data.path),
      editPath: data.path,
      key: String(data.keyName),
      value: data.value,
      complex: isExpandable(data.value)
    }
  });
}

export interface TreeContextMenuArgs {
  contextData: ContextData | null;
  resultActions: ResultActions | undefined;
  /** The Database Map's references, for Show Referenced Document. */
  referenceMenu?: ReferenceMenu | null;
}

export function buildTreeContextMenuSections(args: TreeContextMenuArgs): MenuSection[] {
  const { contextData, resultActions, referenceMenu } = args;
  const target = contextData?.target;
  if (!contextData || !target || !resultActions) return [];
  // A value the Database Map calls a reference, first: it is what the row is for.
  const reference =
    contextData.type === 'field' && target.kind === 'field'
      ? referenceMenuSection(contextData.path, contextData.value, referenceMenu)
      : null;
  return resultMenuSections(resultActions.sections(target), reference);
}
