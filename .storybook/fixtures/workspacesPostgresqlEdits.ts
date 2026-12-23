/**
 * The PostgreSQL grid-edit workspaces: a read of the demo's
 * `scratch.tickets` that the grid may edit, its edit facts, an empty table for Insert Row, and the
 * answers of the `providerMutations` routes. The rows follow the demo seed's, so a shot
 * and the demo show the same table.
 */
import type {
  PgApplyAnswer,
  PgPreparedMutation,
  PgResultEdit,
  PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlCategory, SqlResult } from '@shared/providers/sql/sqlResult';
import { panel, providerQueryTab, workspace } from './workspace';

/** The facts of a result the grid may edit. */
type EditableFacts = Extract<PgResultEdit, { editable: true }>;

const column = (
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

const STATES = ['open', 'in_progress', 'blocked', 'done'];
const TITLES = [
  'Update the winter price list',
  'Refund for order 18422 is missing',
  'Checkout times out on the payment step',
  'Supplier invoice has the wrong VAT',
  'Stock count for the Leipzig warehouse',
  'Shipping label prints off the page',
  'Customer cannot reset the password',
  'Translate the returns page to German',
  'Discount code BACKTOWORK10 expired early',
  'Duplicate order emails on Mondays',
  'Add DHL Express to the delivery options',
  'Slow search on the product list',
  'Export the October sales for finance',
  'Wrong currency on UK invoices',
  'Gift wrap option is not saved',
  'Low-stock alert fires twice',
  'Move the newsletter signup to the footer',
  'Courier missed the Friday pickup',
  'Review the reseller contract terms',
  'Broken image on the keyboard page',
  'Tax report rounds to the cent',
  'Plan the Black Friday stock',
  'Answer the supplier about pallets',
  'Archive the 2024 support tickets'
];
const NOTES = [
  'Customer called twice',
  'Waiting for the courier',
  'Needs a refund approval',
  'Seen on mobile only',
  'Finance asked for it by Friday',
  'Blocked by the payment provider'
];

/** The seed's first sixteen tickets, as the server writes their text: enough to fill the grid. */
const TICKET_ROWS = Array.from({ length: 16 }, (_, n) => {
  const i = n + 1;
  // Ticket 5's title has a second line: the bar edits it in several lines.
  const title =
    i === 5
      ? `${TITLES[i - 1]}
Seen again after the restart`
      : TITLES[i - 1]!;
  const day = String(1 + i).padStart(2, '0');
  const hour = String((9 + i * 5) % 24).padStart(2, '0');
  const date = 1 + Math.floor((9 + i * 5) / 24);
  return [
    `T-${1000 + i}`,
    title,
    STATES[i % 4]!,
    String(1 + (i % 5)),
    String(i),
    String(title.length),
    i % 3 === 0 ? null : `2026-11-${day}`,
    `2026-10-${String(date).padStart(2, '0')} ${hour}:00:00+00`,
    i % 4 === 0 ? null : `{"team": "${['web', 'ops', 'shop'][i % 3]}", "votes": ${i % 7}}`,
    i % 2 === 0 ? NOTES[Math.floor(i / 2) % NOTES.length]! : null
  ];
});

const TICKETS_SQL = 'SELECT * FROM scratch.tickets ORDER BY code';

function ticketsResult(): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-tickets',
    requestDigest: 'digest-tickets',
    status: 'success',
    executedAt: '2026-10-23T14:00:00.000Z',
    executionTimeMs: 9,
    connectionTimeMs: 3,
    resultLimit: 1000,
    statementClass: 'read',
    requestRevision: 1,
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: [
        column(0, 'code', 25, 'text', 'text'),
        column(1, 'title', 25, 'text', 'text'),
        column(2, 'state', 16_700, 'ticket_state', 'text'),
        column(3, 'priority', 23, 'int4', 'integer'),
        column(4, 'seq', 23, 'int4', 'integer'),
        column(5, 'title_length', 23, 'int4', 'integer'),
        column(6, 'due', 1082, 'date', 'date'),
        column(7, 'opened_at', 1184, 'timestamptz', 'timestamp'),
        column(8, 'labels', 3802, 'jsonb', 'json'),
        column(9, 'note', 25, 'text', 'text')
      ],
      rows: TICKET_ROWS,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  } as SqlResult;
}

/** The facts the server answers for the tickets read: what each column and row may do. */
export const TICKETS_EDIT: EditableFacts = {
  editable: true,
  snapshotId: 'snap-tickets',
  relation: { schema: 'scratch', name: 'tickets' },
  columns: [
    { columnId: 'c0', name: 'code', attnum: 1, type: 'text', refusal: 'key', hasDefault: false },
    { columnId: 'c1', name: 'title', attnum: 2, type: 'text', refusal: null, hasDefault: false },
    {
      columnId: 'c2',
      name: 'state',
      attnum: 3,
      type: 'scratch.ticket_state',
      refusal: null,
      hasDefault: true,
      enumLabels: STATES
    },
    {
      columnId: 'c3',
      name: 'priority',
      attnum: 4,
      type: 'integer',
      refusal: null,
      hasDefault: true
    },
    { columnId: 'c4', name: 'seq', attnum: 5, type: 'integer', refusal: 'identity' },
    { columnId: 'c5', name: 'title_length', attnum: 6, type: 'integer', refusal: 'generated' },
    { columnId: 'c6', name: 'due', attnum: 7, type: 'date', refusal: null, hasDefault: false },
    {
      columnId: 'c7',
      name: 'opened_at',
      attnum: 8,
      type: 'timestamp with time zone',
      refusal: null,
      hasDefault: true
    },
    { columnId: 'c8', name: 'labels', attnum: 9, type: 'jsonb', refusal: null, hasDefault: false },
    { columnId: 'c9', name: 'note', attnum: 11, type: 'text', refusal: null, hasDefault: false }
  ],
  rowTokens: TICKET_ROWS.map((_, i) => `tok-${i}`),
  insert: {
    fields: [
      {
        fieldId: 'a1',
        name: 'code',
        attnum: 1,
        type: 'text',
        required: true,
        hasDefault: false,
        columnId: 'c0'
      },
      {
        fieldId: 'a2',
        name: 'title',
        attnum: 2,
        type: 'text',
        required: true,
        hasDefault: false,
        columnId: 'c1'
      },
      {
        fieldId: 'a3',
        name: 'state',
        attnum: 3,
        type: 'scratch.ticket_state',
        required: false,
        hasDefault: true,
        columnId: 'c2',
        enumLabels: STATES
      },
      {
        fieldId: 'a4',
        name: 'priority',
        attnum: 4,
        type: 'integer',
        required: false,
        hasDefault: true,
        columnId: 'c3'
      },
      {
        fieldId: 'a7',
        name: 'due',
        attnum: 7,
        type: 'date',
        required: false,
        hasDefault: false,
        columnId: 'c6'
      },
      {
        fieldId: 'a8',
        name: 'opened_at',
        attnum: 8,
        type: 'timestamp with time zone',
        required: false,
        hasDefault: true,
        columnId: 'c7'
      },
      {
        fieldId: 'a9',
        name: 'labels',
        attnum: 9,
        type: 'jsonb',
        required: false,
        hasDefault: false,
        columnId: 'c8'
      },
      {
        fieldId: 'a10',
        name: 'attachment',
        attnum: 10,
        type: 'bytea',
        required: false,
        hasDefault: false,
        columnId: null
      },
      {
        fieldId: 'a11',
        name: 'note',
        attnum: 11,
        type: 'text',
        required: false,
        hasDefault: false,
        columnId: 'c9'
      }
    ],
    refusal: null
  },
  canDelete: true
};

const INBOX_SQL = 'SELECT * FROM scratch.inbox';

function inboxResult(): SqlResult {
  const result = ticketsResult();
  return {
    ...result,
    operationId: 'op-inbox',
    requestDigest: 'digest-inbox',
    payload: {
      kind: 'tabular',
      columns: [
        column(0, 'id', 23, 'int4', 'integer'),
        column(1, 'subject', 25, 'text', 'text'),
        column(2, 'received_at', 1184, 'timestamptz', 'timestamp'),
        column(3, 'read', 16, 'bool', 'boolean')
      ],
      rows: [],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  } as SqlResult;
}

/** The empty inbox: Insert Row is the only change it offers. */
export const INBOX_EDIT: EditableFacts = {
  editable: true,
  snapshotId: 'snap-inbox',
  relation: { schema: 'scratch', name: 'inbox' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key', hasDefault: true },
    { columnId: 'c1', name: 'subject', attnum: 2, type: 'text', refusal: null, hasDefault: false },
    {
      columnId: 'c2',
      name: 'received_at',
      attnum: 3,
      type: 'timestamp with time zone',
      refusal: null,
      hasDefault: true
    },
    { columnId: 'c3', name: 'read', attnum: 4, type: 'boolean', refusal: null, hasDefault: true }
  ],
  rowTokens: [],
  insert: {
    fields: [
      {
        fieldId: 'a1',
        name: 'id',
        attnum: 1,
        type: 'integer',
        required: false,
        hasDefault: true,
        columnId: 'c0'
      },
      {
        fieldId: 'a2',
        name: 'subject',
        attnum: 2,
        type: 'text',
        required: true,
        hasDefault: false,
        columnId: 'c1'
      },
      {
        fieldId: 'a3',
        name: 'received_at',
        attnum: 3,
        type: 'timestamp with time zone',
        required: false,
        hasDefault: true,
        columnId: 'c2'
      },
      {
        fieldId: 'a4',
        name: 'read',
        attnum: 4,
        type: 'boolean',
        required: false,
        hasDefault: true,
        columnId: 'c3'
      }
    ],
    refusal: null
  },
  canDelete: true
};

const draftWith = (patch: Partial<ProviderQueryTab> & { text: string }) =>
  workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'tickets',
        active: true,
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: 'scratch',
          text: patch.text,
          parameters: []
        },
        ...patch
      })
    ])
  ]);

/** A read of `scratch.tickets` the grid may edit. */
export const POSTGRESQL_TICKETS = draftWith({ text: TICKETS_SQL, result: ticketsResult() });

/** The same read with its result in tab fullscreen. */
export const POSTGRESQL_TICKETS_FULLSCREEN = draftWith({
  text: TICKETS_SQL,
  result: ticketsResult(),
  resultFullscreen: 'tab'
});

/** The same read with its result in window fullscreen. */
export const POSTGRESQL_TICKETS_WINDOW = draftWith({
  text: TICKETS_SQL,
  result: ticketsResult(),
  resultFullscreen: 'window'
});

/** A read of the empty `scratch.inbox`. */
export const POSTGRESQL_INBOX = draftWith({
  title: 'inbox',
  text: INBOX_SQL,
  result: inboxResult()
});

const quote = (name: string) => `"${name}"`;

/** The server's batch for a draft's changes, in its order: deletes, updates, inserts. */
export function previewOf(input: { changes: PgRowChange[] }): PgPreparedMutation {
  const facts = TICKETS_EDIT;
  const nameOf = (id: string) =>
    facts.columns.find((c) => c.columnId === id)?.name ??
    facts.insert.fields.find((f) => f.fieldId === id)?.name ??
    id;
  const rank = { delete: 0, update: 1, insert: 2 } as const;
  const changes = [...input.changes].sort((a, b) => rank[a.kind] - rank[b.kind]);
  const statements = changes.map((change, changeIndex) => {
    const values = 'values' in change ? Object.entries(change.values) : [];
    const cells = values.map(([id, value]) => ({ column: nameOf(id), value }));
    const where =
      'WHERE "code" OPERATOR(pg_catalog.=) $1::text AND "xmin" OPERATOR(pg_catalog.=) $2::pg_catalog.xid';
    const sql =
      change.kind === 'delete'
        ? `DELETE FROM ONLY "scratch"."tickets" ${where}`
        : change.kind === 'update'
          ? `UPDATE ONLY "scratch"."tickets" SET ${cells.map((c, i) => `${quote(c.column)} = $${i + 3}`).join(', ')} ${where}`
          : `INSERT INTO "scratch"."tickets" (${cells.map((c) => quote(c.column)).join(', ')}) VALUES (${cells.map((_, i) => `$${i + 1}`).join(', ')})`;
    return {
      changeIndex,
      kind: change.kind,
      sql,
      parameters:
        change.kind === 'insert'
          ? cells.map((c, i) => ({
              index: i + 1,
              type: 'text',
              text: c.value.kind === 'value' ? c.value.text : null
            }))
          : [
              { index: 1, type: 'text', text: 'T-1001' },
              { index: 2, type: 'pg_catalog.xid', text: null, version: true }
            ],
      target:
        change.kind === 'insert' ? { draftId: change.draftId } : { rowToken: change.rowToken },
      cells
    };
  });
  return {
    previewId: 'preview-1',
    digest: 'a'.repeat(64),
    // Far ahead, so a shot never shows the expired state by accident.
    expiresAt: Date.parse('2100-01-01T00:00:00Z'),
    relation: { schema: 'scratch', name: 'tickets' },
    statements,
    counts: {
      updates: changes.filter((c) => c.kind === 'update').length,
      deletes: changes.filter((c) => c.kind === 'delete').length,
      inserts: changes.filter((c) => c.kind === 'insert').length
    },
    connectionName: 'Analytics',
    writeProtected: false
  } as PgPreparedMutation;
}

/** An apply that rolled back on the first change's row: another session changed it. */
export const CONFLICT_ANSWER = {
  operationId: 'apply-1',
  status: 'error',
  result: {
    ...ticketsResult(),
    operationId: 'apply-1',
    statementClass: 'dml',
    command: 'ROW CHANGES',
    status: 'error',
    writeOutcome: 'rolled-back',
    payload: undefined,
    error: {
      code: 'ROW_CONFLICT',
      // The sidecar's text (`postgresqlMutationApply.ts` ROW_CONFLICT_TEXT): the line shows it.
      message:
        'This row changed or is no longer available, so nothing was applied. Run the query again to edit.',
      retryable: false,
      changeIndex: 0
    }
  }
} as unknown as PgApplyAnswer;

/** An apply whose COMMIT went out and whose answer was lost. */
export const UNKNOWN_ANSWER = {
  operationId: 'apply-1',
  status: 'unknown',
  result: {
    ...ticketsResult(),
    operationId: 'apply-1',
    statementClass: 'dml',
    command: 'ROW CHANGES',
    status: 'unknown',
    writeOutcome: 'unknown',
    payload: undefined
  }
} as unknown as PgApplyAnswer;
