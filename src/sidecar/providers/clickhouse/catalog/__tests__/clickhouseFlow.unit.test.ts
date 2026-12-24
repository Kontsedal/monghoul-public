import { describe, expect, it } from 'bun:test';
import { materializedViewTarget } from '@sidecar/providers/clickhouse/catalog/clickhouseDescribe';

/**
 * The table a ClickHouse materialized view writes: its `TO` target read from the CREATE text by
 * tokens, with a quoted name's escapes read; `inner` for a view that keeps its rows in its own
 * inner table; null when the text does not read.
 */

describe("a materialized view's target", () => {
  it('reads TO db.table, TO table and quoted names', () => {
    expect(
      materializedViewTarget(
        'CREATE MATERIALIZED VIEW shop.mv TO shop.daily (`d` Date) AS SELECT 1',
        'shop'
      )
    ).toEqual({ table: 'shop.daily' });
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW mv TO daily AS SELECT 1', 'shop')
    ).toEqual({ table: 'shop.daily' });
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW mv TO `my db`.`t 1` AS SELECT 1', 'shop')
    ).toEqual({ table: 'my db.t 1' });
  });

  it('reads the escapes of a quoted target', () => {
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW mv TO `a\\`b`.`c\\\\d` AS SELECT 1', 'shop')
    ).toEqual({ table: 'a`b.c\\d' });
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW mv TO "x""y" AS SELECT 1', 'shop')
    ).toEqual({ table: 'shop.x"y' });
  });

  it('an inner table: no TO, or TO INNER UUID', () => {
    expect(
      materializedViewTarget(
        'CREATE MATERIALIZED VIEW shop.mv ENGINE = MergeTree ORDER BY d AS SELECT d FROM t',
        'shop'
      )
    ).toBe('inner');
    expect(
      materializedViewTarget(
        "CREATE MATERIALIZED VIEW shop.mv TO INNER UUID '3bd68e3c-2693-4352-ad66-a66eba9e345e' ENGINE = MergeTree ORDER BY d AS SELECT d FROM t",
        'shop'
      )
    ).toBe('inner');
    // A TO inside the SELECT is not the target.
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW mv (`a` UInt8) AS SELECT 1 AS to', 'shop')
    ).toBe('inner');
  });

  it('a view named to is no TO', () => {
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW db.to TO db.t AS SELECT 1', 'shop')
    ).toEqual({ table: 'db.t' });
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW IF NOT EXISTS to AS SELECT 1', 'shop')
    ).toBe('inner');
  });

  it('a text that does not read names no target, and claims no inner table', () => {
    expect(materializedViewTarget("CREATE MATERIALIZED VIEW mv TO 'x", 'shop')).toBeNull();
    expect(
      materializedViewTarget('CREATE MATERIALIZED VIEW mv TO 42 AS SELECT 1', 'shop')
    ).toBeNull();
    expect(materializedViewTarget('CREATE MATERIALIZED VIEW mv', 'shop')).toBeNull();
  });
});
