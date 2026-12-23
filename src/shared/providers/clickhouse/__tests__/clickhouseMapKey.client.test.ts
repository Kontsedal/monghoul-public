import {
  clickhouseLiteral,
  clickhouseRowsWhereSql
} from '@shared/providers/clickhouse/clickhouseMapKey';
import { describe, expect, it } from 'vitest';

/**
 * The SQL of a ClickHouse line's rows: every value a string literal with its backslashes and quotes
 * escaped, every name in backticks, and no draft for a value with a NUL.
 */

describe("a ClickHouse line's rows", () => {
  it('writes each value as a string literal', () => {
    expect(clickhouseLiteral('7')).toBe("'7'");
    expect(clickhouseLiteral("it's")).toBe("'it\\'s'");
    expect(clickhouseLiteral('a\\b')).toBe("'a\\\\b'");
    expect(clickhouseLiteral('line\nnext')).toBe("'line\nnext'");
    expect(clickhouseLiteral('nul\u0000')).toBeNull();
  });

  it('a key of two columns, quoted names; null for counts that differ or a NUL', () => {
    expect(clickhouseRowsWhereSql('shop', 'odd`t', ['a', 'b c'], ['1', 'x'], 100)).toBe(
      [
        'SELECT *',
        'FROM `shop`.`odd\\`t`',
        "WHERE `a` = '1'",
        "  AND `b c` = 'x'",
        'LIMIT 100'
      ].join('\n')
    );
    expect(clickhouseRowsWhereSql('shop', 't', ['a'], ['1', '2'], 100)).toBeNull();
    expect(clickhouseRowsWhereSql('shop', 't', [], [], 100)).toBeNull();
    expect(clickhouseRowsWhereSql('shop', 't', ['a'], ['\u0000'], 100)).toBeNull();
  });
});
