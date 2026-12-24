/**
 * PostgreSQL's writer of an Import into Table: the engine half of the
 * import route (`dataTransfer/import/sqlTableImportRouter.ts`).
 *
 * - `describe` reads the live catalog on a metadata client, in a read-only transaction: the table's
 *   OID by its schema and name, then the grid's catalog read (`readEditCatalog`): each attribute's
 *   type, NOT NULL, default, identity, generated and INSERT privilege, the primary key and the
 *   fingerprint. A view, a materialized view, a foreign table and a table with rewrite
 *   rules are refused. A deferrable primary key turns Upsert off.
 * - `writeBatch` checks each value with the grid's codec and an upsert's repeated key before it
 *   sends anything, stores the batch's body and runs it through the coordinator as kind
 *   `table-import-batch` (`postgresqlImportExecutor.ts`), owned by the import's operation and with
 *   no log row of its own. It never throws.
 * - `generationFacts` reads what Generate Data needs beside `describe`
 *   (`postgresqlGenerateFacts.ts`) on a metadata client, in a read-only transaction.
 * - `afterImport` sends what a write changes once: the snapshots of the database end and every
 *   window hears `providerData:changed`. TRUNCATE changes the rows, not the catalog's
 *   facts, so it is a data change too.
 */
import { createHash } from 'node:crypto';
import type { WriteStrategy } from '@shared/dataTransfer';
import type { PostgresqlImportBatchRequest } from '@shared/providers/postgresql/postgresqlRequest';
import type { BrowseLocator, PostgresqlRelationLocator } from '@shared/providers/providerTab';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  DEFERRABLE_KEY_UPSERT_TEXT,
  IMPORT_TABLE_GONE_TEXT,
  IMPORT_TABLE_ONLY_TEXT,
  IMPORT_TABLE_RULES_TEXT
} from '@shared/providers/sql/sqlTableImport';
import type { CoordinatedOutcome } from '../../run/queryRunCoordinator';
import type { QueryRunInput } from '../../run/queryRunTypes';
import type { SqlRunProfile } from '../../sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlImportBatchOutcome,
  SqlImportDescribed,
  SqlTableWriter
} from '../../sql/transfer/sqlTableWriter';
import type { PostgresqlContexts, PostgresqlTarget } from '../client/postgresqlContexts';
import type { PostgresqlRunProfile } from '../run/postgresqlExecutor';
import { readEditCatalog } from '../writes/postgresqlEditCapture';
import { readGenerationFacts } from './postgresqlGenerateFacts';
import type { PostgresqlImportBatches } from './postgresqlImportExecutor';
import {
  importBody,
  importColumnsOf,
  importParameters,
  importStatement,
  type PgImportEngine,
  reviewStatementOf
} from './postgresqlImportStatements';

/** The relation of a schema and a name, and its kind. */
const RELATION_OID_SQL = `SELECT c.oid::text AS oid, c.relkind::text AS kind
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2`;

/** The plain and the partitioned table: the kinds an import writes. */
const TABLE_KINDS = new Set(['r', 'p']);

/** A batch gets at least this long, also on a profile with a short query time limit. */
const BATCH_TIME_MS = 60_000;

export interface PostgresqlTableWriterDeps {
  contexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  targetOf(connectionId: string): Promise<PostgresqlTarget>;
  batches: PostgresqlImportBatches;
  /** The coordinator's run of one batch. */
  run(
    input: QueryRunInput<PostgresqlImportBatchRequest, object, PostgresqlRunProfile>
  ): Promise<CoordinatedOutcome<SqlResult>>;
  /** What a committed PostgreSQL write changes: the snapshots, the windows, the catalog. */
  afterWrite(
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ): void;
}

const relationOf = (locator: BrowseLocator) => locator as PostgresqlRelationLocator;

function batchOutcome(outcome: CoordinatedOutcome<SqlResult>, rows: number): SqlImportBatchOutcome {
  if (outcome.state === 'rejected') {
    return {
      status: 'failed',
      code: outcome.result.error?.code ?? 'REJECTED',
      message: outcome.message
    };
  }
  const { result } = outcome;
  if (outcome.status === 'unknown' || result.writeOutcome === 'unknown') {
    return {
      status: 'unknown',
      message: result.error?.message ?? 'No answer said whether the batch was saved.'
    };
  }
  if (outcome.status === 'success') {
    const affected = Number(result.affectedRows ?? rows);
    return { status: 'committed', rows: Number.isSafeInteger(affected) ? affected : rows };
  }
  if (outcome.status === 'cancelled') return { status: 'cancelled' };
  const error = result.error;
  return {
    status: 'failed',
    code: error?.sqlState ?? error?.code ?? 'QUERY_FAILED',
    message: error?.message ?? 'The batch failed.',
    ...(typeof error?.changeIndex === 'number' ? { rowIndex: error.changeIndex } : {})
  };
}

export function postgresqlTableWriter(deps: PostgresqlTableWriterDeps): SqlTableWriter {
  return {
    providerId: POSTGRESQL_PROVIDER_ID,

    async describe(connectionId, locator, signal): Promise<SqlImportDescribed> {
      const { database, schema, name } = relationOf(locator);
      const target = await deps.targetOf(connectionId);
      let deferrableKey = false;
      const engine = await deps.contexts.withMetadataClient(
        target,
        database,
        signal,
        async (client): Promise<PgImportEngine> => {
          const found = (
            await client.query<{ oid: string; kind: string }>(RELATION_OID_SQL, [schema, name])
          ).rows[0];
          if (!found) throw new Error(IMPORT_TABLE_GONE_TEXT);
          if (!TABLE_KINDS.has(found.kind)) throw new Error(IMPORT_TABLE_ONLY_TEXT);
          const catalog = await readEditCatalog(client, found.oid);
          if (!catalog) throw new Error(IMPORT_TABLE_GONE_TEXT);
          // An INSERT rule can write the rows to another table, and ON CONFLICT refuses a table
          // with rules. The grid edit refuses such a table too.
          if (catalog.relation.has_rules) throw new Error(IMPORT_TABLE_RULES_TEXT);
          deferrableKey = catalog.key.deferrable;
          const nameOf = new Map(catalog.attributes.map((a) => [a.attnum, a.name]));
          return {
            relationOid: found.oid,
            schema,
            name,
            relkind: found.kind,
            attributes: catalog.attributes.map((a) => ({
              attnum: a.attnum,
              name: a.name,
              // The cast is the type with no modifier; the window shows the full type.
              type: a.cast_type,
              keyType: a.type,
              displayType: a.type,
              typeOid: Number(a.type_oid),
              typtype: a.typtype,
              typcategory: a.typcategory,
              typnamespace: Number(a.typnamespace),
              notNull: a.not_null,
              hasDefault: a.has_default,
              identity: a.identity,
              generated: a.generated,
              // With no INSERT privilege on the table, no column takes a value.
              canInsert: a.can_insert && catalog.relation.can_insert
            })),
            key: catalog.key.attnums.flatMap((attnum) => nameOf.get(attnum) ?? []),
            fingerprint: catalog.fingerprint
          };
        }
      );
      return {
        table: {
          columns: importColumnsOf(engine),
          primaryKey: engine.key,
          fingerprint: engine.fingerprint,
          // ON CONFLICT takes no deferrable key, so every upsert batch would fail.
          ...(deferrableKey ? { upsertDisabled: DEFERRABLE_KEY_UPSERT_TEXT } : {})
        },
        engine
      };
    },

    reviewStatement(_locator, described, columns, strategy: WriteStrategy) {
      return reviewStatementOf(described.engine as PgImportEngine, columns, strategy);
    },

    async writeBatch(batch: SqlImportBatch): Promise<SqlImportBatchOutcome> {
      const engine = batch.described.engine as PgImportEngine;
      const { database } = relationOf(batch.locator);
      const parameters = importParameters(engine, batch.columns, batch.rows, batch.strategy);
      if (!parameters.ok) {
        return {
          status: 'refused',
          rowIndex: parameters.rowIndex,
          message:
            parameters.repeats === undefined
              ? parameters.message
              : `${parameters.message} (row ${parameters.repeats + 1} of the batch)`
        };
      }
      const rows = batch.rows.length;
      // The receipt keeps one row's shape: the batch's full text holds a tuple per row.
      const shape = `${importStatement(engine, batch.columns, 1, batch.strategy)} -- ${rows} rows`;
      const digest = createHash('sha256')
        .update(importStatement(engine, batch.columns, rows, batch.strategy))
        .update('\u0000')
        .update(JSON.stringify(parameters.values))
        .digest('hex');
      const batchId = batch.operationId;
      deps.batches.put(batchId, {
        database,
        schema: engine.schema,
        name: engine.name,
        text: batch.clearFirst ? `TRUNCATE TABLE ...;\n${shape}` : shape,
        statementClass: batch.clearFirst ? 'ddl' : 'dml',
        body: importBody({
          engine,
          fingerprint: batch.described.table.fingerprint,
          columns: batch.columns,
          rows,
          values: parameters.values,
          strategy: batch.strategy,
          clearFirst: batch.clearFirst
        })
      });
      const profile = batch.profile as SqlRunProfile & PostgresqlRunProfile;
      try {
        const outcome = await deps.run({
          operationId: batch.operationId,
          profile,
          configRevision: profile.target.revision,
          request: {
            version: 1,
            providerId: POSTGRESQL_PROVIDER_ID,
            kind: 'table-import-batch',
            database,
            batchId,
            digest
          },
          origin: 'user',
          owner: { kind: 'job', operationId: batch.importId },
          authorization: { kind: 'user' },
          policy: {},
          executionOptions: {
            resultLimit: 1,
            timeoutMs: Math.max(profile.target.config.queryTimeoutMs, BATCH_TIME_MS)
          },
          publication: 'mutation-receipt',
          activity: 'none',
          // A batch keeps no outcome and no identity once it settles; its receipt answers a
          // repeat.
          ephemeral: true
        });
        return batchOutcome(outcome, rows);
      } catch (error) {
        return {
          status: 'failed',
          code:
            (error as { code?: unknown })?.code === undefined
              ? 'QUERY_FAILED'
              : String((error as { code: unknown }).code),
          message: error instanceof Error ? error.message : String(error)
        };
      } finally {
        deps.batches.delete(batchId);
      }
    },

    async generationFacts(connectionId, locator, options, signal) {
      const { database, schema, name } = relationOf(locator);
      const target = await deps.targetOf(connectionId);
      return deps.contexts.withMetadataClient(target, database, signal, async (client) => {
        const found = (
          await client.query<{ oid: string; kind: string }>(RELATION_OID_SQL, [schema, name])
        ).rows[0];
        if (!found) throw new Error(IMPORT_TABLE_GONE_TEXT);
        if (!TABLE_KINDS.has(found.kind)) throw new Error(IMPORT_TABLE_ONLY_TEXT);
        return readGenerationFacts(client, { oid: found.oid, schema, name }, options);
      });
    },

    afterImport(profile, locator, operationId) {
      const { database } = relationOf(locator);
      // A data change: the snapshots end and every window reads the table's rows again.
      deps.afterWrite({ profile: { id: profile.id }, request: { database } }, {
        operationId,
        statementClass: 'dml'
      } as SqlResult);
    }
  };
}
