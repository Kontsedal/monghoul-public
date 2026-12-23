import { Menu, type MenuSection, useContextMenu } from '@renderer/components/menu';
import { useTransitionEffect } from '@renderer/hooks/useTransitionEffect';
import { resultMenuSections } from '@renderer/results/components/resultMenuSections';
import {
  CONFLICT_CELL,
  DELETED_CELL,
  editTitle as draftTitle,
  STAGED_CELL
} from '@renderer/results/grid/draftMarks';
import type { ResultActions, ResultMenuTarget } from '@renderer/results/resultViewer.actions';
import { referencePath } from '@renderer/results/resultViewer.references';
import { formatCellValue, isExtendedJSONType } from '@renderer/results/values/extendedJSONDisplay';
import { isExpandable } from '@renderer/results/values/extendedJSONValues';
import { type DocumentDraftMark, fieldStaged } from '@renderer/results/values/mongoDraftMarks';
import { TREE_NODE_INITIAL_LIMIT } from '@renderer/results/views/tableView/tableView.types';
import { cn } from '@renderer/utils/cn';
import { useDateDisplayFormat } from '@renderer/utils/dateDisplayFormat';
import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type React from 'react';
import { memo, useCallback, useMemo, useState } from 'react';
import { MdClose, MdExpandMore } from 'react-icons/md';
import {
  ReferenceCellLink,
  referenceMenuSection,
  useReferenceMenu
} from '../../components/references/referenceLinks';
import { HighlightCellValue, HighlightText } from './tableHighlight';

// The TableView's expanded-row nested data viewer. `TreeNode` renders recursively with only local
// expand and limit state; `NestedDataViewer` owns its breadcrumb and a context menu that runs the
// result actions; double-click editing is `onEditValue`. A value the Database Map calls a reference
// carries its link at any depth (`referencePath` maps this viewer's `items.[2].productId` to the
// map's path). A SQL JSON cell's tree takes per-node edits and menus (`onEditNode`, `nodeMenu`)
// with the node's segments, because a dotted path is ambiguous for keys like `a.b`; the node under
// edit gets the editing outline (`editingKey`).

/** A node of the tree, as a SQL value's edit and menu take it. */
export interface NestedNodeRef {
  /** The viewer's dotted path, as MongoDB names it: `items.[2].sku`. */
  path: string;
  /** The steps from the value: an object key, or an array index. Empty for the value itself. */
  segments: readonly (string | number)[];
  /** The node's name: the key, or `[2]` for an array item. */
  key: string;
  value: unknown;
  /** An object or an array that expands. */
  complex: boolean;
}

/** The rows of a node's menu, from a result that is not MongoDB's. */
interface NestedNodeMenu {
  sections(node: NestedNodeRef): readonly ActionMenuSection[];
}

/** The key `editingKey` compares: a node's segments as one text. */
export const segmentsKey = (segments: readonly (string | number)[]): string =>
  JSON.stringify(segments);

const ROOT_SEGMENTS: readonly (string | number)[] = [];

interface TreeNodeProps {
  name: string;
  value: unknown;
  level: number;
  isSmall?: boolean;
  onEditValue?: (path: string, value: unknown) => void;
  onBreadcrumbChange?: (breadcrumb: string) => void;
  onNodeContextMenu?: (e: React.MouseEvent, path: string, value: unknown) => void;
  path?: string;
  searchTerm?: string;
  /** The node's steps from the value; the value itself has none. */
  segments?: readonly (string | number)[];
  /** A double-click on a leaf, with the node: it wins over `onEditValue`. */
  onEditNode?: (node: NestedNodeRef) => void;
  /** A right-click, with the node. */
  onNodeMenu?: (e: React.MouseEvent, node: NestedNodeRef) => void;
  /** The `segmentsKey` of the node under edit: it draws the editing outline. */
  editingKey?: string;
  /** An editable leaf's title; empty for none. Absent: "Double-click to edit". */
  editTitle?: string;
  /** MongoDB's staged edits of the viewer's document: a staged node is tinted. */
  draftMark?: DocumentDraftMark | undefined;
}

export const TreeNode = memo(
  ({
    name,
    value,
    level,
    isSmall = false,
    onEditValue,
    onBreadcrumbChange,
    onNodeContextMenu,
    path = '',
    searchTerm = '',
    segments = ROOT_SEGMENTS,
    onEditNode,
    onNodeMenu,
    editingKey,
    editTitle = 'Double-click to edit',
    draftMark
  }: TreeNodeProps): React.JSX.Element => {
    // Subscribe to date display format so cells re-render past memo when changed
    useDateDisplayFormat();
    const [isExpanded, setIsExpanded] = useState(level <= 1);
    const [visibleLimit, setVisibleLimit] = useState(TREE_NODE_INITIAL_LIMIT);
    const isComplex =
      Array.isArray(value) ||
      (typeof value === 'object' &&
        value !== null &&
        !isExtendedJSONType(value as Record<string, unknown>));
    const currentPath = path ? `${path}.${name}` : name;
    const editable = onEditValue !== undefined || onEditNode !== undefined;
    const nodeRef = useMemo(
      (): NestedNodeRef => ({ path: currentPath, segments, key: name, value, complex: isComplex }),
      [currentPath, segments, name, value, isComplex]
    );

    const handleDoubleClick = useCallback(() => {
      if (isComplex) return;
      if (onEditNode) onEditNode(nodeRef);
      else onEditValue?.(currentPath, value);
    }, [isComplex, onEditNode, onEditValue, nodeRef, currentPath, value]);

    const handleMouseEnter = useCallback(() => {
      if (onBreadcrumbChange) {
        onBreadcrumbChange(currentPath);
      }
    }, [onBreadcrumbChange, currentPath]);

    const handleContextMenu = useCallback(
      (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        onNodeContextMenu?.(e, currentPath, value);
        onNodeMenu?.(e, nodeRef);
      },
      [onNodeContextMenu, onNodeMenu, currentPath, value, nodeRef]
    );

    // Build children entries once, cap at visibleLimit; each with its segments.
    const children = useMemo(() => {
      if (!isComplex || !isExpanded) return null;
      const entries: [string, unknown, readonly (string | number)[]][] = Array.isArray(value)
        ? value.map((item, idx) => [`[${idx}]`, item, [...segments, idx]])
        : Object.entries(value as Record<string, unknown>).map(([key, item]) => [
            key,
            item,
            [...segments, key]
          ]);
      return { entries, total: entries.length };
    }, [isComplex, isExpanded, value, segments]);

    const handleShowMore = useCallback(() => {
      setVisibleLimit((prev) => prev + TREE_NODE_INITIAL_LIMIT);
    }, []);

    // A `<button>` when the row does something, a plain `<div>` when it does not: expanding is
    // keyboard-reachable, and rows that do nothing look different from rows that do.
    const NodeShell = isComplex || editable ? 'button' : 'div';
    const isEditing = editingKey !== undefined && editingKey === segmentsKey(segments);
    // The node holds a staged change, or a node inside it does (`fieldStaged`).
    const staged = fieldStaged(draftMark, currentPath);
    const shellTitle = isComplex
      ? 'Click to expand'
      : editable && editTitle
        ? editTitle
        : undefined;

    return (
      <div style={{ marginLeft: `${level * 10}px` }}>
        <div
          className={cn(
            'tv-nested-row flex items-center min-w-0',
            isEditing && 'tv-nested-row--editing',
            staged && STAGED_CELL
          )}
          data-node-path={currentPath}
        >
          <NodeShell
            {...(NodeShell === 'button' ? ({ type: 'button' } as const) : {})}
            aria-expanded={isComplex ? isExpanded : undefined}
            className={cn(
              'flex items-center gap-1 py-1 select-none rounded-[2px] min-w-0 text-left',
              isComplex
                ? 'cursor-pointer hover:opacity-80'
                : editable
                  ? 'cursor-pointer hover:bg-hover'
                  : ''
            )}
            title={staged ? draftTitle(shellTitle, { staged }, 'document') : shellTitle}
            onMouseEnter={handleMouseEnter}
            onClick={() => {
              if (isComplex) {
                setIsExpanded(!isExpanded);
                setVisibleLimit(TREE_NODE_INITIAL_LIMIT);
              }
            }}
            onDoubleClick={handleDoubleClick}
            onContextMenu={handleContextMenu}
          >
            {isComplex && (
              <span
                className={`transition-transform duration-150 inline-block ${isExpanded ? '' : '-rotate-90'}`}
              >
                <MdExpandMore size={16} />
              </span>
            )}
            {!isComplex && <span className="w-4 inline-block" />}
            <span className="font-medium text-foreground-secondary">
              {searchTerm ? <HighlightText text={`${name}:`} search={searchTerm} /> : `${name}:`}
            </span>
            <span className="text-foreground-tertiary ml-1 text-xs">
              {searchTerm ? (
                <HighlightCellValue value={value} search={searchTerm} />
              ) : (
                formatCellValue(value)
              )}
            </span>
          </NodeShell>
          {!isComplex && <ReferenceCellLink column={referencePath(currentPath)} value={value} />}
        </div>
        {children && (
          <div>
            {children.entries.slice(0, visibleLimit).map(([key, val, childSegments]) => (
              <TreeNode
                key={key}
                name={key}
                value={val}
                level={level + 1}
                isSmall={isSmall}
                onEditValue={onEditValue}
                onBreadcrumbChange={onBreadcrumbChange}
                onNodeContextMenu={onNodeContextMenu}
                path={currentPath}
                searchTerm={searchTerm}
                segments={childSegments}
                onEditNode={onEditNode}
                onNodeMenu={onNodeMenu}
                editingKey={editingKey}
                editTitle={editTitle}
                draftMark={draftMark}
              />
            ))}
            {children.total > visibleLimit && (
              <button
                type="button"
                className="text-11 px-2 py-0.5 cursor-pointer select-none text-primary text-left"
                style={{ marginLeft: `${(level + 1) * 10}px` }}
                onClick={handleShowMore}
              >
                Show {Math.min(TREE_NODE_INITIAL_LIMIT, children.total - visibleLimit)} more of{' '}
                {children.total - visibleLimit} remaining...
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
);

TreeNode.displayName = 'TreeNode';

interface NestedDataViewerProps {
  value: unknown;
  field: string;
  isSmall?: boolean;
  onClose?: () => void;
  onEditValue?: (path: string, value: unknown) => void;
  rowIndex?: number;
  document?: Record<string, unknown>;
  searchTerm?: string;
  noBottomRadius?: boolean;
  /** The result menus' actions: the menu's rows run through them. */
  resultActions?: ResultActions;
  /** The result's generation: an open menu closes when it changes. */
  resultGeneration?: string;
  /** A SQL value's node edit: a double-click on a leaf. */
  onEditNode?: (node: NestedNodeRef) => void;
  /** A SQL value's node menu: it takes the place of `resultActions`. */
  nodeMenu?: NestedNodeMenu;
  /** The `segmentsKey` of the node under edit. */
  editingKey?: string;
  /** An editable leaf's title; empty for none. */
  editTitle?: string;
  /** MongoDB's staged edits of the document: staged nodes, a deletion, a conflict. */
  draftMark?: DocumentDraftMark | undefined;
}

export const NestedDataViewer = ({
  value,
  field,
  isSmall = false,
  onClose,
  onEditValue,
  rowIndex,
  document: doc,
  searchTerm = '',
  noBottomRadius = false,
  resultActions,
  resultGeneration = '',
  onEditNode,
  nodeMenu,
  editingKey,
  editTitle,
  draftMark
}: NestedDataViewerProps): React.JSX.Element => {
  const [breadcrumbPath, setBreadcrumbPath] = useState<string[]>([field]);
  const nodeContextMenu = useContextMenu<{
    path: string;
    value: unknown;
    target?: ResultMenuTarget;
    node?: NestedNodeRef;
  }>();
  const referenceMenu = useReferenceMenu(nodeContextMenu.position);

  const handleEditValue = useCallback(
    (path: string, val: unknown) => {
      if (onEditValue) {
        const fullPath = rowIndex !== undefined ? `doc[${rowIndex}].${path}` : path;
        onEditValue(fullPath, val);
      }
    },
    [onEditValue, rowIndex]
  );

  const handleBreadcrumbChange = useCallback((fullPath: string) => {
    setBreadcrumbPath(fullPath.split('.'));
  }, []);

  /**
   * The menu's target is captured when it opens: the result's generation, the
   * row when the viewer has one, and the field. Its rows follow the cell's rules: Edit Value is
   * off with the reason when the editor would refuse.
   */
  const handleNodeContextMenu = useCallback(
    (e: React.MouseEvent, path: string, val: unknown) => {
      const key = path.includes('.') ? path.split('.').pop()! : path;
      const target = resultActions?.target('node', {
        ...(doc && rowIndex !== undefined ? { row: { index: rowIndex, document: doc } } : {}),
        field: {
          path,
          editPath: rowIndex !== undefined ? `doc[${rowIndex}].${path}` : path,
          key,
          value: val,
          complex: isExpandable(val)
        }
      });
      nodeContextMenu.open(e, { path, value: val, ...(target ? { target } : {}) });
    },
    [nodeContextMenu, resultActions, doc, rowIndex]
  );
  /** A SQL value's node: its own menu, not MongoDB's result actions. */
  const handleNodeMenu = useCallback(
    (e: React.MouseEvent, node: NestedNodeRef) => {
      nodeContextMenu.open(e, { path: node.path, value: node.value, node });
    },
    [nodeContextMenu]
  );
  // A new result closes an open menu.
  const closeNodeMenu = nodeContextMenu.close;
  useTransitionEffect(() => {
    closeNodeMenu();
  }, [resultGeneration, closeNodeMenu]);

  const nodeMenuSections = useMemo((): MenuSection[] => {
    const data = nodeContextMenu.data;
    if (!data) return [];
    // A value the Database Map calls a reference, first: the same item the table and the tree offer.
    const reference = referenceMenuSection(data.path, data.value, referenceMenu);
    if (data.node && nodeMenu) return resultMenuSections(nodeMenu.sections(data.node), reference);
    if (!data.target || !resultActions) return [];
    return resultMenuSections(resultActions.sections(data.target), reference);
  }, [nodeContextMenu.data, referenceMenu, resultActions, nodeMenu]);

  return (
    <div
      className="flex flex-col h-full w-full"
      style={{
        backgroundColor: 'var(--color-section-resultViewer-rowAlternateBackground)',
        border: '1px solid var(--color-border)',
        borderRadius: noBottomRadius ? '4px 4px 0 0' : '4px',
        ...(noBottomRadius ? { borderBottom: 'none' } : {})
      }}
    >
      <div
        className="flex items-center border-b border-border"
        style={{
          backgroundColor: 'var(--color-section-resultViewer-rowAlternateBackground)',
          minHeight: '24px'
        }}
      >
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="hover:opacity-80 shrink-0 flex items-center justify-center w-6 h-6 text-foreground-tertiary"
            title="Close preview"
            style={{ background: 'none', border: 'none' }}
          >
            <MdClose size={13} />
          </button>
        )}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            flex: 1,
            minWidth: 0,
            overflow: 'hidden'
          }}
        >
          {breadcrumbPath.map((part, index) => (
            <div key={index} style={{ display: 'flex', alignItems: 'center' }}>
              <div
                style={{
                  padding: '2px 4px',
                  fontSize: 'var(--text-10px)',
                  color:
                    index === breadcrumbPath.length - 1
                      ? 'var(--color-foreground)'
                      : 'var(--color-foreground-secondary)',
                  fontFamily: 'monospace',
                  borderRight: '1px solid var(--color-border)',
                  backgroundColor:
                    index % 2 === 0
                      ? 'transparent'
                      : 'var(--color-section-resultViewer-rowHoverBackground)',
                  whiteSpace: 'nowrap'
                }}
              >
                {part}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div
        className={cn(
          'tv-nested-viewer-content flex-1 overflow-auto p-2 font-mono',
          isSmall ? 'text-xs' : 'text-sm',
          draftMark?.deleted && DELETED_CELL,
          draftMark?.conflict && CONFLICT_CELL
        )}
        title={
          draftMark?.deleted || draftMark?.conflict
            ? draftTitle(undefined, draftMark, 'document')
            : undefined
        }
      >
        <TreeNode
          name={field}
          value={value}
          level={0}
          isSmall={isSmall}
          onEditValue={handleEditValue}
          onBreadcrumbChange={handleBreadcrumbChange}
          searchTerm={searchTerm}
          {...(nodeMenu
            ? { onNodeMenu: handleNodeMenu }
            : { onNodeContextMenu: handleNodeContextMenu })}
          {...(onEditNode ? { onEditNode } : {})}
          {...(editingKey === undefined ? {} : { editingKey })}
          {...(editTitle === undefined ? {} : { editTitle })}
          {...(draftMark ? { draftMark } : {})}
        />
      </div>

      <Menu
        sections={nodeMenuSections}
        position={nodeContextMenu.position}
        open={nodeContextMenu.isOpen}
        onClose={nodeContextMenu.close}
      />
    </div>
  );
};
