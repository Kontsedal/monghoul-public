/**
 * The run of a Generate Data into a SQL table. One generation is one
 * `generate` operation with Stop, determinate progress and the import's time limit, and one
 * `transfer` `generate` log row from the sidebar: an audit row of generated writes, which
 * MongoDB's generation does not write. The row generator (`sqlRowGenerator.ts`) makes the rows one
 * at a time and `runSqlBatches` writes them through the import's writer, so 100,000 rows are never
 * in memory together.
 *
 * The run stops at the first row the writer or the server refuses, a unique value that exists
 * included, as the import does: the batch that holds it rolled back, and the stop
 * says how many rows were saved before it. A Stop takes effect between batches. The operation's
 * text and the log row keep the place, the counts and the code; the server's text, which can quote
 * a generated value, goes only to the windows' toast. The windows hear of the change once,
 * at the end, also after a stop or an unknown outcome.
 */

import type { BrowseLocator } from '@shared/providers/providerTab';
import type { SqlGenerateField, SqlGenerateTable } from '@shared/providers/sql/sqlGenerate';
import { SQL_IMPORT_LIMIT_MS } from '@shared/providers/sql/sqlLimits';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { runOuterOperation } from '../../operations/outerOperation';
import { logger, serializeError } from '../../platform/logger';
import type { SqlRunProfile } from '../../providers/sql/run/sqlProviders';
import type { SqlProfileRef } from '../../providers/sql/transfer/sqlTableEntry';
import type {
  SqlImportDescribed,
  SqlTableWriter
} from '../../providers/sql/transfer/sqlTableWriter';
import { docCountBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import { sqlActivityTarget, tableLabel } from '../export/sqlTableExport';
import { newBatchTally, rowsText, runSqlBatches, SqlBatchStop, withNotes } from '../sqlBatchRun';
import { createSqlRowGenerator } from './sqlRowGenerator';

export interface SqlTableGenerateDeps {
  operationsModel: OperationsModel;
  operationLogsModel: Pick<OperationLogsModel, 'owner'>;
}

/** The words of a generation's stop: `Stopped at row 12 of the run: ...`. */
const GENERATE_WORDS = {
  source: 'the run',
  verb: 'generated',
  rest: 'No more rows were generated.'
} as const;

/** Starts one generation and answers at once; the operation runs on. */
export function startTableGenerate(
  deps: SqlTableGenerateDeps,
  writer: SqlTableWriter,
  input: {
    profile: SqlRunProfile;
    profileRef: SqlProfileRef;
    locator: BrowseLocator;
    described: SqlImportDescribed;
    table: SqlGenerateTable;
    fields: readonly SqlGenerateField[];
    /** The rows to write. */
    count: number;
    operationId: string;
    /** The run's own draws (the tag, the parent rows); tests pass a seeded one. */
    random?: () => number;
  }
): void {
  const { operationsModel } = deps;
  const { profile, profileRef, locator, operationId, count } = input;
  const name = tableLabel(locator);
  const tally = newBatchTally();
  let stopped: SqlBatchStop | undefined;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'generate',
      title: `Generate ${rowsText(count)} in ${name}`,
      connectionId: profileRef.id,
      configRevision: profileRef.configRevision,
      progressDescription: 'Starting data generation…',
      determinate: true,
      deadlineAt: Date.now() + SQL_IMPORT_LIMIT_MS,
      quiet: false,
      // The failure's full text is a toast the windows see; the stored text names no value.
      failureToast: false,
      onSuccess: [
        { type: 'toast:show', payload: { message: `Generated rows in ${name}`, level: 'success' } }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: locator.providerId,
          category: 'transfer',
          action: 'generate',
          origin: 'user',
          source: 'sidebar',
          connectionId: profileRef.id,
          target: sqlActivityTarget(profileRef, locator)
        },
        finish: ({ status }) => ({
          counts: { affected: String(tally.committed) },
          ...(status === 'failed' && stopped
            ? { error: { code: stopped.code, message: stopped.logText } }
            : {})
        })
      },
      log: ({ status, error }) => {
        if (status === 'completed') {
          getTelemetry().track(TelemetryEvents.DATA_GENERATED, {
            doc_count_bucket: docCountBucket(count),
            provider: locator.providerId
          });
        }
        // The stop's text names no value; another error is the app's own (a programming error).
        if (status === 'failed' && !stopped) {
          logger.error(
            { operationId, error: serializeError(error) },
            'SQL table generation failed'
          );
        }
      }
    },
    async (context) => {
      try {
        // Faker loads here, on the first generation (the boot budget).
        const generator = await createSqlRowGenerator({
          table: input.table,
          fields: input.fields,
          ...(input.random ? { random: input.random } : {})
        });
        await runSqlBatches(writer, generator.rows(count), {
          operationId,
          profile,
          locator,
          described: input.described,
          columns: generator.columns,
          strategy: 'insert',
          signal: context.signal,
          tally,
          words: GENERATE_WORDS,
          onCommitted: (committed) =>
            operationsModel.updateProgress(
              operationId,
              Math.min(99, Math.floor((committed / count) * 100)),
              `Generated ${rowsText(committed)}`
            )
        });
        operationsModel.setOnSuccess(operationId, [
          {
            type: 'toast:show',
            payload: {
              message: withNotes(`Generated ${rowsText(tally.committed)} in ${name}`, tally),
              level: 'success'
            }
          },
          { type: 'connectionTree:invalidate' }
        ]);
      } catch (error) {
        // A Stop stays a stop.
        if (context.signal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        stopped =
          error instanceof SqlBatchStop
            ? error
            : new SqlBatchStop(message, 'GENERATE_FAILED', `The generation failed: ${message}`);
        // The full text, which can quote a value, goes to the windows only.
        operationsModel.setOnError(operationId, [
          {
            type: 'toast:show',
            payload: {
              message: `Generate Data into ${name} failed: ${stopped.message}`,
              level: 'error'
            }
          }
        ]);
        throw new Error(stopped.logText);
      } finally {
        if (tally.committed > 0 || tally.uncertain) {
          writer.afterImport(profile, locator, operationId);
        }
      }
      return { committed: tally.committed };
    }
  ).catch(() => {});
}
