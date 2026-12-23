import { describe, expect, it } from 'bun:test';
import { FILTER_SHAPE_TEXT } from '@shared/providers/sql/sqlTableStatements';
import { clickhouseFilterProblem } from '@sidecar/providers/clickhouse/statements/clickhouseFilterCheck';
import { postgresqlFilterProblem } from '@sidecar/providers/postgresql/statements/postgresqlFilterCheck';

/**
 * The sidecar's own reading of an export filter: PostgreSQL's parser on the whole statement,
 * ClickHouse's lexer on the filter. Each known escape is refused, and ordinary conditions pass.
 */

const pg = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'd',
  schema: 's',
  name: 't'
} as const;

describe("the engines' filter checks", () => {
  it('PostgreSQL: a UNION or a lock after the wrapper is refused; a condition passes', async () => {
    for (const filter of [
      "name'\\' = name'x'\n) UNION ALL SELECT * FROM public.other WHERE (true --'",
      'true) UNION ALL SELECT * FROM other WHERE (true',
      'true) UNION SELECT * FROM other WHERE (true'
    ]) {
      expect({ filter, problem: await postgresqlFilterProblem(pg, filter) }).toEqual({
        filter,
        problem: FILTER_SHAPE_TEXT
      });
    }
    for (const filter of [
      "note = ')' AND id IN (SELECT id FROM s.u)",
      "a = E'x\\' ) '",
      'a = $q1$ ) $q1$ -- a ) comment',
      // A text the parser cannot read is the server's to answer, before any file.
      'id = = 1'
    ]) {
      expect({ filter, problem: await postgresqlFilterProblem(pg, filter) }).toEqual({
        filter,
        problem: null
      });
    }
  });

  it('ClickHouse: brackets that leave the filter, a semicolon, an open string are refused', async () => {
    for (const filter of [
      '1 AS x$a$\n) UNION ALL SELECT * FROM system.one WHERE (1 --$a$',
      'true) UNION ALL SELECT 1 WHERE (true',
      'a = 1; SELECT 2',
      "a = 'open",
      'a = (1'
    ]) {
      expect({ filter, problem: clickhouseFilterProblem(filter) }).toEqual({
        filter,
        problem: FILTER_SHAPE_TEXT
      });
    }
    for (const filter of [
      "note = ')' AND x IN (1, 2)",
      'a = $x$ ) $x$',
      "a = 'it\\'s )' AND `b)` = 1",
      'arr[1] = 2 -- a ) comment'
    ]) {
      expect({ filter, problem: clickhouseFilterProblem(filter) }).toEqual({
        filter,
        problem: null
      });
    }
  });
});
