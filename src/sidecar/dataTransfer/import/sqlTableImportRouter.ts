/**
 * The routes of an Import into Table: `preview`, `prepare` and `start`,
 * for each engine that registers `transfer` and has a writer. Each route resolves the profile's
 * engine and writer first, so a profile of another engine is refused before any file or catalog
 * read.
 *
 * - `preview` reads the table's live catalog and the file's fields and first rows. It writes
 *   nothing, so a read-only profile may preview.
 * - `prepare` is the review: the writer's statement for the strategy and the mapped
 *   columns, planned with the draft's validator, and a single-use token bound to the strategy, the
 *   table and that text. The window shows MongoDB's confirm only when the review has a reason or
 *   the profile is write-protected, but `start` always takes the token.
 * - `start` checks it all again in order: Excel, the table, the engine, the profile, read-only, the live catalog against the preview's fingerprint, the map, the token,
 *   then the file. The import runs on as one operation (`sqlTableImport.ts`).
 */
import { createHash } from 'node:crypto';
import type { WriteStrategy } from '@shared/dataTransfer';
import { isClickhouseSystemDatabase } from '@shared/providers/clickhouse/clickhouseTreeAction';
import { type BrowseLocator, browseDatabaseOf } from '@shared/providers/providerTab';
import {
  cellText,
  IMPORT_READ_ONLY_TEXT,
  IMPORT_TABLE_CHANGED_TEXT,
  IMPORT_TABLE_ONLY_TEXT,
  mappingProblem,
  SQL_IMPORT_SAMPLE_ROWS,
  type SqlImportMapping,
  type SqlImportPreview,
  suggestMapping
} from '@shared/providers/sql/sqlTableImport';
import { isSystemSchema } from '@shared/providers/sql/sqlTreeAction';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import {
  SqlSelectionError,
  StaleProfileRevisionError,
  StatementNotSupportedError
} from '../../providers/providerUnavailable';
import type {
  SqlProviders,
  SqlRun,
  SqlRunPlan,
  SqlRunProfile
} from '../../providers/sql/run/sqlProviders';
import {
  refusalOf,
  type SqlTableEntryDeps,
  sqlEngineEntry,
  sqlTableOf
} from '../../providers/sql/transfer/sqlTableEntry';
import type {
  SqlImportDescribed,
  SqlTableWriter
} from '../../providers/sql/transfer/sqlTableWriter';
import type { WriteReviews } from '../../providers/writes/writeReviews';
import {
  ACTION_REVIEW_INVALID_TEXT,
  ACTION_UNAVAILABLE_TEXT
} from '../../query/actions/providerActions';
import { actionBindingOf, requireWriteReview } from '../../query/providerWriteReview';
import { procedure, router } from '../../trpc';
import { DICTIONARY_EXPORT_TEXT } from '../export/sqlTableExportRouter';
import { type GrantRedeemer, redeemGrant } from '../grantedPaths';
import { openSqlImportFile, type SqlImportFileOptions } from './sqlImportFile';
import { type SqlTableImportDeps, startTableImport } from './sqlTableImport';

export interface SqlTableImportRouterDeps
  extends SqlTableImportDeps,
    Omit<SqlTableEntryDeps, 'readers'> {
  writers: readonly SqlTableWriter[];
  sqlProviders: SqlProviders;
  writeReviews?: WriteReviews;
  dialogGrants: GrantRedeemer;
}

const fileInput = {
  format: z.enum(['csv', 'json', 'excel']),
  csvDelimiter: z.enum([',', '\t', ';', '|']).optional(),
  csvHasHeader: z.boolean().optional(),
  nullEmpty: z.boolean().optional()
};

const strategyInput = z.enum(['insert', 'upsert', 'drop-insert']);
const mappingInput = z
  .array(z.object({ field: z.string().max(1024), column: z.string().min(1).max(1024) }))
  .max(4096);

const fileOf = (input: {
  format: SqlImportFileOptions['format'];
  csvDelimiter?: string | undefined;
  csvHasHeader?: boolean | undefined;
  nullEmpty?: boolean | undefined;
}): SqlImportFileOptions => ({
  format: input.format,
  ...(input.csvDelimiter === undefined ? {} : { csvDelimiter: input.csvDelimiter }),
  ...(input.csvHasHeader === undefined ? {} : { csvHasHeader: input.csvHasHeader }),
  ...(input.nullEmpty === undefined ? {} : { nullEmpty: input.nullEmpty })
});

/**
 * The table a request names, or a refusal: a table only, never in a system schema or a ClickHouse
 * system database.
 */
function importableOf(locator: unknown): BrowseLocator {
  const table = sqlTableOf(locator, { verb: 'Import into', dictionary: DICTIONARY_EXPORT_TEXT });
  if (table.kind !== 'table') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: IMPORT_TABLE_ONLY_TEXT });
  }
  if (table.providerId === 'postgresql' && isSystemSchema(table.schema)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Monghoul does not import into a system schema.'
    });
  }
  if (table.providerId === 'clickhouse' && isClickhouseSystemDatabase(table.database)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Monghoul does not import into a system database.'
    });
  }
  // SQLite's own tables, such as sqlite_sequence.
  if (table.providerId === 'sqlite' && /^sqlite_/i.test(table.name)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: "Monghoul does not import into SQLite's own tables."
    });
  }
  return table;
}

/** The review's subject: the strategy, the table and the columns. */
function subjectOf(strategy: WriteStrategy, locator: BrowseLocator, columns: readonly string[]) {
  const table = JSON.stringify([
    browseDatabaseOf(locator),
    locator.providerId === 'postgresql' ? locator.schema : null,
    locator.name
  ]);
  const digest = createHash('sha256').update(JSON.stringify(columns)).digest('hex');
  return `import:${strategy}:${table}:${digest}`;
}

const schemaOf = (locator: BrowseLocator) =>
  locator.providerId === 'postgresql' ? locator.schema : null;

export function createSqlTableImportRouter(deps: SqlTableImportRouterDeps) {
  const entryOf = sqlEngineEntry(deps.writers, deps, 'transfer');

  /** The run side of the engine: its plan of the review statement and its profile. */
  async function writable(connectionId: string, providerId: string) {
    const adapter = deps.sqlProviders.of(providerId);
    const run: SqlRun | undefined = adapter?.run;
    if (!run) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: ACTION_UNAVAILABLE_TEXT });
    }
    const profile: SqlRunProfile = await run.profile(connectionId).catch((error: unknown) => {
      if (error instanceof StaleProfileRevisionError) {
        throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
      }
      throw error;
    });
    if (profile.target.config.accessMode === 'read-only') {
      throw new TRPCError({ code: 'FORBIDDEN', message: IMPORT_READ_ONLY_TEXT });
    }
    return { run, profile };
  }

  async function described(
    writer: SqlTableWriter,
    connectionId: string,
    locator: BrowseLocator,
    signal?: AbortSignal
  ): Promise<SqlImportDescribed> {
    return writer.describe(connectionId, locator, signal).catch((error: unknown) => {
      throw refusalOf(error);
    });
  }

  /** The review statement, planned with the draft's validator: writes pass. */
  async function planned(
    run: SqlRun,
    writer: SqlTableWriter,
    locator: BrowseLocator,
    table: SqlImportDescribed,
    columns: readonly string[],
    strategy: WriteStrategy
  ): Promise<SqlRunPlan> {
    const text = writer.reviewStatement(locator, table, columns, strategy);
    try {
      return await run.plan(
        text,
        { selectionStart: 0, selectionEnd: text.length, cursorOffset: 0 },
        { explain: false, parameters: [], writes: true }
      );
    } catch (error) {
      if (error instanceof SqlSelectionError || error instanceof StatementNotSupportedError) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    }
  }

  const mapChecked = (
    table: SqlImportDescribed,
    mapping: readonly SqlImportMapping[],
    strategy: WriteStrategy
  ) => {
    const problem = mappingProblem(table.table, mapping, strategy);
    if (problem !== null) throw new TRPCError({ code: 'BAD_REQUEST', message: problem });
  };

  return router({
    /** The file's fields and first rows, and the table's live columns. Nothing is written. */
    preview: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          grant: z.string(),
          ...fileInput
        })
      )
      .mutation(async (req): Promise<SqlImportPreview> => {
        const { input } = req;
        const locator = importableOf(input.locator);
        const { handler: writer, profile } = await entryOf(input.connectionId, locator.providerId);
        const table = await described(writer, profile.id, locator, req.signal);
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'read');
        // A file the import cannot read answers its own text (`SqlImportFileError`).
        const file = await openSqlImportFile(filePath, fileOf(input)).catch((error: unknown) => {
          throw refusalOf(error);
        });
        const sample: (string | null)[][] = [];
        try {
          for await (const row of file.rows) {
            sample.push(file.fields.map((field) => cellText(row.cells[field] ?? null)));
            if (sample.length >= SQL_IMPORT_SAMPLE_ROWS) break;
          }
        } catch (error) {
          throw refusalOf(error);
        } finally {
          file.close();
        }
        return {
          fields: file.fields,
          sample,
          table: table.table,
          suggested: suggestMapping(file.fields, table.table)
        };
      }),

    /** The review MongoDB's confirm shows, with its token. Nothing runs. */
    prepare: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          strategy: strategyInput,
          mapping: mappingInput
        })
      )
      .mutation(async (req): Promise<SqlWriteReview> => {
        const { input } = req;
        const locator = importableOf(input.locator);
        const { handler: writer } = await entryOf(input.connectionId, locator.providerId);
        const { run, profile } = await writable(input.connectionId, locator.providerId);
        const table = await described(writer, profile.id, locator, req.signal);
        mapChecked(table, input.mapping, input.strategy);
        const columns = input.mapping.map((m) => m.column);
        const plan = await planned(run, writer, locator, table, columns, input.strategy);
        if (!deps.writeReviews) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: ACTION_UNAVAILABLE_TEXT });
        }
        const target = { database: browseDatabaseOf(locator), schema: schemaOf(locator) };
        const { token, expiresAt } = deps.writeReviews.prepare(
          actionBindingOf(subjectOf(input.strategy, locator, columns), plan, target, profile)
        );
        const reasons = run.reasons(plan);
        return {
          token,
          expiresAt,
          text: plan.text,
          command: plan.facts.command,
          statementClass: plan.facts.statementClass === 'ddl' ? 'ddl' : 'dml',
          reasons: reasons.map((reason) => reason.code),
          reasonLabels: reasons.map((reason) => reason.label),
          writeProtected: profile.writeProtection,
          connectionName: profile.name,
          ...target
        };
      }),

    /** The import, with the token `prepare` issued; it answers at once and runs on. */
    start: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          grant: z.string(),
          operationId: z.string().min(1).max(200),
          strategy: strategyInput,
          mapping: mappingInput,
          /** The preview's fingerprint: a table that changed since is refused. */
          fingerprint: z.string().min(1),
          writeReviewToken: z.string().uuid(),
          ...fileInput
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        const locator = importableOf(input.locator);
        const { handler: writer, profile: profileRef } = await entryOf(
          input.connectionId,
          locator.providerId
        );
        const { run, profile } = await writable(input.connectionId, locator.providerId);
        const table = await described(writer, profile.id, locator, req.signal);
        if (table.table.fingerprint !== input.fingerprint) {
          throw new TRPCError({ code: 'CONFLICT', message: IMPORT_TABLE_CHANGED_TEXT });
        }
        mapChecked(table, input.mapping, input.strategy);
        const columns = input.mapping.map((m) => m.column);
        const plan = await planned(run, writer, locator, table, columns, input.strategy);
        try {
          requireWriteReview(
            deps.writeReviews,
            input.writeReviewToken,
            actionBindingOf(
              subjectOf(input.strategy, locator, columns),
              plan,
              { database: browseDatabaseOf(locator), schema: schemaOf(locator) },
              profile
            )
          );
        } catch (error) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: ACTION_REVIEW_INVALID_TEXT,
            cause: error
          });
        }
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'read');
        startTableImport(deps, writer, {
          profile,
          profileRef,
          locator,
          described: table,
          operationId: input.operationId,
          filePath,
          file: fileOf(input),
          mapping: input.mapping,
          strategy: input.strategy
        });
      })
  });
}
