/**
 * The PostgreSQL Cluster Monitor's sample, on a metadata client, READ ONLY with short statement,
 * lock and idle timeouts. Each statement runs after a savepoint, so one denied view marks its
 * sections `unavailable` instead of failing the sample. Slow sections run on request, at most once
 * per floor, reserved before their first await so concurrent samples share one read.
 */
import type {
  MonitorOperationsInput,
  MonitorSnapshotInput,
  MonitorStatementsInput,
  MonitorUnavailable,
  PostgresqlMonitorDatabases,
  PostgresqlMonitorStatements,
  PostgresqlMonitorTables,
  PostgresqlOperations,
  PostgresqlSnapshot,
  PostgresqlStatementList
} from '@shared/providers/monitor/monitorWire';
import type pg from 'pg';
import { withAbort } from '../../../platform/abort';
import { StaleProfileRevisionError } from '../../providerUnavailable';
import type { PostgresqlContexts, PostgresqlTarget } from '../client/postgresqlContexts';
import {
  cacheOf,
  checkpointOf,
  connectionsOf,
  databaseOf,
  databaseSizesOf,
  locksOf,
  type MonitorProbe,
  type MonitorRow,
  OTHER_SESSIONS_HINT,
  preloads,
  probeOf,
  replicationOf,
  SLOW_STOPPED_HINT,
  STATEMENTS_CREATE_HINT,
  STATEMENTS_DENIED_HINT,
  STATEMENTS_PRELOAD_HINT,
  STATEMENTS_STEPS_HINT,
  serverOf,
  sessionsOf,
  settingsOf,
  sqlStateOf,
  tableTotalsOf,
  unavailableOf,
  walOf
} from './postgresqlMonitorRows';
import {
  type SessionSignalInput,
  type SessionSignalOutcome,
  signalSession
} from './postgresqlMonitorSignal';
import {
  ACTIVITY_SQL,
  DATABASE_SIZES_SQL,
  DATABASE_SQL,
  MONITOR_DATABASES_SQL,
  MONITOR_PROBE_SQL,
  MONITOR_SESSION_LIMITS_SQL,
  MONITOR_STATEMENT_LIMIT_MS,
  markStatement,
  monitorApplicationName,
  monitorSqlProfile,
  REPLICATION_SQL,
  SECTION_ROLLBACK_SQL,
  SECTION_SAVEPOINT_SQL,
  SERVER_SQL,
  SESSIONS_LIMIT,
  SESSIONS_SQL,
  STATEMENTS_PROBE_SQL,
  statementsReadySql,
  TABLES_SQL
} from './postgresqlMonitorSql';
import {
  entryKeyOf,
  STATEMENTS_LIMIT,
  StatementTexts,
  statementCountersSql,
  statementOf,
  statementTextsSql,
  TEXT_RETRY_MS
} from './postgresqlMonitorStatements';

/** The words of the statements whose text the monitor did not read. */
export const TEXT_WAIT_HINT =
  'The last read of the statement texts failed, so these rows show no text. The monitor reads the texts again in a minute.';

/** How old a slow section may be before a slow sample reads it again. */
export const SLOW_FLOORS_MS = { databases: 60_000, statements: 60_000, tables: 30_000 } as const;

/** One Statements read per order serves every caller for this long. */
export const STATEMENTS_FLOOR_MS = 10_000;

export interface PostgresqlMonitorDeps {
  contexts: Pick<PostgresqlContexts, 'withMetadataClient'>;
  now?: () => number;
  /** The token of the monitor's `application_name`; random when absent. */
  token?: string;
}

/** A slow section's last answer, or the read in flight that will replace it. */
interface SlowEntry<T> {
  /** When the last read started: the floor counts from here, also after a cancel. */
  at: number;
  value: T | null;
  unavailable: MonitorUnavailable[];
  /** Settles when the read in flight ends, in any way. */
  pending?: Promise<void>;
}

/** The slow sections, by cache key. */
type SlowKey = 'databases' | 'statements' | `tables:${string}`;

/** Runs on the monitor's signal and ends when no caller waits. */
interface SharedRead {
  at: number;
  answer: Promise<PostgresqlStatementList>;
  stop: AbortController;
  waiters: number;
  pending: boolean;
}

/** What the monitor keeps for one profile revision. */
interface ProfileCache {
  revision: number;
  probe?: MonitorProbe;
  slow: Map<string, SlowEntry<unknown>>;
  /** The last Statements answer of each order, and when its read started. */
  statementReads: Map<string, SharedRead>;
  /** The statement texts read so far. */
  texts: StatementTexts;
}

/** The monitor's limit, and its mark on the transaction's own BEGIN, SET and COMMIT too. */
const options = { limitMs: MONITOR_STATEMENT_LIMIT_MS, mark: markStatement };

/** The client the monitor's reads see: `query` and nothing else. */
export interface MonitorClient {
  query(sql: string, values?: unknown[]): Promise<{ rows: MonitorRow[] }>;
}

/** `client`, with `MONITOR_STATEMENT_MARK` in each statement (`markStatement`). */
function markedClient(client: pg.Client): MonitorClient {
  return {
    query: async (sql, values) =>
      (await client.query(markStatement(sql), values)) as {
        rows: MonitorRow[];
      }
  };
}

export class PostgresqlMonitor {
  readonly #deps: PostgresqlMonitorDeps;
  readonly #now: () => number;
  readonly #cache = new Map<string, ProfileCache>();
  /** The `application_name` of this monitor's reads, which the Live list leaves out. */
  readonly #applicationName: string;

  constructor(deps: PostgresqlMonitorDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#applicationName = monitorApplicationName(
      deps.token ?? crypto.randomUUID().replaceAll('-', '').slice(0, 12)
    );
  }

  /** Drops what the monitor keeps for a profile: its generation closed. */
  forget(connectionId: string): void {
    this.#cache.delete(connectionId);
  }

  /** One sample of the server. */
  async snapshot(
    target: PostgresqlTarget,
    input: MonitorSnapshotInput,
    signal: AbortSignal
  ): Promise<PostgresqlSnapshot> {
    const started = this.#now();
    const cache = this.#cacheOf(target);
    const slow = input.sections === 'slow';
    const unavailable: MonitorUnavailable[] = [];
    const sample = await this.#with(target, target.config.database, signal, async (client) => {
      await client.query(MONITOR_SESSION_LIMITS_SQL, [this.#applicationName]);
      const probe = cache.probe ?? probeOf(firstRow(await client.query(MONITOR_PROBE_SQL)));
      cache.probe = probe;
      const profile = monitorSqlProfile(probe.versionNum);
      const read = (sections: string[], sql: string) =>
        readSection(client, signal, sections, sql, unavailable);
      const server = (await read(['server', 'settings'], SERVER_SQL))?.[0];
      const activity = (await read(['connections', 'locks'], ACTIVITY_SQL))?.[0];
      const database = (await read(['database', 'cache'], DATABASE_SQL))?.[0];
      const checkpoint = (await read(['checkpoint'], profile.checkpoint))?.[0];
      const wal = (await read(['wal'], profile.wal))?.[0];
      const replication = (await read(['replication'], REPLICATION_SQL))?.[0];
      const host = `${target.config.host}:${target.config.port}`;
      const answer = {
        server: server ? serverOf(server, probe, host) : null,
        settings: server ? settingsOf(server) : null,
        connections: activity ? connectionsOf(activity) : null,
        locks: activity ? locksOf(activity) : null,
        database: database ? databaseOf(database) : null,
        cache: database ? cacheOf(database) : null,
        checkpoint: checkpoint ? checkpointOf(checkpoint) : null,
        wal: wal ? walOf(wal) : null,
        replication: replication ? replicationOf(replication) : null
      };
      if (!slow) return answer;
      await this.#slowRead(cache, 'databases', 'databases', SLOW_FLOORS_MS.databases, (into) =>
        readDatabaseSizes(client, signal, into, this.#now())
      );
      await this.#slowRead(cache, 'statements', 'statements', SLOW_FLOORS_MS.statements, (into) =>
        readStatements(client, signal, into, this.#now())
      );
      return answer;
    });
    let slowPart: {
      databases?: PostgresqlMonitorDatabases | null;
      statements?: PostgresqlMonitorStatements | null;
      tables?: PostgresqlMonitorTables | null;
    } = {};
    let slowUnavailable: MonitorUnavailable[] = [];
    if (slow) {
      const picked = input.database ?? target.config.database;
      const tablesKey: SlowKey = `tables:${picked}`;
      await this.#slowRead(cache, tablesKey, 'tables', SLOW_FLOORS_MS.tables, (into) =>
        this.#readTables(target, picked, signal, into)
      );
      const keys: SlowKey[] = ['databases', 'statements', tablesKey];
      // Another sample's read of a section: wait for it here, under this sample's own signal.
      for (const key of keys) {
        const pending = cache.slow.get(key)?.pending;
        if (pending) await withAbort(pending, signal);
      }
      const keptValue = <T>(key: SlowKey) => (cache.slow.get(key)?.value ?? null) as T | null;
      slowPart = {
        databases: keptValue<PostgresqlMonitorDatabases>('databases'),
        statements: keptValue<PostgresqlMonitorStatements>('statements'),
        tables: keptValue<PostgresqlMonitorTables>(tablesKey)
      };
      slowUnavailable = keys.flatMap((key) => cache.slow.get(key)?.unavailable ?? []);
    }
    if (sample.connections && sample.connections.hidden > 0) {
      unavailable.push({
        section: 'otherSessions',
        reason: 'privilege',
        hint: OTHER_SESSIONS_HINT
      });
    }
    if (sample.replication && sample.replication.hidden > 0) {
      unavailable.push({
        section: 'replicationDetails',
        reason: 'privilege',
        hint: OTHER_SESSIONS_HINT
      });
    }
    return {
      provider: 'postgresql',
      collectedAt: new Date(this.#now()).toISOString(),
      durationMs: Math.max(0, this.#now() - started),
      unavailable: [...unavailable, ...slowUnavailable],
      ...sample,
      ...slowPart
    };
  }

  /** The databases the table statistics can read, for the picker. */
  databases(target: PostgresqlTarget, signal: AbortSignal): Promise<string[]> {
    return this.#with(target, target.config.database, signal, async (client) =>
      (await client.query(MONITOR_DATABASES_SQL)).rows.map((row) => String(row['name']))
    );
  }

  /** The Live list in the sample's read-only transaction; its failure fails the list. */
  async operations(
    target: PostgresqlTarget,
    input: MonitorOperationsInput,
    signal: AbortSignal
  ): Promise<PostgresqlOperations> {
    const started = this.#now();
    const cache = this.#cacheOf(target);
    return this.#with(target, target.config.database, signal, async (client) => {
      await client.query(MONITOR_SESSION_LIMITS_SQL, [this.#applicationName]);
      const probe = cache.probe ?? probeOf(firstRow(await client.query(MONITOR_PROBE_SQL)));
      cache.probe = probe;
      const row = firstRow(
        await client.query(SESSIONS_SQL, [
          Math.max(0, input.minDurationSecs),
          input.includeIdleInTransaction,
          this.#applicationName
        ])
      );
      const sessions = sessionsOf(row);
      return {
        provider: 'postgresql',
        collectedAt: new Date(this.#now()).toISOString(),
        durationMs: Math.max(0, this.#now() - started),
        sessions: sessions.slice(0, SESSIONS_LIMIT),
        truncated: sessions.length > SESSIONS_LIMIT,
        hidden: Number(row['hidden'] ?? 0),
        seesAllSessions: probe.readsAllStats
      };
    });
  }

  /** `signalSession` on a metadata client; the caller already refused read-only profiles. */
  sessionSignal(
    target: PostgresqlTarget,
    input: SessionSignalInput,
    writeProtected: boolean,
    bypass: boolean,
    signal: AbortSignal
  ): Promise<SessionSignalOutcome> {
    return this.#with(target, target.config.database, signal, async (client) => {
      await client.query(MONITOR_SESSION_LIMITS_SQL, [this.#applicationName]);
      return signalSession(client, input, this.#applicationName, writeProtected, bypass);
    });
  }

  /** The first 200 statements by `input.sort`, shared per order; a failed read is not kept. */
  statements(
    target: PostgresqlTarget,
    input: MonitorStatementsInput,
    signal: AbortSignal
  ): Promise<PostgresqlStatementList> {
    const cache = this.#cacheOf(target);
    const kept = cache.statementReads.get(input.sort);
    if (kept && (kept.pending || this.#now() - kept.at < STATEMENTS_FLOOR_MS)) {
      return this.#join(kept, signal);
    }
    const stop = new AbortController();
    const entry: SharedRead = {
      at: this.#now(),
      answer: this.#readStatementList(target, cache, input.sort, stop.signal),
      stop,
      waiters: 0,
      pending: true
    };
    cache.statementReads.set(input.sort, entry);
    entry.answer.then(
      () => {
        entry.pending = false;
      },
      () => {
        entry.pending = false;
        if (cache.statementReads.get(input.sort) === entry) cache.statementReads.delete(input.sort);
      }
    );
    return this.#join(entry, signal);
  }

  /** A caller's wait for a shared read: the last caller to leave ends a read still running. */
  #join(entry: SharedRead, signal: AbortSignal): Promise<PostgresqlStatementList> {
    entry.waiters++;
    return withAbort(entry.answer, signal).finally(() => {
      entry.waiters--;
      if (entry.waiters === 0 && entry.pending) {
        entry.stop.abort(new Error('No window waits for the Statements read any more.'));
      }
    });
  }

  /** Readiness, counters, and texts of entries not seen yet. */
  #readStatementList(
    target: PostgresqlTarget,
    cache: ProfileCache,
    sort: MonitorStatementsInput['sort'],
    signal: AbortSignal
  ): Promise<PostgresqlStatementList> {
    const started = this.#now();
    return this.#with(target, target.config.database, signal, async (client) => {
      await client.query(MONITOR_SESSION_LIMITS_SQL, [this.#applicationName]);
      await this.#slowRead(cache, 'statements', 'statements', SLOW_FLOORS_MS.statements, (into) =>
        readStatements(client, signal, into, this.#now())
      );
      const pending = cache.slow.get('statements')?.pending;
      if (pending) await withAbort(pending, signal);
      const ready = cache.slow.get('statements') as
        | SlowEntry<PostgresqlMonitorStatements>
        | undefined;
      const extension = ready?.value ?? null;
      const answer = (statements: PostgresqlStatementList['statements'], extra: object) => ({
        provider: 'postgresql' as const,
        collectedAt: new Date(this.#now()).toISOString(),
        durationMs: Math.max(0, this.#now() - started),
        extension,
        statements: statements.slice(0, STATEMENTS_LIMIT),
        truncated: false,
        hidden: statements.filter((statement) => statement.queryId === null).length,
        unavailable: null,
        ...extra
      });
      if (!extension) {
        return answer([], {
          unavailable: ready?.unavailable[0] ?? { section: 'statements', reason: 'failed' }
        });
      }
      const unavailable: MonitorUnavailable[] = [];
      const { schema, version } = extension;
      const rows = await readSection(
        client,
        signal,
        ['statements'],
        statementCountersSql(schema, version, sort),
        unavailable,
        [[...cache.texts.marked]]
      );
      if (!rows) return answer([], { unavailable: unavailable[0] ?? null });
      const missing = cache.texts.missing(rows);
      const texts = cache.texts;
      let textUnavailable: MonitorUnavailable | null = null;
      if (
        missing.length > 0 &&
        texts.failedAt !== null &&
        this.#now() - texts.failedAt < TEXT_RETRY_MS
      ) {
        textUnavailable = { section: 'statementTexts', reason: 'failed', hint: TEXT_WAIT_HINT };
      } else if (missing.length > 0) {
        const into: MonitorUnavailable[] = [];
        const read = await readSection(
          client,
          signal,
          ['statementTexts'],
          statementTextsSql(schema, version),
          into,
          [missing]
        );
        // A failed text read is said, and not tried again for a minute.
        if (read) {
          texts.keep(read);
          texts.failedAt = null;
        } else {
          texts.failedAt = this.#now();
          textUnavailable = {
            ...(into[0] ?? { section: 'statementTexts', reason: 'failed' }),
            section: 'statementTexts'
          };
        }
      }
      const statements = rows
        .filter((row) => row['query_id'] === null || !texts.marked.has(entryKeyOf(row)))
        .map((row) => statementOf(row, texts.get(entryKeyOf(row)) ?? null));
      return answer(statements, {
        truncated: rows.length > STATEMENTS_LIMIT,
        ...(textUnavailable ? { textUnavailable } : {})
      });
    });
  }

  /** A metadata client of `database` under the monitor's limits, with the mark. */
  #with<T>(
    target: PostgresqlTarget,
    database: string,
    signal: AbortSignal,
    read: (client: MonitorClient) => Promise<T>
  ): Promise<T> {
    return this.#deps.contexts.withMetadataClient(
      target,
      database,
      signal,
      (client) => read(markedClient(client)),
      options
    );
  }

  #cacheOf(target: PostgresqlTarget): ProfileCache {
    const known = this.#cache.get(target.connectionId);
    if (known && known.revision === target.revision) return known;
    const fresh: ProfileCache = {
      revision: target.revision,
      slow: new Map(),
      statementReads: new Map(),
      texts: new StatementTexts()
    };
    this.#cache.set(target.connectionId, fresh);
    return fresh;
  }

  /** A slow section's read once its floor passed, reserved before the first await. */
  async #slowRead<T>(
    cache: ProfileCache,
    key: SlowKey,
    section: string,
    floorMs: number,
    read: (into: MonitorUnavailable[]) => Promise<T | null>
  ): Promise<void> {
    const kept = cache.slow.get(key) as SlowEntry<T> | undefined;
    if (kept && (kept.pending || this.#now() - kept.at < floorMs)) return;
    let settle: () => void = () => {};
    const entry: SlowEntry<T> = {
      at: this.#now(),
      value: kept?.value ?? null,
      unavailable: kept?.unavailable ?? [],
      pending: new Promise<void>((resolve) => {
        settle = resolve;
      })
    };
    cache.slow.set(key, entry);
    try {
      const unavailable: MonitorUnavailable[] = [];
      entry.value = await read(unavailable);
      entry.unavailable = unavailable;
    } catch (error) {
      if (!kept || kept.value === null) {
        entry.unavailable = [{ section, reason: 'failed', hint: SLOW_STOPPED_HINT }];
      }
      throw error;
    } finally {
      delete entry.pending;
      settle();
    }
  }

  /** The table statistics of `database`, on that database's metadata client. */
  async #readTables(
    target: PostgresqlTarget,
    database: string,
    signal: AbortSignal,
    into: MonitorUnavailable[]
  ): Promise<PostgresqlMonitorTables | null> {
    try {
      return await this.#with(target, database, signal, async (client) => {
        await client.query(MONITOR_SESSION_LIMITS_SQL, [this.#applicationName]);
        const totals = tableTotalsOf(firstRow(await client.query(TABLES_SQL)));
        return { database, collectedAt: new Date(this.#now()).toISOString(), ...totals };
      });
    } catch (error) {
      if (signal.aborted || error instanceof StaleProfileRevisionError) throw error;
      const code = sqlStateOf(error);
      if (code === '3D000') {
        into.push({ section: 'tables', reason: 'missing', hint: `No database named ${database}.` });
      } else if (code === '42501') {
        into.push({
          section: 'tables',
          reason: 'privilege',
          hint: `The connected role may not connect to the database ${database}.`
        });
      } else {
        into.push(...unavailableOf(['tables'], error));
      }
      return null;
    }
  }
}

/** The first row of a result that has exactly one. */
function firstRow(result: { rows: MonitorRow[] }): MonitorRow {
  return result.rows[0] ?? {};
}

/** A failure rolls back to the savepoint and marks `sections`; an abort fails the sample. */
async function readSection(
  client: MonitorClient,
  signal: AbortSignal,
  sections: string[],
  sql: string,
  into: MonitorUnavailable[],
  values?: unknown[]
): Promise<MonitorRow[] | null> {
  const answer = await trySection(client, signal, sql, values);
  if ('rows' in answer) return answer.rows;
  into.push(...unavailableOf(sections, answer.error));
  return null;
}

/** One statement after a savepoint: its rows, or its error after the rollback to the savepoint. */
async function trySection(
  client: MonitorClient,
  signal: AbortSignal,
  sql: string,
  values?: unknown[]
): Promise<{ rows: MonitorRow[] } | { error: unknown }> {
  await client.query(SECTION_SAVEPOINT_SQL);
  try {
    return { rows: (await client.query(sql, values)).rows as MonitorRow[] };
  } catch (error) {
    if (signal.aborted) throw error;
    await client.query(SECTION_ROLLBACK_SQL);
    return { error };
  }
}

async function readDatabaseSizes(
  client: MonitorClient,
  signal: AbortSignal,
  into: MonitorUnavailable[],
  now: number
): Promise<PostgresqlMonitorDatabases | null> {
  const rows = await readSection(client, signal, ['databases'], DATABASE_SIZES_SQL, into);
  if (!rows) return null;
  return { collectedAt: new Date(now).toISOString(), databases: databaseSizesOf(rows) };
}

/**
 * Whether pg_stat_statements is ready, by calling the function once with no text: the extension's
 * row alone does not prove it. Nothing here creates or resets it.
 */
async function readStatements(
  client: MonitorClient,
  signal: AbortSignal,
  into: MonitorUnavailable[],
  now: number
): Promise<PostgresqlMonitorStatements | null> {
  const row = (await readSection(client, signal, ['statements'], STATEMENTS_PROBE_SQL, into))?.[0];
  if (!row) return null;
  const version =
    row['version'] === null || row['version'] === undefined ? null : String(row['version']);
  // NULL when the role cannot read the setting.
  const preload =
    row['preload'] === null || row['preload'] === undefined ? null : String(row['preload']);
  if (version === null) {
    const hint =
      preload !== null && preloads(preload) ? STATEMENTS_CREATE_HINT : STATEMENTS_STEPS_HINT;
    into.push({ section: 'statements', reason: 'missing', hint });
    return null;
  }
  if (preload !== null && !preloads(preload)) {
    into.push({ section: 'statements', reason: 'missing', hint: STATEMENTS_PRELOAD_HINT });
    return null;
  }
  const schema = String(row['schema'] ?? '');
  const ready = await trySection(client, signal, statementsReadySql(schema));
  if ('error' in ready) {
    const code = sqlStateOf(ready.error);
    if (code === '55000') {
      into.push({ section: 'statements', reason: 'missing', hint: STATEMENTS_PRELOAD_HINT });
    } else if (code === '42501') {
      into.push({ section: 'statements', reason: 'privilege', hint: STATEMENTS_DENIED_HINT });
    } else {
      into.push(...unavailableOf(['statements'], ready.error));
    }
    return null;
  }
  return { collectedAt: new Date(now).toISOString(), version, schema };
}
