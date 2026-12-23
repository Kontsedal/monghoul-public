import { STALE_REVISION, writeConfirmationDigest } from '@shared/writeConfirmation';
import { checkWriteProtection, detectDestructiveOperations } from '@shared/writeProtection';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { ConnectionData } from '../connections/connectionsModel';
import type { ApprovalBroker } from '../mcp/approval/approvalContract';
import {
  type MongoActivityIdentity,
  mongoActivity,
  mongoTarget
} from '../operations/activity/mongoTarget';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import { type OuterActivity, runOuterOperation } from '../operations/outerOperation';
import { logger, serializeError } from '../platform/logger';
import {
  type FeatureEntryDeps,
  featureProfile,
  revisionOf
} from '../providers/mongodb/client/featureEntry';
import type { MongoFeatures } from '../providers/mongodb/mongodbFeatures';
import {
  type AdhocAnswer,
  type AdhocRun,
  AdhocRunFailed
} from '../providers/mongodb/script/previewFeature';
import { ProfileNotFoundError } from '../providers/providerUnavailable';
import { procedure } from '../trpc';
import { loggedRequestText } from './loggedRequestText';

export interface PreviewProceduresDeps extends FeatureEntryDeps {
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  /** The runtime's broker: a tab under an assistant's review evaluates no code here. */
  approvalBroker: Pick<ApprovalBroker, 'findByTabId'>;
}

/** A direct Run of a tab whose query waits for the user's review. */
export const UNDER_REVIEW_TEXT =
  'This query is waiting for your review. Approve or reject it on its card first.';

const USER = { kind: 'user' } as const;

/** A write the user confirmed: the digest of what the dialog showed. */
const confirmedWriteSchema = z.object({ digest: z.string().min(1) }).optional();

/**
 * Whether the renderer's digest is the digest of the code about to run, on the connection and
 * configuration revision the server holds. A confirm authorizes exactly the code it
 * showed; `tab.execute` checks its stored tab with the same helper.
 */
export async function confirmsWrite(
  confirmed: { digest: string } | undefined,
  connection: ConnectionData,
  database: string,
  code: string
): Promise<boolean> {
  if (!confirmed) return false;
  const expected = await writeConfirmationDigest({
    connectionId: connection.id,
    configRevision: connection.configRevision ?? 1,
    database,
    code
  });
  return confirmed.digest === expected;
}

/**
 * The inline answer of a run that threw. A stop throws the stop's reason, not the feature's
 * failure, so the run's own answer (with its captured logs) is kept when the run reached one.
 */
function answerOf(error: unknown, reached?: AdhocAnswer): AdhocAnswer {
  if (error instanceof AdhocRunFailed) return error.run.answer;
  const message = error instanceof Error ? error.message : String(error);
  return reached?.logs
    ? { success: false, error: message, logs: reached.logs }
    : { success: false, error: message };
}

/** What a run touched, for its log row; empty when it never reached the kernel. */
type Touched = Partial<AdhocRun> & Pick<AdhocRun, 'operations' | 'written'>;

/**
 * The log row of an inline run that writes: its identity, the code as a MongoDB request,
 * and at the end the collection the run named, with a write the server finished before a stop
 * landed as a success. `touched` reads the run's latest state when the row ends.
 */
function inlineActivity(
  logs: OperationLogsModel['owner'],
  connection: ConnectionData,
  identity: Pick<MongoActivityIdentity, 'category' | 'action' | 'source'>,
  database: string,
  code: string,
  touched: () => Touched
): OuterActivity {
  return {
    logs,
    begin: {
      ...mongoActivity(connection, { ...identity, origin: 'user', database }),
      request: { version: 1, providerId: 'mongodb', kind: 'javascript', database, text: code }
    },
    finish: (outcome) => {
      const run = touched();
      const collection = run.answer?.collectionName ?? run.written[0]?.collectionName;
      return {
        ...(collection ? { target: mongoTarget(connection, database, collection) } : {}),
        ...(outcome.status !== 'completed' && run.answer?.success
          ? { state: 'success' as const, error: undefined }
          : {}),
        ...(run.unknown ? { state: 'unknown' as const } : {}),
        ...(outcome.status === 'failed' && !run.answer?.success
          ? {
              error: {
                code: 'OPERATION_FAILED',
                message: answerOf(outcome.error).error ?? 'Unknown error'
              }
            }
          : {})
      };
    }
  };
}

/**
 * `tab.executePreview` and `tab.executeGenerated`. Each resolves its feature first. Then it runs
 * through the outer operation with its kind and title, the connection, the revision, the tab and
 * a user owner. Both answer inline and never throw for a failed run.
 *
 * The caller merges these into the `tab.*` namespace.
 */
export function createPreviewProcedures(deps: PreviewProceduresDeps) {
  const { operationsModel, operationLogsModel, approvalBroker } = deps;

  const resolve = async <K extends keyof MongoFeatures>(connectionId: string, name: K) => {
    try {
      return await featureProfile(deps, connectionId, name);
    } catch (error) {
      if (error instanceof ProfileNotFoundError) {
        throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
      }
      throw error;
    }
  };

  return {
    executePreview: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          code: z.string(),
          explain: z.boolean().optional(),
          explainVerbosity: z
            .enum(['queryPlanner', 'executionStats', 'allPlansExecution'])
            .optional(),
          noLimit: z.boolean().optional(),
          // The aggregation builder previews a pipeline that can end in `$out`, and asks
          // before it does: the digest of the pipeline code it showed.
          confirmedWrite: confirmedWriteSchema,
          // The tab this preview belongs to, so closing it cancels the cursor
          // (`OperationsModel.stopByTabId`), and a tab under review refuses it. Optional: a
          // caller outside a tab has none.
          tabId: z.string().optional()
        })
      )
      .mutation(async ({ input }): Promise<AdhocAnswer> => {
        // Explain, the builder's preview and Profile candidates evaluate the code, so a write
        // in it runs. While an assistant's query waits for review, its tab runs nothing here:
        // only Approve & Run may run that code.
        if (input.tabId && approvalBroker.findByTabId(input.tabId)?.status === 'pending') {
          throw new TRPCError({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
        }
        const { connection, feature } = await resolve(input.connectionId, 'preview');
        const bypassWriteProtection = await confirmsWrite(
          input.confirmedWrite,
          connection,
          input.dbName,
          input.code
        );
        // What the run touched, and its own answer when it reached one, so a stop still answers
        // its logs.
        let touched: Touched = { operations: [], written: [] };
        // A preview whose code names a write ($out, $merge, or a write method) keeps one log row,
        // as the same code run in the tab does. A read keeps none.
        const writes = detectDestructiveOperations(input.code).length > 0;
        try {
          const run = await runOuterOperation(
            operationsModel,
            {
              kind: input.explain ? 'explain' : 'preview',
              title: `${input.explain ? 'Explain' : 'Preview'} on ${input.dbName}`,
              connectionId: connection.id,
              ...revisionOf(connection),
              ...(input.tabId ? { tabId: input.tabId } : {}),
              progressDescription: 'Running…',
              owner: USER,
              ...(writes
                ? {
                    activity: inlineActivity(
                      operationLogsModel.owner,
                      connection,
                      { category: 'query', action: 'execute', source: 'editor' },
                      input.dbName,
                      input.code,
                      () => touched
                    )
                  }
                : {})
            },
            async (context) => {
              try {
                const run = await feature.preview(
                  connection,
                  {
                    database: input.dbName,
                    code: input.code,
                    ...(input.explain ? { explain: true } : {}),
                    ...(input.explainVerbosity ? { explainVerbosity: input.explainVerbosity } : {}),
                    ...(input.noLimit ? { noLimit: true } : {}),
                    bypassWriteProtection
                  },
                  context
                );
                touched = run;
                return run;
              } catch (error) {
                if (error instanceof AdhocRunFailed) touched = error.run;
                throw error;
              }
            }
          );
          return run.answer;
        } catch (error) {
          // The run's own answer wins over the stop's, as for a generated write below.
          if (touched.answer?.success || touched.unknown) return touched.answer as AdhocAnswer;
          logger.error(
            { connectionId: connection.id, error: serializeError(error) },
            'Preview execution failed'
          );
          return answerOf(error, touched.answer);
        }
      }),

    /** Execute app-generated code (inline edits, document actions). */
    executeGenerated: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          code: z.string(),
          /** The digest of the code the user confirmed in a dialog. */
          confirmedWrite: confirmedWriteSchema,
          /**
           * The configuration revision the write is for: the revision its result was read at.
           * A profile edited since refuses it, protected or not.
           */
          configRevision: z.number().int().positive().optional(),
          /** See `executePreview` above. */
          tabId: z.string().optional(),
          /**
           * The operation's ID, so the window can stop it: a staged MongoDB apply's Stop names it.
           * The sidecar makes one when it is absent.
           */
          operationId: z.string().min(1).max(100).optional()
        })
      )
      .mutation(async ({ input }): Promise<AdhocAnswer> => {
        const { connection, feature } = await resolve(input.connectionId, 'generated');
        if (
          input.configRevision !== undefined &&
          input.configRevision !== (connection.configRevision ?? 1)
        ) {
          return { success: false, error: STALE_REVISION };
        }
        const bypassWriteProtection = await confirmsWrite(
          input.confirmedWrite,
          connection,
          input.dbName,
          input.code
        );
        // The source-text scan, before any operation: a refusal is not a run.
        const destructiveOps = checkWriteProtection(
          connection.writeProtection,
          input.dbName,
          input.code
        );
        if (destructiveOps.length > 0 && !bypassWriteProtection) {
          return {
            success: false,
            error: `Write protection blocked: ${destructiveOps.join(', ')}. This connection is write-protected.`
          };
        }
        // What the run touched, for its log row; empty when it never reached the kernel.
        let touched: Touched = { operations: [], written: [] };
        try {
          const run = await runOuterOperation(
            operationsModel,
            {
              kind: 'generatedWrite',
              ...(input.operationId ? { id: input.operationId } : {}),
              title: `Write on ${input.dbName}`,
              connectionId: connection.id,
              ...revisionOf(connection),
              ...(input.tabId ? { tabId: input.tabId } : {}),
              progressDescription: 'Running…',
              owner: USER,
              // The grid's write is one mutation root: its row holds the generated code as a
              // MongoDB request, and the collection once the run names it.
              activity: inlineActivity(
                operationLogsModel.owner,
                connection,
                { category: 'mutation', action: 'apply', source: 'grid' },
                input.dbName,
                // The row keeps the head of a long script: an apply of a draft can be megabytes.
                loggedRequestText(input.code),
                () => touched
              )
            },
            async (context) => {
              try {
                const run = await feature.generated(
                  connection,
                  { database: input.dbName, code: input.code, bypassWriteProtection },
                  context
                );
                touched = run;
                return run;
              } catch (error) {
                if (error instanceof AdhocRunFailed) touched = error.run;
                throw error;
              }
            }
          );
          return run.answer;
        } catch (error) {
          // The run's own answer wins over the stop's: a write the server finished stays a
          // success, so the renderer does not roll back a change the server has, and a run the
          // stop cut after a write says that some changes may be saved.
          if (touched.answer?.success || touched.unknown) return touched.answer as AdhocAnswer;
          logger.error(
            { connectionId: connection.id, error: serializeError(error) },
            'Generated code execution failed'
          );
          return answerOf(error, touched.answer);
        }
      })
  };
}
