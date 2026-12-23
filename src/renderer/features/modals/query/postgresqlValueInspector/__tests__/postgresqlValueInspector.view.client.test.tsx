import { PostgresqlValueInspector } from '@renderer/features/modals/query/postgresqlValueInspector';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The value inspector's frame: the column, the type and OID, the bytes, the value or NULL, the cut
 * note, and Copy value or Copy prefix. The controller is a fake; the modal frame is a plain
 * container.
 */
const modal = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/workspace/modals/useModalApi', () => ({ useModalApi: () => modal.api }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('div', { role: 'dialog', 'aria-label': title }, children)
}));

const COLUMN = {
  id: 'c0',
  ordinal: 0,
  name: 'total',
  typeOid: 1700,
  typeName: 'numeric',
  format: 'postgres-text',
  category: 'decimal'
} as SqlColumn;

function show(over: Record<string, unknown>) {
  const api = {
    column: COLUMN,
    columnLabel: 'total',
    rowNumber: 3,
    isNull: false,
    truncated: false,
    text: '1234567890.123456789',
    bytes: 20,
    copy: vi.fn(),
    close: vi.fn(),
    ...over
  };
  modal.api = api;
  render(
    <PostgresqlValueInspector column={COLUMN} cell={api.text as string | null} rowNumber={3} />
  );
  return api;
}

describe('the value inspector frame', () => {
  it("shows a ClickHouse column's type text with no OID", () => {
    const column = {
      id: 'c0',
      ordinal: 0,
      name: 'at',
      typeName: "DateTime64(3, 'UTC')",
      format: 'clickhouse-json',
      category: 'timestamp'
    } as SqlColumn;
    modal.api = {
      column,
      columnLabel: 'at',
      rowNumber: 1,
      isNull: false,
      truncated: false,
      text: '2026-10-24 08:05:00.123',
      bytes: 23,
      copy: vi.fn(),
      close: vi.fn()
    };
    render(
      <PostgresqlValueInspector column={column} cell="2026-10-24 08:05:00.123" rowNumber={1} />
    );
    expect(screen.getByTestId('inspector-type')).toHaveTextContent(/^DateTime64\(3, 'UTC'\)$/);
  });

  it('shows the column, the type and OID, the size and the exact value; Copy value copies', () => {
    const api = show({});
    expect(screen.getByTestId('inspector-column')).toHaveTextContent('total (row 3)');
    expect(screen.getByTestId('inspector-type')).toHaveTextContent('numeric (OID 1700)');
    expect(screen.getByTestId('inspector-bytes')).toHaveTextContent('20 bytes');
    expect(screen.getByTestId('inspector-value')).toHaveTextContent('1234567890.123456789');
    expect(screen.queryByTestId('inspector-truncated')).toBeNull();
    fireEvent.click(screen.getByTestId('inspector-copy'));
    expect(api.copy).toHaveBeenCalled();
    expect(screen.getByTestId('inspector-copy')).toHaveTextContent('Copy value');
  });

  it("a repeated column name shows the grid's #n", () => {
    show({ columnLabel: 'total #2' });
    expect(screen.getByTestId('inspector-column')).toHaveTextContent('total #2 (row 3)');
  });

  it('a cut value says so and offers Copy prefix', () => {
    show({ truncated: true, text: 'abc', bytes: 2_000_000 });
    expect(screen.getByTestId('inspector-truncated')).toBeInTheDocument();
    expect(screen.getByTestId('inspector-bytes')).toHaveTextContent('2,000,000 bytes');
    expect(screen.getByTestId('inspector-copy')).toHaveTextContent('Copy prefix');
  });

  it('NULL shows NULL and offers no copy', () => {
    show({ isNull: true, text: null, bytes: null });
    expect(screen.getByTestId('inspector-bytes')).toHaveTextContent('NULL');
    expect(screen.queryByTestId('inspector-value')).toBeNull();
    expect(screen.queryByTestId('inspector-copy')).toBeNull();
  });
});
