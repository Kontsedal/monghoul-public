import { isAggregateName } from '@renderer/editor/sql/functions/sqlAggregates';
import { functionsOf } from '@renderer/editor/sql/functions/sqlFunctions';
import { describe, expect, it } from 'vitest';

/** The aggregate names of click-to-filter, in step with the editor's function lists. */

describe('isAggregateName', () => {
  it('knows every aggregate of both function lists', () => {
    for (const dialect of ['postgresql', 'clickhouse'] as const) {
      const missing = functionsOf(dialect)
        .filter((fn) => fn.kind === 'aggregate' && !isAggregateName(dialect, fn.name))
        .map((fn) => fn.name);
      expect({ dialect, missing }).toEqual({ dialect, missing: [] });
    }
  });

  it("reads ClickHouse's combinators on a known base; a scalar is none", () => {
    expect(isAggregateName('clickhouse', 'sumIf')).toBe(true);
    expect(isAggregateName('clickhouse', 'uniqArrayIf')).toBe(true);
    expect(isAggregateName('clickhouse', 'countState')).toBe(true);
    expect(isAggregateName('clickhouse', 'lower')).toBe(false);
    expect(isAggregateName('clickhouse', 'if')).toBe(false);
    expect(isAggregateName('postgresql', 'COUNT')).toBe(true);
    expect(isAggregateName('postgresql', 'lower')).toBe(false);
    // A scalar function no list names as an aggregate.
    for (const dialect of ['postgresql', 'clickhouse'] as const) {
      const wrong = functionsOf(dialect)
        .filter((fn) => fn.kind === 'scalar' && isAggregateName(dialect, fn.name))
        .map((fn) => fn.name);
      expect({ dialect, wrong }).toEqual({ dialect, wrong: [] });
    }
  });
});
