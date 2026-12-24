/**
 * The SQLite grid-edit workspaces: Browse of the `Inventory` file's
 * `orders` table, which the grid may edit; its edit facts; and the server's batch for a draft. The
 * facts are as the sidecar's capture builds them: the key `id` stays read only, a BLOB
 * column is read only, and a row whose key the result cut cannot be edited. The batch is as the
 * builder writes it: one statement a change, the key bound last.
 */
import type {
  PgPreparedMutation,
  PgResultEdit,
  PgRowChange
} from '@shared/providers/postgresql/postgresqlEdit';
import { SQLITE_DRAFT_GIFT_WRAP, SQLITE_DRAFT_VALUES } from './workspacesSqlite';

/** The facts of a result the grid may edit. */
type EditableFacts = Extract<PgResultEdit, { editable: true }>;

/** The facts the server answers for the Browse of `orders`. */
export const SQLITE_ORDERS_EDIT: EditableFacts = {
  editable: true,
  snapshotId: 'snap-sqlite-orders',
  relation: { schema: 'main', name: 'orders' },
  columns: [
    { columnId: 'c0', name: 'id', attnum: 0, type: 'INTEGER', refusal: 'key' },
    { columnId: 'c1', name: 'customer_id', attnum: 1, type: 'INTEGER', refusal: null },
    { columnId: 'c2', name: 'placed_at', attnum: 2, type: 'DATETIME', refusal: null },
    { columnId: 'c3', name: 'total', attnum: 3, type: 'REAL', refusal: null, hasDefault: true },
    { columnId: 'c4', name: 'status', attnum: 4, type: 'TEXT', refusal: null },
    { columnId: 'c5', name: 'note', attnum: 5, type: 'TEXT', refusal: null },
    { columnId: 'c6', name: 'receipt', attnum: 6, type: 'BLOB', refusal: 'type' }
  ],
  rowTokens: ['sq-0', 'sq-1', 'sq-2', 'sq-3', 'sq-4', 'sq-5', 'sq-6', 'sq-7'],
  insert: {
    fields: [
      {
        fieldId: 'f0',
        name: 'id',
        attnum: 0,
        type: 'INTEGER',
        required: false,
        hasDefault: true,
        columnId: 'c0'
      },
      {
        fieldId: 'f1',
        name: 'customer_id',
        attnum: 1,
        type: 'INTEGER',
        required: true,
        hasDefault: false,
        columnId: 'c1'
      },
      {
        fieldId: 'f2',
        name: 'placed_at',
        attnum: 2,
        type: 'DATETIME',
        required: false,
        hasDefault: false,
        columnId: 'c2'
      },
      {
        fieldId: 'f3',
        name: 'total',
        attnum: 3,
        type: 'REAL',
        required: false,
        hasDefault: true,
        columnId: 'c3'
      },
      {
        fieldId: 'f4',
        name: 'status',
        attnum: 4,
        type: 'TEXT',
        required: true,
        hasDefault: false,
        columnId: 'c4'
      },
      {
        fieldId: 'f5',
        name: 'note',
        attnum: 5,
        type: 'TEXT',
        required: false,
        hasDefault: false,
        columnId: 'c5'
      },
      {
        fieldId: 'f6',
        name: 'receipt',
        attnum: 6,
        type: 'BLOB',
        required: false,
        hasDefault: false,
        columnId: 'c6'
      }
    ],
    refusal: null
  },
  canDelete: true
};

/** The Browse of `orders` the grid may edit: the values workspace, with its operation ID. */
export const SQLITE_ORDERS = SQLITE_DRAFT_VALUES;

/** The Browse of the orders with `gift_wrap BOOLEAN`. */
export const SQLITE_GIFT_WRAP = SQLITE_DRAFT_GIFT_WRAP;

/** The facts of the orders with `gift_wrap BOOLEAN`: one more column and field. */
export const SQLITE_GIFT_WRAP_EDIT: EditableFacts = {
  ...SQLITE_ORDERS_EDIT,
  columns: [
    ...SQLITE_ORDERS_EDIT.columns,
    { columnId: 'c7', name: 'gift_wrap', attnum: 7, type: 'BOOLEAN', refusal: null }
  ],
  insert: {
    ...SQLITE_ORDERS_EDIT.insert,
    fields: [
      ...SQLITE_ORDERS_EDIT.insert.fields,
      {
        fieldId: 'f7',
        name: 'gift_wrap',
        attnum: 7,
        type: 'BOOLEAN',
        required: true,
        hasDefault: false,
        columnId: 'c7'
      }
    ]
  }
};

/** The key of each loaded row, as the review names it. */
const KEYS = [
  '1849203394817264451',
  '1849203394817264450',
  '1849203394817264449',
  '1849203394817264448',
  '1849203394817264447',
  '1849203394817264446',
  '1849203394817264445',
  '1849203394817264444'
];

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The server's batch for a draft's changes: deletes, updates, inserts, one each. */
export function sqlitePreviewOf(input: { changes: PgRowChange[] }): PgPreparedMutation {
  const facts = SQLITE_ORDERS_EDIT;
  const nameOf = (id: string) =>
    facts.columns.find((c) => c.columnId === id)?.name ??
    facts.insert.fields.find((f) => f.fieldId === id)?.name ??
    id;
  const typeOf = (name: string) => facts.columns.find((c) => c.name === name)?.type ?? '';
  const rank = { delete: 0, update: 1, insert: 2 } as const;
  const changes = [...input.changes].sort((a, b) => rank[a.kind] - rank[b.kind]);
  const statements = changes.map((change, changeIndex) => {
    const values = 'values' in change ? Object.entries(change.values) : [];
    const cells = values
      .filter(([, value]) => value.kind !== 'default')
      .map(([id, value]) => ({ column: nameOf(id), value }));
    const key = 'rowToken' in change ? (KEYS[facts.rowTokens.indexOf(change.rowToken)] ?? '') : '';
    const valueParameters = cells.map((c, i) => ({
      index: i + 1,
      type: typeOf(c.column),
      text: c.value.kind === 'value' ? c.value.text : null
    }));
    const sql =
      change.kind === 'delete'
        ? 'DELETE FROM "orders" WHERE "id" = ?'
        : change.kind === 'update'
          ? `UPDATE "orders" SET ${cells.map((c) => `${quote(c.column)} = ?`).join(', ')} WHERE "id" = ?`
          : `INSERT INTO "orders" (${cells.map((c) => quote(c.column)).join(', ')}) VALUES (${cells.map(() => '?').join(', ')})`;
    return {
      changeIndex,
      kind: change.kind,
      sql,
      parameters:
        change.kind === 'insert'
          ? valueParameters
          : [...valueParameters, { index: valueParameters.length + 1, type: 'INTEGER', text: key }],
      target:
        change.kind === 'insert' ? { draftId: change.draftId } : { rowToken: change.rowToken },
      cells
    };
  });
  return {
    previewId: 'preview-sqlite',
    digest: 'b'.repeat(64),
    // Far ahead, so a shot never shows the expired state by accident.
    expiresAt: Date.parse('2100-01-01T00:00:00Z'),
    relation: { schema: 'main', name: 'orders' },
    statements,
    counts: {
      updates: changes.filter((c) => c.kind === 'update').length,
      deletes: changes.filter((c) => c.kind === 'delete').length,
      inserts: changes.filter((c) => c.kind === 'insert').length
    },
    database: 'main',
    connectionName: 'Inventory',
    writeProtected: false
  } as PgPreparedMutation;
}
