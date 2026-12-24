import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { RowReadDeniedError } from '@sidecar/databaseMap/sql/postgresqlMapRow';
import type { CatalogValues } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogSql';
import { flowNames } from '@sidecar/providers/clickhouse/catalog/clickhouseDescribe';
import {
  CH_MAP_CAPS,
  checkClickhouseMapLine,
  PEEK_LIMIT_TEXT,
  readClickhouseMapCatalog,
  readClickhouseMapRow
} from '@sidecar/providers/clickhouse/catalog/clickhouseMapCatalog';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { rejection } from '@tests/helpers/rejection';

/**
 * The Database Map's ClickHouse reads against a fake server: each catalog list is cut at its cap
 * with the sentinel row dropped and a cap named, a check that answers no count row is an error and
 * not zero counts, and a data-flow list leaves out a name the catalog cannot show and says when it
 * is cut.
 */

let server: ReturnType<typeof Bun.serve>;
/** How many rows the fake server lists for each catalog read, and the check's answer. */
const sizes = { tables: 3, columns: 3, skipIndexes: 3 };
let checkAnswer = '';
const seen: URL[] = [];

const head = (names: string[]) =>
  `${JSON.stringify(names)}\n${JSON.stringify(names.map(() => 'String'))}\n`;
const rows = (count: number, row: (i: number) => string[]) =>
  Array.from({ length: count }, (_, i) => `${JSON.stringify(row(i))}\n`).join('');

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url);
      seen.push(url);
      const query = await request.text();
      const limit = Number(url.searchParams.get('param_limit') ?? '0');
      if (query.includes('FROM system.tables')) {
        const names = ['name', 'engine', 'primary_key', 'sorting_key'];
        return new Response(
          head(names) +
            rows(Math.min(sizes.tables, limit), (i) => [`t${i}`, 'MergeTree', 'id', 'id'])
        );
      }
      if (query.includes('FROM system.columns')) {
        return new Response(
          head(['table', 'name', 'type', 'is_in_primary_key']) +
            rows(Math.min(sizes.columns, limit), (i) => ['t0', `c${i}`, 'UInt64', '0'])
        );
      }
      if (query.includes('FROM system.data_skipping_indices')) {
        return new Response(
          head(['table', 'name', 'expr']) +
            rows(Math.min(sizes.skipIndexes, limit), (i) => ['t0', `i${i}`, 'c1'])
        );
      }
      if (query.includes('WITH r AS')) return new Response(checkAnswer);
      if (query.includes('LIMIT 1')) {
        return new Response(
          'Code: 158. DB::Exception: Limit for rows (controlled by max_rows_to_read setting) exceeded. (TOO_MANY_ROWS)',
          { status: 500, headers: { 'X-ClickHouse-Exception-Code': '158' } }
        );
      }
      return new Response(head(['x']));
    }
  });
});
afterAll(() => server.stop(true));

const contexts = {
  lease: async (_target: ClickhouseTarget, signal?: AbortSignal) =>
    ({
      endpoint: {
        protocol: 'http',
        dialHost: '127.0.0.1',
        port: server.port,
        identityHost: '127.0.0.1',
        username: 'u',
        password: 'p',
        caPem: null,
        connectTimeoutMs: 2000
      },
      userReadonly: 0,
      settings: {},
      signal: signal ?? new AbortController().signal,
      lifecycle: new AbortController().signal,
      generation: {},
      release() {}
    }) as ClickhouseLease
};
const TARGET = { config: { queryTimeoutMs: 30_000 } } as ClickhouseTarget;

describe("the map's catalog caps", () => {
  it('reads one row past each cap, drops it, and names each cut list', async () => {
    sizes.tables = CH_MAP_CAPS.tables + 5;
    sizes.columns = CH_MAP_CAPS.columns + 5;
    sizes.skipIndexes = CH_MAP_CAPS.skipIndexes + 5;
    const catalog = await readClickhouseMapCatalog(contexts, TARGET, 'shop');
    expect(catalog.tables).toHaveLength(CH_MAP_CAPS.tables);
    expect(catalog.columns).toHaveLength(CH_MAP_CAPS.columns);
    expect(catalog.skipIndexes).toHaveLength(CH_MAP_CAPS.skipIndexes);
    expect(catalog.capped).toEqual(['tables', 'columns', 'skipIndexes']);
    // Each read asked for one row past its cap, with a query ID and the bounds of a map read.
    const limits = seen.map((url) => url.searchParams.get('param_limit'));
    expect(limits).toEqual(
      expect.arrayContaining([
        String(CH_MAP_CAPS.tables + 1),
        String(CH_MAP_CAPS.columns + 1),
        String(CH_MAP_CAPS.skipIndexes + 1)
      ])
    );
    for (const url of seen) {
      expect(url.searchParams.get('query_id')).not.toBeNull();
      expect(url.searchParams.get('timeout_overflow_mode')).toBe('throw');
    }
  });

  it('a list at its cap is whole', async () => {
    sizes.tables = CH_MAP_CAPS.tables;
    sizes.columns = 3;
    sizes.skipIndexes = CH_MAP_CAPS.skipIndexes;
    const catalog = await readClickhouseMapCatalog(contexts, TARGET, 'shop');
    expect(catalog.capped).toEqual([]);
  });
});

describe("a line's check", () => {
  const check = {
    source: { schema: 'shop', name: 'events' },
    column: 'user_id',
    target: { schema: 'shop', name: 'users' },
    targetColumn: 'id',
    sameFamily: true
  };
  const limits = { rows: 100, values: 10 };

  it('counts from the count row, with the row limit and the time limit that throws', async () => {
    seen.length = 0;
    checkAnswer = `${head(['sampled', 'present', 'tested', 'matched'])}["100","90","10","9"]\n`;
    expect(await checkClickhouseMapLine(contexts, TARGET, check, limits)).toEqual({
      sampled: 100,
      present: 90,
      tested: 10,
      matched: 9
    });
    const url = seen[0] as URL;
    expect(url.searchParams.get('max_rows_to_read')).toBe('10000000');
    expect(url.searchParams.get('read_overflow_mode')).toBe('throw');
    expect(url.searchParams.get('timeout_overflow_mode')).toBe('throw');
  });

  it('an answer with no count row, or one that does not read, is an error, not zero counts', async () => {
    for (const answer of [
      head(['sampled', 'present', 'tested', 'matched']),
      `${head(['sampled', 'present', 'tested', 'matched'])}["1","x","1","1"]\n`,
      `${head(['sampled'])}["1"]\n`
    ]) {
      checkAnswer = answer;
      expect(
        ((await rejection(checkClickhouseMapLine(contexts, TARGET, check, limits))) as Error)
          .message
      ).toBe('The check answered no counts.');
    }
  });
});

describe('a peek over its row limit', () => {
  it('is a refusal that says why, not the server code', async () => {
    const refused = await rejection(
      readClickhouseMapRow(contexts, TARGET, {
        relation: { schema: 'shop', name: 'big' },
        columns: ['note'],
        values: ['x']
      })
    );
    expect(refused).toBeInstanceOf(RowReadDeniedError);
    expect((refused as RowReadDeniedError).reason).toBe(PEEK_LIMIT_TEXT);
  });
});

describe('a data-flow list', () => {
  const row = (database: string | undefined, name: string | undefined): CatalogValues => ({
    values: [database, name],
    shown: [database ?? '�', name ?? '�']
  });

  it('keeps a name with a newline whole, and leaves out one that is not UTF-8 or holds a NUL', () => {
    expect(
      flowNames([row('db', 'v\nx'), row('db', undefined), row('db', 'a\u0000b'), row('db', 'w')])
    ).toEqual({ names: ['db.v\nx', 'db.w'], cut: false });
  });

  it('shows the first 100 names and says when there are more', () => {
    const many = Array.from({ length: 101 }, (_, i) => row('db', `v${i}`));
    const listed = flowNames(many);
    expect(listed.names).toHaveLength(100);
    expect(listed.cut).toBe(true);
    expect(flowNames(many.slice(0, 100)).cut).toBe(false);
  });
});
