/**
 * A SQL result's reference links: MongoDB's links (`resultViewer.references.ts`) with the SQL
 * adapter. When a result may have a column from one table, the sidecar names each such column's map
 * node and column once (`providerTabs.resultSources`): PostgreSQL's from the source the server
 * sent, ClickHouse's and SQLite's from the text that ran. The links follow the map's lines. A
 * result of a new run asks again; an answer for an older run is dropped, and a refused one leaves
 * the result with no links. Open and Find references write a draft in the result's engine.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { openSqlDraft } from '@renderer/features/databaseMap/databaseMap.sql';
import { createReferenceLinks, OPENED_SQL_LIMIT } from '@renderer/results/resultViewer.references';
import { endColumns, type RelationshipEnd } from '@shared/databaseMap/databaseMap';
import { clickhouseRowsWhereSql } from '@shared/providers/clickhouse/clickhouseMapKey';
import { parseNodeKey, rowsWhereSql } from '@shared/providers/postgresql/postgresqlMapKey';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { sqliteRowsWhereSql } from '@shared/providers/sqlite/sqliteQuote';

type Sources = ReadonlyMap<string, { collection: string; column: string; repeated?: true }>;

const NO_SOURCES: Sources = new Map();

export function createProviderReferences(
  ctx: Ctx,
  inputs: {
    tabId: string;
    connectionId: ReadSignal<string | undefined>;
    /** The database the result was read from. */
    database: ReadSignal<string | undefined>;
    /** The result the links act on: a read with rows. */
    result: ReadSignal<SqlResult | null>;
    /** The draft's engine: PostgreSQL's when absent. */
    providerId?: ReadSignal<string | undefined>;
    /** The result is a `Previous result`: the text changed since it ran, or an edit is pending. */
    previous?: ReadSignal<boolean>;
  }
) {
  const engineOf = (providerId: string | undefined) =>
    providerId === 'clickhouse' || providerId === 'sqlite' ? providerId : 'postgresql';
  const engine = () => engineOf(inputs.providerId?.peek());
  const sources = signal<Sources>(NO_SOURCES);
  /**
   * The operation of a result that may have sourced columns; one ask for each. A ClickHouse or
   * SQLite result names no source, so any read with columns asks: the sidecar reads the text. Its
   * links hold only while that text is the one that ran: when the result becomes a previous one,
   * the links go, and an answer still on the way is dropped.
   */
  const sourcedOperation = computed(() => {
    const result = inputs.result.value;
    const columns = result ? tabularOf(result)?.columns : undefined;
    if (!result || !columns || columns.length === 0) return undefined;
    if (engineOf(inputs.providerId?.value) !== 'postgresql') {
      return inputs.previous?.value ? undefined : result.operationId;
    }
    return columns.some((column) => column.source) ? result.operationId : undefined;
  });

  /** The rows of a line's end that hold the values, in the result's engine. */
  function rowsDraft(end: RelationshipEnd, values: readonly string[]) {
    if (engine() === 'clickhouse') {
      const dbName = inputs.database.peek();
      const text = dbName
        ? clickhouseRowsWhereSql(dbName, end.collection, endColumns(end), values, OPENED_SQL_LIMIT)
        : null;
      return text ? { title: end.collection, schema: null, text } : null;
    }
    // A SQLite node key is the table's name in the file's one database, `main`.
    if (engine() === 'sqlite') {
      const text = sqliteRowsWhereSql(end.collection, endColumns(end), values, OPENED_SQL_LIMIT);
      return text ? { title: end.collection, schema: null, text } : null;
    }
    const relation = parseNodeKey(end.collection);
    const text = rowsWhereSql(end.collection, endColumns(end), [...values], OPENED_SQL_LIMIT);
    return relation && text ? { title: relation.name, schema: relation.schema, text } : null;
  }
  let asked = 0;
  ctx.effect(() => {
    const operationId = sourcedOperation.value;
    const mine = ++asked;
    if (sources.peek().size > 0) sources.set(NO_SOURCES);
    if (operationId === undefined) return;
    ctx.deps.trpc.providerTabs.resultSources
      .query({ tabId: inputs.tabId, operationId })
      .then((answer) => {
        if (mine === asked) sources.set(new Map(Object.entries(answer)));
      })
      .catch(() => {
        // A result whose sources cannot be read has no links; it stays a result.
      });
  });

  return createReferenceLinks(ctx, {
    connectionId: inputs.connectionId,
    dbName: inputs.database,
    collectionName: computed(() => undefined),
    tabId: () => inputs.tabId,
    sql: {
      sources,
      rowsDraft,
      openDraft: (title, schema, text) => {
        const connectionId = inputs.connectionId.peek();
        const dbName = inputs.database.peek();
        if (connectionId && dbName) {
          void openSqlDraft(
            ctx.deps,
            { connectionId, dbName, providerId: engine() },
            schema,
            title,
            text
          );
        }
      }
    }
  });
}
