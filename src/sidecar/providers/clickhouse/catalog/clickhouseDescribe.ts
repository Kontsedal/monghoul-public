/**
 * The details of a ClickHouse object: the engine, the keys, the rows and bytes, the columns with
 * their default kind, codec, comment and key marks, the skip indexes, the projections, a
 * dictionary's state, and the definition cut at 1 MiB.
 *
 * The object and its columns come from `system.tables` and `system.columns`, which every user
 * reads for the objects it may see. The skip indexes, the projections and the dictionaries need a
 * grant many users lack: a refused one is a section with its reason, and the rest still shows,
 * as PostgreSQL's details do. The server writes a dictionary source's password as `[HIDDEN]`.
 */
import type {
  ClickhouseColumnDescription,
  ClickhouseDefaultKind,
  ClickhouseObjectDescription,
  ClickhouseSection
} from '@shared/providers/clickhouse/clickhouseCatalog';
import {
  type ClickhouseLocator,
  type ClickhouseObjectKind,
  kindOfEngine
} from '@shared/providers/clickhouse/clickhouseLocator';
import {
  clickhouseBrowseSql,
  unquoteClickhouseIdentifier
} from '@shared/providers/clickhouse/clickhouseQuote';
import { CatalogParentError } from '../../providerUnavailable';
import type { ClickhouseContexts, ClickhouseTarget } from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import { keywordOf, lexClickhouse } from '../statements/clickhouseTokens';
import { type CatalogValues, readCatalog } from './clickhouseCatalogSql';

/** The most source tables or reading views the details list. */
const FLOW_LIMIT = 100;

/** A name pair as the details show it. */
const qualified = (database: string, name: string) => `${database}.${name}`;

/**
 * The table a materialized view writes, read from the CREATE text by tokens: its `TO [db.]table`
 * with a quoted name's escapes read, `inner` for a view that keeps its rows in its own inner table
 * (no `TO`, or `TO INNER UUID '...'`), and null when the text does not read.
 */
export function materializedViewTarget(
  createQuery: string,
  database: string
): { table: string } | 'inner' | null {
  const lexed = lexClickhouse(createQuery);
  if (!lexed.ok) return null;
  const tokens = lexed.tokens;
  const nameOf = (i: number) => {
    const token = tokens[i];
    return token?.kind === 'word' || token?.kind === 'quoted'
      ? unquoteClickhouseIdentifier(token.text)
      : null;
  };
  // The view's own name comes first, and can be `to`: the search starts after it.
  let from = tokens.findIndex((token) => keywordOf(token) === 'VIEW');
  if (from === -1) return null;
  from += 1;
  if (keywordOf(tokens[from]) === 'IF') from += 3;
  if (nameOf(from) === null) return null;
  from += tokens[from + 1]?.kind === 'symbol' && tokens[from + 1]?.text === '.' ? 3 : 1;
  for (let i = from; i < tokens.length; i++) {
    const word = keywordOf(tokens[i]);
    // The column list or the SELECT comes after the target: no TO there is the view's own.
    if (word === 'AS' || tokens[i]?.kind === 'open') return 'inner';
    if (word !== 'TO') continue;
    if (keywordOf(tokens[i + 1]) === 'INNER' && keywordOf(tokens[i + 2]) === 'UUID') return 'inner';
    const first = nameOf(i + 1);
    if (first === null) return null;
    if (tokens[i + 2]?.kind === 'symbol' && tokens[i + 2]?.text === '.') {
      const second = nameOf(i + 3);
      return second === null ? null : { table: qualified(first, second) };
    }
    return { table: qualified(database, first) };
  }
  return null;
}

/**
 * The names of a flow list's rows (a database and a name each), at most `FLOW_LIMIT`, and whether
 * there were more. A name that is not UTF-8 or holds a NUL is left out, as the catalog leaves it
 * out: its text would name another object.
 */
export function flowNames(rows: CatalogValues[]): { names: string[]; cut: boolean } {
  const names: string[] = [];
  for (const { values } of rows.slice(0, FLOW_LIMIT)) {
    const [database, name] = values;
    if (typeof database !== 'string' || typeof name !== 'string') continue;
    if (database.includes('\u0000') || name.includes('\u0000')) continue;
    names.push(qualified(database, name));
  }
  return { names, cut: rows.length > FLOW_LIMIT };
}

/** The longest definition the details carry, in UTF-8 bytes. */
export const CH_DEFINITION_CAP_BYTES = 1024 * 1024;

const DEFAULT_KINDS = new Set(['DEFAULT', 'MATERIALIZED', 'ALIAS', 'EPHEMERAL']);

/** `text` cut at `cap` UTF-8 bytes, never inside a character. */
export function cutUtf8(text: string, cap: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= cap) return { text, truncated: false };
  let end = cap;
  // A continuation byte is 10xxxxxx: step back to the start of the character it belongs to.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), truncated: true };
}

/** A section's rows, or its reason when the user may not read its table. */
async function section<T>(table: string, read: () => Promise<T[]>): Promise<ClickhouseSection<T>> {
  try {
    return { state: 'available', rows: await read() };
  } catch (error) {
    if (error instanceof ClickhouseServerError && error.code === CLICKHOUSE_CODES.ACCESS_DENIED) {
      return {
        state: 'unavailable',
        reason: `The connection's user may not read ${table}.`
      };
    }
    throw error;
  }
}

const text = (row: CatalogValues, at: number): string => row.shown[at] ?? '';

export async function describeObject(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>,
  observedAt: number,
  signal: AbortSignal | undefined
): Promise<ClickhouseObjectDescription> {
  const params = { db: locator.database, name: locator.name };
  const read = (query: string) => readCatalog(contexts, target, query, params, signal);
  const [object] = await read(
    `SELECT engine, engine_full, comment, partition_key, sorting_key, primary_key, sampling_key,
       toString(total_rows), toString(total_bytes), create_table_query
     FROM system.tables WHERE database = {db:String} AND name = {name:String} AND is_temporary = 0`
  );
  // Gone, or now an object of another kind: the details of this locator are not found.
  if (!object || kindOfEngine(text(object, 0)) !== locator.kind) {
    throw new CatalogParentError('missing', 'object');
  }
  const columnRows = await read(
    `SELECT name, type, position, default_kind, default_expression, compression_codec, comment,
       is_in_partition_key, is_in_sorting_key, is_in_primary_key, is_in_sampling_key
     FROM system.columns WHERE database = {db:String} AND table = {name:String} ORDER BY position`
  );
  const columns: ClickhouseColumnDescription[] = columnRows.map((row) => {
    const keys: ClickhouseColumnDescription['keys'] = [];
    if (row.values[7] === '1') keys.push('partition');
    if (row.values[8] === '1') keys.push('sorting');
    if (row.values[9] === '1') keys.push('primary');
    if (row.values[10] === '1') keys.push('sampling');
    const defaultKind = text(row, 3);
    return {
      name: text(row, 0),
      type: text(row, 1),
      position: Number(row.values[2] ?? 0),
      defaultKind: (DEFAULT_KINDS.has(defaultKind) ? defaultKind : '') as ClickhouseDefaultKind,
      defaultExpression: text(row, 4),
      codec: text(row, 5),
      comment: text(row, 6),
      keys
    };
  });
  const skipIndexes = await section('system.data_skipping_indices', async () =>
    (
      await read(
        `SELECT name, type_full, expr, toString(granularity) FROM system.data_skipping_indices
         WHERE database = {db:String} AND table = {name:String} ORDER BY name`
      )
    ).map((row) => ({
      name: text(row, 0),
      type: text(row, 1),
      expression: text(row, 2),
      granularity: text(row, 3)
    }))
  );
  const projections = await section('system.projections', async () =>
    (
      await read(
        `SELECT name, type, query FROM system.projections
         WHERE database = {db:String} AND table = {name:String} ORDER BY name`
      )
    ).map((row) => ({ name: text(row, 0), type: text(row, 1), query: text(row, 2) }))
  );
  const dictionary =
    locator.kind === 'dictionary'
      ? await section('system.dictionaries', async () =>
          (
            await read(
              `SELECT toString(status), type, source, toString(element_count),
                 toString(bytes_allocated), last_exception
               FROM system.dictionaries WHERE database = {db:String} AND name = {name:String}`
            )
          ).map((row) => ({
            status: text(row, 0),
            layout: text(row, 1),
            source: text(row, 2),
            elementCount: text(row, 3),
            bytesAllocated: text(row, 4),
            lastException: text(row, 5)
          }))
        )
      : null;
  // Where the rows flow: the server keeps each table's materialized views in its
  // `dependencies_*`, so a view's sources are the tables that name it. Each list reads one name
  // more than it shows, so a cut list says so.
  const readBy = flowNames(
    await read(
      `SELECT d, t FROM system.tables
         ARRAY JOIN dependencies_database AS d, dependencies_table AS t
       WHERE database = {db:String} AND name = {name:String}
       ORDER BY d, t LIMIT ${FLOW_LIMIT + 1}`
    )
  );
  let readsFrom = { names: [] as string[], cut: false };
  let writes: ReturnType<typeof materializedViewTarget> = null;
  if (locator.kind === 'materialized-view') {
    readsFrom = flowNames(
      await read(
        `SELECT database, name FROM system.tables
         WHERE arrayExists((d, t) -> d = {db:String} AND t = {name:String},
           dependencies_database, dependencies_table)
         ORDER BY database, name LIMIT ${FLOW_LIMIT + 1}`
      )
    );
    writes = materializedViewTarget(text(object, 9), locator.database);
  }
  const flow =
    readsFrom.names.length > 0 || writes !== null || readBy.names.length > 0
      ? {
          readsFrom: readsFrom.names,
          ...(readsFrom.cut ? { readsFromCut: true as const } : {}),
          writesTo: writes !== null && writes !== 'inner' ? writes.table : null,
          ...(writes === 'inner' ? { ownInnerTable: true as const } : {}),
          readBy: readBy.names,
          ...(readBy.cut ? { readByCut: true as const } : {})
        }
      : undefined;
  return {
    providerId: 'clickhouse',
    locator,
    kind: locator.kind,
    observedAt,
    engine: text(object, 0),
    engineFull: text(object, 1),
    comment: text(object, 2),
    keys: {
      partition: text(object, 3),
      sorting: text(object, 4),
      primary: text(object, 5),
      sampling: text(object, 6)
    },
    totalRows: object.values[7] ?? null,
    totalBytes: object.values[8] ?? null,
    columns,
    skipIndexes,
    projections,
    dictionary,
    definition: cutUtf8(text(object, 9), CH_DEFINITION_CAP_BYTES),
    browse: { sql: clickhouseBrowseSql(locator) },
    ...(flow ? { flow } : {})
  };
}
