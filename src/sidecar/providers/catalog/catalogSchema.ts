/**
 * The strict schemas of the MongoDB catalog contracts. Every object is
 * strict, so an unknown key is refused. A name is any non-empty string: the server never puts a
 * name into code, and MongoDB decides which names exist.
 */
import type {
  CatalogListing,
  MongoCatalogItem,
  MongoCatalogPage,
  MongoCatalogRequest,
  MongoLocator
} from '@shared/providers/mongodb/mongoCatalog';
import z from 'zod';

const name = z.string().min(1);

export const databaseLocatorSchema = z.strictObject({
  providerId: z.literal('mongodb'),
  version: z.literal(1),
  kind: z.literal('database'),
  database: name
});

const collectionLocator = z.strictObject({
  providerId: z.literal('mongodb'),
  version: z.literal(1),
  kind: z.literal('collection'),
  database: name,
  collection: name
});

export const mongoLocatorSchema: z.ZodType<MongoLocator> = z.discriminatedUnion('kind', [
  databaseLocatorSchema,
  collectionLocator
]);

const catalogListingSchema: z.ZodType<CatalogListing> = z.strictObject({
  state: z.enum(['never', 'complete', 'stale', 'unverified']),
  listedAt: z.number().int().nonnegative().nullable()
});

const catalogItemSchema: z.ZodType<MongoCatalogItem> = z.discriminatedUnion('kind', [
  z.strictObject({
    id: z.string().min(1),
    locator: databaseLocatorSchema,
    kind: z.literal('database'),
    name,
    parentId: z.null(),
    hasChildren: z.boolean()
  }),
  z.strictObject({
    id: z.string().min(1),
    locator: collectionLocator,
    kind: z.literal('collection'),
    name,
    parentId: z.string().min(1),
    hasChildren: z.boolean(),
    metadata: z.strictObject({ collectionType: z.enum(['collection', 'view', 'timeseries']) })
  })
]);

export const catalogPageSchema: z.ZodType<MongoCatalogPage> = z.strictObject({
  items: z.array(catalogItemSchema),
  nextToken: z.string().min(1).nullable(),
  observedAt: z.number().int().nonnegative(),
  complete: z.boolean(),
  listing: catalogListingSchema
});

export const mongoCatalogRequestSchema: z.ZodType<MongoCatalogRequest> = z.strictObject({
  connectionId: z.string().min(1),
  parent: databaseLocatorSchema.nullable(),
  refresh: z.boolean(),
  pageSize: z.number().int().min(1).max(500)
});
