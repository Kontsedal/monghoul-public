/**
 * The PostgreSQL draft workspaces with a run. They share the `pgResult` builder and nothing else
 * in the catalogue uses it.
 */

import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { type SqlCategory, type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { columnSignatureKey } from '@shared/providers/tabular';
import { panel, providerQueryTab, workspace } from './workspace';

const ORDERS_SQL = [
  'SELECT "id", "customer_id", "status", "total", "placed_at"',
  'FROM "sales"."orders"',
  'ORDER BY "placed_at" DESC'
].join('\n');

export const column = (
  ordinal: number,
  name: string,
  typeOid: number,
  typeName: string,
  category: SqlCategory
) => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeOid,
  typeName,
  format: 'postgres-text' as const,
  category
});

/** The statuses of the orders read, in the share a busy shop has them. */
const ORDER_STATUSES = [
  'paid',
  'paid',
  'shipped',
  'paid',
  'refunded',
  'shipped',
  'cancelled',
  'pending'
];

/** A read result of the orders SELECT: `rows` rows, stopped by the cap when `limited`. */
export function pgResult(patch: Partial<SqlResult> = {}, rows = 1000, limited = true) {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-orders',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-31T09:58:00.000Z',
    executionTimeMs: 32,
    connectionTimeMs: 4,
    resultLimit: 1000,
    statementClass: 'read',
    requestRevision: 1,
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: [
        column(0, 'id', 20, 'int8', 'integer'),
        column(1, 'customer_id', 20, 'int8', 'integer'),
        column(2, 'status', 25, 'text', 'text'),
        column(3, 'total', 1700, 'numeric', 'decimal'),
        column(4, 'placed_at', 1184, 'timestamptz', 'timestamp')
      ],
      // Orders as a shop has them: ids counting down, a spread of customers and totals, a mix of
      // statuses, and a few minutes between orders. The site's PostgreSQL shots show this grid,
      // and the earlier rows (one id near 2^53, one total, one timestamp in every row) read as a
      // test. The exact-value cases live in their own fixtures below.
      rows: Array.from({ length: rows }, (_, i) => [
        String(184_620 - i),
        String(1_000 + ((i * 211 + 97) % 420)),
        ORDER_STATUSES[(i * 5 + (i >> 2)) % ORDER_STATUSES.length],
        (9.9 + ((i * 7_919 + 1_301) % 41_000) / 100).toFixed(2),
        new Date(Date.parse('2026-10-31T09:52:00.000Z') - (i * 7 + (i % 3) * 2) * 60_000)
          .toISOString()
          .replace('T', ' ')
          .replace('.000Z', '+00')
      ]),
      completeness: {
        rowsComplete: !limited,
        valuesComplete: true,
        reason: limited ? 'row-limit' : 'complete',
        continuation: null,
        rerunRequired: false
      }
    },
    ...patch
  } as SqlResult;
}

/** The orders draft with `patch` (a result, a run mark, another statement's text). */
export const ordersDraft = (patch: Partial<ProviderQueryTab> & { text?: string }) =>
  workspace([
    panel('panel-main', [
      providerQueryTab({ title: 'orders', active: true, text: ORDERS_SQL, ...patch })
    ])
  ]);

/**
 * Three statements, for the band under the one Run takes and the button's words.
 * A scene's analysis reads its ranges from this text, so they cannot drift from it.
 */
export const STATEMENTS_SQL = [
  'SELECT count(*) FROM "sales"."orders";',
  '',
  'SELECT "status", count(*)',
  'FROM "sales"."orders"',
  'GROUP BY "status";',
  '',
  'SELECT * FROM "sales"."customers" LIMIT 10;'
].join('\n');

/** The orders draft with three statements. */
export const POSTGRESQL_DRAFT_STATEMENTS = ordersDraft({ text: STATEMENTS_SQL });

/** One long line in lower case, for Format. */
const FORMAT_SQL =
  'select o.id, o.status, c.name, sum(i.qty * i.price) as total from sales.orders o ' +
  'join sales.customers c on c.id = o.customer_id left join sales.order_items i on i.order_id = o.id ' +
  "where o.status <> 'cancelled' and o.placed_at > now() - interval '30 days' " +
  'group by o.id, o.status, c.name order by total desc limit 50';

/** The orders draft as one long line. */
export const POSTGRESQL_DRAFT_FORMAT = ordersDraft({ text: FORMAT_SQL });

/** Two query parameters, the first with a saved value. */
const PARAMETERS_SQL = [
  'SELECT "id", "status", "total"',
  'FROM "sales"."orders"',
  'WHERE "status" = $1',
  '  AND "placed_at" > $2::timestamptz',
  'ORDER BY "placed_at" DESC'
].join('\n');

/** The orders draft with `$1` saved and `$2` not entered. */
export const POSTGRESQL_DRAFT_PARAMETERS = ordersDraft({
  text: PARAMETERS_SQL,
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database: 'warehouse',
    schema: 'sales',
    text: PARAMETERS_SQL,
    parameters: [{ name: '1', typeOid: null, text: 'shipped' }]
  }
});

/**
 * Parameters with no cast, whose types the server tells: an integer with a
 * value that is no number, a timestamptz, an enum, a boolean, and `$5`, which the server cannot
 * type.
 */
const PARAMETER_TYPES_SQL = [
  'SELECT "id", "status", "total", "placed_at"',
  'FROM "sales"."orders"',
  'WHERE "customer_id" = $1',
  '  AND "placed_at" >= $2',
  '  AND "status" = $3',
  '  AND "express" = $4;',
  '',
  'SELECT $5 IS NULL AS "unset";'
].join('\n');

/** The orders draft with typed parameters: `$1` holds `4o2`, which no integer reads. */
export const POSTGRESQL_DRAFT_PARAMETER_TYPES = ordersDraft({
  text: PARAMETER_TYPES_SQL,
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database: 'warehouse',
    schema: 'sales',
    text: PARAMETER_TYPES_SQL,
    parameters: [
      { name: '1', typeOid: null, text: '4o2' },
      { name: '2', typeOid: null, text: '2026-10-01 00:00:00+00' },
      { name: '3', typeOid: null, text: 'shipped' },
      { name: '4', typeOid: null, text: 'true' }
    ]
  }
});

/** The server's answer for `PARAMETER_TYPES_SQL`. */
export const PARAMETER_TYPES_ANSWER = {
  state: 'described' as const,
  types: {
    '1': { type: 'integer', base: 'integer', category: 'N' },
    '2': {
      type: 'timestamp with time zone',
      base: 'timestamp with time zone',
      category: 'D'
    },
    '3': {
      type: 'sales.order_status',
      base: 'sales.order_status',
      category: 'E',
      labels: ['pending', 'paid', 'shipped', 'delivered', 'cancelled']
    },
    '4': { type: 'boolean', base: 'boolean', category: 'B' }
  },
  unknown: { '5': 'could not determine data type of parameter $5' },
  // The draft's own target: the window takes an answer only for it.
  target: { connectionId: 'conn-analytics', revision: 4, database: 'warehouse', schema: 'sales' }
};

/** A read that returned the cap: `1,000+ rows`, `capped`, the time and the rows. */
// The result names its statement, as a read's does: Load more and Filter work.
export const POSTGRESQL_DRAFT_RESULT = ordersDraft({
  result: pgResult({
    requestRevision: 1,
    statement: { sourceStartUtf16: 0, sourceEndUtf16: ORDERS_SQL.length }
  })
});

/**
 * A later window of the same read: rows 2,001 to 3,000, with Previous rows,
 * Next rows and Rows per fetch in the bar, and the grid numbering from row 2,001.
 */
const laterWindow = () =>
  pgResult({
    requestRevision: 1,
    rowOffset: 2000,
    statement: { sourceStartUtf16: 0, sourceEndUtf16: ORDERS_SQL.length }
  });
export const POSTGRESQL_DRAFT_WINDOW = ordersDraft({ result: laterWindow() });

/** The same window after an edit of the text: a Previous result whose badge says rows 2,001 to 3,000. */
export const POSTGRESQL_DRAFT_WINDOW_EDITED = ordersDraft({
  result: laterWindow(),
  requestRevision: 2
});

/**
 * A window whose first row is over the result size limit: no row, the size limit
 * badge, the row it cannot show, and the bar with Previous rows and Next rows.
 */
const place = { sourceStartUtf16: 0, sourceEndUtf16: ORDERS_SQL.length };
const oversized = pgResult({ requestRevision: 1, rowOffset: 3000, statement: place }, 0);
tabularOf(oversized)!.completeness.reason = 'byte-limit';
export const POSTGRESQL_DRAFT_OVERSIZED_WINDOW = ordersDraft({ result: oversized });

/** A read that failed, with its SQLSTATE and hint. */
export const POSTGRESQL_DRAFT_ERROR = ordersDraft({
  result: pgResult({
    status: 'error',
    payload: undefined,
    command: undefined,
    error: {
      code: 'RESOURCE_NOT_FOUND',
      message: 'relation "sales.order" does not exist',
      retryable: false,
      sqlState: '42P01',
      position: 14,
      hint: 'Perhaps you meant to reference the table "sales.orders".'
    }
  })
});

/** A run on its way: Stop in Run's place and the run-phase line over the previous result. */
export const POSTGRESQL_DRAFT_RUNNING = ordersDraft({
  result: pgResult({ requestRevision: 1 }, 50, false),
  requestRevision: 2,
  // A start just before the scene loads, so the elapsed time reads a few seconds.
  execution: { operationId: 'op-next', startedAt: new Date(Date.now() - 2300).toISOString() }
});

/** A read that returned all its rows: `50 rows`, no cap. */
export const POSTGRESQL_DRAFT_COMPLETE = ordersDraft({ result: pgResult({}, 50, false) });

/** The complete read with `status` pinned: it stays at the left beside the row numbers. */
const PINNED_RESULT = pgResult({}, 50, false);
export const POSTGRESQL_DRAFT_PINNED = ordersDraft({
  result: PINNED_RESULT,
  // Saved view state holds only for the columns it was saved with, so the pin names them.
  table: {
    columnOrder: [],
    columnWidths: {},
    pinnedColumns: ['c2'],
    pageSize: 100,
    columnSignature: columnSignatureKey(tabularOf(PINNED_RESULT)?.columns ?? [])
  }
});

/** A read with no rows: the header and MongoDB's empty block. */
export const POSTGRESQL_DRAFT_EMPTY = ordersDraft({ result: pgResult({}, 0, false) });

/** The same read in the JSON view: the lossless `{columns, rows, completeness}`. */
export const POSTGRESQL_DRAFT_JSON = ordersDraft({ result: pgResult({}, 50, false), view: 'raw' });

/** A read the user stopped, and the server confirmed it. */
export const POSTGRESQL_DRAFT_CANCELLED = ordersDraft({
  result: pgResult({
    status: 'cancelled',
    payload: undefined,
    command: undefined,
    cancellation: { reason: 'user', confirmation: 'confirmed' }
  })
});

/** A reopened draft of a profile that keeps result data off disk: the rows were not saved. */
export const POSTGRESQL_DRAFT_NOT_SAVED = ordersDraft({
  result: pgResult({
    rowsWithheld: true,
    payload: { ...tabularOf(pgResult())!, rows: [] }
  })
});

const VALUES_SQL = 'SELECT * FROM showcase.value_types ORDER BY id';

/**
 * Eleven columns of the demo's `showcase.value_types`: a column of each value category,
 * NULL, empty text, the text `NULL` and exact big numbers. Row 4's `label` is a cut value, as
 * `showcase.long_values` gives one; the demo table has NULL there.
 */
export const POSTGRESQL_DRAFT_VALUES = workspace([
  panel('panel-main', [
    providerQueryTab({
      title: 'value_types',
      active: true,
      text: VALUES_SQL,
      result: pgResult(
        {
          operationId: 'op-values',
          payload: {
            kind: 'tabular',
            columns: [
              column(0, 'id', 23, 'int4', 'integer'),
              column(1, 'flag', 16, 'bool', 'boolean'),
              column(2, 'whole', 20, 'int8', 'integer'),
              column(3, 'exact', 1700, 'numeric', 'decimal'),
              column(4, 'approx', 701, 'float8', 'float'),
              column(5, 'stamp_tz', 1184, 'timestamptz', 'timestamp'),
              column(6, 'span', 1186, 'interval', 'interval'),
              column(7, 'doc', 3802, 'jsonb', 'json'),
              column(8, 'tags', 1009, '_text', 'array'),
              column(9, 'raw', 17, 'bytea', 'binary'),
              column(10, 'label', 25, 'text', 'text')
            ],
            rows: [
              [
                '1',
                't',
                '9007199254740993',
                '12345678901234567890.123456789',
                '0.1',
                '2026-10-22 11:45:30+00',
                '1 year 2 mons 3 days 04:05:06',
                '{"a": 1, "b": [true, null], "c": {"d": "e"}}',
                '{red,green,NULL}',
                '\\x00ff10',
                'plain text'
              ],
              [
                '2',
                'f',
                '-9223372036854775808',
                '-0.000000000000000000001',
                'NaN',
                '1970-01-01 00:00:00+00',
                '-01:30:00',
                '[]',
                '{}',
                '\\x',
                ''
              ],
              [
                '3',
                null,
                null,
                null,
                'Infinity',
                'infinity',
                '00:00:00',
                'null',
                '{"a,b","quote \\"q\\""}',
                null,
                'NULL'
              ],
              [
                '4',
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                {
                  kind: 'truncated',
                  prefix: 'row 1: lorem ipsum lorem ipsum lorem ipsum',
                  originalBytes: 1_200_007
                }
              ]
            ],
            completeness: {
              rowsComplete: true,
              valuesComplete: false,
              reason: 'complete',
              continuation: null,
              rerunRequired: false
            }
          }
        },
        0,
        false
      )
    })
  ])
]);

/** The SQL an assistant asked to run, which waits for the user's review. */
export const REVIEW_SQL =
  "SELECT c.country, count(*) AS orders, sum(o.total) AS revenue\nFROM sales.orders AS o\nJOIN sales.customers AS c ON c.id = o.customer_id\nWHERE o.status <> 'cancelled'\nGROUP BY c.country\nORDER BY revenue DESC";

/** A SQL draft an assistant opened for review: no result yet. */
export const POSTGRESQL_DRAFT_REVIEW = workspace([
  panel('panel-main', [
    providerQueryTab({
      id: 'tab-pg-review',
      title: 'MCP Query (Review)',
      active: true,
      origin: 'mcp',
      text: REVIEW_SQL
    })
  ])
]);

const DOCUMENTS_SQL = 'SELECT * FROM showcase.documents ORDER BY id';

/** Row 4 of `showcase.documents`: a sensor with 250 readings. */
const LONG_ARRAY = JSON.stringify({
  sensor: 'sensor-07',
  readings: Array.from({ length: 250 }, (_, i) => ({
    at: 1760000060 + i * 60,
    value: Math.round((((i + 1) % 97) / 10) * 10) / 10
  }))
})
  .replace(/,/g, ', ')
  .replace(/:/g, ': ');

/**
 * The demo's `showcase.documents`: JSON objects and arrays that expand in the grid
 * as a MongoDB nested value does. `doc` is jsonb and `raw` is json, which keeps its key order and
 * a repeated key. Row 8 is cut, as the demo's over-1-MiB value comes back.
 */
export const POSTGRESQL_DRAFT_DOCUMENTS = workspace([
  panel('panel-main', [
    providerQueryTab({
      title: 'documents',
      active: true,
      text: DOCUMENTS_SQL,
      result: pgResult(
        {
          operationId: 'op-documents',
          payload: {
            kind: 'tabular',
            columns: [
              column(0, 'id', 23, 'int4', 'integer'),
              column(1, 'label', 25, 'text', 'text'),
              column(2, 'doc', 3802, 'jsonb', 'json'),
              column(3, 'raw', 114, 'json', 'json')
            ],
            rows: [
              [
                '1',
                'objects in objects',
                '{"customer": {"id": 12, "name": "Ada", "address": {"geo": {"lat": 49.84, "lng": 24.03}, "city": "Lviv"}}}',
                '{"z": 1, "a": {"y": 2, "b": 3}}'
              ],
              [
                '2',
                'array of objects',
                '{"items": [{"price": 19.90, "quantity": 2, "productId": 3}, {"price": 249.00, "quantity": 1, "productId": 11}], "orderId": 7}',
                '[{"productId": 3}, {"productId": 11}]'
              ],
              [
                '3',
                'mixed types',
                '{"big": 9007199254740993, "flag": true, "list": [1, "two", false, null, {"three": 3}, [4]], "none": null, "text": "plain", "whole": 42, "decimal": 0.10, "emptyArray": [], "emptyObject": {}}',
                '{"key": "first", "key": "second"}'
              ],
              ['4', 'long array', LONG_ARRAY, null],
              ['5', 'top-level array', '[1, [2, [3, [4]]]]', '[]'],
              ['6', 'a scalar', '"only a string"', '42'],
              ['7', 'NULL', null, null],
              [
                '8',
                'over 1 MiB',
                {
                  kind: 'truncated',
                  prefix: '{"items": [{"n": 1, "label": "item 1"}, {"n": 2, "label": "item 2"}, ',
                  originalBytes: 1_457_799
                },
                null
              ]
            ],
            completeness: {
              rowsComplete: true,
              valuesComplete: false,
              reason: 'complete',
              continuation: null,
              rerunRequired: false
            }
          }
        },
        0,
        false
      )
    })
  ])
]);

/** A read the 8 MiB result limit stopped (`showcase.heavy_rows`): the `size limit` badge. */
export const POSTGRESQL_DRAFT_SIZE_LIMIT = ordersDraft({
  result: pgResult({
    payload: {
      ...tabularOf(pgResult({}, 9, false))!,
      completeness: {
        rowsComplete: false,
        valuesComplete: true,
        reason: 'byte-limit',
        continuation: null,
        rerunRequired: false
      }
    }
  })
});

const SALES_SQL = [
  'SELECT "region", count(*) AS "orders", sum("total") AS "revenue"',
  'FROM "sales"."orders"',
  'GROUP BY "region"'
].join('\n');

/** Orders and revenue by region: the chart's rows. */
const salesResult = () =>
  pgResult(
    {
      operationId: 'op-sales',
      payload: {
        kind: 'tabular',
        columns: [
          column(0, 'region', 25, 'text', 'text'),
          column(1, 'orders', 20, 'int8', 'integer'),
          column(2, 'revenue', 1700, 'numeric', 'decimal')
        ],
        rows: [
          ['north', '412', '61803.40'],
          ['south', '268', '40211.75'],
          ['east', '355', '52990.10'],
          ['west', '190', '27455.00']
        ],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    },
    4,
    false
  );

const salesDraft = (chart: NonNullable<ProviderQueryTab['chart']>) =>
  workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'sales by region',
        active: true,
        text: SALES_SQL,
        result: salesResult(),
        view: 'chart',
        chart
      })
    ])
  ]);

/** The chart view of a SQL result: orders by region, drawn from exact integers. */
export const POSTGRESQL_DRAFT_CHART = salesDraft({
  chartType: 'bar',
  xAxisField: 'region',
  yAxisField: 'orders',
  aggregation: 'sum'
});

/** The same chart over the numeric revenue: the chart draws it and notes the rounding. */
export const POSTGRESQL_DRAFT_CHART_ROUNDED = salesDraft({
  chartType: 'bar',
  xAxisField: 'region',
  yAxisField: 'revenue',
  aggregation: 'sum'
});

/** The orders read with each column's source table: the result menu offers Open Table. */
export const POSTGRESQL_DRAFT_SOURCED = (() => {
  const result = pgResult({}, 50, false);
  const payload = tabularOf(result)!;
  return ordersDraft({
    result: {
      ...result,
      payload: {
        ...payload,
        columns: payload.columns.map((c) => ({
          ...c,
          source: { relationOid: '16456', attributeNumber: c.ordinal + 1 }
        }))
      }
    }
  });
})();
