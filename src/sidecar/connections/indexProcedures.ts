import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { ProviderCatalogService } from '../providers/catalog/providerCatalogService';
import {
  type AdminWriteDeps,
  adminProfile,
  runAdminWrite
} from '../providers/mongodb/catalog/adminWrite';
import { createIndexOptionsFrom } from '../providers/mongodb/catalog/collectionCopy';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure } from '../trpc';
import { assertNotWriteProtected, bypassWriteProtection } from './writeProtectionGuard';

export interface IndexProceduresDeps extends AdminWriteDeps {
  catalogService: ProviderCatalogService;
  operationLogsModel: OperationLogsModel;
}

/**
 * Index create / drop / rebuild. A rebuild drops before it recreates, so all three are destructive
 * and all three re-sync the collection's index list on the way out.
 *
 * The caller merges these into the `connectionTree.*` tRPC namespace.
 */
export function createIndexProcedures(deps: IndexProceduresDeps) {
  const { catalogService } = deps;

  return {
    createIndex: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          // `IndexDirection`'s own members, not `z.string()`: a direction MongoDB does not know
          // fails here, where the message names the field, and not one layer down in the
          // driver. `number` is in the driver's union for a legacy weighted-text spelling; the
          // modal only ever sends 1 or -1.
          keys: z.record(
            z.string(),
            z.union([
              z.literal(1),
              z.literal(-1),
              z.enum(['2d', '2dsphere', 'text', 'geoHaystack', 'hashed'])
            ])
          ),
          options: z
            .object({
              name: z.string().optional(),
              unique: z.boolean().optional(),
              sparse: z.boolean().optional(),
              background: z.boolean().optional(),
              partialFilterExpression: z.record(z.string(), z.any()).optional(),
              // The driver's CollationOptions: a locale and the server's other fields.
              collation: z.object({ locale: z.string() }).passthrough().optional()
            })
            .optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        assertNotWriteProtected(
          connection,
          'create index',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        const created = await runAdminWrite(
          deps,
          connection,
          `Create index on ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'index',
            source: 'tab',
            database: req.input.dbName,
            collection: req.input.collectionName,
            command: `createIndex(${JSON.stringify(req.input.keys)})`
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              const indexName = await client
                .db(req.input.dbName)
                .collection(req.input.collectionName)
                .createIndex(req.input.keys, req.input.options || {});
              await catalogService.refreshAfterWrite(connection, {
                listing: 'indexes',
                database: req.input.dbName,
                collection: req.input.collectionName
              });
              return { indexName };
            });
          }
        );
        /*
         * The index's SHAPE, never its fields. A field name is the user's schema.
         *
         * `direction_kinds` is the sorted set of the directions used, which is MongoDB's own
         * vocabulary after the zod narrowing above: 1, -1, or one of the five index types. It
         * answers which index types are worth supporting well, and `key_count` separates a
         * single-field index from a compound one.
         */
        const directions = Object.values(req.input.keys).map(String);
        getTelemetry().track(TelemetryEvents.INDEX_CREATED, {
          key_count: directions.length,
          direction_kinds: [...new Set(directions)].sort().join(','),
          is_unique: Boolean(req.input.options?.unique),
          is_partial: Boolean(req.input.options?.partialFilterExpression),
          is_sparse: Boolean(req.input.options?.sparse),
          // A name the user typed is their vocabulary, so only WHETHER they named it travels.
          is_named: Boolean(req.input.options?.name)
        });
        return created;
      }),

    dropIndex: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          indexName: z.string(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        assertNotWriteProtected(
          connection,
          'drop index',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        const dropped = await runAdminWrite(
          deps,
          connection,
          `Drop index ${req.input.indexName} on ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'index',
            source: 'tab',
            database: req.input.dbName,
            collection: req.input.collectionName,
            command: `dropIndex("${req.input.indexName}")`
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              await client
                .db(req.input.dbName)
                .collection(req.input.collectionName)
                .dropIndex(req.input.indexName);
              await catalogService.refreshAfterWrite(connection, {
                listing: 'indexes',
                database: req.input.dbName,
                collection: req.input.collectionName
              });
              return { success: true };
            });
          }
        );
        // The index NAME is the user's, so only the fact of a drop travels.
        getTelemetry().track(TelemetryEvents.INDEX_DROPPED, {
          write_protected: Boolean(req.input.bypassWriteProtection)
        });
        return dropped;
      }),

    rebuildIndex: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          indexName: z.string(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        // A rebuild drops the index before recreating it, so it is destructive in its own right.
        assertNotWriteProtected(
          connection,
          'rebuild index',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        return runAdminWrite(
          deps,
          connection,
          `Rebuild index ${req.input.indexName} on ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'index',
            source: 'tab',
            database: req.input.dbName,
            collection: req.input.collectionName,
            command: `rebuildIndex("${req.input.indexName}")`
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              const collection = client.db(req.input.dbName).collection(req.input.collectionName);
              const indexes = await collection.indexes();
              const indexToRebuild = indexes.find((idx) => idx.name === req.input.indexName);
              if (!indexToRebuild) {
                throw new TRPCError({
                  code: 'NOT_FOUND',
                  message: `Index ${req.input.indexName} not found`
                });
              }
              // `v` and `ns` come back from `indexes()` and are not accepted on the way in;
              // setting them to `undefined` and spreading does NOT drop them, it serialises
              // them as null. See `createIndexOptionsFrom`.
              const options = createIndexOptionsFrom(indexToRebuild);
              await collection.dropIndex(req.input.indexName);
              await collection.createIndex(indexToRebuild['key'], {
                ...options,
                name: req.input.indexName
              });
              await catalogService.refreshAfterWrite(connection, {
                listing: 'indexes',
                database: req.input.dbName,
                collection: req.input.collectionName
              });
              return { success: true };
            });
          }
        );
      })
  };
}
