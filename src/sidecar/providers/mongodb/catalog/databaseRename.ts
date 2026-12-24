import type { Document } from 'mongodb';
import z from 'zod';
import {
  assertNotWriteProtected,
  bypassWriteProtection
} from '../../../connections/writeProtectionGuard';
import { mongoActivity } from '../../../operations/activity/mongoTarget';
import { transferFacts } from '../../../operations/activity/transferFacts';
import { runOuterOperation } from '../../../operations/outerOperation';
import { logger, serializeError } from '../../../platform/logger';
import { procedure } from '../../../trpc';
import { revisionOf } from '../client/featureEntry';
import { adminProfile, type CollectionAdminDeps } from './adminWrite';
import {
  copyDocuments,
  copyIndexes,
  createCollectionOptionsFrom,
  viewDefinitionFrom
} from './collectionCopy';

/**
 * MongoDB has no rename-database command: copy every collection, then drop the source, as a
 * cancellable `copy` operation. Protection and name checks stay on the request path.
 */
export function createRenameDatabaseProcedure(deps: CollectionAdminDeps) {
  const { catalogService, operationsModel, operationLogsModel } = deps;

  return procedure
    .input(
      z.object({
        connectionId: z.string(),
        oldDbName: z.string(),
        newDbName: z.string(),
        /** The caller's, so the dialog can follow and cancel the run it started. */
        operationId: z.string(),
        bypassWriteProtection
      })
    )
    .mutation(async (req) => {
      const { oldDbName, newDbName, operationId } = req.input;
      const { connection, feature } = await adminProfile(deps, req.input.connectionId);
      // The source is what this destroys: it is dropped after the copy.
      assertNotWriteProtected(
        connection,
        'rename database',
        oldDbName,
        undefined,
        req.input.bypassWriteProtection
      );

      const requestSignal = req.signal ?? new AbortController().signal;
      await feature.withClient(connection, requestSignal, async (client) => {
        const existing = await client.db('admin').admin().listDatabases();
        if (existing.databases.some((db) => db.name === newDbName)) {
          throw new Error(`Database "${newDbName}" already exists`);
        }
      });

      // The outer operation's signal is the cancel, which `copyDocuments` also reads. The tally
      // counts what was copied: `listCollections()` also returns `system.views`.
      const tally = { collectionsCopied: 0, total: 0 };
      /** Set when the source drop is sent: from then on a stop cannot undo the rename. */
      let dropSent = false;

      void runOuterOperation(
        operationsModel,
        {
          id: operationId,
          kind: 'copy',
          title: `Rename database ${oldDbName}`,
          connectionId: connection.id,
          ...revisionOf(connection),
          progressDescription: 'Starting rename...',
          determinate: true,
          // A background run: its cancel and failure toasts are the user's only report.
          quiet: false,
          onSuccess: [
            {
              type: 'toast:show',
              payload: {
                message: `Database renamed from "${oldDbName}" to "${newDbName}"`,
                level: 'success'
              }
            },
            { type: 'connectionTree:invalidate' }
          ],
          owner: { kind: 'user' },
          activity: {
            logs: operationLogsModel.owner,
            begin: mongoActivity(connection, {
              category: 'administration',
              action: 'rename',
              origin: 'user',
              source: 'sidebar',
              database: oldDbName,
              command: `// Rename database: "${oldDbName}" → "${newDbName}"\n// Copies all collections and indexes, then drops the source database`
            }),
            finish: (outcome) => ({
              // A stop after the source drop went out cannot undo the rename.
              ...(outcome.status === 'cancelled' && dropSent
                ? {
                    state: 'error' as const,
                    error: {
                      code: 'OPERATION_STOPPED_LATE',
                      message:
                        'Stopped after the source drop was sent; the server may still finish it'
                    }
                  }
                : {}),
              // A failed run writes no tally.
              ...(outcome.status === 'failed'
                ? {}
                : {
                    transfer: transferFacts({
                      collections: tally.collectionsCopied,
                      destination: {
                        profileId: connection.id,
                        label: connection.name,
                        database: newDbName
                      }
                    }),
                    renamedTo: { database: newDbName }
                  })
            })
          }
        },
        (context) =>
          feature.withClient(connection, context.signal, async (client) => {
            const sourceDb = client.db(oldDbName);
            const targetDb = client.db(newDbName);
            // `system.views` cannot be written directly; recreating the views puts it there.
            const collections = (await sourceDb.listCollections().toArray()).filter(
              (c) => !c.name.startsWith('system.')
            );
            const total = collections.length;
            tally.total = total;
            operationsModel.updateProgress(operationId, 5, `Found ${total} collections to copy`);

            // Every collection option is carried across by hand, or a validated collection loses
            // its validator and a capped one its cap.
            let collectionsCopied = 0;
            for (let i = 0; i < collections.length; i++) {
              if (context.signal.aborted) break;
              // The full `listCollections()` form, so options are there.
              const info = collections[i] as { name: string; options?: Document };
              operationsModel.updateProgress(
                operationId,
                5 + Math.floor(((i + 1) / total) * 85),
                `Copying ${info.name} (${i + 1}/${total})...`
              );
              const view = viewDefinitionFrom(info);
              if (view) {
                // A view is recreated, not copied, or it would become a frozen collection.
                await targetDb.createCollection(info.name, view);
                collectionsCopied += 1;
                tally.collectionsCopied = collectionsCopied;
                continue;
              }

              await targetDb.createCollection(info.name, createCollectionOptionsFrom(info.options));
              const sourceCollection = sourceDb.collection(info.name);
              const targetCollection = targetDb.collection(info.name);
              // Streamed, so a large collection cannot exhaust the heap mid-rename.
              await copyDocuments(sourceCollection, targetCollection, { signal: context.signal });
              await copyIndexes(sourceCollection, targetCollection);
              collectionsCopied += 1;
              tally.collectionsCopied = collectionsCopied;
            }

            if (context.signal.aborted) {
              // The source survives a cancel: the drop is the last step. The row already reads
              // `cancelled`, and the outer operation writes the log row.
              return;
            }

            // The point of no return: the row stops offering Cancel before the drop is sent.
            operationsModel.setNotCancellable(operationId);
            operationsModel.updateProgress(operationId, 92, `Dropping "${oldDbName}"...`);
            dropSent = true;
            await sourceDb.dropDatabase();
            // Before completion broadcasts the invalidate, since the tree reads this cache.
            await catalogService.refreshAfterWrite(connection, { listing: 'databases' });
            // 99: the outer operation completes the row.
            operationsModel.updateProgress(
              operationId,
              99,
              `Renamed "${oldDbName}" to "${newDbName}" — ${collectionsCopied} collections copied`
            );
          })
      ).catch((error: unknown) => {
        // The outer operation already settled and logged; keep the rejection from escaping.
        const fields = { connectionId: connection.id, error: serializeError(error) };
        if (error instanceof Error && error.message === 'Operation cancelled') {
          logger.info(fields, 'Database rename cancelled');
        } else {
          logger.error(fields, 'Database rename failed');
        }
      });
    });
}
