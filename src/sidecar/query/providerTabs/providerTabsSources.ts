/**
 * A SQL result's source tables: Open table names the one relation a result comes from, and the
 * lookups name the table and column of each result column. Both read the result by its operation
 * and ask the engine's adapter: PostgreSQL's `relations` resolve the source OIDs the server sent;
 * ClickHouse's `textSources` read them from the part of the tab's text that ran, only while that
 * text is unchanged. Open table is PostgreSQL's only.
 */
import { nodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import { sourceRelationOid, tabularOf } from '@shared/providers/sql/sqlResult';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { requireProviderFeature } from '../../providers/providerRegistry';
import { ProviderCapabilityError } from '../../providers/providerUnavailable';
import type { SqlProviderAdapter, SqlResultRelations } from '../../providers/sql/run/sqlProviders';
import { procedure } from '../../trpc';
import { catalogError, type ProviderTabGuards } from './providerTabsShared';

/** Open table of a draft's result: the result is named by its operation. */
const sourceRelationInput = z.strictObject({
  tabId: z.string().min(1),
  operationId: z.string().min(1)
});

/** The refusal of a result that a later run replaced. */
const SOURCE_RESULT_CHANGED_TEXT =
  'The result changed: the query ran again. Open the table from the new result.';

/** The refusal of a result whose columns do not all come from one table. */
const NO_SOURCE_TABLE_TEXT = 'The result does not come from one table.';

/** The refusal of a table OID the database no longer has. */
const SOURCE_TABLE_GONE_TEXT = 'The table of this result is not in the database now.';

/**
 * Whether the statement of a result reads a source's relation more than once: the engine reads the
 * text that ran. A result whose text changed since, or that names no statement, cannot tell, so
 * each source counts as read more than once.
 */
async function readMoreThanOnce(
  relations: SqlResultRelations,
  read: {
    tab: { requestRevision: number; request: { text: string } };
    result: {
      requestRevision?: number;
      statement?: { sourceStartUtf16: number; sourceEndUtf16: number };
    };
  },
  found: readonly { schema: string; name: string }[]
): Promise<(source: { schema: string; name: string }) => boolean> {
  if (!relations.readMoreThanOnce) return () => false;
  const { statement, requestRevision } = read.result;
  if (requestRevision !== read.tab.requestRevision || !statement) return () => true;
  const indexes = await relations.readMoreThanOnce(
    read.tab.request.text.slice(statement.sourceStartUtf16, statement.sourceEndUtf16),
    found
  );
  if (indexes === null) return () => true;
  const twice = new Set([...indexes].map((index) => found[index]));
  return (source) => twice.has(source as (typeof found)[number]);
}

export function providerTabSourceProcedures(guards: ProviderTabGuards) {
  /** The tab, its engine and its result of this operation. */
  async function resultOf(input: { tabId: string; operationId: string }) {
    const { tab, adapter } = await guards.writableTab(input.tabId);
    const engine = adapter as SqlProviderAdapter;
    requireProviderFeature(guards.registry, tab.connectionId, engine.providerId, 'catalog');
    const result = tab.result;
    if (!result || 'unavailable' in result || result.operationId !== input.operationId) {
      throw new TRPCError({ code: 'CONFLICT', message: SOURCE_RESULT_CHANGED_TEXT });
    }
    return { tab, engine, result, columns: tabularOf(result)?.columns ?? [] };
  }

  /** The tab, its result of this operation, and the engine's source tables. */
  async function sourcesOf(input: { tabId: string; operationId: string }) {
    const { tab, engine, columns } = await resultOf(input);
    const relations: SqlResultRelations | undefined = engine.relations;
    if (!relations) {
      throw new ProviderCapabilityError(tab.connectionId, engine.providerId, 'catalog');
    }
    return { tab, relations, columns };
  }

  return {
    /**
     * Open table: the one relation the draft's result comes from. The sidecar
     * reads the result by its operation and never takes columns from the window; it resolves the
     * columns' table OID in the run's database with one catalog read. The window then opens the
     * relation's Browse draft, which runs nothing. A target change clears the result, so
     * the request's database is the run's database.
     */
    sourceRelation: procedure
      .input(sourceRelationInput)
      .query(async ({ input, signal }): Promise<PostgresqlRelationLocator> => {
        const { tab, relations, columns } = await sourcesOf(input);
        const relationOid = sourceRelationOid(columns);
        if (relationOid === undefined) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: NO_SOURCE_TABLE_TEXT });
        }
        let relation: PostgresqlRelationLocator | null;
        try {
          relation = await relations.relationOf(
            tab.connectionId,
            tab.request.database,
            relationOid,
            signal
          );
        } catch (error) {
          catalogError(error);
        }
        if (!relation) throw new TRPCError({ code: 'NOT_FOUND', message: SOURCE_TABLE_GONE_TEXT });
        return relation;
      }),

    /**
     * The table and column of each result column: the map's node key of the
     * column's relation and the column's name, by the result's column ID. The sidecar reads the
     * result by its operation and resolves the sources the server sent with one catalog read. A
     * computed column, and a column of a relation the database no longer has, are left out. The
     * window links a cell by them to the row its foreign key names.
     *
     * `repeated` marks a column of a relation that the statement reads more than once, or of a
     * statement whose reads cannot be told apart: the server names no alias, so a key of more
     * columns could pair values of two rows.
     */
    resultSources: procedure
      .input(sourceRelationInput)
      .query(
        async ({
          input,
          signal
        }): Promise<Record<string, { collection: string; column: string; repeated?: true }>> => {
          const read = await resultOf(input);
          if (read.engine.textSources) {
            // The text tells the sources only while it is the text that ran: an edit since makes
            // the result an earlier one, with no links. Only the statement the run sent
            // counts, not the whole text, and a result that does not name it has none.
            const { statement, requestRevision } = read.result;
            if (requestRevision !== read.tab.requestRevision || !statement) return {};
            return read.engine.textSources({
              database: read.tab.request.database,
              text: read.tab.request.text.slice(
                statement.sourceStartUtf16,
                statement.sourceEndUtf16
              ),
              columns: read.columns.map((column) => ({ id: column.id, name: column.name }))
            });
          }
          const { tab, relations, columns } = await sourcesOf(input);
          const pairOf = (source: { relationOid: string; attributeNumber: number }) =>
            `${source.relationOid}:${source.attributeNumber}`;
          const pairs = new Map<string, { relationOid: string; attributeNumber: number }>();
          for (const column of columns) {
            if (column.source) pairs.set(pairOf(column.source), column.source);
          }
          if (pairs.size === 0) return {};
          let found: Awaited<ReturnType<SqlResultRelations['resultSources']>> = [];
          try {
            found = await relations.resultSources(
              tab.connectionId,
              tab.request.database,
              [...pairs.values()],
              signal
            );
          } catch (error) {
            catalogError(error);
          }
          const byPair = new Map(found.map((source) => [pairOf(source), source]));
          const repeated = await readMoreThanOnce(relations, read, found);
          const out: Record<string, { collection: string; column: string; repeated?: true }> = {};
          for (const column of columns) {
            const source = column.source && byPair.get(pairOf(column.source));
            if (source) {
              out[column.id] = {
                collection: nodeKey(source.schema, source.name),
                column: source.column,
                ...(repeated(source) ? { repeated: true as const } : {})
              };
            }
          }
          return out;
        }
      )
  };
}
