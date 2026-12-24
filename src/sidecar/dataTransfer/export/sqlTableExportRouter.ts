/**
 * The routes of a SQL table export: `exportTable`, `exportDatabase` and
 * `listTables`, for each engine that registers `transfer` and has a reader. Each route resolves
 * the profile's engine and reader before any read or file, so a profile of another engine is
 * refused first. A read-only profile exports:
 * nothing is written to the database.
 */
import { EXCEL_MAX_DATA_ROWS, SQL_EXPORT_MAX_TABLES } from '@shared/providers/sql/sqlLimits';
import { filterProblem } from '@shared/providers/sql/sqlTableStatements';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import {
  refusalOf,
  type SqlTableEntryDeps,
  sqlTableEntry,
  sqlTableOf
} from '../../providers/sql/transfer/sqlTableEntry';
import { procedure, router } from '../../trpc';
import { type GrantRedeemer, redeemGrant } from '../grantedPaths';
import { startSqlQueryExport } from './sqlQueryExport';
import { checkQueryExport, type SqlQueryExportRouteDeps } from './sqlQueryExportRoute';
import {
  checkTableRead,
  EXCEL_ROWS_TEXT,
  type SqlTableExportDeps,
  startDatabaseExport,
  startTableExport
} from './sqlTableExport';

/** The refusal of a dictionary: its rows come from an outside source. */
export const DICTIONARY_EXPORT_TEXT =
  "A dictionary's rows come from its source, so Monghoul does not export it. Export the source table.";

export interface SqlTableExportRouterDeps extends SqlTableExportDeps, SqlTableEntryDeps {
  dialogGrants: GrantRedeemer;
  /** The drafts a query export reads; absent in a test of the table routes. */
  queries?: SqlQueryExportRouteDeps;
}

const fileOptions = {
  format: z.enum(['csv', 'json', 'xlsx']),
  csvDelimiter: z.enum([',', '\t', ';', '|']).optional(),
  csvBom: z.boolean().optional(),
  csvEscapeFormulas: z.boolean().optional(),
  jsonFormat: z.enum(['array', 'ndjson']).optional(),
  prettyPrint: z.boolean().optional(),
  compress: z.boolean().optional()
};

export function createSqlTableExportRouter(deps: SqlTableExportRouterDeps) {
  const entryOf = sqlTableEntry(deps, 'transfer');
  const exportableOf = (locator: unknown) =>
    sqlTableOf(locator, { verb: 'Export', dictionary: DICTIONARY_EXPORT_TEXT });

  /** The file options of an export's input, as the writer takes them. */
  const optionsOf = (input: {
    csvDelimiter?: ',' | '\t' | ';' | '|' | undefined;
    csvBom?: boolean | undefined;
    csvEscapeFormulas?: boolean | undefined;
    jsonFormat?: 'array' | 'ndjson' | undefined;
    prettyPrint?: boolean | undefined;
    compress?: boolean | undefined;
  }) => ({
    ...(input.csvDelimiter === undefined ? {} : { csvDelimiter: input.csvDelimiter }),
    ...(input.csvBom === undefined ? {} : { csvBom: input.csvBom }),
    ...(input.csvEscapeFormulas === undefined
      ? {}
      : { csvEscapeFormulas: input.csvEscapeFormulas }),
    ...(input.jsonFormat === undefined ? {} : { jsonFormat: input.jsonFormat }),
    ...(input.prettyPrint === undefined ? {} : { prettyPrint: input.prettyPrint }),
    ...(input.compress === undefined ? {} : { compress: input.compress })
  });

  return router({
    /**
     * All rows of a SQL draft's query: the statement of the result on screen,
     * read again with no row cap, to one file. Excel fails at a sheet's last row.
     */
    exportQuery: procedure
      .input(
        z.object({
          tabId: z.string().min(1),
          resultOperationId: z.string().min(1),
          grant: z.string(),
          operationId: z.string().min(1),
          ...fileOptions
        })
      )
      .mutation(async ({ input }) => {
        if (!deps.queries) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'No query export in this build' });
        }
        const checked = await checkQueryExport(deps.queries, input);
        const { reader, profile } = await entryOf(checked.connectionId, checked.providerId);
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'write');
        startSqlQueryExport(deps, reader, {
          profile,
          providerId: checked.providerId,
          operationId: input.operationId,
          filePath,
          format: input.format,
          options: optionsOf(input),
          text: checked.text,
          database: checked.database,
          schema: checked.schema,
          parameters: checked.parameters
        });
      }),

    /** One table, view or materialized view to one file. */
    exportTable: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          grant: z.string(),
          operationId: z.string().min(1),
          limit: z.number().int().min(1).optional(),
          filter: z.string().max(65_536).optional(),
          ...fileOptions
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        if (input.format === 'xlsx') {
          if (input.limit !== undefined && input.limit > EXCEL_MAX_DATA_ROWS) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: EXCEL_ROWS_TEXT });
          }
        }
        const locator = exportableOf(input.locator);
        const { reader, profile } = await entryOf(input.connectionId, locator.providerId);
        const filter = input.filter?.trim() ? input.filter : undefined;
        // One condition inside its brackets: a filter cannot close the wrapper and add a UNION.
        // The shared check, then the engine's own reading.
        const problem =
          filter === undefined
            ? null
            : (filterProblem(locator.providerId, filter) ??
              (await reader.filterProblem(locator, filter)));
        if (problem !== null) throw new TRPCError({ code: 'BAD_REQUEST', message: problem });
        // The filter, the table and the grant to read it, before any file.
        await checkTableRead(
          reader,
          {
            connectionId: profile.id,
            locator,
            ...(filter === undefined ? {} : { filter }),
            queryId: `${input.operationId}-check`
          },
          req.signal ?? new AbortController().signal
        ).catch((error: unknown) => {
          throw refusalOf(error);
        });
        const filePath = redeemGrant(deps.dialogGrants, input.grant, 'write');
        startTableExport(deps, reader, {
          profile,
          locator,
          operationId: input.operationId,
          filePath,
          format: input.format,
          options: optionsOf(input),
          ...(filter === undefined ? {} : { filter }),
          ...(input.limit === undefined ? {} : { limit: input.limit })
        });
      }),

    /** A database's tables, each to its own file in one folder, as one operation. */
    exportDatabase: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          database: z.string().min(1),
          grant: z.string(),
          operationId: z.string().min(1),
          tables: z
            .array(z.object({ schema: z.string().nullable(), name: z.string() }))
            .max(SQL_EXPORT_MAX_TABLES)
            .optional(),
          includeViews: z.boolean().optional(),
          ...fileOptions
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        const { reader, profile, providerId } = await entryOf(input.connectionId);
        const dirPath = redeemGrant(deps.dialogGrants, input.grant, 'directory');
        startDatabaseExport(deps, reader, {
          profile,
          providerId,
          database: input.database,
          operationId: input.operationId,
          dirPath,
          format: input.format,
          options: optionsOf(input),
          ...(input.tables === undefined ? {} : { tables: input.tables }),
          ...(input.includeViews === undefined ? {} : { includeViews: input.includeViews })
        });
      }),

    /** The tables Export Database offers: a fresh bounded read of the catalog. */
    listTables: procedure
      .input(z.object({ connectionId: z.string().min(1), database: z.string().min(1) }))
      .query(async (req) => {
        const { reader, profile } = await entryOf(req.input.connectionId);
        const listed = await reader
          .listTables(profile.id, req.input.database, SQL_EXPORT_MAX_TABLES + 1, req.signal)
          .catch((error: unknown) => {
            throw refusalOf(error);
          });
        return {
          tables: listed.slice(0, SQL_EXPORT_MAX_TABLES).map(({ locator }) => ({
            schema: locator.providerId === 'postgresql' ? locator.schema : null,
            name: locator.name,
            kind: locator.kind
          })),
          capped: listed.length > SQL_EXPORT_MAX_TABLES
        };
      })
  });
}
