/**
 * The words of a ClickHouse plan's indexes, and the deepest step a walk
 * of the plan reads. The plan model (`planModel.clickhouse.ts`) and the Explain view's stage cards
 * read the same text.
 */
import type { ClickhouseIndexUse } from '../clickhouse/clickhousePlan';

const count = (n: number) => n.toLocaleString('en-US');

/** One index's line: `1 of 98 granules, 1 of 1 parts · (user_id in [5, 5])`. */
export function clickhouseIndexLine(index: ClickhouseIndexUse): string {
  const parts: string[] = [];
  if (index.selectedGranules !== undefined && index.initialGranules !== undefined) {
    parts.push(`${count(index.selectedGranules)} of ${count(index.initialGranules)} granules`);
  }
  if (index.selectedParts !== undefined && index.initialParts !== undefined) {
    parts.push(`${count(index.selectedParts)} of ${count(index.initialParts)} parts`);
  }
  const condition =
    index.condition !== undefined && index.condition !== 'true' ? ` · ${index.condition}` : '';
  return `${parts.join(', ') || 'no counts'}${condition}`;
}

/** An index's label: its type, a skip index's name, and its keys. */
export function clickhouseIndexLabel(index: ClickhouseIndexUse): string {
  const name = index.name ? ` ${index.name}` : '';
  const keys = index.keys?.length ? ` (${index.keys.join(', ')})` : '';
  return `${index.type}${name}${keys}`;
}
