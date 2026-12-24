/**
 * The pure parts of the result grid (`providerResultGrid.tsx`), apart so the grid's file stays
 * under the size cap once it drew a table with no SQL result.
 */
import { computed } from '@kontsedal/olas-core';
import type { ResultTarget } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { createCanvasMeasurer } from '@renderer/results/views/tableView/columnAutoFit';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';

/** The menu open on the grid: its target and where it shows. */
export interface OpenMenu {
  target: ResultTarget;
  position: { x: number; y: number };
}

/** The key values of a grid with no links: none. */
export const NO_KEY_VALUES = computed(() => (_columnId: string, _cellOf: unknown) => undefined);

/** An auto-fit that cannot measure (no canvas) leaves the column to the text estimate. */
export const canMeasure = () => createCanvasMeasurer() !== null;

/** The categories whose cut text misleads: a number's leading digits hide its size. */
export const NUMBER_CATEGORIES: ReadonlySet<SqlColumn['category']> = new Set([
  'integer',
  'decimal',
  'float'
]);
