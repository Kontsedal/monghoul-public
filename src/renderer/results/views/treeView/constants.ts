// Layout geometry for the tree result view, shared between TreeView.view and
// the extracted TreeRow so neither has to import from the other.

/** Fixed height of every tree row (px). Also the virtualizer's estimateSize. */
export const ROW_HEIGHT = 24;
/** Minimum width the resizable key column can shrink to (px). */
export const MIN_KEY_AREA_WIDTH = 120;
/** Minimum width reserved for the value column when clamping the key column (px). */
export const MIN_VALUE_WIDTH = 60;
/**
 * The type column's width at the stock 14px base size (px), for the key column's clamp only. The
 * cells size themselves to the widest type name (`typeColumn.tsx`): `Decimal128` is 57.8px as a
 * badge, and the cell's padding adds 16.
 */
export const TYPE_COL_WIDTH = 74;
/** Width of the leading checkbox gutter, present only while documents are selected (px). */
export const SELECT_COL_WIDTH = 22;
