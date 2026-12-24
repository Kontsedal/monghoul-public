/**
 * The ClickHouse draft workspaces: a draft on the `Events` profile's `events`
 * database with a result of every value type, a capped read with the server's read rows and
 * bytes, a stopped read, a syntax error with ClickHouse's code, and the plans of a key-pruned and
 * a full read. The results are as the sidecar builds them: the type text, its category, a
 * DateTime's zone and each value's exact text.
 */

import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlCategory, SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { EVENTS_CH_ID } from './clickhouseCatalog';
import { panel, providerQueryTab, workspace } from './workspace';

const HITS_SQL = [
  'SELECT id, kind, user_id, amount, price, created_at, tags',
  'FROM events.hits',
  'ORDER BY created_at DESC'
].join('\n');

const column = (
  ordinal: number,
  name: string,
  typeName: string,
  category: SqlCategory,
  timeZone?: string
): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName,
  format: 'clickhouse-json',
  category,
  ...(timeZone ? { timeZone } : {})
});

const COMPLETE = {
  rowsComplete: true,
  valuesComplete: true,
  reason: 'complete' as const,
  continuation: null,
  rerunRequired: false
};

/** A read result of the ClickHouse draft, with `patch` over it. */
function chResult(patch: Partial<SqlResult> = {}): SqlResult {
  return {
    version: 1,
    providerId: 'clickhouse',
    operationId: 'op-hits',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-24T09:00:00.000Z',
    executionTimeMs: 48,
    connectionTimeMs: 3,
    resultLimit: 1000,
    statementClass: 'read',
    requestRevision: 1,
    command: 'SELECT',
    ...patch
  } as SqlResult;
}

/** The hits draft on `Events` with `patch` (a result, another statement's text). */
export const clickhouseDraft = (patch: Partial<ProviderQueryTab> & { text?: string } = {}) => {
  const { text = HITS_SQL, ...rest } = patch;
  return workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'hits',
        active: true,
        text,
        connectionId: EVENTS_CH_ID,
        providerId: 'clickhouse',
        request: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'sql',
          database: 'events',
          schema: null,
          text,
          parameters: []
        },
        ...rest
      })
    ])
  ]);
};

/** ClickHouse's query parameters: a number, a Nullable string, a pattern. */
const CLICKHOUSE_PARAMETERS_SQL = [
  'SELECT EventDate, count() AS hits',
  'FROM hits',
  'WHERE CounterID = {counter:UInt32}',
  '  AND URL LIKE {pattern:String}',
  '  AND Referer = {referer:Nullable(String)}',
  'GROUP BY EventDate'
].join('\n');

/** The hits draft with its parameters: `counter` and `referer` (NULL) saved, `pattern` not. */
export const CLICKHOUSE_DRAFT_PARAMETERS = clickhouseDraft({
  text: CLICKHOUSE_PARAMETERS_SQL,
  request: {
    version: 1,
    providerId: 'clickhouse',
    kind: 'sql',
    database: 'events',
    schema: null,
    text: CLICKHOUSE_PARAMETERS_SQL,
    parameters: [
      { name: 'counter', typeOid: null, text: '62' },
      { name: 'referer', typeOid: null, text: null }
    ]
  }
});

/** ClickHouse's date types take the calendar; `limit` holds `ten`. */
const CLICKHOUSE_PARAMETER_DATES_SQL = [
  'SELECT EventTime, URL',
  'FROM hits',
  "WHERE EventTime >= {from:DateTime64(3, 'UTC')}",
  '  AND EventDate = {day:Date}',
  'LIMIT {limit:UInt16}'
].join('\n');

export const CLICKHOUSE_DRAFT_PARAMETER_DATES = clickhouseDraft({
  text: CLICKHOUSE_PARAMETER_DATES_SQL,
  request: {
    version: 1,
    providerId: 'clickhouse',
    kind: 'sql',
    database: 'events',
    schema: null,
    text: CLICKHOUSE_PARAMETER_DATES_SQL,
    parameters: [
      { name: 'from', typeOid: null, text: '2026-10-28 09:30:00.250' },
      { name: 'day', typeOid: null, text: '2026-10-28' },
      { name: 'limit', typeOid: null, text: 'ten' }
    ]
  }
});

/** One column of each kind of ClickHouse value, three rows. */
const VALUE_COLUMNS: SqlColumn[] = [
  column(0, 'id', 'UInt64', 'integer'),
  column(1, 'big', 'Int256', 'integer'),
  column(2, 'ratio', 'Float64', 'float'),
  column(3, 'price', 'Decimal(18, 4)', 'decimal'),
  column(4, 'ok', 'Bool', 'boolean'),
  column(5, 'kind', 'LowCardinality(String)', 'text'),
  column(6, 'raw', 'String', 'text'),
  column(7, 'uid', 'UUID', 'text'),
  column(8, 'ip', 'IPv4', 'text'),
  column(9, 'day', 'Date', 'date'),
  column(10, 'created_at', "DateTime64(3, 'UTC')", 'timestamp', 'UTC'),
  column(11, 'tags', 'Array(String)', 'json'),
  column(12, 'attrs', 'Map(String, Float64)', 'json'),
  column(13, 'note', 'Nullable(String)', 'text')
];

const VALUE_ROWS: SqlCell[][] = [
  [
    '18446744073709551615',
    '-57896044618658097711785492504343953926634992332820282019728792003956564819968',
    'nan',
    '1234.5000',
    'true',
    'click',
    'plain text',
    '7f3a0e1c-2b4d-4e5f-8a9b-0c1d2e3f4a5b',
    '10.0.0.1',
    '2026-10-24',
    '2026-10-24 08:59:59.123',
    '["mobile","eu"]',
    '{"cpu":0.25,"mem":inf}',
    null
  ],
  [
    '2',
    '42',
    '-inf',
    '0.0100',
    'false',
    'view',
    // Bytes that are not UTF-8: a bytes cell, which the grid marks.
    { kind: 'bytes', hex: 'ff41', originalBytes: 2 },
    '00000000-0000-0000-0000-000000000000',
    '192.168.1.20',
    '1970-01-01',
    '2026-10-25 02:30:00.000',
    '[]',
    '{}',
    ''
  ],
  [
    '3',
    '0',
    '0.1',
    '-99.9900',
    'true',
    'buy',
    'Ünïcödé ✓',
    'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d',
    '8.8.8.8',
    '2299-12-31',
    '1999-12-31 23:59:59.999',
    '["a","b","c"]',
    '{"cpu":1}',
    'kept'
  ]
];

/** A result of every value type: the exact texts, NaN and infinity, a 256-bit integer, JSON cells. */
export const CLICKHOUSE_DRAFT_VALUES = clickhouseDraft({
  text: 'SELECT * FROM events.value_types',
  result: chResult({
    payload: { kind: 'tabular', columns: VALUE_COLUMNS, rows: VALUE_ROWS, completeness: COMPLETE },
    serverStats: { readRows: '3', readBytes: '1184' }
  })
});

const HIT_COLUMNS: SqlColumn[] = [
  column(0, 'id', 'UInt64', 'integer'),
  column(1, 'kind', 'LowCardinality(String)', 'text'),
  column(2, 'user_id', 'UInt32', 'integer'),
  column(3, 'amount', 'Decimal(18, 2)', 'decimal'),
  column(4, 'price', 'Float64', 'float'),
  column(5, 'created_at', "DateTime64(3, 'UTC')", 'timestamp', 'UTC'),
  column(6, 'tags', 'Array(String)', 'json')
];

/** A read that the cap stopped: `1,000 rows (limited)`, the server's read rows and bytes. */
const CAPPED_RESULT = chResult({
  payload: {
    kind: 'tabular',
    columns: HIT_COLUMNS,
    rows: Array.from({ length: 1000 }, (_, i) => [
      String(9_000_000 - i),
      ['click', 'view', 'buy'][i % 3]!,
      String(1000 + (i % 37)),
      `${(i % 500) + 1}.${String(i % 100).padStart(2, '0')}`,
      String((i % 7) / 4),
      `2026-10-24 08:${String(59 - (i % 60)).padStart(2, '0')}:00.000`,
      i % 4 === 0 ? '["mobile"]' : '["desktop","eu"]'
    ]),
    completeness: { ...COMPLETE, rowsComplete: false, reason: 'row-limit' }
  },
  serverStats: { readRows: '1286144', readBytes: '41156608' }
});

export const CLICKHOUSE_DRAFT_CAPPED = clickhouseDraft({ result: CAPPED_RESULT });

/** The same hits in the Chart view, with no chart saved: the editor draws its first suggestion. */
export const CLICKHOUSE_DRAFT_CHART = clickhouseDraft({ result: CAPPED_RESULT, view: 'chart' });

/** A read the user stopped; the KILL's answer named the query. */
export const CLICKHOUSE_DRAFT_STOPPED = clickhouseDraft({
  text: 'SELECT count() FROM events.hits WHERE sipHash64(id) = 0',
  result: chResult({
    status: 'cancelled',
    command: undefined,
    executionTimeMs: 4210,
    cancellation: { reason: 'user', confirmation: 'server-confirmed' }
  })
});

/** A syntax error: the shared code with ClickHouse's number and name, and the place. */
export const CLICKHOUSE_DRAFT_ERROR = clickhouseDraft({
  text: 'SELECT id, kind FROMM events.hits',
  result: chResult({
    status: 'error',
    command: undefined,
    executionTimeMs: 2,
    error: {
      code: 'QUERY_SYNTAX',
      message:
        'Syntax error: failed at position 17 (FROMM) (line 1, col 17): FROMM events.hits. Expected one of: token, Comma, FROM.',
      retryable: false,
      serverCode: 62,
      serverCodeName: 'SYNTAX_ERROR',
      position: 16
    }
  })
});

/**
 * The JSON of `EXPLAIN PLAN indexes = 1, projections = 1, json = 1` over a read whose key kept
 * `selected`. A pruned read names the key's search and the projection it analyzed; a full read
 * has a Statistics index (26.8). Both have a skip index with its type.
 */
const planText = (condition: string, selected: number) =>
  JSON.stringify([
    {
      Plan: {
        'Node Type': 'Expression',
        Description: 'Project names',
        Plans: [
          {
            'Node Type': 'Sorting',
            Description: 'Sorting for ORDER BY',
            Plans: [
              {
                'Node Type': 'Expression',
                Description: '(Before ORDER BY + Projection)',
                Plans: [
                  {
                    'Node Type': 'ReadFromMergeTree',
                    Description: 'events.hits',
                    Indexes: [
                      {
                        Type: 'MinMax',
                        Keys: ['created_at'],
                        Condition: 'true',
                        'Initial Parts': 6,
                        'Selected Parts': 6,
                        'Initial Granules': 1256,
                        'Selected Granules': 1256
                      },
                      ...(selected === 1256
                        ? [
                            {
                              Type: 'Statistics',
                              Keys: ['kind'],
                              Condition: condition,
                              'Initial Parts': 6,
                              'Selected Parts': 6,
                              'Initial Granules': 1256,
                              'Selected Granules': 1256
                            }
                          ]
                        : []),
                      {
                        Type: 'PrimaryKey',
                        Keys: ['kind', 'user_id'],
                        Condition: condition,
                        'Search Algorithm':
                          selected === 1256 ? 'generic exclusion search' : 'binary search',
                        'Initial Parts': 6,
                        'Selected Parts': selected === 1256 ? 6 : 2,
                        'Initial Granules': 1256,
                        'Selected Granules': selected
                      },
                      {
                        Type: 'Skip',
                        Name: 'tags_bf',
                        Description: 'bloom_filter GRANULARITY 1',
                        Keys: ['tags'],
                        Condition: 'true',
                        'Initial Parts': selected === 1256 ? 6 : 2,
                        'Selected Parts': selected === 1256 ? 6 : 2,
                        'Initial Granules': selected,
                        'Selected Granules': selected
                      }
                    ],
                    ...(selected === 1256
                      ? {}
                      : {
                          Projections: [
                            {
                              Name: 'by_user',
                              Description:
                                'Projection has been analyzed and is used for part-level filtering',
                              Condition: '(user_id in [1042, 1042])',
                              'Search Algorithm': 'binary search',
                              'Selected Parts': 2,
                              'Selected Marks': 3,
                              'Selected Ranges': 2,
                              'Selected Rows': 24576,
                              'Filtered Parts': 4
                            }
                          ]
                        })
                  }
                ]
              }
            ]
          }
        ]
      }
    }
  ]);

/** An Explain result of `text` whose plan selected `selected` of 1,256 granules. */
const planDraft = (text: string, condition: string, selected: number) =>
  clickhouseDraft({
    text,
    result: chResult({
      operationId: 'op-plan',
      command: 'EXPLAIN',
      executionTimeMs: 6,
      payload: {
        kind: 'tabular',
        columns: [column(0, 'explain', 'String', 'text')],
        rows: [[planText(condition, selected)]],
        completeness: COMPLETE
      },
      estimate: {
        parts: selected === 1256 ? '6' : '2',
        rows: String(selected * 8192),
        marks: String(selected)
      }
    })
  });

/** Explain of a read the sorting key pruned to 3 of 1,256 granules: a good grade. */
export const CLICKHOUSE_DRAFT_PLAN_PRUNED = planDraft(
  "SELECT * FROM events.hits WHERE kind = 'buy' AND user_id = 1042 ORDER BY created_at",
  "and((kind in ['buy', 'buy']), (user_id in [1042, 1042]))",
  3
);

/** Explain of a read whose condition the key could not prune: the full-read caution. */
export const CLICKHOUSE_DRAFT_PLAN_FULL = planDraft(
  "SELECT * FROM events.hits WHERE kind != 'nope' ORDER BY created_at",
  "(kind not in ['nope', 'nope'])",
  1256
);

/**
 * The answer of ClickHouse 26.8 to `EXPLAIN ANALYZE` of a pruned read, one line a row, as
 * `tests/fixtures/clickhouse/explain/analyze-26.8-pruned.txt` holds it.
 */
const ANALYZE_PRUNED_LINES: string[] = [
  'Query summary:',
  '  Time:        16.15 ms (planning 8.88 ms · execution 7.27 ms)',
  '  Read:        27.65 thousand rows, 462.05 KB (3.80 million rows/s., 63.53 MB/s.)',
  '  Peak memory: 134.51 KiB',
  '',
  'Output: count()',
  '',
  'Expression ((Project names + Projection))',
  '│  I/O: rows 1 → 1 · 8 B → 8 B',
  '│    time 960.00 ns (0.0%) · parallelism 0.96/1',
  '└──Aggregating',
  '   │  Keys:',
  '   │  Aggregates: count()',
  '   │  Skip merging: 0',
  '   │  I/O: rows 26 → 1 (3.85%) · 0 B → 8 B',
  '   │    Stage (partial aggregation): time 64.72 us (0.9%) · parallelism 1.00/2',
  '   │    Stage (final aggregation): time 4.74 us (0.1%) · parallelism 0.97/1',
  '   └──Expression (Before GROUP BY)',
  '      │  I/O: rows 26 → 26',
  '      │    time 350.00 ns (0.0%) · parallelism 0.77/2',
  '      └──Expression ((WHERE + Change column names to column identifiers))',
  '         │  I/O: rows 26 → 26',
  '         │    time 1.52 us (0.0%) · parallelism 0.81/2',
  '         └──ReadFromMergeTree (fixture.t)',
  '               Read type: Default',
  '               Parts: 2 | Granules: 130',
  '               Output: Empty',
  '               Prewhere filter',
  "               Prewhere filter column:  k <= 300000 AND k >= 100000 AND d >= '2026-02-01' AND s = '42'",
  '               Indexes:',
  '                 Min-Max',
  '                   Keys:',
  '                     d',
  '                   Condition: (d in [20485, +Inf))',
  '                   Parts: 8/12',
  '                   Granules: 1280/1952',
  '                 Partition',
  '                   Keys:',
  '                     toYYYYMM(d)',
  '                   Condition: (toYYYYMM(d) in [202602, +Inf))',
  '                   Parts: 8/8',
  '                   Granules: 1280/1280',
  '                 Statistics',
  '                   Keys:',
  '                     d',
  '                     k',
  '                   Parts: 2/8',
  '                   Granules: 320/1280',
  '                 PrimaryKey',
  '                   Keys:',
  '                     k',
  '                   Condition: and((k in (-Inf, 300000]), (k in [100000, +Inf)))',
  '                   Parts: 2/2',
  '                   Granules: 130/320',
  '                   Search Algorithm: binary search',
  '                 Skip',
  '                   Name: s_idx',
  '                   Description: bloom_filter GRANULARITY 1',
  '                   Parts: 2/2',
  '                   Granules: 130/130',
  '                 Ranges: 2',
  '               I/O: rows 0 → 26',
  '                 time 6.74 ms (92.6%) · parallelism 1.84/2'
];

/** Explain Analyze of a read the key pruned: the run's time, rows read and memory. */
export const CLICKHOUSE_DRAFT_PLAN_ANALYZE = clickhouseDraft({
  text: "SELECT count() FROM fixture.t WHERE k BETWEEN 100000 AND 300000 AND d >= '2026-02-01' AND s = '42'",
  result: chResult({
    operationId: 'op-plan-analyze',
    command: 'EXPLAIN',
    executionTimeMs: 17,
    explain: { mode: 'analyze', options: ['ANALYZE'] },
    payload: {
      kind: 'tabular',
      columns: [column(0, 'explain', 'String', 'text')],
      rows: ANALYZE_PRUNED_LINES.map((line) => [line]),
      completeness: COMPLETE
    }
  })
});
