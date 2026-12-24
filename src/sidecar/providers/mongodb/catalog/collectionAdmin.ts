import { stringLiteral } from '@shared/codeLiterals';
import z from 'zod';
import {
  assertNotWriteProtected,
  bypassWriteProtection
} from '../../../connections/writeProtectionGuard';
import { docCountBucket, getTelemetry, TelemetryEvents } from '../../../telemetry';
import { procedure } from '../../../trpc';
import { adminProfile, type CollectionAdminDeps, runAdminWrite } from './adminWrite';
import { createRenameDatabaseProcedure } from './databaseRename';

/**
 * Create, drop, clear and rename for collections and databases. Each is a write, so each checks
 * write protection and logs; `renameDatabase` is in `databaseRename.ts`.
 */
export function createCollectionAdminProcedures(deps: CollectionAdminDeps) {
  const { catalogService } = deps;

  return {
    deleteCollection: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        assertNotWriteProtected(
          connection,
          'drop collection',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        await runAdminWrite(
          deps,
          connection,
          `Drop collection ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'drop',
            source: 'sidebar',
            database: req.input.dbName,
            collection: req.input.collectionName
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              await client.db(req.input.dbName).collection(req.input.collectionName).drop();
              await catalogService.refreshAfterWrite(connection, {
                listing: 'collections',
                database: req.input.dbName
              });
            });
          }
        );
        getTelemetry().track(TelemetryEvents.COLLECTION_DROPPED, {
          // Whether the user had to confirm.
          write_protected: Boolean(req.input.bypassWriteProtection)
        });
      }),

    clearCollection: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        assertNotWriteProtected(
          connection,
          'clear collection',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        const cleared = await runAdminWrite(
          deps,
          connection,
          `Clear collection ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'other',
            source: 'sidebar',
            database: req.input.dbName,
            collection: req.input.collectionName,
            command: 'db.collection.deleteMany({})'
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              const result = await client
                .db(req.input.dbName)
                .collection(req.input.collectionName)
                .deleteMany({});
              return { deletedCount: result.deletedCount };
            });
          }
        );
        getTelemetry().track(TelemetryEvents.COLLECTION_CLEARED, {
          doc_count_bucket: docCountBucket(cleared?.deletedCount ?? 0),
          write_protected: Boolean(req.input.bypassWriteProtection)
        });
        return cleared;
      }),

    createDatabase: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string().default('_init'),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        /*
         * A new collection in a protected database is a write. Asked collection-scoped, since an
         * omitted collection means the whole database to `isProtectedTarget`.
         */
        assertNotWriteProtected(
          connection,
          'create database',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        await runAdminWrite(
          deps,
          connection,
          `Create database ${req.input.dbName}`,
          { action: 'create', source: 'sidebar', database: req.input.dbName },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              await client.db(req.input.dbName).createCollection(req.input.collectionName);
              await catalogService.refreshAfterWrite(connection, { listing: 'databases' });
            });
          }
        );
        getTelemetry().track(TelemetryEvents.DATABASE_CREATED);
      }),

    createCollection: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        // Collection-scoped, as in `createDatabase`.
        assertNotWriteProtected(
          connection,
          'create collection',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        await runAdminWrite(
          deps,
          connection,
          `Create collection ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'create',
            source: 'sidebar',
            database: req.input.dbName,
            collection: req.input.collectionName
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              await client.db(req.input.dbName).createCollection(req.input.collectionName);
              await catalogService.refreshAfterWrite(connection, {
                listing: 'collections',
                database: req.input.dbName
              });
            });
          }
        );
        getTelemetry().track(TelemetryEvents.COLLECTION_CREATED);
      }),

    dropDatabase: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string(), bypassWriteProtection }))
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        assertNotWriteProtected(
          connection,
          'drop database',
          req.input.dbName,
          undefined,
          req.input.bypassWriteProtection
        );
        await runAdminWrite(
          deps,
          connection,
          `Drop database ${req.input.dbName}`,
          { action: 'drop', source: 'sidebar', database: req.input.dbName },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              await client.db(req.input.dbName).dropDatabase();
              await catalogService.refreshAfterWrite(connection, { listing: 'databases' });
            });
          }
        );
        getTelemetry().track(TelemetryEvents.DATABASE_DROPPED, {
          write_protected: Boolean(req.input.bypassWriteProtection)
        });
      }),

    renameDatabase: createRenameDatabaseProcedure(deps),

    renameCollection: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          oldCollectionName: z.string(),
          newCollectionName: z.string(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        assertNotWriteProtected(
          connection,
          'rename collection',
          req.input.dbName,
          req.input.oldCollectionName,
          req.input.bypassWriteProtection
        );
        return runAdminWrite(
          deps,
          connection,
          `Rename collection ${req.input.dbName}.${req.input.oldCollectionName}`,
          {
            action: 'rename',
            source: 'sidebar',
            database: req.input.dbName,
            collection: req.input.oldCollectionName,
            command: `db.getCollection(${stringLiteral(req.input.oldCollectionName)}).renameCollection(${stringLiteral(req.input.newCollectionName)})`,
            renamedTo: { collection: req.input.newCollectionName }
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              const db = client.db(req.input.dbName);
              const collections = await db.listCollections().toArray();
              if (collections.some((c) => c.name === req.input.newCollectionName)) {
                throw new Error(`Collection "${req.input.newCollectionName}" already exists`);
              }
              await db.collection(req.input.oldCollectionName).rename(req.input.newCollectionName);
              await catalogService.refreshAfterWrite(connection, {
                listing: 'collections',
                database: req.input.dbName
              });
              return {
                oldCollectionName: req.input.oldCollectionName,
                newCollectionName: req.input.newCollectionName
              };
            });
          }
        );
      })
  };
}
