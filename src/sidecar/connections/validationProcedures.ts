import z from 'zod';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import {
  type AdminWriteDeps,
  adminProfile,
  runAdminWrite
} from '../providers/mongodb/catalog/adminWrite';
import { collectionValidation } from '../providers/mongodb/client/driverResponse';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure } from '../trpc';
import { assertNotWriteProtected, bypassWriteProtection } from './writeProtectionGuard';

export interface ValidationProceduresDeps extends AdminWriteDeps {
  operationLogsModel: OperationLogsModel;
}

/**
 * A collection's validation rules: read, change, remove. Both writes are write-protected and
 * logged, because a validator is the user's own guard on the data.
 *
 * The caller merges these into the `connectionTree.*` tRPC namespace.
 */
export function createValidationProcedures(deps: ValidationProceduresDeps) {
  return {
    getCollectionValidation: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string(), collectionName: z.string() }))
      .query(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        // A read the validation modal makes on open: the request's signal, no operation.
        const signal = req.signal ?? new AbortController().signal;
        return feature.withClient(connection, signal, async (client) => {
          const collections = await client
            .db(req.input.dbName)
            .listCollections({ name: req.input.collectionName }, { nameOnly: false })
            .toArray();

          // `collectionValidation` checks the two enums, so a server answering anything else
          // gets the default rather than an unknown value in the UI.
          return collectionValidation(collections[0]);
        });
      }),

    updateCollectionValidation: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          collectionName: z.string(),
          validator: z.any(),
          validationLevel: z.enum(['off', 'moderate', 'strict']),
          validationAction: z.enum(['error', 'warn']),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, feature } = await adminProfile(deps, req.input.connectionId);
        // A validator is the user's own guard on the data. Loosening or stripping one lets every
        // later write past a rule they set, which is the same class of change as dropping an
        // index.
        assertNotWriteProtected(
          connection,
          'change validation rules',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        const applied = await runAdminWrite(
          deps,
          connection,
          `Change validation rules on ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'other',
            source: 'tab',
            database: req.input.dbName,
            collection: req.input.collectionName,
            command: `collMod(validationLevel: "${req.input.validationLevel}", validationAction: "${req.input.validationAction}")`
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              const cmd: Record<string, unknown> = {
                collMod: req.input.collectionName,
                validationLevel: req.input.validationLevel,
                validationAction: req.input.validationAction
              };
              if (
                req.input.validator !== null &&
                req.input.validator !== undefined &&
                Object.keys(req.input.validator).length > 0
              ) {
                cmd['validator'] = req.input.validator;
              }
              await client.db(req.input.dbName).command(cmd);
              return { success: true };
            });
          }
        );
        getTelemetry().track(TelemetryEvents.VALIDATION_CONFIGURED, {
          level: req.input.validationLevel,
          action: req.input.validationAction,
          // Whether a rule came with it, or only the enforcement knobs moved.
          has_validator: Boolean(req.input.validator && Object.keys(req.input.validator).length > 0)
        });
        return applied;
      }),

    removeCollectionValidation: procedure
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
          'remove validation rules',
          req.input.dbName,
          req.input.collectionName,
          req.input.bypassWriteProtection
        );
        return runAdminWrite(
          deps,
          connection,
          `Remove validation rules on ${req.input.dbName}.${req.input.collectionName}`,
          {
            action: 'other',
            source: 'tab',
            database: req.input.dbName,
            collection: req.input.collectionName,
            command: 'removeValidation()'
          },
          async (context) => {
            return feature.withClient(connection, context.signal, async (client) => {
              await client.db(req.input.dbName).command({
                collMod: req.input.collectionName,
                validator: {},
                validationLevel: 'off'
              });
              return { success: true };
            });
          }
        );
      })
  };
}
