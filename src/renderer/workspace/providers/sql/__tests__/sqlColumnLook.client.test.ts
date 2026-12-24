import { clickhouseColumnLook } from '@renderer/workspace/providers/sql/sqlColumnLook';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * The exact look ClickHouse gives a column: a type with its own color has no instant, and the look
 * holds `null`, never `undefined`, for what it does not have.
 */
const look = (typeName: string) => clickhouseColumnLook({ typeName } as SqlColumn);

describe("ClickHouse's column look, whole", () => {
  it('gives UUID its token and no instant', () => {
    expect(look('UUID')).toStrictEqual({ token: 'uuid', instant: null });
    expect(look('Nullable(UUID)')).toStrictEqual({ token: 'uuid', instant: null });
  });

  it('gives a 64-bit integer its token and no instant', () => {
    expect(look('Int64')).toStrictEqual({ token: 'long', instant: null });
  });

  it('gives any other type the plain look', () => {
    expect(look('String')).toStrictEqual({ token: null, instant: null });
  });
});
