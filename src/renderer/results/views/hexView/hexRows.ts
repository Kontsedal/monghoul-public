/**
 * The rows of the Hex view: 16 bytes a row, with an
 * 8-digit hex offset, the hex pairs, and the ASCII column with `.` for a byte that does not
 * print. Pure; a row is built when the view draws it, so a value of 1 MiB needs no list of rows.
 */

/** The bytes of one row. */
export const HEX_ROW_BYTES = 16;

export interface HexRow {
  offset: string;
  /** Each byte as two lowercase hex digits. */
  hex: string[];
  ascii: string;
}

export const hexRowCount = (length: number) => Math.ceil(length / HEX_ROW_BYTES);

export function hexRowOf(bytes: Uint8Array, index: number): HexRow {
  const start = index * HEX_ROW_BYTES;
  const row = bytes.subarray(start, start + HEX_ROW_BYTES);
  return {
    offset: start.toString(16).padStart(8, '0'),
    hex: Array.from(row, (byte) => byte.toString(16).padStart(2, '0')),
    ascii: Array.from(row, (byte) =>
      byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.'
    ).join('')
  };
}
