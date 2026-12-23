/**
 * The export source of a console result: what the header's Export menu offers for the shown
 * reply. The sidecar writes the file from the stored result; the window sends no rows.
 *
 * A success with a reply has a source: the formats its shape offers (a flat reply's table in
 * CSV, TSV, JSON and Excel; any other reply in JSON), whether a value is cut (the menu asks
 * first), the count's noun, and no All rows: a Redis reply has no next page. An error, a stop, a
 * withheld or an unreadable result has none, so the header draws no Export button.
 */

import type {
  ExportFormat,
  SqlExportSource
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { redisExportFormats, redisResultHasCut } from '@shared/providers/redis/redisResultExport';
import type { SqlExportFormat } from '@shared/providers/sql/sqlResultExport';
import { itemNoun, keptCount } from './redisConsole.reply';

/** The cuts that leave items out; a value cut keeps every item. */
const PARTIAL = new Set(['item-limit', 'byte-limit', 'depth-limit']);

/** The menu's name of each server format. */
const MENU_FORMATS: Record<SqlExportFormat, ExportFormat> = {
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  xlsx: 'excel'
};

export function consoleExportSource(result: RedisResult | undefined): SqlExportSource | undefined {
  if (result?.status !== 'success' || !result.reply || result.rowsWithheld) {
    return undefined;
  }
  return {
    engine: 'redis',
    hasCut: redisResultHasCut(result),
    formats: redisExportFormats(result).map((format) => MENU_FORMATS[format]),
    unit: itemNoun(result.reply),
    ...(PARTIAL.has(result.completeness.reason)
      ? { partial: true, kept: keptCount(result.reply) }
      : {})
  };
}
