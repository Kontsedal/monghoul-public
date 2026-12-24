/**
 * The strict schemas of the ClickHouse catalog contracts, as PostgreSQL's
 * (`postgresqlCatalogSchema.ts`). Every object is strict. The request's `kinds` is a sorted list
 * with no repeat, and only a database listing takes it; the root listing refuses it.
 */
import type {
  ClickhouseCatalogPage,
  ClickhouseCatalogRequest
} from '@shared/providers/clickhouse/clickhouseCatalog';
import { CH_CATALOG_PAGE } from '@shared/providers/clickhouse/clickhouseLimits';
import {
  CLICKHOUSE_OBJECT_KINDS,
  type ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import z from 'zod';
import { text } from '../../profile/sshConfigSchema';
import { clickhouseLocatorSchema } from './clickhouseLocator';

const kindSchema = z.enum(
  CLICKHOUSE_OBJECT_KINDS as [ClickhouseObjectKind, ...ClickhouseObjectKind[]]
);

export const clickhouseCatalogRequestSchema: z.ZodType<ClickhouseCatalogRequest> = z
  .strictObject({
    connectionId: z.string().min(1),
    providerId: z.literal('clickhouse'),
    parent: z
      .strictObject({
        version: z.literal(1),
        providerId: z.literal('clickhouse'),
        kind: z.literal('database'),
        database: text()
      })
      .nullable(),
    pageSize: z.number().int().min(1).max(CH_CATALOG_PAGE.max),
    nextToken: z.string().min(1).max(4096).optional(),
    refresh: z.boolean(),
    showSystem: z.boolean(),
    kinds: z.array(kindSchema).min(1).optional()
  })
  .superRefine((request, ctx) => {
    if (request.kinds === undefined) return;
    if (request.parent === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['kinds'],
        message: 'Only a database listing takes kinds'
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

const count = z.string().regex(/^\d+$/).nullable();

const metadataSchema = z.union([
  z.strictObject({
    kind: z.literal('database'),
    engine: z.string(),
    comment: z.string(),
    system: z.boolean()
  }),
  z.strictObject({
    kind: kindSchema,
    engine: z.string(),
    comment: z.string(),
    totalRows: count,
    totalBytes: count
  })
]);

const itemSchema = z
  .strictObject({
    id: z.string().regex(/^pr:[0-9a-f]{64}$/),
    locator: clickhouseLocatorSchema,
    kind: z.enum(['database', ...CLICKHOUSE_OBJECT_KINDS] as [string, ...string[]]),
    name: z.string().min(1),
    parentKey: z.string().min(1),
    hasChildren: z.boolean(),
    metadata: metadataSchema
  })
  .refine(
    (item) => item.kind === item.locator.kind && item.kind === item.metadata.kind,
    'The item, its locator and its metadata name the same kind'
  );

export const clickhouseCatalogPageSchema: z.ZodType<ClickhouseCatalogPage> = z.strictObject({
  providerId: z.literal('clickhouse'),
  items: z.array(itemSchema),
  nextToken: z.string().nullable(),
  observedAt: z.number(),
  complete: z.boolean(),
  coverage: z.enum(['never', 'partial', 'complete', 'stale']),
  listedAt: z.number().nullable(),
  listingError: z.string().optional()
}) as z.ZodType<ClickhouseCatalogPage>;

/** A ClickHouse describe names its provider; a database has no details, its children list. */
export const clickhouseDescribeInput = z.strictObject({
  connectionId: z.string().min(1),
  providerId: z.literal('clickhouse'),
  locator: clickhouseLocatorSchema.refine(
    (locator) => locator.kind !== 'database',
    'A database has no description; list its children'
  ),
  /** The Details window's read: one catalog row. */
  log: z.boolean().optional()
});
