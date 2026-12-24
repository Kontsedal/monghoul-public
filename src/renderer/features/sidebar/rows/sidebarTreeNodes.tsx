/**
 * The connection tree's rows, drawn.
 *
 * `buildTreeNodes` (`features/sidebar/sidebar.helpers.ts`) builds each row as data
 * (`features/sidebar/rows/sidebar.rows.ts`): what its label, icon and end show. `toTreeNodes` draws that
 * data as the `Tree` component's nodes, with the pieces in `sidebar.treeRows.tsx`. The bridge
 * calls it once per new tree, so a row draws again only when the tree changes.
 */

import type { TreeNode } from '@renderer/components/tree';
import type {
  FolderActions,
  RowFacts,
  SidebarRow,
  SidebarRowIcon,
  SidebarRowLabel,
  SidebarRowSuffix
} from '@renderer/features/sidebar/rows/sidebar.rows';
import { TypeBadge } from '@renderer/results/values/extendedJSONDisplay';
import type React from 'react';
import {
  MdFolder as FolderIcon,
  MdFolderOpen as FolderOpenIcon,
  MdClose,
  MdCreateNewFolder,
  MdEdit
} from 'react-icons/md';
import {
  DimIcon,
  DimLabel,
  HiddenLabel,
  renderHiddenIcon,
  ShowAgainButton
} from './hiddenRowParts';
import { renderCatalogIcon } from './sidebar.catalogIcons';
import {
  FolderLabelEditor,
  highlightLabel,
  RefreshButton,
  renderCollectionCountBadge,
  renderIcon,
  renderStatusErrorIcon,
  renderValidationBadge,
  StatusLabel,
  StatusLinks,
  withShieldOverlay
} from './sidebar.treeRows';

/** The connection tree's rows as the `Tree` component's nodes. */
export function toTreeNodes(rows: readonly SidebarRow[]): TreeNode[] {
  return rows.map(toTreeNode);
}

function toTreeNode(row: SidebarRow): TreeNode {
  const label = drawLabel(row.label);
  const node: TreeNode = { id: row.id, label: row.dimmed ? <DimLabel>{label}</DimLabel> : label };
  if (row.title !== undefined) node.title = row.title;
  if (row.icon) {
    const icon = drawIcon(row.icon);
    node.icon = row.dimmed ? <DimIcon>{icon}</DimIcon> : icon;
  }
  if (row.suffix) node.suffix = drawSuffix(row.suffix);
  if (row.expandable !== undefined) node.expandable = row.expandable;
  if (row.stickyLevel !== undefined) node.stickyLevel = row.stickyLevel;
  if (row.children) node.children = row.children.map(toTreeNode);
  return node;
}

function drawLabel(label: SidebarRowLabel): React.ReactNode {
  switch (label.kind) {
    case 'name':
      if (
        label.connected === undefined &&
        !label.quiet &&
        !label.spoken &&
        !label.binary &&
        !label.dim
      ) {
        return highlightLabel(label.text, label.term);
      }
      return (
        <>
          {label.binary ? (
            <span style={{ color: 'var(--color-mongo-type-binary)' }}>
              {highlightLabel(label.text, label.term)}
            </span>
          ) : label.dim && label.term === '' ? (
            <>
              <span className="text-foreground-tertiary">{label.text.slice(0, label.dim)}</span>
              {label.text.slice(label.dim)}
            </>
          ) : (
            highlightLabel(label.text, label.term)
          )}
          {/* A PostgreSQL root's type, for a screen reader only: no engine shows a type word
              on its row, and the connection's hover card names it. */}
          {label.quiet && <span className="sr-only">, {label.quiet}</span>}
          {/* The icon's shape says this to a sighted reader. See `renderIcon`. */}
          {label.connected !== undefined && (
            <span className="sr-only">{label.connected ? ', connected' : ', not connected'}</span>
          )}
          {/* A catalog row's kind, which its icon says to the eye. */}
          {label.spoken && <span className="sr-only">, {label.spoken}</span>}
        </>
      );
    case 'text':
      return label.text;
    case 'column':
      return (
        <>
          {label.text}
          <span aria-hidden="true" className="ml-1.5 text-11 text-foreground-tertiary">
            {label.detail}
          </span>
          <span className="sr-only">, {label.spoken}</span>
        </>
      );
    case 'index':
      return (
        <span className="text-11" style={{ opacity: 0.85 }}>
          {label.text}
        </span>
      );
    case 'folderEditor':
      return (
        <FolderLabelEditor
          initialName={label.initialName}
          onCommit={label.onCommit}
          onCancel={label.onCancel}
        />
      );
    case 'status':
      return <StatusLabel parentId={label.parentId} line={label.line} />;
    case 'hidden':
      return <HiddenLabel count={label.count} noun={label.noun} />;
  }
}

function drawIcon(icon: SidebarRowIcon): React.ReactNode {
  switch (icon.kind) {
    case 'item': {
      const drawn = renderIcon(icon.itemId, icon.loading, icon.color, icon.connected, icon.engine);
      return icon.shield ? withShieldOverlay(drawn) : drawn;
    }
    case 'folder':
      return icon.open ? (
        <FolderOpenIcon size={16} color="var(--color-foreground-tertiary)" />
      ) : (
        <FolderIcon size={16} color="var(--color-foreground-tertiary)" />
      );
    case 'catalog':
      return renderCatalogIcon(icon.catalog, icon.color);
    case 'keyType':
      return (
        <span className="flex w-11 items-center" data-testid="redis-key-type">
          {icon.type && <TypeBadge type={icon.type} colorType={icon.token} compact />}
        </span>
      );
    case 'error':
      return renderStatusErrorIcon();
    case 'hidden':
      return renderHiddenIcon();
  }
}

function drawSuffix(suffix: SidebarRowSuffix): React.ReactNode {
  const { count, validation, refresh, folder, statusActions, keyFacts, show } = suffix;
  if (keyFacts) return <KeyFacts facts={keyFacts} />;
  if (folder) return <FolderButtons folderId={folder.folderId} actions={folder.actions} />;
  if (statusActions) return <StatusLinks actions={statusActions} />;
  if (validation) return renderValidationBadge(validation);
  const refreshButton = refresh ? (
    <RefreshButton
      rowId={refresh.rowId}
      label={refresh.label}
      busy={refresh.busy}
      onRefresh={refresh.onRefresh}
    />
  ) : undefined;
  // A hidden child's Show Again comes before its refresh button.
  const button = show ? (
    <>
      <ShowAgainButton rowId={show.rowId} title={show.title} run={show.run} />
      {refreshButton}
    </>
  ) : (
    refreshButton
  );
  if (!('count' in suffix)) return button;
  // An `indexes` row draws one fragment whether or not its count is known yet, so the count's
  // arrival keeps the button's element and its focus.
  return (
    <>
      {count === undefined ? undefined : renderCollectionCountBadge(count)}
      {button}
    </>
  );
}

/** A Redis key's type badge and TTL, or its note, at the row's end. */
function KeyFacts({ facts }: { facts: RowFacts }) {
  return (
    <span className="ml-2 flex items-center gap-1.5 shrink-0" title={facts.title}>
      {facts.type && <TypeBadge type={facts.type} colorType={facts.token} compact />}
      {facts.ttl && (
        <span className="text-11 text-foreground-tertiary tabular-nums">{facts.ttl}</span>
      )}
      {facts.note && <span className="text-11 text-foreground-tertiary">{facts.note}</span>}
    </span>
  );
}

/** A folder's hover buttons: a new subfolder, a rename and a delete. */
function FolderButtons({ folderId, actions }: { folderId: string; actions: FolderActions }) {
  return (
    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
      {actions.onCreateSubfolder && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.onCreateSubfolder?.(folderId);
          }}
          className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
          title="New subfolder"
        >
          <MdCreateNewFolder size={12} />
        </button>
      )}
      {actions.onRenameFolder && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.onRenameFolder?.(folderId);
          }}
          className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-foreground)]"
          title="Rename folder"
        >
          <MdEdit size={12} />
        </button>
      )}
      {actions.onRemoveFolder && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.onRemoveFolder?.(folderId);
          }}
          className="transition-colors p-0.5 text-[var(--color-foreground-tertiary)] hover:text-[var(--color-error)]"
          title="Delete folder"
        >
          <MdClose size={12} />
        </button>
      )}
    </div>
  );
}
