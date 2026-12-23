import { describe, expect, it } from 'bun:test';
import { RD_INSPECTOR_PAGE } from '@shared/providers/redis/redisLimits';
import { isCutCell, type SqlCell } from '@shared/providers/tabular';
import {
  bytesCell,
  columnsOf,
  offsetOf,
  tableOf
} from '@sidecar/providers/redis/redisReaders/common';
import { REDIS_COLUMN_FORMAT } from '@sidecar/providers/redis/run/redisResultSchema';
import { neutralColumnSchemaOf, tabularSchemaOf } from '@sidecar/providers/sql/run/sqlResultSchema';

/**
 * The cell of a value's bytes and the inspector's tables: valid UTF-8 is the exact text, other
 * bytes are exact hex, a long value is cut where the schema allows, and every table passes the
 * stored Redis table schema.
 */

const MIB = 1024 * 1024;
const schema = tabularSchemaOf(neutralColumnSchemaOf(REDIS_COLUMN_FORMAT), true);
const enc = new TextEncoder();

/** The bytes a whole cell stands for. */
function bytesOfCell(cell: SqlCell): Uint8Array {
  if (typeof cell === 'string') return enc.encode(cell);
  if (cell?.kind === 'bytes') return Buffer.from(cell.hex, 'hex');
  throw new Error('not a whole cell');
}

describe('bytesCell', () => {
  it('keeps valid UTF-8 as the exact text: NUL, U+202E and a leading U+FEFF stay', () => {
    const text = '﻿a\x00b‮c\x1b';
    expect(bytesCell(enc.encode(text))).toBe(text);
  });

  it('gives bytes that are not UTF-8 as exact hex with their count', () => {
    expect(bytesCell(Uint8Array.from([0xc3, 0x28]))).toEqual({
      kind: 'bytes',
      hex: 'c328',
      originalBytes: 2
    });
  });

  it('cuts a text of 1 MiB and 1 byte before the character that straddles the bound', () => {
    // 1 MiB minus 1 byte of `a`, then a 3-byte character: 1 MiB plus 2 bytes.
    const text = `${'a'.repeat(MIB - 1)}€`;
    const cell = bytesCell(enc.encode(text));
    expect(cell).toEqual({
      kind: 'truncated',
      prefix: 'a'.repeat(MIB - 1),
      originalBytes: MIB + 2
    });
    expect(isCutCell(cell)).toBe(true);
    expect(bytesCell(enc.encode('a'.repeat(MIB)))).toBe('a'.repeat(MIB));
  });

  it('cuts bytes over 512 KiB to the hex of their start', () => {
    const bytes = new Uint8Array(MIB).fill(0xff);
    const cell = bytesCell(bytes);
    expect(cell).toMatchObject({ kind: 'bytes', originalBytes: MIB });
    expect((cell as { hex: string }).hex.length).toBe(MIB);
    expect(isCutCell(cell)).toBe(true);
  });

  it('1,000 random byte strings give back their exact bytes', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let n = 0; n < 1_000; n++) {
      // Half are text with some multi-byte characters, half any bytes.
      const bytes =
        n % 2 === 0
          ? enc.encode(
              Array.from({ length: random() % 40 }, () =>
                String.fromCodePoint([0x41, 0xe9, 0x20ac, 0x1f600, 0][random() % 5] as number)
              ).join('')
            )
          : Uint8Array.from({ length: random() % 40 }, () => random() % 256);
      expect([...bytesOfCell(bytesCell(bytes))]).toEqual([...bytes]);
    }
  });
});

describe('tableOf and columnsOf', () => {
  it('a table of whole and cut cells passes the stored Redis table schema', () => {
    const columns = columnsOf([
      ['index', 'integer', 'integer'],
      ['value', 'text', 'bulk']
    ]);
    expect(columns[1]).toEqual({
      id: 'c1',
      ordinal: 1,
      name: 'value',
      typeName: 'bulk',
      format: 'redis-text',
      category: 'text'
    });
    const whole = tableOf(columns, [
      ['0', 'a'],
      ['1', bytesCell(Uint8Array.from([0xff]))]
    ]);
    expect(whole.completeness).toMatchObject({ valuesComplete: true, reason: 'complete' });
    expect(schema.safeParse(whole).success).toBe(true);
    const cut = tableOf(columns, [['0', bytesCell(new Uint8Array(MIB).fill(0xff))]]);
    expect(cut.completeness).toMatchObject({ valuesComplete: false, reason: 'value-limit' });
    expect(schema.safeParse(cut).success).toBe(true);
  });
});

describe('the bounds', () => {
  it('a batch over a bound is asked again with 1,000, then 100, 10 and 1', () => {
    expect(RD_INSPECTOR_PAGE.shrink).toEqual([1_000, 100, 10, 1]);
  });

  it('offsetOf reads a decimal cursor, never a stream ID or a number past 2^53', () => {
    expect(offsetOf('0')).toBe(0);
    expect(offsetOf('1048576')).toBe(1_048_576);
    expect(offsetOf('1-2')).toBeNull();
    expect(offsetOf('01')).toBeNull();
    expect(offsetOf('9007199254740993')).toBeNull();
  });
});
