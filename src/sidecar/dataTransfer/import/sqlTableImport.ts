/**
 * The run of an Import into Table: one `import` operation with Stop, one `transfer` `import` log
 * row and a toast. The file streams into the writer through `runSqlBatches` (`sqlBatchRun.ts`), one
 * transaction and receipt per batch. It stops at the first refused row (its batch rolled back, the
 * rest unread) and names the row's place so the user can fix the file and import the rest. The log
 * row keeps the place, counts and code; server and parser text, which can quote file values, go
 * only to the toast.
 */
import { basename } from 'node:path';
import type { WriteStrategy } from '@shared/dataTransfer';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { SQL_IMPORT_LIMIT_MS } from '@shared/providers/sql/sqlLimits';
import type { SqlImportMapping } from '@shared/providers/sql/sqlTableImport';
import { transferFacts } from '../../operations/activity/transferFacts';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { runOuterOperation } from '../../operations/outerOperation';
import { broadcastEvent } from '../../platform/eventBus';
import { logger, serializeError } from '../../platform/logger';
import type { SqlRunProfile } from '../../providers/sql/run/sqlProviders';
import type { SqlProfileRef } from '../../providers/sql/transfer/sqlTableEntry';
import type {
  SqlImportDescribed,
  SqlTableWriter
} from '../../providers/sql/transfer/sqlTableWriter';
import {
  docCountBucket,
  durationBucket,
  errorCategory,
  getTelemetry,
  TelemetryEvents
} from '../../telemetry';
import { sqlActivityTarget, tableLabel } from '../export/sqlTableExport';
import { newBatchTally, rowsText, runSqlBatches, SqlBatchStop, withNotes } from '../sqlBatchRun';
import {
  openSqlImportFile,
  type SqlImportFile,
  SqlImportFileError,
  type SqlImportFileOptions
} from './sqlImportFile';

export interface SqlTableImportDeps {
  operationsModel: OperationsModel;
  operationLogsModel: Pick<OperationLogsModel, 'owner'>;
}

/** Clear table, then insert with an empty file: nothing is cleared. */
export const IMPORT_EMPTY_CLEAR_TEXT = 'The file has no rows, so the table was not cleared.';

const formatLabel = (format: SqlImportFileOptions['format']) =>
  format === 'excel' ? 'Excel' : format.toUpperCase();

/**
 * A file the import could not read, as a stop. A parser's text can quote a value, so the stored
 * text keeps the parser's code and the line; the reader's own refusals name no value.
 */
function fileStop(error: unknown, fileName: string): SqlBatchStop {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof SqlImportFileError) {
    return new SqlBatchStop(message, 'FILE_REFUSED', `${fileName}: ${message}`);
  }
  const fields = (error ?? {}) as { code?: unknown; lines?: unknown };
  const code = typeof fields.code === 'string' ? fields.code : 'FILE_UNREADABLE';
  const at = typeof fields.lines === 'number' ? ` near line ${fields.lines}` : '';
  return new SqlBatchStop(
    `${fileName} cannot be read${at}: ${message}`,
    code,
    `${fileName} cannot be read${at} (${code}).`
  );
}

/** Starts one import and answers at once; the operation runs on. */
export function startTableImport(
  deps: SqlTableImportDeps,
  writer: SqlTableWriter,
  input: {
    profile: SqlRunProfile;
    profileRef: SqlProfileRef;
    locator: BrowseLocator;
    described: SqlImportDescribed;
    operationId: string;
    filePath: string;
    file: SqlImportFileOptions;
    mapping: readonly SqlImportMapping[];
    strategy: WriteStrategy;
  }
): void {
  const { operationsModel } = deps;
  const { profile, profileRef, locator, operationId, filePath, strategy } = input;
  const name = tableLabel(locator);
  const fileName = basename(filePath);
  const facts = transferFacts({ format: input.file.format, path: filePath });
  const tally = newBatchTally();
  let stopped: SqlBatchStop | undefined;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'import',
      title: `Import ${formatLabel(input.file.format)} into ${name}`,
      connectionId: profileRef.id,
      configRevision: profileRef.configRevision,
      progressDescription: 'Starting import…',
      determinate: true,
      deadlineAt: Date.now() + SQL_IMPORT_LIMIT_MS,
      quiet: false,
      // The failure's full text is a toast the windows see; the stored text names no value.
      failureToast: false,
      // The count is known at the end: `setOnSuccess` sets the toast then.
      onSuccess: [
        { type: 'toast:show', payload: { message: `Imported into ${name}`, level: 'success' } }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: locator.providerId,
          category: 'transfer',
          action: 'import',
          origin: 'user',
          source: 'sidebar',
          connectionId: profileRef.id,
          target: sqlActivityTarget(profileRef, locator)
        },
        finish: ({ status }) => ({
          counts: { affected: String(tally.committed) },
          transfer: facts,
          ...(status === 'failed' && stopped
            ? { error: { code: stopped.code, message: stopped.logText } }
            : {})
        })
      },
      log: ({ status, durationMs, error }) => {
        if (status === 'completed') {
          getTelemetry().track(TelemetryEvents.IMPORT_COMPLETED, {
            provider: locator.providerId,
            format: input.file.format,
            doc_count_bucket: docCountBucket(tally.committed),
            duration_bucket: durationBucket(durationMs)
          });
        } else if (status === 'failed') {
          // The stop's code only: the server's text can quote a value of the file.
          getTelemetry().track(TelemetryEvents.IMPORT_FAILED, {
            provider: locator.providerId,
            format: input.file.format,
            error_category: errorCategory(stopped?.code ?? '')
          });
        }
        // The stop's text names no value; another error is the app's own (a programming error).
        if (status === 'failed' && !stopped) {
          logger.error({ operationId, error: serializeError(error) }, 'SQL table import failed');
        }
      }
    },
    async (context) => {
      // The file opens inside the `try` below: a parser error on its first rows is a stop too.
      let file: SqlImportFile | undefined;
      const columns = input.mapping.map((m) => m.column);
      const fields = input.mapping.map((m) => m.field);
      try {
        file = await openSqlImportFile(filePath, input.file);
        const opened = file;
        async function* rows() {
          for await (const row of opened.rows) {
            yield { place: row.place, cells: fields.map((field) => row.cells[field] ?? null) };
          }
        }
        await runSqlBatches(writer, rows(), {
          operationId,
          profile,
          locator,
          described: input.described,
          columns,
          strategy,
          signal: context.signal,
          tally,
          words: { source: fileName, verb: 'imported', rest: 'The rest of the file was not read.' },
          onCommitted: (committed) =>
            operationsModel.updateProgress(
              operationId,
              Math.min(99, Math.floor(opened.fraction() * 100)),
              `Imported ${rowsText(committed)}`
            )
        });
        if (tally.batches === 0 && strategy === 'drop-insert') {
          throw new SqlBatchStop(IMPORT_EMPTY_CLEAR_TEXT, 'EMPTY_FILE', IMPORT_EMPTY_CLEAR_TEXT);
        }
        operationsModel.setOnSuccess(operationId, [
          {
            type: 'toast:show',
            payload: {
              message: withNotes(`Imported ${rowsText(tally.committed)} into ${name}`, tally),
              level: 'success'
            }
          }
        ]);
      } catch (error) {
        // A Stop stays a stop. A batch it ended after the Clear table request says what that
        // request changed: the stop's own toast says only
        // "cancelled".
        if (context.signal.aborted) {
          if (error instanceof SqlBatchStop) {
            broadcastEvent({
              type: 'toast:show',
              payload: { message: `Import into ${name} stopped: ${error.message}`, level: 'info' }
            });
          }
          throw error;
        }
        stopped = error instanceof SqlBatchStop ? error : fileStop(error, fileName);
        // The full text, which can quote a value, goes to the windows only.
        operationsModel.setOnError(operationId, [
          {
            type: 'toast:show',
            payload: { message: `Import into ${name} failed: ${stopped.message}`, level: 'error' }
          }
        ]);
        throw new Error(stopped.logText);
      } finally {
        file?.close();
        // The windows hear once that the table changed, also after a stop, a failure, or a batch
        // whose outcome is unknown.
        if (tally.committed > 0 || tally.uncertain) {
          writer.afterImport(profile, locator, operationId);
        }
      }
      return { committed: tally.committed };
    }
  ).catch(() => {});
}
