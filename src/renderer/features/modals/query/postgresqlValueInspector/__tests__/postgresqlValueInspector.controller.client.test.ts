import { createTestController } from '@kontsedal/olas-core/testing';
import { postgresqlValueInspectorController } from '@renderer/features/modals/query/postgresqlValueInspector/postgresqlValueInspector.controller';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import { describe, expect, it, vi } from 'vitest';

/**
 * The value inspector of a PostgreSQL cell: the exact text and its byte count, a cut value's prefix
 * and the server's count, NULL, and Copy value or Copy prefix.
 */

const COLUMN: SqlColumn = {
  id: 'c0',
  ordinal: 0,
  name: 'note',
  typeOid: 25,
  typeName: 'text',
  format: 'postgres-text',
  category: 'text'
};

function setup(cell: SqlCell, column: SqlColumn = COLUMN, ordinal?: number) {
  const copied: string[] = [];
  const toast = { success: vi.fn(), error: vi.fn() };
  const closed: string[] = [];
  const c = createTestController(postgresqlValueInspectorController, {
    deps: {
      clipboard: { writeText: async (text: string) => copied.push(text) },
      toast,
      modals: { close: (id: string) => closed.push(id) }
    } as never,
    props: { column, cell, rowNumber: 7, modalId: 'm1', ...(ordinal ? { ordinal } : {}) }
  });
  return { api: c.api, copied, toast, closed };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the value inspector', () => {
  it('shows the exact text and its UTF-8 bytes, and copies the value', async () => {
    const { api, copied, toast, closed } = setup('naïve 😀');
    expect(api.text).toBe('naïve 😀');
    expect(api.bytes).toBe(11);
    expect(api.truncated).toBe(false);
    expect(api.isNull).toBe(false);
    api.copy();
    await flush();
    expect(copied).toEqual(['naïve 😀']);
    expect(toast.success).toHaveBeenCalledWith('Copied to clipboard');
    api.close();
    expect(closed).toEqual(['m1']);
  });

  it('a cut value shows its prefix and the server byte count, and copies the prefix only', async () => {
    const { api, copied, toast } = setup({
      kind: 'truncated',
      prefix: 'abc',
      originalBytes: 2_000_000
    });
    expect(api.truncated).toBe(true);
    expect(api.text).toBe('abc');
    expect(api.bytes).toBe(2_000_000);
    api.copy();
    await flush();
    expect(copied).toEqual(['abc']);
    expect(toast.success).toHaveBeenCalledWith('Prefix copied');
  });

  it('NULL has no text and copies nothing', async () => {
    const { api, copied } = setup(null);
    expect(api.isNull).toBe(true);
    expect(api.text).toBeNull();
    expect(api.bytes).toBeNull();
    api.copy();
    await flush();
    expect(copied).toEqual([]);
  });
});

describe('the value inspector of bytes that are not UTF-8', () => {
  it('says the value is bytes, shows its hex and the server count, and copies the hex', async () => {
    const { api, copied } = setup({ kind: 'bytes', hex: 'ff41', originalBytes: 2 });
    expect([api.binary, api.truncated, api.text, api.bytes]).toEqual([true, false, '\\xff41', 2]);
    api.copy();
    await flush();
    expect(copied).toEqual(['\\xff41']);
    expect(setup('\\xff41').api.binary).toBe(false);
  });
});

describe('the value inspector: bytea size and repeated column names', () => {
  const BYTEA: SqlColumn = {
    id: 'c1',
    ordinal: 1,
    name: 'blob',
    typeOid: 17,
    typeName: 'bytea',
    format: 'postgres-text',
    category: 'binary'
  };

  it("a bytea's size is its bytes, not the length of its hex text", () => {
    expect(setup('\\x00ff', BYTEA).api.bytes).toBe(2);
    expect(setup('\\x', BYTEA).api.bytes).toBe(0);
    // A cut bytea: the server counted the hex text, `\x` and two digits a byte.
    const cut = setup({ kind: 'truncated', prefix: '\\x00ff', originalBytes: 2_000_002 }, BYTEA);
    expect(cut.api.bytes).toBe(1_000_000);
    // The same text in a text column is text.
    expect(setup('\\x00ff').api.bytes).toBe(6);
  });

  it("a repeated column name carries the grid's #n; a name the result has once does not", () => {
    expect(setup('a', COLUMN, 2).api.columnLabel).toBe('note #2');
    expect(setup('a').api.columnLabel).toBe('note');
  });
});
