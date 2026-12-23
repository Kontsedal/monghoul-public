/**
 * The reference links in a result (`resultViewer.references.ts` holds the state, and
 * `referencePeek.tsx` draws the peeks they open). A context rather than props: the table's row and
 * header are memoized components three levels down, the table view is at the file-size cap, and
 * the tree view, the table's expanded object and every peek read the same links.
 *
 * The link shows on a row that is hovered or holds the focus, not on every cell, so a column of
 * ids does not become a column of icons. In a peek it always shows,
 * because a peek is small and its links are how it goes deeper.
 */
import './referenceLinks.css';
import type { MenuSection } from '@renderer/components/menu';
import {
  mayHoldReference,
  referencePath,
  singularOf
} from '@renderer/results/resultViewer.references';
import { IS_MAC } from '@renderer/utils/platform';
import { createContext, useContext, useMemo } from 'react';
import { MdAddLink, MdLink, MdLinkOff, MdNorthEast } from 'react-icons/md';

export type ReferenceLinks = {
  /** Field path → the collection it references. */
  targets: ReadonlyMap<string, string>;
  /**
   * The paths whose link is a sole Likely reference that no person confirmed. The link draws
   * dashed and says so in its tooltip.
   */
  unconfirmed?: ReadonlySet<string>;
  /** Peek, or with `open` open a query tab. `trigger` gets the focus back when the peek closes. */
  follow: (
    path: string,
    value: unknown,
    anchor: { left: number; top: number; bottom: number },
    open: boolean,
    trigger?: HTMLElement | null
  ) => void;
  /**
   * The result's own menu only, never a peek's: a peek shows another collection's document, and
   * its fields are not the result's. Field path → the collection a Likely reference names.
   */
  likely?: ReadonlyMap<string, string>;
  /** Confirm the Likely reference at a path. */
  confirm?: (path: string) => void;
  /** Not a Reference: dismiss the unconfirmed link at a path. */
  dismiss?: (path: string) => void;
  /** Open Add Relationship for a path. Absent when the result names no collection. */
  add?: (path: string) => void;
  /**
   * Which values link, when not `followable`'s: a SQL cell links by the text of each key column.
   */
  followable?: (value: unknown) => boolean;
  /** Whether a value may become a reference by hand, when not `mayHoldReference`'s. */
  mayAdd?: (path: string, value: unknown) => boolean;
  /** What a link shows: a SQL row, or a document. */
  noun?: 'row' | 'document';
};

/**
 * The links of one collection. The result view provides its own collection's, and each peek
 * provides the peeked collection's, so a link inside a peek opens the next peek.
 */
export const ReferenceLinksContext = createContext<ReferenceLinks | null>(null);

/** What a result view's context menu needs to offer Show Referenced Document, or to fix a link. */
export type ReferenceMenu = {
  hasReference: (path: string) => boolean;
  onShowReference: (path: string, value: unknown) => void;
  /** The collection a Likely reference at the path names, if the scan found one. */
  likelyTarget?: (path: string) => string | undefined;
  onConfirmReference?: (path: string) => void;
  /** Whether the link at the path is unconfirmed, so its menu offers Confirm and Not a Reference. */
  isUnconfirmed?: (path: string) => boolean;
  onDismissReference?: (path: string) => void;
  onAddRelationship?: (path: string) => void;
  /** The links' own value and add rules, and their noun (a SQL result's). */
  followable?: (value: unknown) => boolean;
  mayAdd?: (path: string, value: unknown) => boolean;
  noun?: 'row' | 'document';
};

/**
 * The menu's side of the links, for the table's and the tree's context menus. `position` is where
 * the menu opened, and the peek opens there. A path is the view's own (`doc[0].items[2].productId`
 * in the tree, `items.productId` in the table, `items.[2].productId` in the table's expanded
 * object), and `referencePath` reads all three.
 */
export function useReferenceMenu(position: { x: number; y: number } | null): ReferenceMenu | null {
  const links = useContext(ReferenceLinksContext);
  return useMemo(
    () =>
      links
        ? {
            hasReference: (path) => links.targets.has(referencePath(path)),
            onShowReference: (path, value) => {
              const at = position ?? { x: 0, y: 0 };
              links.follow(
                referencePath(path),
                value,
                { left: at.x, top: at.y, bottom: at.y },
                false
              );
            },
            ...(links.likely
              ? { likelyTarget: (path: string) => links.likely?.get(referencePath(path)) }
              : {}),
            ...(links.confirm
              ? { onConfirmReference: (path: string) => links.confirm?.(referencePath(path)) }
              : {}),
            ...(links.unconfirmed
              ? {
                  isUnconfirmed: (path: string) =>
                    links.unconfirmed?.has(referencePath(path)) === true
                }
              : {}),
            ...(links.dismiss
              ? { onDismissReference: (path: string) => links.dismiss?.(referencePath(path)) }
              : {}),
            ...(links.add
              ? { onAddRelationship: (path: string) => links.add?.(referencePath(path)) }
              : {}),
            ...(links.followable ? { followable: links.followable } : {}),
            ...(links.mayAdd ? { mayAdd: links.mayAdd } : {}),
            ...(links.noun ? { noun: links.noun } : {})
          }
        : null,
    [links, position]
  );
}

/**
 * The menu section for a reference, by what the map knows of the field:
 * 1. A linked reference: Show Referenced Document; an unconfirmed (sole Likely) link adds Confirm
 *    Reference and Not a Reference.
 * 2. A Likely-only reference: Confirm Reference, naming the collection in the label (menu rows have
 *    no tooltip).
 * 3. A value the scan would read as a reference (`mayHoldReference`): Add Relationship…
 * Null for anything else. Each row carries its action ID; the links' handlers run it, so the peek
 * opens where the menu did.
 */
export function referenceMenuSection(
  path: string,
  value: unknown,
  menu: ReferenceMenu | null | undefined
): MenuSection | null {
  if (!menu || !(menu.followable ?? followable)(value)) return null;
  const likely = menu.likelyTarget?.(path);
  const confirmItem = (target: string, confirm: (path: string) => void) => ({
    id: 'confirm-reference',
    actionId: 'databaseMap.reference.confirm',
    featureId: 'ctx.result.relationship',
    label: `Confirm Reference to ${target}`,
    icon: <MdLink size={14} />,
    onClick: () => confirm(path)
  });
  if (menu.hasReference(path)) {
    const items: MenuSection['items'] = [
      {
        id: 'show-reference',
        actionId: 'mongodb.reference.show',
        label: menu.noun === 'row' ? 'Show Referenced Row' : 'Show Referenced Document',
        icon: <MdNorthEast size={14} />,
        onClick: () => menu.onShowReference(path, value)
      }
    ];
    if (menu.isUnconfirmed?.(path)) {
      if (likely && menu.onConfirmReference) {
        items.push(confirmItem(likely, menu.onConfirmReference));
      }
      const dismiss = menu.onDismissReference;
      if (dismiss) {
        items.push({
          id: 'dismiss-reference',
          actionId: 'databaseMap.reference.dismiss',
          featureId: 'ctx.result.relationship',
          label: 'Not a Reference',
          icon: <MdLinkOff size={14} />,
          onClick: () => dismiss(path)
        });
      }
    }
    return { id: 'reference', items };
  }
  if (likely && menu.onConfirmReference) {
    return section(confirmItem(likely, menu.onConfirmReference));
  }
  const mayAdd = menu.mayAdd
    ? menu.mayAdd(path, value)
    : mayHoldReference(referencePath(path), value);
  if (menu.onAddRelationship && mayAdd) {
    const add = menu.onAddRelationship;
    return section({
      id: 'add-relationship',
      actionId: 'databaseMap.relationship.add',
      featureId: 'ctx.result.relationship',
      label: 'Add Relationship…',
      icon: <MdAddLink size={14} />,
      onClick: () => add(path)
    });
  }
  return null;
}

function section(item: MenuSection['items'][number]): MenuSection {
  return { id: 'reference', items: [item] };
}

/** Only a value that can be looked up: not missing, not null, not a document or an array. */
export function followable(value: unknown): boolean {
  if (value === null || value === undefined || Array.isArray(value)) return false;
  if (typeof value !== 'object') return true;
  const keys = Object.keys(value as object);
  // Extended JSON scalars (`{ $oid }`, `{ $uuid }`, `{ $numberLong }`) are one `$` key.
  return keys.length === 1 && (keys[0] ?? '').startsWith('$');
}

/**
 * The tooltip of a link that no person confirmed: "Likely reference to customers. Not confirmed."
 * The words say it, so a guess does not read as a fact where the dashes do not show.
 */
function unconfirmedTitle(target: string): string {
  return `Likely reference to ${target}. Not confirmed.`;
}

/**
 * The `→ customers` beside a column name in the header. An unconfirmed link's mark has a dashed
 * underline.
 */
export function ReferenceHeaderMark({ column }: { column: string }) {
  const links = useContext(ReferenceLinksContext);
  const target = links?.targets.get(column);
  if (!target) return null;
  const unconfirmed = links?.unconfirmed?.has(column) === true;
  return (
    <span
      className={`text-10 font-normal text-foreground-tertiary shrink-0${
        unconfirmed ? ' underline decoration-dashed underline-offset-2' : ''
      }`}
      title={unconfirmed ? unconfirmedTitle(target) : `References ${target}`}
    >
      → {target}
    </span>
  );
}

/** The link beside a reference value: a table cell's, or a tree row's (`path` is the map's). */
export function ReferenceCellLink({ column, value }: { column: string; value: unknown }) {
  const links = useContext(ReferenceLinksContext);
  const target = links?.targets.get(column);
  if (!links || !target || !(links.followable ?? followable)(value)) return null;
  const label = `Show the referenced ${singularOf(target)}`;
  const unconfirmed = links.unconfirmed?.has(column) === true;
  const open = `${label}. ${IS_MAC ? 'Cmd' : 'Ctrl'}+click opens it in a new tab.`;
  return (
    <button
      type="button"
      className={unconfirmed ? 'tv-ref-link tv-ref-link--unconfirmed' : 'tv-ref-link'}
      aria-label={unconfirmed ? `${label}. ${unconfirmedTitle(target)}` : label}
      title={unconfirmed ? `${unconfirmedTitle(target)} ${open}` : open}
      onClick={(e) => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        links.follow(
          column,
          value,
          { left: rect.left, top: rect.top, bottom: rect.bottom },
          e.ctrlKey || e.metaKey,
          e.currentTarget
        );
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <MdNorthEast size={12} aria-hidden="true" />
    </button>
  );
}
