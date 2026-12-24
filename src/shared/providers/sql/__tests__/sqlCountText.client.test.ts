import { sqlCountText } from '@shared/providers/sql/sqlCountText';
import { describe, expect, it } from 'vitest';

/** Count rows' text (B11 paging step 14). */
describe('sqlCountText', () => {
  it('wraps the statement with its trailing semicolons dropped, and the ) on its own line', () => {
    expect(sqlCountText('postgresql', 'SELECT 1;; \n')).toBe(
      'SELECT count(*) AS count FROM (\nSELECT 1\n) AS monghoul_count'
    );
    // A trailing comment cannot take the bracket.
    expect(sqlCountText('sqlite', 'SELECT 1 -- note')).toBe(
      'SELECT count(*) AS count FROM (\nSELECT 1 -- note\n) AS monghoul_count'
    );
    expect(sqlCountText('clickhouse', 'SELECT number FROM numbers(3);')).toBe(
      'SELECT count() AS count FROM (\nSELECT number FROM numbers(3)\n)'
    );
  });
});
