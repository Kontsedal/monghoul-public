/**
 * The strict schemas of the PostgreSQL catalog contracts. Every object is strict. The request's
 * `kinds` is a sorted list with no repeat, and only a schema listing takes it; a database or a
 * root listing refuses it. It reads no PostgreSQL package, so the sidecar may reach it.
 */
import {
  POSTGRESQL_SCHEMA_OBJECT_KINDS,
  type PostgresqlCatalogPage,
  type PostgresqlCatalogRequest
} from '@shared/providers/postgresql/postgresqlCatalog';
import { PG_CATALOG_PAGE } from '@shared/providers/postgresql/postgresqlLimits';
import type { PostgresqlSchemaObjectKind } from '@shared/providers/postgresql/postgresqlLocator';
import z from 'zod';
import { postgresqlLocatorSchema } from './postgresqlLocator';

const identifier = z
  .string()
  .min(1)
  .refine((value) => !value.includes('\u0000'), 'must not contain a NUL character');

const parentSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    version: z.literal(1),
    providerId: z.literal('postgresql'),
    kind: z.literal('database'),
    database: identifier
  }),
  z.strictObject({
    version: z.literal(1),
    providerId: z.literal('postgresql'),
    kind: z.literal('schema'),
    database: identifier,
    schema: identifier
  })
]);

const kindSchema = z.enum(
  POSTGRESQL_SCHEMA_OBJECT_KINDS as [PostgresqlSchemaObjectKind, ...PostgresqlSchemaObjectKind[]]
);

export const postgresqlCatalogRequestSchema: z.ZodType<PostgresqlCatalogRequest> = z
  .strictObject({
    connectionId: z.string().min(1),
    providerId: z.literal('postgresql'),
    parent: parentSchema.nullable(),
    pageSize: z.number().int().min(1).max(PG_CATALOG_PAGE.max),
    nextToken: z.string().min(1).max(4096).optional(),
    refresh: z.boolean(),
    showSystem: z.boolean(),
    kinds: z.array(kindSchema).min(1).optional()
  })
  .superRefine((request, ctx) => {
    if (request.kinds === undefined) return;
    if (request.parent?.kind !== 'schema') {
      ctx.addIssue({
        code: 'custom',
        path: ['kinds'],
        message: 'Only a schema listing takes kinds'
      });
      return;
    }
    const sorted = [...new Set(request.kinds)].sort();
    if (JSON.stringify(sorted) !== JSON.stringify(request.kinds)) {
      ctx.addIssue({
        code: 'custom',
        path: ['kinds'],
        message: 'The kinds must be sorted, with no repeat'
      });
    }
  });

const relationMetadata = z.strictObject({
  kind: z.enum(['table', 'view', 'materialized-view', 'foreign-table']),
  estimatedRows: z.number().nonnegative().nullable(),
  partitioned: z.boolean(),
  canSelectTable: z.boolean()
});

const metadataSchema = z.union([
  z.strictObject({ kind: z.literal('database') }),
  z.strictObject({ kind: z.literal('schema'), system: z.boolean() }),
  relationMetadata,
  z.strictObject({ kind: z.literal('sequence') }),
  z.strictObject({ kind: z.enum(['function', 'procedure']), signature: z.string() }),
  z.strictObject({ kind: z.literal('type'), typeKind: z.enum(['enum', 'domain', 'composite']) })
]);

const itemSchema = z
  .strictObject({
    id: z.string().regex(/^pr:[0-9a-f]{64}$/),
    locator: postgresqlLocatorSchema,
    kind: z.enum(['database', 'schema', ...POSTGRESQL_SCHEMA_OBJECT_KINDS] as [
      string,
      ...string[]
    ]),
    name: identifier,
    parentKey: z.string().min(1),
    hasChildren: z.boolean(),
    metadata: metadataSchema
  })
  .refine(
    (item) => item.kind === item.locator.kind && item.metadata.kind === item.kind,
    'The item, its locator and its metadata name one kind'
  );

// Zod infers each locator's fields as optional where the page type names them; the shape is the
// page's, which `postgresqlCatalogSchema.unit.test.ts` decodes for each kind.
export const postgresqlCatalogPageSchema = z.strictObject({
  providerId: z.literal('postgresql'),
  items: z.array(itemSchema),
  nextToken: z.string().min(1).nullable(),
  observedAt: z.number().int().nonnegative(),
  complete: z.boolean(),
  coverage: z.enum(['never', 'partial', 'complete', 'stale']),
  listedAt: z.number().int().nonnegative().nullable(),
  listingError: z.string().min(1).optional()
}) as unknown as z.ZodType<PostgresqlCatalogPage>;
