/**
 * The ClickHouse catalog's SQL. Every value is a query parameter (`{name:String}`, `param_name` in
 * the URL), so no name reaches the text; a `readonly = 1` user may send them. Each read sends
 * `readonly = 2` and its time limit when the user may set them. Paging is keyset in byte order, as
 * SQLite's BINARY collation, so server and cache pages agree. A row whose name is not UTF-8 or
 * holds a NUL is not shown, but the reader still answers it (hex name), so paging never stops at
 * it.
 */
import { CH_SYSTEM_DATABASES } from '@shared/providers/clickhouse/clickhouseLimits';
import type { ClickhouseObjectKind } from '@shared/providers/clickhouse/clickhouseLocator';
import type {
  ClickhouseContexts,
  ClickhouseLease,
  ClickhouseTarget
} from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import { sendChecked } from '../client/clickhouseHttp';
import { killClickhouseQuery } from '../client/clickhouseKill';
import { type ClickhouseToken, readRows } from '../client/clickhouseRows';

/** The longest a catalog read runs, as PostgreSQL's metadata statements. */
const CATALOG_READ_LIMIT_MS = 30_000;

const FORMAT = 'JSONCompactEachRowWithNamesAndTypes';
const lenient = new TextDecoder('utf-8', { ignoreBOM: true });

/** A value of a catalog row: its text, or null; `undefined` for bytes that are not UTF-8. */
type Value = string | null | undefined;

function tokenValue(token: ClickhouseToken): Value {
  switch (token.t) {
    case 'null':
      return null;
    case 'bool':
      return token.value ? 'true' : 'false';
    case 'bytes':
      return undefined;
    default:
      return token.text;
  }
}

/** A value that is not UTF-8, read with replacement characters: for text that is shown only. */
function shownText(token: ClickhouseToken): string {
  return token.t === 'bytes' ? lenient.decode(token.bytes) : (tokenValue(token) ?? '');
}

/** ClickHouse's text of an `Array(String)` parameter. */
export function arrayParameter(values: readonly string[]): string {
  return `[${values.map((value) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`).join(',')}]`;
}

/**
 * The settings of a catalog read, when the user may set them: `readonly = 2`, the time limit, and
 * no secret in a definition even where the server would show it.
 */
export function catalogSettings(
  lease: Pick<ClickhouseLease, 'userReadonly'>,
  queryTimeoutMs: number
): Record<string, string | number> {
  if (lease.userReadonly === 1) return {};
  const seconds = Math.max(1, Math.ceil(Math.min(queryTimeoutMs, CATALOG_READ_LIMIT_MS) / 1000));
  // `throw`: a profile's `break` would end a read at its time limit with an answer that looks whole.
  return {
    readonly: 2,
    max_execution_time: seconds,
    timeout_overflow_mode: 'throw',
    format_display_secrets_in_show_and_select: 0
  };
}

/**
 * A read of the Database Map that a Stop must end on the server too.
 *
 * - `queryId`: the read's `query_id`. It asks the server to end the read when the request closes,
 *   and a Stop sends a KILL of that query as well (`killClickhouseQuery`).
 * - `rowLimit`: the most rows the server may read for it, with the time limit. A read that must
 *   stay in these bounds never runs without them: for a user who may set no setting, or whose
 *   profile refuses one, it throws `UnboundedReadError` and does not run.
 */
export interface MapReadOptions {
  queryId?: string;
  rowLimit?: number;
}

/** A read that must keep its row and time limits, for a user who cannot set them. */
export class UnboundedReadError extends Error {
  constructor() {
    super('This login cannot set a time or row limit, so the Scan does not read the values.');
    this.name = 'UnboundedReadError';
  }
}

/** The settings a map read adds to the catalog's, for a user who may set them. */
function mapReadSettings(options: MapReadOptions): Record<string, string | number> {
  return {
    ...(options.queryId ? { cancel_http_readonly_queries_on_client_close: 1 } : {}),
    ...(options.rowLimit === undefined
      ? {}
      : { max_rows_to_read: options.rowLimit, read_overflow_mode: 'throw' })
  };
}

/**
 * One read's rows, each value as its text, `shown` with the values as the user sees them. `bytes`
 * holds a value that is not UTF-8 by its index, on a row that has one, for the map's row read.
 */
export interface CatalogValues {
  values: Value[];
  shown: string[];
  bytes?: (Uint8Array | undefined)[];
}

/** Runs one catalog read on a lease of the profile's generation and answers its rows. */
export async function readCatalog(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  query: string,
  parameters: Readonly<Record<string, string | number>>,
  signal: AbortSignal | undefined
): Promise<CatalogValues[]> {
  return (await readCatalogTable(contexts, target, query, parameters, signal)).rows;
}

/**
 * `readCatalog` with the answer's head: the column names and their type texts, which a row read
 * of the map needs, and the map's own bounds (`MapReadOptions`).
 */
export async function readCatalogTable(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  query: string,
  parameters: Readonly<Record<string, string | number>>,
  signal: AbortSignal | undefined,
  options: MapReadOptions = {}
): Promise<{ names: string[]; types: string[]; rows: CatalogValues[] }> {
  const lease = await contexts.lease(target, signal);
  const bounded = options.rowLimit !== undefined;
  const { queryId } = options;
  // A Stop ends the request at once, and its KILL ends the query on the server.
  const onStop = () => {
    if (queryId) void killClickhouseQuery(lease.endpoint, queryId);
  };
  try {
    if (bounded && lease.userReadonly === 1) throw new UnboundedReadError();
    const params: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(parameters)) params[`param_${name}`] = value;
    const send = (settings: Record<string, string | number>) =>
      sendChecked(lease.endpoint, {
        query: `${query} FORMAT ${FORMAT}`,
        ...(queryId ? { queryId } : {}),
        settings: { ...settings, ...params },
        signal: lease.signal,
        headerTimeoutMs: Math.min(target.config.queryTimeoutMs, CATALOG_READ_LIMIT_MS) + 2_000
      });
    signal?.addEventListener('abort', onStop, { once: true });
    const settings = catalogSettings(lease, target.config.queryTimeoutMs);
    // A settings constraint of the user's profile refuses a setting: the read runs again with
    // none, and the server's own limits hold. A bounded read does not run then.
    const answer = await send(
      lease.userReadonly === 1 ? settings : { ...settings, ...mapReadSettings(options) }
    ).catch((error: unknown) => {
      if (
        error instanceof ClickhouseServerError &&
        error.code === CLICKHOUSE_CODES.SETTING_CONSTRAINT_VIOLATION
      ) {
        if (bounded) throw new UnboundedReadError();
        return send({});
      }
      throw error;
    });
    const rows: CatalogValues[] = [];
    let names: string[] = [];
    let types: string[] = [];
    for await (const item of readRows(answer.body, answer.exceptionTag)) {
      if (item.kind === 'head') {
        names = item.names;
        types = item.types;
      } else {
        const row: CatalogValues = {
          values: item.tokens.map(tokenValue),
          shown: item.tokens.map(shownText)
        };
        if (item.tokens.some((token) => token.t === 'bytes')) {
          row.bytes = item.tokens.map((token) => (token.t === 'bytes' ? token.bytes : undefined));
        }
        rows.push(row);
      }
    }
    return { names, types, rows };
  } finally {
    signal?.removeEventListener('abort', onStop);
    lease.release();
  }
}

/** The bytes of a name as the hex text `unhex()` reads: the keyset boundary of a read. */
export function hexOfName(name: string): string {
  return Buffer.from(name, 'utf8').toString('hex').toUpperCase();
}

/**
 * A database or object as the server listed it. `name` is null when the catalog cannot show it
 * (not UTF-8, or a NUL); `hex` is the name's bytes either way, for the next read's boundary.
 */
export interface ClickhouseCatalogRow {
  name: string | null;
  hex: string;
  kind: 'database' | ClickhouseObjectKind;
  engine: string;
  comment: string;
  totalRows: string | null;
  totalBytes: string | null;
}

/** The kind an engine gives, in SQL: `kindOfEngine`'s rule. */
const KIND_OF_ENGINE = `multiIf(engine = 'View', 'view', engine = 'MaterializedView', 'materialized-view', engine = 'Dictionary', 'dictionary', 'table')`;

/** A name the catalog can show: UTF-8 with no NUL. */
const shownName = (value: Value): string | null =>
  typeof value === 'string' && !value.includes('\u0000') ? value : null;

/**
 * The databases after the boundary (the bytes `afterHex`), in byte order. With no `showSystem`
 * the system databases are left out, but the profile's own database never is.
 */
export async function readDatabases(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  options: { showSystem: boolean; afterHex: string | null; limit: number },
  signal: AbortSignal | undefined
): Promise<ClickhouseCatalogRow[]> {
  const rows = await readCatalog(
    contexts,
    target,
    `SELECT name, hex(name), engine, comment FROM system.databases
     WHERE ({show:UInt8} = 1 OR name NOT IN {system:Array(String)} OR name = {own:String})
       AND ({first:UInt8} = 1 OR name > unhex({after:String}))
     ORDER BY name LIMIT {limit:UInt32}`,
    {
      show: options.showSystem ? 1 : 0,
      system: arrayParameter(CH_SYSTEM_DATABASES),
      own: target.config.database,
      first: options.afterHex === null ? 1 : 0,
      after: options.afterHex ?? '',
      limit: options.limit
    },
    signal
  );
  return rows.map(({ values, shown }) => ({
    name: shownName(values[0]),
    hex: values[1] ?? '',
    kind: 'database' as const,
    engine: shown[2] ?? '',
    comment: shown[3] ?? '',
    totalRows: null,
    totalBytes: null
  }));
}

/** Whether the database exists for the user: a database the user may not see reads as none. */
export async function databaseExists(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  database: string,
  signal: AbortSignal | undefined
): Promise<boolean> {
  const rows = await readCatalog(
    contexts,
    target,
    'SELECT count() FROM system.databases WHERE name = {db:String}',
    { db: database },
    signal
  );
  return rows[0]?.values[0] !== '0';
}

/** How many tables, views and dictionaries a database holds that the user can see. */
export async function countDatabaseObjects(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  database: string,
  signal: AbortSignal | undefined
): Promise<number> {
  const rows = await readCatalog(
    contexts,
    target,
    'SELECT count() FROM system.tables WHERE database = {db:String}',
    { db: database },
    signal
  );
  return Number(rows[0]?.values[0] ?? '0');
}

/**
 * The objects of a database of the given kinds after the boundary (the name's bytes `afterHex`,
 * then the kind), in byte order. A temporary table is left out.
 */
export async function readObjects(
  contexts: Pick<ClickhouseContexts, 'lease'>,
  target: ClickhouseTarget,
  options: {
    database: string;
    kinds: readonly ClickhouseObjectKind[];
    after: { hex: string; kind: string } | null;
    limit: number;
  },
  signal: AbortSignal | undefined
): Promise<ClickhouseCatalogRow[]> {
  const rows = await readCatalog(
    contexts,
    target,
    `SELECT name, hex(name), kind, engine, comment, toString(total_rows), toString(total_bytes) FROM (
       SELECT name, ${KIND_OF_ENGINE} AS kind, engine, comment, total_rows, total_bytes
       FROM system.tables WHERE database = {db:String} AND is_temporary = 0)
     WHERE kind IN {kinds:Array(String)}
       AND ({first:UInt8} = 1 OR (name, kind) > (unhex({afterHex:String}), {afterKind:String}))
     ORDER BY name, kind LIMIT {limit:UInt32}`,
    {
      db: options.database,
      kinds: arrayParameter(options.kinds),
      first: options.after === null ? 1 : 0,
      afterHex: options.after?.hex ?? '',
      afterKind: options.after?.kind ?? '',
      limit: options.limit
    },
    signal
  );
  return rows.flatMap(({ values, shown }) => {
    const kind = values[2];
    if (typeof kind !== 'string') return [];
    return [
      {
        name: shownName(values[0]),
        hex: values[1] ?? '',
        kind: kind as ClickhouseObjectKind,
        engine: shown[3] ?? '',
        comment: shown[4] ?? '',
        totalRows: values[5] ?? null,
        totalBytes: values[6] ?? null
      }
    ];
  });
}
