/** Pure helpers for reasoning about import/export file paths. */

/** The file formats the app can import. */
export type FileFormat = 'json' | 'csv' | 'excel';

/** A path ends with the extension in any case: `Orders.XLSX` is an Excel file. */
export const hasExtension = (filePath: string, extension: string): boolean =>
  filePath.toLowerCase().endsWith(extension);

/** The format a path implies, or `null` when the extension is unrecognised. */
export function detectFileFormat(path: string): FileFormat | null {
  const filePath = path.toLowerCase();
  if (filePath.endsWith('.csv') || filePath.endsWith('.tsv')) {
    return 'csv';
  }
  if (filePath.endsWith('.xlsx') || filePath.endsWith('.xls')) {
    return 'excel';
  }
  if (
    filePath.endsWith('.json') ||
    filePath.endsWith('.jsonl') ||
    filePath.endsWith('.ndjson') ||
    filePath.endsWith('.gz')
  ) {
    return 'json';
  }
  return null;
}

/**
 * The file's basename without its extension — the default collection name.
 *
 * Both separators, because the path comes from the native dialog: on Windows that is
 * `C:\Users\…\orders.json`, and splitting on `/` alone would suggest the whole path as the
 * collection name.
 */
export function extractCollectionName(filePath: string): string {
  const filename = filePath.split(/[/\\]/).pop() || '';
  return filename.replace(/\.(json|jsonl|ndjson|gz|csv|tsv|xlsx|xls)$/i, '');
}
