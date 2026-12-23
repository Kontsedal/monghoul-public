import { HEX_ROW_BYTES, hexRowCount, hexRowOf } from '@renderer/results/views/hexView/hexRows';
import { describe, expect, it } from 'vitest';

/**
 * The rows of the Hex view: the offset, the hex pairs and the ASCII column of each row of 16 bytes,
 * built on demand.
 */

describe('hexRowOf', () => {
  it('gives the offset, the pairs and the ASCII with a dot for a byte that does not print', () => {
    const bytes = Uint8Array.from([0xff, 0x41, 0x20, 0x7e, 0x7f, 0x00, ...Array(12).fill(0x62)]);
    expect(hexRowOf(bytes, 0)).toEqual({
      offset: '00000000',
      hex: [
        'ff',
        '41',
        '20',
        '7e',
        '7f',
        '00',
        '62',
        '62',
        '62',
        '62',
        '62',
        '62',
        '62',
        '62',
        '62',
        '62'
      ],
      ascii: '.A ~..bbbbbbbbbb'
    });
    // The last row is short.
    expect(hexRowOf(bytes, 1)).toEqual({ offset: '00000010', hex: ['62', '62'], ascii: 'bb' });
    expect(hexRowCount(bytes.length)).toBe(2);
    expect(hexRowCount(0)).toBe(0);
    expect(HEX_ROW_BYTES).toBe(16);
  });

  it('reads any row of 1 MiB on demand', () => {
    const bytes = new Uint8Array(1024 * 1024).map((_, i) => i % 256);
    expect(hexRowCount(bytes.length)).toBe(65_536);
    expect(hexRowOf(bytes, 65_535)).toMatchObject({ offset: '000ffff0', hex: expect.any(Array) });
    expect(hexRowOf(bytes, 65_535).hex[15]).toBe('ff');
  });
});
