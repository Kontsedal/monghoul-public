/**
 * The ClickHouse grid-edit workspaces: a read of `events.accounts`, a
 * ReplacingMergeTree table sorted by `id` and partitioned by `region`, that the grid may edit; its
 * edit facts; the server's batch for a draft; and the apply's answers. The facts are as the
 * sidecar's capture builds them: the key, the partition key and the engine's version
 * column stay read only, and the two rows that share the key 4 are refused as `duplicate-key`.
 * The batch is as the builder writes it: one stage a kind, with literals. The texts of
 * the answers are the server's own.
 */
import type { MutationReviewView } from '@renderer/platform/services/mutationReview';
import type {
  PgApplyAnswer,
  PgEditValue,
  PgPreparedMutation,
  PgPreviewChange,
  PgResultEdit,
  PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type {
  SqlCategory,
  SqlChangeOutcome,
  SqlColumn,
  SqlResult
} from '@shared/providers/sql/sqlResult';
import { EVENTS_CH_ID } from './clickhouseCatalog';
import { panel, providerQueryTab, workspace } from './workspace';

/** The facts of a result the grid may edit. */
type EditableFacts = Extract<PgResultEdit, { editable: true }>;

const PLAN_TYPE = "Enum8('free' = 1, 'pro' = 2, 'team' = 3)";
const PLANS = ['free', 'pro', 'team'];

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

/** Seven rows; rows 4 and 5 share the key 4, as two versions of a Replacing table can. */
const ACCOUNT_ROWS: (string | null)[][] = [
  ['1', 'eu', 'Northwind', 'pro', 'true', '120.00', '2026-10-20 08:00:00', '3'],
  ['2', 'eu', 'Adatum', 'free', 'true', '12.50', '2026-10-21 09:15:00', '1'],
  ['3', 'us', 'Contoso', 'team', 'false', '87.25', '2026-10-22 10:30:00', '2'],
  ['4', 'us', 'Fabrikam', 'pro', 'true', '40.00', '2026-10-23 11:45:00', '1'],
  ['4', 'us', 'Fabrikam Ltd', 'pro', 'true', '40.00', '2026-10-24 12:00:00', '2'],
  ['5', 'apac', 'Tailspin', 'free', 'false', '0.00', '2026-10-25 13:20:00', '1'],
  ['6', 'apac', 'Litware', 'team', 'true', '310.10', '2026-10-26 14:40:00', '5']
];

const ACCOUNTS_SQL = 'SELECT * FROM events.accounts ORDER BY id';

/** The read of `events.accounts` as the sidecar answers it. */
function accountsResult(): SqlResult {
  return {
    version: 1,
    providerId: 'clickhouse',
    operationId: 'op-accounts',
    requestDigest: 'digest-accounts',
    status: 'success',
    executedAt: '2026-10-28T09:00:00.000Z',
    executionTimeMs: 12,
    connectionTimeMs: 3,
    resultLimit: 1000,
    statementClass: 'read',
    requestRevision: 1,
    command: 'SELECT',
    serverStats: { readRows: '7', readBytes: '612' },
    payload: {
      kind: 'tabular',
      columns: [
        column(0, 'id', 'UInt64', 'integer'),
        column(1, 'region', 'LowCardinality(String)', 'text'),
        column(2, 'name', 'String', 'text'),
        column(3, 'plan', PLAN_TYPE, 'text'),
        column(4, 'active', 'Bool', 'boolean'),
        column(5, 'score', 'Decimal(9, 2)', 'decimal'),
        column(6, 'updated_at', "DateTime('UTC')", 'timestamp', 'UTC'),
        column(7, 'version', 'UInt32', 'integer')
      ],
      rows: ACCOUNT_ROWS,
      completeness: COMPLETE
    }
  } as SqlResult;
}

/** The facts the server answers for the accounts read. */
export const ACCOUNTS_EDIT: EditableFacts = {
  editable: true,
  snapshotId: 'snap-accounts',
  relation: { schema: 'events', name: 'accounts' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'UInt64', refusal: 'key' },
    {
      columnId: 'c1',
      name: 'region',
      attnum: 2,
      type: 'LowCardinality(String)',
      refusal: 'partition-key'
    },
    { columnId: 'c2', name: 'name', attnum: 3, type: 'String', refusal: null },
    { columnId: 'c3', name: 'plan', attnum: 4, type: PLAN_TYPE, refusal: null, enumLabels: PLANS },
    { columnId: 'c4', name: 'active', attnum: 5, type: 'Bool', refusal: null },
    { columnId: 'c5', name: 'score', attnum: 6, type: 'Decimal(9, 2)', refusal: null },
    {
      columnId: 'c6',
      name: 'updated_at',
      attnum: 7,
      type: "DateTime('UTC')",
      refusal: null,
      hasDefault: true
    },
    { columnId: 'c7', name: 'version', attnum: 8, type: 'UInt32', refusal: 'engine-column' }
  ],
  rowTokens: ACCOUNT_ROWS.map((_, i) => `ch-${i}`),
  rowRefusals: { 'ch-3': 'duplicate-key', 'ch-4': 'duplicate-key' },
  insert: {
    fields: [
      {
        fieldId: 'f1',
        name: 'id',
        attnum: 1,
        type: 'UInt64',
        required: true,
        hasDefault: false,
        columnId: 'c0'
      },
      {
        fieldId: 'f2',
        name: 'region',
        attnum: 2,
        type: 'LowCardinality(String)',
        required: true,
        hasDefault: false,
        columnId: 'c1'
      },
      {
        fieldId: 'f3',
        name: 'name',
        attnum: 3,
        type: 'String',
        required: true,
        hasDefault: false,
        columnId: 'c2'
      },
      {
        fieldId: 'f4',
        name: 'plan',
        attnum: 4,
        type: PLAN_TYPE,
        required: true,
        hasDefault: false,
        columnId: 'c3',
        enumLabels: PLANS
      },
      {
        fieldId: 'f5',
        name: 'active',
        attnum: 5,
        type: 'Bool',
        required: true,
        hasDefault: false,
        columnId: 'c4'
      },
      {
        fieldId: 'f6',
        name: 'score',
        attnum: 6,
        type: 'Decimal(9, 2)',
        required: true,
        hasDefault: false,
        columnId: 'c5'
      },
      {
        fieldId: 'f7',
        name: 'updated_at',
        attnum: 7,
        type: "DateTime('UTC')",
        required: false,
        hasDefault: true,
        columnId: 'c6'
      },
      {
        fieldId: 'f8',
        name: 'version',
        attnum: 8,
        type: 'UInt32',
        required: false,
        hasDefault: true,
        columnId: 'c7'
      }
    ],
    refusal: null
  },
  canDelete: true
};

/** The accounts draft on `Events` with `patch`. */
const accountsDraft = (patch: Partial<ProviderQueryTab> = {}) =>
  workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'accounts',
        active: true,
        text: ACCOUNTS_SQL,
        connectionId: EVENTS_CH_ID,
        providerId: 'clickhouse',
        request: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'sql',
          database: 'events',
          schema: null,
          text: ACCOUNTS_SQL,
          parameters: []
        },
        result: accountsResult(),
        ...patch
      })
    ])
  ]);

/** A read of `events.accounts` the grid may edit. */
export const CLICKHOUSE_ACCOUNTS = accountsDraft();

const TABLE = '`events`.`accounts`';
const NAMES = new Map([
  ...ACCOUNTS_EDIT.columns.map((c) => [c.columnId, c.name] as const),
  ...ACCOUNTS_EDIT.insert.fields.map((f) => [f.fieldId, f.name] as const)
]);
const TYPES = new Map(ACCOUNTS_EDIT.columns.map((c) => [c.name, c.type] as const));

/** A value as the builder writes it: a UInt bare, a String quoted, the rest a CAST. */
function literalOf(column: string, value: PgEditValue): string {
  if (value.kind === 'null') return 'NULL';
  if (value.kind === 'default') return 'DEFAULT';
  const type = TYPES.get(column) ?? 'String';
  const quoted = `'${value.text.replace(/[\\']/g, (char) => `\\${char}`)}'`;
  if (/^U?Int(8|16|32|64)$/.test(type)) return value.text;
  if (type === 'String' || type === 'LowCardinality(String)') return quoted;
  return `CAST(${quoted} AS ${type})`;
}

/** The key of a loaded row: its `id` cell. */
const keyOf = (rowToken: string) => ACCOUNT_ROWS[ACCOUNTS_EDIT.rowTokens.indexOf(rowToken)]?.[0];

/** The server's batch for a draft's changes: deletes, updates, inserts, one stage each. */
export function clickhousePreviewOf(input: { changes: PgRowChange[] }): PgPreparedMutation {
  const rank = { delete: 0, update: 1, insert: 2 } as const;
  const sorted = [...input.changes].sort((a, b) => rank[a.kind] - rank[b.kind]);
  const changes: PgPreviewChange[] = sorted.map((change, changeIndex) => ({
    changeIndex,
    kind: change.kind,
    target: change.kind === 'insert' ? { draftId: change.draftId } : { rowToken: change.rowToken },
    cells:
      'values' in change
        ? Object.entries(change.values).map(([id, value]) => ({
            column: NAMES.get(id) ?? id,
            value
          }))
        : []
  }));
  const ofKind = (kind: PgRowChange['kind']) => changes.filter((change) => change.kind === kind);
  const keyText = (change: PgPreviewChange) =>
    'rowToken' in change.target ? (keyOf(change.target.rowToken) ?? '0') : '0';
  const sqlOf = (kind: PgRowChange['kind'], stage: PgPreviewChange[]) => {
    if (kind === 'delete') {
      return `DELETE FROM ${TABLE} WHERE \`id\` IN (${stage.map(keyText).join(', ')})`;
    }
    if (kind === 'update') {
      const commands = stage.map((change) => {
        const sets = change.cells.map((c) => `\`${c.column}\` = ${literalOf(c.column, c.value)}`);
        return `UPDATE ${sets.join(', ')} WHERE \`id\` = ${keyText(change)}`;
      });
      return `ALTER TABLE ${TABLE} ${commands.join(', ')}`;
    }
    const names = [...new Set(stage.flatMap((change) => change.cells.map((c) => c.column)))];
    const rows = stage.map((change) => {
      const values = new Map(change.cells.map((c) => [c.column, c.value]));
      return `(${names.map((name) => literalOf(name, values.get(name) ?? { kind: 'default' })).join(', ')})`;
    });
    return `INSERT INTO ${TABLE} (${names.map((n) => `\`${n}\``).join(', ')}) VALUES ${rows.join(', ')}`;
  };
  const statements = (['delete', 'update', 'insert'] as const).flatMap((kind) => {
    const stage = ofKind(kind);
    const first = stage[0];
    if (!first) return [];
    return [
      {
        changeIndex: first.changeIndex,
        changeIndexes: stage.map((change) => change.changeIndex),
        kind,
        sql: sqlOf(kind, stage),
        parameters: [],
        target: first.target,
        cells: stage.flatMap((change) => change.cells)
      }
    ];
  });
  return {
    previewId: 'preview-ch',
    digest: 'c'.repeat(64),
    // Far ahead, so a shot never shows the expired state by accident.
    expiresAt: Date.parse('2100-01-01T00:00:00Z'),
    relation: { schema: 'events', name: 'accounts' },
    database: 'events',
    statements,
    changes,
    counts: {
      updates: ofKind('update').length,
      deletes: ofKind('delete').length,
      inserts: ofKind('insert').length
    },
    connectionName: 'Events',
    writeProtected: false
  };
}

/** The server's texts: the race, a batch that ended in part, a queued mutation. */
const ROW_RACE_TEXT =
  'ClickHouse cannot lock rows. A row with the same key that another session added after the check was changed too.';
const PARTIAL_BATCH_TEXT =
  'Some changes may not be applied. ClickHouse has no transactions, so each stage commits on its own. See the status of each change.';
const MUTATION_QUEUED_TEXT =
  'The wait for the mutation ended, and the server still holds a mutation of this table that is not done. It can be this write or another one, and it can still fail on a part. Check system.mutations before you run it again.';
const CH_ROW_CONFLICT_TEXT =
  'This row changed or is no longer available, so nothing was applied. Run the query again to edit.';

/** An apply's result: the batch's command with `patch` over it. */
const applyResult = (patch: Partial<SqlResult>): SqlResult =>
  ({
    ...accountsResult(),
    operationId: 'apply-ch',
    statementClass: 'dml',
    command: 'ROW CHANGES',
    payload: undefined,
    serverStats: undefined,
    ...patch
  }) as SqlResult;

/**
 * One change's status. The scenes stage a delete of `id = 6` and an update of `id = 2`, which the
 * server runs in that order: change 0 is the delete, change 1 the update.
 */
const change = (
  changeIndex: number,
  kind: SqlChangeOutcome['kind'],
  status: SqlChangeOutcome['status'],
  detail: string | null = null
): SqlChangeOutcome => ({ changeIndex, kind, status, detail });

/** Every change applied: committed, with the race notice. */
export const CLICKHOUSE_COMMITTED_ANSWER: PgApplyAnswer = {
  operationId: 'apply-ch',
  status: 'success',
  result: applyResult({
    status: 'success',
    writeOutcome: 'committed',
    affectedRows: '2',
    payload: { kind: 'command', command: 'ROW CHANGES', affectedRows: '2' },
    changes: [change(0, 'delete', 'applied'), change(1, 'update', 'applied')],
    notices: [{ severity: 'NOTICE', message: ROW_RACE_TEXT }]
  })
};

/** The check read found the row changed: nothing went out (`ROW_CONFLICT`). */
export const CLICKHOUSE_CONFLICT_ANSWER: PgApplyAnswer = {
  operationId: 'apply-ch',
  status: 'error',
  result: applyResult({
    status: 'error',
    writeOutcome: 'rolled-back',
    error: { code: 'ROW_CONFLICT', message: CH_ROW_CONFLICT_TEXT, retryable: false, changeIndex: 1 }
  })
};

/** The DELETE went out, then the server refused the ALTER: the read after found what was applied. */
export const CLICKHOUSE_PARTIAL_ANSWER: PgApplyAnswer = {
  operationId: 'apply-ch',
  status: 'unknown',
  result: applyResult({
    status: 'unknown',
    writeOutcome: 'unknown',
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message: `Code: 497. DB::Exception: analyst: Not enough privileges. To execute this query, it's necessary to have the grant ALTER UPDATE(name) ON events.accounts. (ACCESS_DENIED) ${PARTIAL_BATCH_TEXT}`,
      retryable: false,
      serverCode: 497,
      serverCodeName: 'ACCESS_DENIED',
      changeIndex: 1
    },
    changes: [
      change(0, 'delete', 'applied'),
      change(
        1,
        'update',
        'not-applied',
        'The server refused this stage before it started, so it changed nothing.'
      )
    ],
    notices: [{ severity: 'NOTICE', message: ROW_RACE_TEXT }]
  })
};

/** The ALTER's wait ended with its mutation still queued: the read after found the old values. */
export const CLICKHOUSE_QUEUED_ANSWER: PgApplyAnswer = {
  operationId: 'apply-ch',
  status: 'unknown',
  result: applyResult({
    status: 'unknown',
    writeOutcome: 'unknown',
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message: `${MUTATION_QUEUED_TEXT} ${PARTIAL_BATCH_TEXT}`,
      retryable: false
    },
    changes: [
      change(0, 'delete', 'applied'),
      change(1, 'update', 'not-applied', 'The row still holds its old values.')
    ],
    notices: [
      { severity: 'NOTICE', code: 'MUTATION_QUEUED', message: MUTATION_QUEUED_TEXT },
      { severity: 'NOTICE', message: ROW_RACE_TEXT }
    ]
  })
};

/** The reply was lost: no status of any change. */
export const CLICKHOUSE_UNKNOWN_ANSWER: PgApplyAnswer = {
  operationId: 'apply-ch',
  status: 'unknown',
  result: applyResult({ status: 'unknown', writeOutcome: 'unknown' })
};

/**
 * The review of a ClickHouse batch on `events.accounts`: a delete, two updates and a new
 * row, run as three stages with their literals.
 */
export const CLICKHOUSE_REVIEW: MutationReviewView = {
  relation: 'events.accounts',
  // The table's column order, as the grid showed it.
  columns: [
    { name: 'id', type: 'UInt32' },
    { name: 'region', type: 'String' },
    { name: 'name', type: 'String' },
    { name: 'plan', type: 'String' },
    { name: 'score', type: 'Decimal(9, 2)' },
    { name: 'active', type: 'Bool' },
    { name: 'updated_at', type: 'DateTime' }
  ],
  database: 'events',
  connectionName: 'Events',
  counts: { updates: 2, deletes: 1, inserts: 1 },
  expiresAt: Date.parse('2100-01-01T00:00:00Z'),
  providerId: 'clickhouse',
  transaction: false,
  changes: [
    {
      changeIndex: 0,
      kind: 'delete',
      target: '`id` = 6',
      cells: [],
      // The row as the loaded result shows it.
      values: [
        { column: 'id', type: 'UInt32', value: { kind: 'value', text: '6' } },
        { column: 'region', type: 'String', value: { kind: 'value', text: 'us' } },
        { column: 'name', type: 'String', value: { kind: 'value', text: 'Contoso' } },
        { column: 'plan', type: 'String', value: { kind: 'value', text: 'free' } }
      ]
    },
    {
      changeIndex: 1,
      kind: 'update',
      target: '`id` = 2',
      cells: [
        {
          column: 'name',
          type: 'String',
          before: { kind: 'value', text: 'Adatum' },
          after: { kind: 'value', text: 'Adatum Corp' }
        },
        {
          column: 'plan',
          type: PLAN_TYPE,
          before: { kind: 'value', text: 'free' },
          after: { kind: 'value', text: 'pro' }
        }
      ]
    },
    {
      changeIndex: 2,
      kind: 'update',
      target: '`id` = 3',
      cells: [
        {
          column: 'score',
          type: 'Decimal(9, 2)',
          before: { kind: 'value', text: '87.25' },
          after: { kind: 'value', text: '90.00' }
        }
      ]
    },
    {
      changeIndex: 3,
      kind: 'insert',
      target: 'New row',
      cells: [
        { column: 'id', type: 'UInt64', before: null, after: { kind: 'value', text: '7' } },
        {
          column: 'region',
          type: 'LowCardinality(String)',
          before: null,
          after: { kind: 'value', text: 'eu' }
        },
        {
          column: 'name',
          type: 'String',
          before: null,
          after: { kind: 'value', text: 'Woodgrove' }
        },
        { column: 'active', type: 'Bool', before: null, after: { kind: 'value', text: 'true' } },
        { column: 'updated_at', type: "DateTime('UTC')", before: null, after: { kind: 'default' } }
      ]
    }
  ],
  statements: [
    {
      kind: 'delete',
      sql: 'DELETE FROM `events`.`accounts` WHERE `id` IN (6)',
      parameters: [],
      changeCount: 1
    },
    {
      kind: 'update',
      sql: "ALTER TABLE `events`.`accounts` UPDATE `name` = 'Adatum Corp', `plan` = CAST('pro' AS Enum8('free' = 1, 'pro' = 2, 'team' = 3)) WHERE `id` = 2 AND toString(`name`) = 'Adatum' AND toString(`plan`) = 'free', UPDATE `score` = CAST('90.00' AS Decimal(9, 2)) WHERE `id` = 3 AND `score` = CAST('87.25' AS Decimal(9, 2))",
      parameters: [],
      changeCount: 2
    },
    {
      kind: 'insert',
      sql: "INSERT INTO `events`.`accounts` (`id`, `region`, `name`, `active`, `updated_at`) VALUES (7, 'eu', 'Woodgrove', CAST('true' AS Bool), DEFAULT)",
      parameters: [],
      changeCount: 1
    }
  ]
};
