/**
 * The routes of a Generate Data into a SQL table (`describe`, `preview`, `prepare`, `start`) for
 * each engine that registers `transfer` and a writer with `generationFacts`. Each route resolves
 * the profile's engine and writer first, and a view is refused.
 *
 * - `describe` reads the live catalog and generation facts and answers the table and default
 *   fields; it writes nothing.
 * - `preview` makes up to 5 rows as text cells, with a foreign key's parents from a sample of 20;
 *   it writes nothing. Faker loads on demand.
 * - `prepare` is the review: the writer's INSERT of the turned-on columns and a single-use token
 *   bound to the table and columns (`generate:` subject). With the window's fingerprint it refuses
 *   a changed table.
 * - `start` checks everything again (table, engine, build, profile, read-only, catalog fingerprint,
 *   fields and count, token) and runs one `generate` operation (`sqlTableGenerate.ts`).
 *
 * A read-only profile is refused in `prepare` and `start` before any catalog read for the write.
 */
import { createHash } from 'node:crypto';
import { isClickhouseSystemDatabase } from '@shared/providers/clickhouse/clickhouseTreeAction';
import { type BrowseLocator, browseDatabaseOf } from '@shared/providers/providerTab';
import {
  defaultFieldsOf,
  GENERATE_MAX_ROWS,
  GENERATE_PARENT_SAMPLE_ROWS,
  GENERATE_PREVIEW_PARENT_ROWS,
  GENERATE_READ_ONLY_TEXT,
  GENERATE_TABLE_CHANGED_TEXT,
  generateNotes,
  generateProblem,
  generateTableOf,
  type SqlGenerateField,
  type SqlGenerateTable
} from '@shared/providers/sql/sqlGenerate';
import { cellText } from '@shared/providers/sql/sqlTableImport';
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
import { fieldNodeSchema } from '../../schema/schemas';
import { procedure, router } from '../../trpc';
import { DICTIONARY_EXPORT_TEXT } from '../export/sqlTableExportRouter';
import { createSqlRowGenerator } from './sqlRowGenerator';
import { type SqlTableGenerateDeps, startTableGenerate } from './sqlTableGenerate';

export interface SqlTableGenerateRouterDeps
  extends SqlTableGenerateDeps,
    Omit<SqlTableEntryDeps, 'readers'> {
  writers: readonly SqlTableWriter[];
  sqlProviders: SqlProviders;
  writeReviews?: WriteReviews;
}

/** Generate Data writes a table only: never a view, a materialized view or a foreign table. */
export const GENERATE_TABLE_ONLY_TEXT = 'Generate Data writes into a table.';
/** An engine whose writer reads no generation facts. */
const GENERATE_UNAVAILABLE_TEXT = 'Generate Data is not available for this database.';
/** The rows a preview makes, at most. */
const GENERATE_PREVIEW_MAX_ROWS = 5;

const fieldsInput = z
  .array(
    z.object({
      column: z.string().min(1).max(1024),
      source: z.enum(['value', 'sequence', 'parent']),
      node: fieldNodeSchema
    })
  )
  .max(4096);

/** The table a request names, or a refusal: a table only, never in a system schema or database. */
function generatableOf(locator: unknown): BrowseLocator {
  const table = sqlTableOf(locator, {
    verb: 'Generate Data into',
    dictionary: DICTIONARY_EXPORT_TEXT
  });
  if (table.kind !== 'table') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: GENERATE_TABLE_ONLY_TEXT });
  }
  if (table.providerId === 'postgresql' && isSystemSchema(table.schema)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Monghoul does not generate data in a system schema.'
    });
  }
  if (table.providerId === 'clickhouse' && isClickhouseSystemDatabase(table.database)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Monghoul does not generate data in a system database.'
    });
  }
  // SQLite's own tables, such as sqlite_sequence.
  if (table.providerId === 'sqlite' && /^sqlite_/i.test(table.name)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: "Monghoul does not generate data in SQLite's own tables."
    });
  }
  return table;
}

/** The review's subject: the table and the turned-on columns (the import's). */
function subjectOf(locator: BrowseLocator, columns: readonly string[]) {
  const table = JSON.stringify([
    browseDatabaseOf(locator),
    locator.providerId === 'postgresql' ? locator.schema : null,
    locator.name
  ]);
  const digest = createHash('sha256').update(JSON.stringify(columns)).digest('hex');
  return `generate:${table}:${digest}`;
}

const schemaOf = (locator: BrowseLocator) =>
  locator.providerId === 'postgresql' ? locator.schema : null;

/** The columns an INSERT names: the turned-on fields, in their order. */
const columnsOf = (fields: readonly SqlGenerateField[]) =>
  fields.filter((field) => field.node.enabled).map((field) => field.column);

/** What `describe` answers. */
export interface SqlGenerateDescription {
  table: SqlGenerateTable;
  /** The default tree: one field per column. */
  fields: SqlGenerateField[];
  /** The review's notes with the default tree: the CHECK count, a key that takes NULL. */
  notes: string[];
  /** The most rows one run writes. */
  maxRows: number;
}

export function createSqlTableGenerateRouter(deps: SqlTableGenerateRouterDeps) {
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
      throw new TRPCError({ code: 'FORBIDDEN', message: GENERATE_READ_ONLY_TEXT });
    }
    return { run, profile };
  }

  /** The import's table and the generation facts, joined; a refusal as the request's answer. */
  async function generationTable(
    writer: SqlTableWriter,
    connectionId: string,
    locator: BrowseLocator,
    sampleRows: number,
    signal?: AbortSignal
  ): Promise<{ described: SqlImportDescribed; table: SqlGenerateTable }> {
    const facts = writer.generationFacts;
    if (!facts) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: GENERATE_UNAVAILABLE_TEXT });
    }
    try {
      const described = await writer.describe(connectionId, locator, signal);
      const read = await facts.call(writer, connectionId, locator, { sampleRows }, signal);
      return { described, table: generateTableOf(writer.providerId, described.table, read) };
    } catch (error) {
      throw refusalOf(error);
    }
  }

  const checked = (table: SqlGenerateTable, fields: readonly SqlGenerateField[], count: number) => {
    const problem = generateProblem(table, fields, count);
    if (problem !== null) throw new TRPCError({ code: 'BAD_REQUEST', message: problem });
  };

  /** The review statement, planned with the draft's validator: writes pass. */
  async function planned(
    run: SqlRun,
    writer: SqlTableWriter,
    locator: BrowseLocator,
    described: SqlImportDescribed,
    columns: readonly string[]
  ): Promise<SqlRunPlan> {
    const text = writer.reviewStatement(locator, described, columns, 'insert');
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

  return router({
    /** The table, its facts and the default fields. Nothing is written. */
    describe: procedure
      .input(z.object({ connectionId: z.string().min(1), locator: z.unknown() }))
      .mutation(async (req): Promise<SqlGenerateDescription> => {
        const locator = generatableOf(req.input.locator);
        const { handler: writer, profile } = await entryOf(
          req.input.connectionId,
          locator.providerId
        );
        const { table } = await generationTable(
          writer,
          profile.id,
          locator,
          GENERATE_PREVIEW_PARENT_ROWS,
          req.signal
        );
        const fields = defaultFieldsOf(table);
        return { table, fields, notes: generateNotes(table, fields), maxRows: GENERATE_MAX_ROWS };
      }),

    /** Up to 5 rows as text cells, regenerated each time. Nothing is written. */
    preview: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          fields: fieldsInput,
          count: z.number().int().min(1).max(GENERATE_PREVIEW_MAX_ROWS).default(2)
        })
      )
      .mutation(async (req) => {
        const { input } = req;
        const locator = generatableOf(input.locator);
        const { handler: writer, profile } = await entryOf(input.connectionId, locator.providerId);
        const { table } = await generationTable(
          writer,
          profile.id,
          locator,
          GENERATE_PREVIEW_PARENT_ROWS,
          req.signal
        );
        const fields = input.fields as SqlGenerateField[];
        checked(table, fields, input.count);
        const generator = await createSqlRowGenerator({ table, fields });
        const rows = [...generator.rows(input.count)].map((row) => row.cells.map(cellText));
        return { columns: generator.columns, rows };
      }),

    /** The review MongoDB's confirm shows, with its token. Nothing runs. */
    prepare: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          fields: fieldsInput,
          count: z.number().int().min(1).max(GENERATE_MAX_ROWS),
          /** The window's fingerprint: a table that changed is refused before the confirm. */
          fingerprint: z.string().min(1).optional()
        })
      )
      .mutation(async (req): Promise<SqlWriteReview> => {
        const { input } = req;
        const locator = generatableOf(input.locator);
        const { handler: writer } = await entryOf(input.connectionId, locator.providerId);
        const { run, profile } = await writable(input.connectionId, locator.providerId);
        const { described, table } = await generationTable(
          writer,
          profile.id,
          locator,
          GENERATE_PREVIEW_PARENT_ROWS,
          req.signal
        );
        if (input.fingerprint !== undefined && table.fingerprint !== input.fingerprint) {
          throw new TRPCError({ code: 'CONFLICT', message: GENERATE_TABLE_CHANGED_TEXT });
        }
        const fields = input.fields as SqlGenerateField[];
        const { count } = input;
        checked(table, fields, count);
        const columns = columnsOf(fields);
        const plan = await planned(run, writer, locator, described, columns);
        if (!deps.writeReviews) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: ACTION_UNAVAILABLE_TEXT });
        }
        const target = { database: browseDatabaseOf(locator), schema: schemaOf(locator) };
        const { token, expiresAt } = deps.writeReviews.prepare(
          actionBindingOf(subjectOf(locator, columns), plan, target, profile)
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

    /**
     * The generation, with the token `prepare` issued; it answers the rows it writes at once
     * and runs on.
     */
    start: procedure
      .input(
        z.object({
          connectionId: z.string().min(1),
          locator: z.unknown(),
          operationId: z.string().min(1).max(200),
          fields: fieldsInput,
          count: z.number().int().min(1).max(GENERATE_MAX_ROWS),
          /** The preview's fingerprint: a table that changed since is refused. */
          fingerprint: z.string().min(1),
          writeReviewToken: z.string().uuid()
        })
      )
      .mutation(async (req): Promise<{ count: number }> => {
        const { input } = req;
        const locator = generatableOf(input.locator);
        const { handler: writer, profile: profileRef } = await entryOf(
          input.connectionId,
          locator.providerId
        );
        const { run, profile } = await writable(input.connectionId, locator.providerId);
        const { described, table } = await generationTable(
          writer,
          profile.id,
          locator,
          GENERATE_PARENT_SAMPLE_ROWS,
          req.signal
        );
        if (table.fingerprint !== input.fingerprint) {
          throw new TRPCError({ code: 'CONFLICT', message: GENERATE_TABLE_CHANGED_TEXT });
        }
        const fields = input.fields as SqlGenerateField[];
        const { count } = input;
        checked(table, fields, count);
        const columns = columnsOf(fields);
        const plan = await planned(run, writer, locator, described, columns);
        try {
          requireWriteReview(
            deps.writeReviews,
            input.writeReviewToken,
            actionBindingOf(
              subjectOf(locator, columns),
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
        startTableGenerate(deps, writer, {
          profile,
          profileRef,
          locator,
          described,
          table,
          fields,
          count,
          operationId: input.operationId
        });
        return { count };
      })
  });
}
