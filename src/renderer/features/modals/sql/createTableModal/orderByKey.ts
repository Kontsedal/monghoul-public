/**
 * ClickHouse Create Table's Order by field takes a key of several columns, such as `id, ts`. A
 * pick from the suggestion list completes the last part of the text and keeps the parts before it.
 * The comma rule is the builder's: a comma inside brackets or quotes, as in `toYYYYMM(ts), id`, does
 * not end a part. Pure.
 */
import { topLevelCommas } from '@shared/providers/sql/tableDesign/fragments';

/** A column the key can hold: `value` is the text a pick writes, `label` the column's name. */
export interface KeyColumn {
  value: string;
  label: string;
}

/** The parts of the key text, each trimmed. The last one is the part the user is typing. */
export function keyParts(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (const comma of topLevelCommas(text, 'clickhouse')) {
    parts.push(text.slice(start, comma).trim());
    start = comma + 1;
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** The part the user is typing: what the suggestion list filters by. */
export function lastKeyPart(text: string): string {
  return keyParts(text).at(-1) ?? '';
}

/** The columns the list offers: those the key does not hold in a part before the last. */
export function keyOptions(text: string, columns: readonly KeyColumn[]): KeyColumn[] {
  const held = new Set(keyParts(text).slice(0, -1));
  return columns.filter((column) => !held.has(column.value) && !held.has(column.label));
}

/** The text after a pick: the parts before the last, then the picked column. */
export function pickKeyColumn(text: string, picked: string): string {
  const commas = topLevelCommas(text, 'clickhouse');
  const last = commas.at(-1);
  if (last === undefined) return picked;
  return `${text.slice(0, last + 1).trimEnd()} ${picked}`;
}
