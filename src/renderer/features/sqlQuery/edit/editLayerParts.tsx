/**
 * What the SQL grid's two layers share: the cell's layer
 * (`providerCellEditor.tsx`) and a JSON node's layer (`providerNodeEditor.tsx`). Their props, the
 * widths of the fields that grow out of the anchor, and the focus's way back to the field.
 */
import { signal } from '@kontsedal/olas-core';
import type { GridEdit } from '@renderer/features/sqlQuery/edit/providerQuery.gridEdit';
import type { EditCommit } from '@renderer/results/grid/anchoredEditor/toolbar';
import type { LayerPlace } from '@renderer/results/grid/anchoredEditor/useAnchorRect';
import type { SqlCategory } from '@shared/providers/sql/sqlResult';
import type { RefObject } from 'react';
import { isMonoCategory } from '../grid/providerCell';

/** The commit word of an edit that names none (`GridEdit.commit`): it stages. */
export const STAGE_WORD = signal<EditCommit>('Stage');

/** The width of the text box: at least 320 px, over the next cells. */
export const TEXT_BOX_WIDTH = 320;

/** How the cell under edit draws its text: a number column aligns right, a date is monospace. */
export interface CellLook {
  numeric: boolean;
  mono: boolean;
}

/** The look of a cell of this category and alignment, as `providerCell.tsx` draws it. */
export const cellLookOf = (category: SqlCategory | undefined, numeric: boolean): CellLook => ({
  numeric,
  mono: category !== undefined && isMonoCategory(category)
});

export interface SqlEditLayerProps {
  /** The SQL draft's edit, or an engine's adapter over its own draft (Redis). */
  edit: GridEdit;
  /** The layer's host in the grid shell. */
  hostRef: RefObject<HTMLDivElement | null>;
  /** The grid's scroll container. */
  scrollerRef: RefObject<HTMLDivElement | null>;
  lookOf: (columnId: string) => CellLook;
  isSmall: boolean;
  /** Scrolls the cell under edit into view: a key in the layer while its cell is out. */
  onReveal?: () => void;
}

/** Gives the focus back to the layer's field: a pick in the type chip's list took it. */
export const refocusField = (place: LayerPlace) =>
  requestAnimationFrame(() =>
    place.ref.current?.querySelector<HTMLElement>('[data-testid="edit-value"]')?.focus()
  );
