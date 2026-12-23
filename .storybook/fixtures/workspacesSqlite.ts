/**
 * The SQLite draft workspaces: a Browse draft of the `Inventory` file's
 * `orders` table with a result of every storage class (a 64-bit integer past 2^53, a REAL, a TEXT
 * cut at the value bound, a BLOB as bytes, NULL), and a SQLite error with its code name. The
 * results are as the sidecar builds them: the declared type, the category of its affinity, and
 * each value's exact text.
 */
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type {
  SqlCategory,
  SqlCell,
  SqlColumn,
  SqlResult,
  SqlScriptStep
} from '@shared/providers/sql/sqlResult';
import { SHOP_SQLITE_ID } from './sqliteCatalog';
import { panel, providerQueryTab, workspace } from './workspace';

const ORDERS_SQL = 'SELECT * FROM "orders" LIMIT 100';

const column = (
  ordinal: number,
  name: string,
  typeName: string,
  category: SqlCategory
): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName,
  format: 'sqlite-text',
  category
});

/** A read result of the SQLite draft, with `patch` over it. */
function sqliteResult(patch: Partial<SqlResult> = {}): SqlResult {
  return {
    version: 1,
    providerId: 'sqlite',
    operationId: 'op-orders',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-30T09:00:00.000Z',
    executionTimeMs: 4,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    requestRevision: 1,
    statement: { sourceStartUtf16: 0, sourceEndUtf16: ORDERS_SQL.length },
    command: 'SELECT',
    ...patch
  } as SqlResult;
}

/** The `orders` draft on `Inventory` with `patch` (a result, another statement's text). */
export const sqliteDraft = (patch: Partial<ProviderQueryTab> & { text?: string } = {}) => {
  const { text = ORDERS_SQL, ...rest } = patch;
  return workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'orders',
        active: true,
        text,
        connectionId: SHOP_SQLITE_ID,
        providerId: 'sqlite',
        request: {
          version: 1,
          providerId: 'sqlite',
          kind: 'sql',
          database: 'main',
          schema: null,
          text,
          parameters: []
        },
        originResource: { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' },
        ...rest
      })
    ])
  ]);
};

const ORDER_COLUMNS: SqlColumn[] = [
  column(0, 'id', 'INTEGER', 'integer'),
  column(1, 'customer_id', 'INTEGER', 'integer'),
  column(2, 'placed_at', 'DATETIME', 'text'),
  column(3, 'total', 'REAL', 'float'),
  column(4, 'status', 'TEXT', 'text'),
  column(5, 'note', 'TEXT', 'text'),
  column(6, 'receipt', 'BLOB', 'binary')
];

/** A receipt scan's first bytes, as the grid shows a BLOB. */
const receipt = (hex: string) => ({ kind: 'bytes' as const, hex, originalBytes: hex.length / 2 });

/** The orders' rows: a value of every storage class (`SQLITE_DRAFT_VALUES`). */
const ORDER_ROWS: SqlCell[][] = [
  ['1849203394817264451', '17', '2026-10-31 08:12:00', '129.9', 'new', null, null],
  [
    '1849203394817264450',
    '42',
    '2026-10-30 17:40:21',
    '42.5',
    'shipped',
    'Leave at the back door',
    receipt('89504e470d0a1a0a')
  ],
  ['1849203394817264449', '17', '2026-10-30 09:00:05', '18.75', 'cancelled', 'Gift wrap', null],
  [
    '1849203394817264448',
    '63',
    '2026-10-29 16:22:10',
    '310.25',
    'shipped',
    null,
    receipt('255044462d312e37')
  ],
  [
    '1849203394817264447',
    '8',
    '2026-10-29 11:05:44',
    '64.0',
    'delivered',
    'Call before delivery',
    null
  ],
  [
    '1849203394817264446',
    '29',
    '2026-10-28 19:31:02',
    '9.99',
    'delivered',
    null,
    receipt('ffd8ffe000104a46')
  ],
  [
    '1849203394817264445',
    '51',
    '2026-10-28 10:12:37',
    '215.4',
    'refunded',
    'Damaged in transit',
    null
  ],
  [
    '1849203394817264444',
    '17',
    '2026-10-27 14:48:19',
    '76.8',
    'delivered',
    null,
    receipt('89504e470d0a1a0a')
  ]
];

/**
 * A Browse result of an orders table, with a value of every storage class: INTEGER keys past 2^53
 * kept exact (snowflake-style IDs, as an app that makes its own keys writes them), REAL totals,
 * NULL, TEXT and a BLOB as bytes. The site's SQLite shots show it, so the rows read as a shop's
 * orders: the earlier ones (an id of 9007199254740993 beside 2 and 3, a total of -4.25e-7) read as
 * a test.
 */
export const SQLITE_DRAFT_VALUES = sqliteDraft({
  result: sqliteResult({
    payload: {
      kind: 'tabular',
      columns: ORDER_COLUMNS,
      rows: ORDER_ROWS,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  })
});

/**
 * The orders with `gift_wrap BOOLEAN`: SQLite has no boolean, so the column holds 1 and
 * 0, one NULL and one `yes` that another program wrote. The grid edits it with true and false
 * on 0, 1 and NULL, and as text on `yes`.
 */
const GIFT_WRAP = ['0', '1', '1', null, '0', 'yes', '0', '1'];

export const SQLITE_DRAFT_GIFT_WRAP = sqliteDraft({
  result: sqliteResult({
    payload: {
      kind: 'tabular',
      columns: [...ORDER_COLUMNS, column(7, 'gift_wrap', 'BOOLEAN', 'other')],
      rows: ORDER_ROWS.map((row, at) => [...row, GIFT_WRAP[at] ?? null]),
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  })
});

/** A SQLite error with its code name: the table is gone. */
export const SQLITE_DRAFT_ERROR = sqliteDraft({
  text: 'SELECT * FROM missing',
  result: sqliteResult({
    status: 'error',
    error: {
      code: 'DATABASE_ERROR',
      message: 'no such table: missing',
      retryable: false,
      serverCodeName: 'SQLITE_ERROR'
    }
  })
});

const PARAMETERS_SQL = [
  'SELECT * FROM orders',
  'WHERE customer_id = :customer',
  '  AND status = :status',
  'LIMIT 10'
].join('\n');

/** SQLite's bound values: `:customer` saved, `:status` NULL. */
export const SQLITE_DRAFT_PARAMETERS = sqliteDraft({
  text: PARAMETERS_SQL,
  request: {
    version: 1,
    providerId: 'sqlite',
    kind: 'sql',
    database: 'main',
    schema: null,
    text: PARAMETERS_SQL,
    parameters: [
      { name: ':customer', typeOid: null, text: '17' },
      { name: ':status', typeOid: null, text: null }
    ]
  }
});

const JOIN_SQL = [
  'SELECT o.id, c.name, o.total',
  'FROM orders o JOIN customers c ON c.id = o.customer_id',
  "WHERE o.status = 'new'",
  'ORDER BY o.placed_at DESC'
].join('\n');

const SCRIPT_STATEMENTS = [
  "SELECT id, status, total FROM orders WHERE status = 'new' ORDER BY id LIMIT 3;",
  'SELECT count(*) AS customers FROM customers;',
  'SELECT * FROM refunds;'
];

/** A script of three reads, one a line. */
const SCRIPT_SQL = SCRIPT_STATEMENTS.join('\n');

/** Each statement's place in `SCRIPT_SQL`, without its semicolon. */
const scriptPlaces = SCRIPT_STATEMENTS.map((text) => {
  const start = SCRIPT_SQL.indexOf(text);
  return { start, end: start + text.length - 1 };
});

const complete = {
  rowsComplete: true,
  valuesComplete: true,
  reason: 'complete',
  continuation: null,
  rerunRequired: false
} as const;

const scriptStep = (index: number, patch: Partial<SqlScriptStep>): SqlScriptStep => ({
  index,
  sourceStartUtf16: scriptPlaces[index]?.start ?? 0,
  sourceEndUtf16: scriptPlaces[index]?.end ?? 0,
  command: 'SELECT',
  status: 'success',
  executionTimeMs: [2, 1, 0][index] ?? 0,
  ...patch
});

const MISSING_TABLE = 'no such table: refunds';

/**
 * A script of three reads that stopped at its third: `refunds` is not in the file. The
 * grids of the first two are kept, each read in its own host.
 */
export const SQLITE_SCRIPT_FAILED = sqliteDraft({
  title: 'checks',
  text: SCRIPT_SQL,
  result: sqliteResult({
    operationId: 'op-script',
    status: 'error',
    executionTimeMs: 3,
    statement: { sourceStartUtf16: 0, sourceEndUtf16: SCRIPT_SQL.length },
    error: {
      code: 'DATABASE_ERROR',
      message: `Statement 3 of the script: ${MISSING_TABLE}`,
      retryable: false
    },
    script: {
      steps: [
        scriptStep(0, { rowCount: 3, result: 0 }),
        scriptStep(1, { rowCount: 1, result: 1 }),
        scriptStep(2, {
          status: 'error',
          error: { code: 'DATABASE_ERROR', message: MISSING_TABLE }
        })
      ],
      results: [
        sqliteResult({
          operationId: 'op-step-1',
          payload: {
            kind: 'tabular',
            columns: [
              column(0, 'id', 'INTEGER', 'integer'),
              column(1, 'status', 'TEXT', 'text'),
              column(2, 'total', 'REAL', 'float')
            ],
            rows: [
              ['1849203394817264451', 'new', '129.9'],
              ['4', 'new', '18.4'],
              ['7', 'new', '310.25']
            ],
            completeness: complete
          }
        }),
        sqliteResult({
          operationId: 'op-step-2',
          payload: {
            kind: 'tabular',
            columns: [column(0, 'customers', '', 'other')],
            rows: [['42']],
            completeness: complete
          }
        })
      ]
    }
  })
});

/**
 * Explain of a join: EXPLAIN QUERY PLAN's steps as SQLite answers them: a scan of `orders`,
 * a search of `customers` by its row ID, and a sort in a temporary B-tree.
 */
export const SQLITE_DRAFT_PLAN = sqliteDraft({
  text: JOIN_SQL,
  result: sqliteResult({
    operationId: 'op-plan',
    command: 'EXPLAIN',
    executionTimeMs: 1,
    payload: {
      kind: 'tabular',
      columns: [
        column(0, 'id', '', 'other'),
        column(1, 'parent', '', 'other'),
        column(2, 'notused', '', 'other'),
        column(3, 'detail', '', 'other')
      ],
      rows: [
        ['3', '0', '0', 'SCAN o'],
        ['9', '0', '0', 'SEARCH c USING INTEGER PRIMARY KEY (rowid=?)'],
        ['22', '0', '0', 'USE TEMP B-TREE FOR ORDER BY']
      ],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  })
});
