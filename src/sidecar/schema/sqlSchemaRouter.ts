/**
 * Schema Analysis of a SQL table: `sqlSchema.analyze` samples a PostgreSQL or ClickHouse table,
 * view or materialized view with one bounded read and describes each column in MongoDB's
 * `CollectionSchema` shape. The engine's reader plans the sample (`samplePlan`) and runs it
 * (`read`); `analyzeSample` counts in JavaScript. Bounds: `SQL_SCHEMA_MAX_ROWS`, 16 MiB of values
 * (the read says when it stopped), 60 s, 512 columns, 50 values a column. One `schemaAnalysis`
 * operation with Stop and no failure toast (the window shows it); nothing is stored.
 */
import type { CollectionSchema, SchemaField } from '@shared/connectionTypes';
import { type BrowseLocator, browseDatabaseOf } from '@shared/providers/providerTab';
import {
  SQL_SCHEMA_LIMIT_MS,
  SQL_SCHEMA_MAX_BYTES,
  SQL_SCHEMA_MAX_ROWS
} from '@shared/providers/sql/sqlLimits';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { analyzeSample, SQL_SCHEMA_MAX_COLUMNS } from '@shared/providers/sql/sqlSchemaStats';
import { sampleStatement } from '@shared/providers/sql/sqlTableStatements';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { OperationsModel } from '../operations/operationsModel';
import type { FeatureContext } from '../operations/outerOperation';
import { runOuterOperation } from '../operations/outerOperation';
import {
  refusalOf,
  type SqlTableEntryDeps,
  sqlTableEntry,
  sqlTableOf
} from '../providers/sql/transfer/sqlTableEntry';
import {
  ReadTimeLimitError,
  readSignal,
  type SqlTableReader
} from '../providers/sql/transfer/sqlTableReader';
import { procedure, router } from '../trpc';

/** The refusal of a dictionary: its rows come from an outside source. */
export const DICTIONARY_SCHEMA_TEXT =
  "A dictionary's rows come from its source, so Monghoul does not analyze it. Analyze the source table.";

/** The answer of a stopped analysis, as MongoDB's route gives it. */
export const SCHEMA_CANCELLED_TEXT = 'Schema analysis cancelled';

export interface SqlSchemaRouterDeps extends SqlTableEntryDeps {
  operationsModel: OperationsModel;
}

/** The name a title and a toast show: `schema.table` in PostgreSQL, `table` in ClickHouse. */
const nameOf = (locator: BrowseLocator) =>
  locator.providerId === 'postgresql' ? `${locator.schema}.${locator.name}` : locator.name;

/** A field whose NULLs the read could not tell from NaN and infinity: no count, and a mark. */
function withUnknownStats(field: SchemaField): SchemaField {
  // A NaN or an infinity that came as NULL is left out of each count, the range and the values.
  const {
    nulls: _nulls,
    distinct: _distinct,
    min: _min,
    max: _max,
    values: _values,
    valuesOverflow: _overflow,
    ...known
  } = field;
  return { ...known, statsUnknown: true };
}

/** The analysis passed its time limit: the plan, the read and the type names share it. */
const SCHEMA_TIME_LIMIT_TEXT = 'The analysis passed its time limit of 60 seconds.';

/**
 * One sample of the table, described. One deadline covers the plan, the read and the type names;
 * the reader keeps the sample within its byte budget; a read whose server hid NaN and infinity as
 * NULL says so, and those columns show no statistics.
 */
async function sampleTable(
  reader: SqlTableReader,
  input: { connectionId: string; locator: BrowseLocator; rows: number },
  operations: Pick<OperationsModel, 'updateProgress'>,
  context: Pick<FeatureContext, 'operationId' | 'signal'>
): Promise<CollectionSchema> {
  const sampledAt = new Date().toISOString();
  const deadlineAt = Date.now() + SQL_SCHEMA_LIMIT_MS;
  const { signal, timedOut, dispose } = readSignal(context.signal, deadlineAt);
  try {
    const planned = await reader.samplePlan(input.connectionId, input.locator, input.rows, signal);
    const { estimate } = planned;
    let plan = planned.plan;
    let columns: SqlColumn[] = [];
    const kept: (readonly (string | null)[])[] = [];
    const readOnce = () =>
      reader.read(
        {
          connectionId: input.connectionId,
          locator: input.locator,
          text: sampleStatement(input.locator, plan, input.rows),
          queryId: context.operationId,
          deadlineAt,
          signal: context.signal,
          maxBytes: SQL_SCHEMA_MAX_BYTES
        },
        {
          columns: async (described) => {
            columns = [...described];
          },
          rows: async (batch) => {
            // The analysis reads text: bytes that are not UTF-8 read as \x hex, as before.
            kept.push(
              ...batch.map((row) =>
                row.map((cell) =>
                  cell === null || typeof cell === 'string' ? cell : `\\x${cell.hex}`
                )
              )
            );
            operations.updateProgress(
              context.operationId,
              Math.min(99, Math.floor((kept.length * 100) / input.rows)),
              `Sampled ${kept.length.toLocaleString('en-US')} of ${input.rows.toLocaleString('en-US')} rows`
            );
          }
        }
      );
    let read = await readOnce();
    // TABLESAMPLE SYSTEM picks pages at random and can pick none: an empty sample reads again with
    // ten times the percent, up to every page.
    while (plan.method === 'tablesample' && kept.length === 0 && plan.percent < 100) {
      plan = {
        method: 'tablesample',
        percent: Math.min(100, Number((plan.percent * 10).toFixed(6)))
      };
      read = await readOnce();
    }
    // PostgreSQL's read gives OIDs as type names; one catalog read names them.
    const named = reader.nameTypes
      ? await reader.nameTypes(
          input.connectionId,
          browseDatabaseOf(input.locator),
          columns.slice(0, SQL_SCHEMA_MAX_COLUMNS),
          signal
        )
      : columns;
    const fields = analyzeSample(named, kept).map((field, index) =>
      read.nullsUnknown && named[index]?.category === 'float' ? withUnknownStats(field) : field
    );
    return {
      fields,
      sampleSize: kept.length,
      analyzedAt: new Date().toISOString(),
      version: 2,
      sampledAt,
      ...(estimate === null ? {} : { documentCount: estimate }),
      origin: 'modal',
      sampling: {
        method: plan.method,
        ...(plan.method === 'tablesample' ? { percent: plan.percent } : {}),
        ...(read.stoppedAtBytes ? { stoppedAtBytes: true as const } : {})
      },
      ...(read.notices.length > 0 ? { notices: read.notices } : {}),
      ...(columns.length > SQL_SCHEMA_MAX_COLUMNS ? { columnLimit: SQL_SCHEMA_MAX_COLUMNS } : {})
    };
  } catch (error) {
    if (error instanceof ReadTimeLimitError || timedOut()) {
      throw new Error(SCHEMA_TIME_LIMIT_TEXT, { cause: error });
    }
    throw error;
  } finally {
    dispose();
  }
}

export function createSqlSchemaRouter(deps: SqlSchemaRouterDeps) {
  const entryOf = sqlTableEntry(deps, 'schema');

  return router({
    analyze: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          sampleSize: z.number().int().min(1).default(100),
          operationId: z.string().min(1),
          // The window's tab, when it has one, so closing it stops the analysis.
          tabId: z.string().optional()
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        const locator = sqlTableOf(input.locator, {
          verb: 'Analyze',
          dictionary: DICTIONARY_SCHEMA_TEXT
        });
        const { reader, profile } = await entryOf(input.connectionId, locator.providerId);
        const rows = Math.min(input.sampleSize, SQL_SCHEMA_MAX_ROWS);
        const name = nameOf(locator);
        try {
          return await runOuterOperation(
            deps.operationsModel,
            {
              id: input.operationId,
              kind: 'schemaAnalysis',
              title: `Schema analysis: ${name}`,
              connectionId: profile.id,
              configRevision: profile.configRevision,
              ...(input.tabId ? { tabId: input.tabId } : {}),
              progressDescription: 'Starting schema analysis...',
              determinate: true,
              // The footer's cancel toast; the window shows a failure itself, as MongoDB's.
              quiet: false,
              failureToast: false,
              onSuccess: [
                {
                  type: 'toast:show',
                  payload: { message: `Schema analysis completed for ${name}`, level: 'success' }
                }
              ],
              owner: { kind: 'user' }
            },
            (context) =>
              sampleTable(
                reader,
                { connectionId: profile.id, locator, rows },
                deps.operationsModel,
                context
              )
          );
        } catch (error) {
          const message = (error as Error | undefined)?.message;
          if (message === 'Operation cancelled') {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: SCHEMA_CANCELLED_TEXT });
          }
          throw refusalOf(error);
        }
      })
  });
}
