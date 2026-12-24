import { describe, expect, it } from 'bun:test';
import { readSettingsClauses } from '@sidecar/providers/clickhouse/statements/clickhouseSettingsClause';
import { analyzeClickhouseSql } from '@sidecar/providers/clickhouse/statements/clickhouseStatements';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';

/**
 * The tokenizer against ClickHouse's own parser: for each text, the server's `EXPLAIN AST` says
 * whether it holds two statements, a SETTINGS clause (a `Set` node) or a FORMAT clause (an
 * `Identifier` child of the query), and the app's analysis must agree. The texts hide a clause in
 * the forms the review found: `$` in a name, a lone CR in a comment, quotes, comments and `$tag$`
 * strings. Read-only: nothing is created. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

const TEXTS = [
  'SELECT 1 AS s$x$ FROM numbers(1) SETTINGS max_threads = 1 -- $x$',
  "SELECT 1 AS s FROM numbers(1) -- \r'\nSETTINGS max_threads = 1 -- '",
  "SELECT 'a;b' AS x SETTINGS max_threads = 1",
  'SELECT 1 /* SETTINGS max_threads = 1 */',
  'SELECT $$ SETTINGS max_threads = 1 $$ AS x',
  'SELECT 1 AS `SETTINGS max_threads = 1`',
  'SELECT 1 /* a /* b */ SETTINGS max_threads = 1 */',
  'SELECT 1 # c\nSETTINGS max_threads = 1',
  'SELECT 1 -- c\nSETTINGS max_threads = 1',
  'SELECT $x$a$x AS y SETTINGS max_threads = 1',
  "SELECT 'it\\'s' AS x SETTINGS max_threads = 1",
  "SELECT 'it''s' AS x SETTINGS max_threads = 1",
  'SELECT * FROM (SELECT 1 SETTINGS max_threads = 1)',
  // The clause reader's shapes.
  "SELECT 1 SETTINGS max_threads = 2, join_algorithm = 'hash', log_comment = 'SETTINGS a = 1'",
  'SELECT 1 SETTINGS max_threads = 1 FORMAT JSON',
  "SELECT 1 SETTINGS additional_table_filters = {'t': 'x > 1'}",
  'SELECT settings FROM (SELECT 1 AS settings) WHERE settings = 1',
  'SELECT 1 FORMAT JSON',
  'SELECT number FROM numbers(2) ORDER BY ALL FORMAT JSON',
  'SELECT format FROM (SELECT 1 AS format) ORDER BY format DESC',
  'SELECT 1 AS a$b FORMAT TSV',
  'SELECT 1 -- $x$\nFORMAT TSV',
  'SELECT 1;',
  'SELECT 1; SELECT 2',
  "SELECT ';' AS x; SELECT 2",
  'SELECT $x$;$x$ AS y',
  'SELECT 1 AS s$x$; SELECT 2 -- $x$',
  'SELECT 1 -- \r; SELECT 2',
  'SELECT 1 /* ; */'
];

async function ast(port: number, text: string): Promise<string> {
  const user = CH_FIXTURE_USERS.reader;
  const response = await fetch(`http://${host}:${port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': user.user, 'X-ClickHouse-Key': user.password },
    body: `EXPLAIN AST ${text}`
  });
  return response.text();
}

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`the tokenizer agrees with ${server}'s parser`, () => {
    it('splits, and finds SETTINGS and FORMAT clauses, where the server does', async () => {
      for (const text of TEXTS) {
        const answer = await ast(CH_SERVERS[server].port, text);
        const analysis = analyzeClickhouseSql(
          { text, requestRevision: 1, selectionStart: 0, selectionEnd: 0, cursorOffset: 0 },
          true
        );
        const two = analysis.statements.length > 1;
        expect({ text, two }).toEqual({ text, two: answer.includes('Multi-statements') });
        if (two) continue;
        expect(answer).not.toContain('Code:');
        const reason = analysis.statements[0]?.reasonCode;
        // A read's SETTINGS runs: the clause reader, not the refusal, finds it.
        const lexed = lexClickhouse(text);
        const settings = lexed.ok && readSettingsClauses(lexed.tokens).names.length > 0;
        expect({ text, settings }).toEqual({
          text,
          settings: /^\s+Set$/m.test(answer)
        });
        expect({ text, format: reason === 'format-clause' }).toEqual({
          text,
          format: /^ Identifier /m.test(answer)
        });
      }
    });
  });
}
