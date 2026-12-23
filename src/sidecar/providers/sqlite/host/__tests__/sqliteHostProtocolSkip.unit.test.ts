import { describe, expect, it } from 'bun:test';
import { SQL_PAGE_OFFSET_MAX } from '@shared/providers/sql/sqlLimits';
import { sqliteHostRequestSchema } from '@sidecar/providers/sqlite/host/sqliteHostProtocol';

/** The host's `skip` of a window: its bounds. */

const query = (skip: unknown) =>
  sqliteHostRequestSchema.safeParse({
    id: 1,
    op: 'query',
    sql: 'SELECT 1',
    params: [],
    cap: 10,
    skip
  });

describe('the query op of a window', () => {
  it('takes a whole skip from 0 to the deepest window, and nothing else', () => {
    expect(query(0).success).toBe(true);
    expect(query(SQL_PAGE_OFFSET_MAX).success).toBe(true);
    expect(query(SQL_PAGE_OFFSET_MAX + 1).success).toBe(false);
    expect(query(-1).success).toBe(false);
    expect(query(1.5).success).toBe(false);
    expect(query('5').success).toBe(false);
  });
});
