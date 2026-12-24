/**
 * The export of a SQL draft's query to a file: the statement a result
 * ran, read again to its end with no row cap, in batches through the engine's reader. PostgreSQL
 * reads it in one REPEATABLE READ READ ONLY snapshot, ClickHouse with `readonly = 2`: nothing is
 * written to the database. One export is one `export` operation with Stop, one log row and a
 * toast, as a table export. The file is written next to its name as `<name>.<operation>.part` and
 * renamed when the read ends whole, so a stop or a failure never leaves part of a result under the
 * chosen name, and a file already there stays until the new one is whole. The statement's values
 * never reach the log row.
 */

import { EXCEL_MAX_DATA_ROWS, SQL_EXPORT_LIMIT_MS } from '@shared/providers/sql/sqlLimits';
import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import { transferFacts } from '../../operations/activity/transferFacts';
import { runOuterOperation } from '../../operations/outerOperation';
import { logger, serializeError } from '../../platform/logger';
import type { SqlTableEngine } from '../../providers/sql/transfer/sqlTableEntry';
import {
  bytesCellsNotice,
  type SqlTableRead,
  type SqlTableReader
} from '../../providers/sql/transfer/sqlTableReader';
import { docCountBucket, durationBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import { movePart, PartKeptError, partPathOf, removePartialFile } from './partFile';
import { createSqlRowSink, type SqlFileFormat, type SqlFileOptions } from './sqlRowWriters';
import {
  EXCEL_ROWS_TEXT,
  type SqlExportProfile,
  type SqlTableExportDeps,
  sqlActivityTarget
} from './sqlTableExport';

/** A JSON file's object cannot hold two columns of one name. */
const duplicateColumnText = (name: string) =>
  `The query returns two columns named ${name}, and a JSON object holds one of each name. Give each column its own name with AS, or export to CSV or Excel.`;

/** What a query export reads: the statement, where, and with which values. */
export interface SqlQueryExportInput {
  profile: SqlExportProfile;
  providerId: SqlTableEngine;
  operationId: string;
  filePath: string;
  format: SqlFileFormat;
  options: SqlFileOptions;
  /** The statement the result ran, as the plan gives it. */
  text: string;
  database: string;
  schema: string | null;
  parameters: SqlParameter[];
}

/** The format's name in a title: CSV, TSV (a CSV with tabs), JSON or Excel. */
const formatLabel = (format: SqlFileFormat, options: SqlFileOptions) => {
  if (format === 'xlsx') return 'Excel';
  return format === 'csv' && options.csvDelimiter === '\t' ? 'TSV' : format.toUpperCase();
};

/**
 * The query read into the part file, which is renamed to the chosen name when it is whole. A
 * failed rename keeps the part file and says where it is.
 */
async function writeQuery(
  reader: SqlTableReader,
  input: SqlQueryExportInput & {
    deadlineAt: number;
    signal: AbortSignal;
    onRows(count: number): void;
  }
): Promise<SqlTableRead> {
  const part = partPathOf(input.filePath, input.operationId);
  const sink = createSqlRowSink(input.format, part, input.options, input.signal);
  let begun = false;
  let count = 0;
  let read: SqlTableRead;
  try {
    read = await reader.read(
      {
        connectionId: input.profile.id,
        query: { database: input.database, schema: input.schema, parameters: input.parameters },
        text: input.text,
        queryId: input.operationId,
        deadlineAt: input.deadlineAt,
        signal: input.signal
      },
      {
        columns: async (columns) => {
          if (input.format === 'json') {
            const seen = new Set<string>();
            for (const column of columns) {
              if (seen.has(column.name)) throw new Error(duplicateColumnText(column.name));
              seen.add(column.name);
            }
          }
          begun = true;
          await sink.begin(columns);
        },
        rows: async (rows) => {
          if (input.format === 'xlsx' && count + rows.length > EXCEL_MAX_DATA_ROWS) {
            throw new Error(EXCEL_ROWS_TEXT);
          }
          await sink.write(rows);
          count += rows.length;
          input.onRows(count);
        }
      }
    );
    if (!begun) await sink.begin([]);
    await sink.end();
    // A stop that came after the last batch still ends the export: the file never takes the
    // name.
    input.signal.throwIfAborted();
  } catch (error) {
    // The operation's log hook removes the part file once the read has ended.
    await sink.abort().catch(() => {});
    throw error;
  }
  try {
    await movePart(part, input.filePath);
  } catch (error) {
    throw new PartKeptError(part, error);
  }
  return read;
}

/** Starts a query's export and answers at once; the operation runs on. */
export function startSqlQueryExport(
  deps: SqlTableExportDeps,
  reader: SqlTableReader,
  input: SqlQueryExportInput
): void {
  const { operationsModel } = deps;
  const { profile, operationId, filePath, format } = input;
  const label = formatLabel(format, input.options);
  const facts = transferFacts({ format, path: filePath });
  let rows = 0;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'export',
      title: `Export the query to ${label}`,
      connectionId: profile.id,
      configRevision: profile.configRevision,
      progressDescription: 'Starting export…',
      determinate: false,
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: { message: `Exported the query to ${label}`, level: 'success' }
        }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: input.providerId,
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: 'tab',
          connectionId: profile.id,
          target: sqlActivityTarget(profile, {
            providerId: input.providerId,
            database: input.database
          })
        },
        finish: ({ status }) =>
          status === 'completed'
            ? { counts: { returned: String(rows) }, transfer: facts }
            : status === 'cancelled'
              ? { transfer: facts }
              : {}
      },
      // A stopped or failed export leaves a part file: it goes, and the chosen name stays as it was.
      // A part file goes unless it is whole and only its name failed.
      log: async ({ status, durationMs, error }) => {
        if (status === 'completed') {
          getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
            provider: input.providerId,
            format,
            doc_count_bucket: docCountBucket(rows),
            duration_bucket: durationBucket(durationMs)
          });
        }
        if (status !== 'completed' && !(error instanceof PartKeptError)) {
          await removePartialFile(partPathOf(filePath, operationId), operationId);
        }
        if (status === 'failed') {
          logger.error({ operationId, error: serializeError(error) }, 'SQL query export failed');
        }
      }
    },
    async (context) => {
      const read = await writeQuery(reader, {
        ...input,
        deadlineAt: Date.now() + SQL_EXPORT_LIMIT_MS,
        signal: context.signal,
        onRows: (count) => {
          rows = count;
          operationsModel.updateProgress(
            operationId,
            null,
            `Exported ${count.toLocaleString('en-US')} rows`
          );
        }
      });
      const said = [
        ...read.notices,
        ...(read.bytesCells ? [bytesCellsNotice(read.bytesCells)] : [])
      ];
      operationsModel.setOnSuccess(operationId, [
        {
          type: 'toast:show',
          payload: {
            message: [
              `Exported ${read.rowCount.toLocaleString('en-US')} rows of the query to ${label}.`,
              ...said
            ].join(' '),
            level: said.length > 0 ? 'info' : 'success'
          }
        }
      ]);
      return read;
    }
  ).catch(() => {});
}
