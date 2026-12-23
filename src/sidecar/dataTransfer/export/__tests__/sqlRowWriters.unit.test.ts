import { describe, expect, it } from 'bun:test';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { excelCell } from '@shared/providers/sql/sqlResultExport';
import { delimitedLine, jsonRowText } from '@sidecar/dataTransfer/export/sqlRowWriters';
import { bytesCellsNotice, rowBytes } from '@sidecar/providers/sql/transfer/sqlTableReader';

/** A table export's row of bytes that are not UTF-8 text. */

const column = (name: string): SqlColumn => ({
  id: 'c0',
  ordinal: 0,
  name,
  typeName: 'String',
  format: 'clickhouse-json',
  category: 'text'
});

describe('a bytes value in a table export', () => {
  const bytes = { kind: 'bytes' as const, hex: 'ff41', originalBytes: 2 };

  it('JSON keeps its kind, apart from the text \\xff41', () => {
    const columns = [column('b'), { ...column('t'), id: 'c1', ordinal: 1 }];
    expect(jsonRowText([bytes, '\\xff41'], columns, false)).toBe(
      '{"b":{"kind":"bytes","hex":"ff41","originalBytes":2},"t":"\\\\xff41"}'
    );
  });

  it('Excel writes the hex as text; the notice counts once with a total', () => {
    expect(excelCell(bytes, column('b'))).toEqual({ value: '\\xff41' });
    expect(bytesCellsNotice(1)).toMatch(/^1 value was bytes/);
    expect(bytesCellsNotice(1200)).toMatch(/^1,200 values were bytes/);
  });

  it('CSV writes \\x and its hex, and the byte budget counts what the file writes', () => {
    expect(delimitedLine([bytes, null, 'a'], ',')).toBe('\\xff41,,a\n');
    expect(rowBytes([bytes, 'ab', null])).toBe(6 + 2);
  });
});
