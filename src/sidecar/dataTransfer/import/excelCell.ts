/** What an Excel cell shows, for the MongoDB import and the SQL import. */

/**
 * The plain value of a cell. ExcelJS gives an object for a rich text, a formula, a link and an
 * error. A formula is its last result, a link is its text, and an error is its code (`#N/A`).
 */
export function excelCellValue(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || value instanceof Date) return value;
  const cell = value as {
    richText?: { text: string }[];
    result?: unknown;
    text?: unknown;
    error?: unknown;
  };
  if (cell.richText) return cell.richText.map((part) => part.text).join('');
  if ('formula' in cell || 'sharedFormula' in cell || 'result' in cell) {
    return excelCellValue(cell.result ?? null);
  }
  if (cell.text !== undefined) return excelCellValue(cell.text);
  if (cell.error !== undefined) return String(cell.error);
  return value;
}

/** A cell as text: a date is its ISO text, and an empty cell is null. */
export function excelText(value: unknown): string | null {
  const plain = excelCellValue(value);
  if (plain === null || plain === undefined || plain === '') return null;
  if (plain instanceof Date) return plain.toISOString();
  return typeof plain === 'object' ? JSON.stringify(plain) : String(plain);
}
