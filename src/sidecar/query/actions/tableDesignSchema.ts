/**
 * The strict schema of a table dialog's design: the input of
 * `providerActions.prepareDesign` and `executeDesign`. It holds the shape and the transport caps;
 * the shared builder (`designStatement`) holds every SQL rule and names the field of each problem.
 */
import type { TableDesign } from '@shared/providers/sql/tableDesign/tableDesign.types';
import z from 'zod';

/** The longest raw text the schema takes in one field; the builder holds its own cap below it. */
const TEXT_MAX = 8192;
/** The whole design, as JSON. */
const DESIGN_MAX_BYTES = 256 * 1024;

const name = z.string().max(1024);
const text = z.string().max(TEXT_MAX);

const designTarget = z.discriminatedUnion('providerId', [
  z.strictObject({
    providerId: z.literal('postgresql'),
    database: name.min(1),
    schema: name.min(1)
  }),
  z.strictObject({ providerId: z.literal('clickhouse'), database: name.min(1) }),
  z.strictObject({ providerId: z.literal('sqlite') })
]);

const tableTarget = z.discriminatedUnion('providerId', [
  z.strictObject({
    providerId: z.literal('postgresql'),
    database: name.min(1),
    schema: name.min(1),
    table: name.min(1)
  }),
  z.strictObject({
    providerId: z.literal('clickhouse'),
    database: name.min(1),
    table: name.min(1)
  }),
  z.strictObject({ providerId: z.literal('sqlite'), table: name.min(1) })
]);

const column = z.strictObject({
  name,
  type: text,
  nullable: z.boolean(),
  defaultExpression: text,
  primaryKey: z.boolean(),
  unique: z.boolean(),
  references: z.strictObject({ schema: name, table: name, column: name }).nullable(),
  identity: z.enum(['none', 'always', 'by-default']).optional(),
  autoincrement: z.boolean().optional(),
  defaultKind: z.enum(['DEFAULT', 'MATERIALIZED', 'ALIAS']).optional(),
  codec: text.optional(),
  comment: text.optional()
});

const indexKey = z.strictObject({
  kind: z.enum(['column', 'expression']),
  value: text,
  direction: z.enum(['asc', 'desc']),
  nulls: z.enum(['first', 'last']).nullable()
});

const createTable = z.strictObject({
  action: z.literal('create-table'),
  target: designTarget,
  name,
  columns: z.array(column).max(400),
  ifNotExists: z.boolean(),
  strict: z.boolean().optional(),
  withoutRowid: z.boolean().optional(),
  engine: name.optional(),
  engineParameters: text.optional(),
  orderBy: text.optional(),
  partitionBy: text.optional(),
  primaryKey: text.optional(),
  ttl: text.optional(),
  settings: text.optional(),
  comment: text.optional()
});

const addColumn = z.strictObject({
  action: z.literal('add-column'),
  target: tableTarget,
  column,
  position: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('last') }),
      z.strictObject({ kind: z.literal('first') }),
      z.strictObject({ kind: z.literal('after'), column: name })
    ])
    .optional()
});

const createIndex = z.strictObject({
  action: z.literal('create-index'),
  target: tableTarget,
  name,
  keys: z.array(indexKey).max(64),
  unique: z.boolean(),
  where: text,
  method: z.enum(['btree', 'hash', 'gin', 'gist', 'spgist', 'brin']).optional(),
  include: z.array(name).max(64).optional(),
  concurrently: z.boolean().optional(),
  skipType: name.optional(),
  skipTypeParameters: text.optional(),
  granularity: z.number().optional()
});

const materializeIndex = z.strictObject({
  action: z.literal('materialize-index'),
  target: tableTarget,
  name
});

const maintenance = z.strictObject({
  action: z.enum(['analyze', 'vacuum', 'optimize']),
  target: tableTarget,
  analyze: z.boolean().optional(),
  final: z.boolean().optional(),
  deduplicate: z.boolean().optional()
});

/** The design a dialog sends. A design over `DESIGN_MAX_BYTES` as JSON is refused. */
export const tableDesignSchema: z.ZodType<TableDesign> = z
  .union([createTable, addColumn, createIndex, materializeIndex, maintenance])
  .refine((design) => JSON.stringify(design).length <= DESIGN_MAX_BYTES, {
    message: 'The design is too large.'
  });
