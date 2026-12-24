/**
 * The ClickHouse Cluster Monitor. Requests lease outside the profile's queue and carry a
 * `monghoul-monitor-` query id, which the lists hide. A settings constraint (Code 452) drops only
 * the setting it names. A cluster-wide read that fails or is late falls back to the connected
 * replica for 30 s; slow sections refresh in the background.
 */
import type {
  ClickhouseKillInput,
  ClickhouseOperations,
  ClickhouseQueryLog,
  ClickhouseSnapshot,
  MonitorOperationsInput,
  MonitorSnapshotInput,
  MonitorStatementsSort,
  MonitorUnavailable
} from '@shared/providers/monitor/monitorWire';
import { arrayParameter } from '../catalog/clickhouseCatalogSql';
import type { ClickhouseContexts, ClickhouseTarget } from '../client/clickhouseContexts';
import { CLICKHOUSE_CODES, ClickhouseServerError } from '../client/clickhouseErrors';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  sendChecked
} from '../client/clickhouseHttp';
import { readRows } from '../client/clickhouseRows';
import { constrainedSetting } from '../run/clickhouseReads';
import {
  chUnavailableOf,
  clusterDownHint,
  diskOf,
  loggedKeyOf,
  loggedQueryOf,
  mergeOf,
  monitorSettings,
  mutationOf,
  nodesOf,
  partsOf,
  processOf,
  QUERY_LOG_OFF_HINT,
  queryLogSortOf,
  type Row,
  replicaOf,
  sameHost,
  settingsOf,
  text,
  tokenText
} from './clickhouseMonitorRows';
import {
  CLUSTER_SQL,
  clusterCheckSql,
  disksSql,
  KILL_SQL,
  MONITOR_QUERY_ID_PREFIX,
  mergesSql,
  mutationsSql,
  PROCESS_TARGET_SQL,
  PROCESSES_LIMIT,
  partsSql,
  processesSql,
  QUERY_LOG_LIMIT,
  queryLogSql,
  queryLogTextSql,
  replicasSql,
  SAMPLE_PARTS,
  type SamplePart,
  SETTINGS_SQL,
  samplePartSql,
  sampleSql
} from './clickhouseMonitorSql';

/** How old a slow section may be before a slow sample reads it again. */
export const CH_SLOW_FLOORS_MS = { disks: 60_000, parts: 60_000, replicas: 30_000, merges: 30_000 };

/** The longest a monitor request waits for its answer's head, as the entry's deadline. */
const HEADER_TIMEOUT_MS = 5_000;

/** The longest a read of every replica may take before the read goes to the connected one. */
const CLUSTER_READ_MS = 2_500;

/** How long the monitor reads the connected replica only after a read of every replica failed. */
export const CLUSTER_RETRY_MS = 30_000;

/** The longest one slow section's read may take; it runs outside the tick's deadline. */
const SLOW_READ_MS = 15_000;

/** The most settings a 452 retry may drop, one a try. */
const MAX_DROPPED_SETTINGS = 6;

const FORMAT = 'JSONCompactEachRowWithNamesAndTypes';

export { monitorSettings, QUERY_LOG_OFF_HINT } from './clickhouseMonitorRows';

export interface ClickhouseMonitorDeps {
  contexts: Pick<ClickhouseContexts, 'lease'>;
  now?: () => number;
  /** A request's `query_id` after the prefix; random when absent. */
  nextId?: () => string;
  /** The request; `sendChecked` when absent. */
  send?: (endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput) => Promise<ClickhouseAnswer>;
  /** The bound of a read of every replica; `CLUSTER_READ_MS` when absent (a test passes less). */
  clusterReadMs?: number;
}

/** What the probe found for one generation. */
interface Probe {
  generation: object;
  hostName: string | null;
  timezone: string | null;
  cluster: string | null;
  /** The replicas of the cluster, as `system.clusters` names them. */
  hosts: string[];
  settings: ClickhouseSnapshot['settings'];
  readonly: 0 | 1 | 2;
  unavailable: MonitorUnavailable[];
}

interface SlowEntry {
  at: number;
  value: unknown;
  unavailable: MonitorUnavailable[];
  pending?: Promise<void>;
}

interface ProfileCache {
  revision: number;
  generation: object | null;
  probe?: Promise<Probe>;
  slow: Map<string, SlowEntry>;
  /** Until when the reads go to the connected replica only. */
  clusterRetryAt: number;
  /** The parts of the tick the user may not read, and why. */
  failedParts: Map<SamplePart, MonitorUnavailable>;
}

/** One request's rows, and who answered it. */
interface Answer {
  rows: Row[];
  userReadonly: 0 | 1 | 2;
  generation: object;
  serverName: string | null;
}

export type ClickhouseKillOutcome =
  | { kind: 'requested' }
  | { kind: 'ended' }
  | { kind: 'own' }
  | { kind: 'protected'; database: string }
  | { kind: 'denied' }
  | { kind: 'readonly' }
  | { kind: 'elsewhere'; queryHost: string | null; reached: string | null };

/** A request that a timer of the monitor ended, not the caller. */
class LateReadError extends Error {
  constructor() {
    super('The read of every replica took too long.');
    this.name = 'LateReadError';
  }
}

export class ClickhouseMonitor {
  readonly #deps: ClickhouseMonitorDeps;
  readonly #now: () => number;
  readonly #nextId: () => string;
  readonly #send: NonNullable<ClickhouseMonitorDeps['send']>;
  readonly #clusterReadMs: number;
  readonly #cache = new Map<string, ProfileCache>();

  constructor(deps: ClickhouseMonitorDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#nextId = deps.nextId ?? (() => crypto.randomUUID());
    this.#send = deps.send ?? sendChecked;
    this.#clusterReadMs = deps.clusterReadMs ?? CLUSTER_READ_MS;
  }

  /** One sample of the server. */
  async snapshot(
    target: ClickhouseTarget,
    input: MonitorSnapshotInput,
    signal: AbortSignal
  ): Promise<ClickhouseSnapshot> {
    const started = this.#now();
    const cache = this.#cacheOf(target);
    const probe = await this.#probe(target, cache, signal);
    const unavailable = [...probe.unavailable];
    const { rows, cluster } = await this.#tick(target, cache, probe, signal, unavailable);
    const nodes = nodesOf(rows);
    const local =
      nodes.find((node) => probe.hostName !== null && sameHost(node.host, probe.hostName)) ??
      nodes[0];
    const downReplicas =
      probe.cluster === null
        ? []
        : probe.hosts.filter((host) => !nodes.some((node) => sameHost(node.host, host)));
    const answer: ClickhouseSnapshot = {
      provider: 'clickhouse',
      collectedAt: '',
      durationMs: 0,
      unavailable,
      server: {
        endpoint: `${target.config.host}:${target.config.port}`,
        hostName: probe.hostName,
        version: local?.version ?? null,
        timezone: probe.timezone,
        uptimeSeconds: local?.uptimeSeconds ?? null,
        cluster: probe.cluster,
        readonly: probe.readonly,
        downReplicas
      },
      settings: probe.settings,
      nodes
    };
    if (input.sections === 'slow') {
      // The slow reads run in the background; this sample answers with their last values.
      this.#refreshSlow(target, cache, cluster);
      for (const key of ['disks', 'parts', 'replicas', 'merges'] as const) {
        const entry = cache.slow.get(key);
        // `#refreshSlow` stores each key's own read, so the entry is that field's value; the
        // write through a union key cannot say so. `clickhouseMonitor.unit.test.ts` reads each field.
        answer[key] = (entry?.value ?? null) as never;
        unavailable.push(...(entry?.unavailable ?? []));
      }
    }
    answer.collectedAt = new Date(this.#now()).toISOString();
    answer.durationMs = Math.max(0, this.#now() - started);
    return answer;
  }

  /** The Live list: the queries that run now on every replica, the longest first. */
  async operations(
    target: ClickhouseTarget,
    input: MonitorOperationsInput,
    signal: AbortSignal
  ): Promise<ClickhouseOperations> {
    const started = this.#now();
    const cache = this.#cacheOf(target);
    const probe = await this.#probe(target, cache, signal);
    const { rows, cluster } = await this.#clusterRead(
      target,
      cache,
      probe.cluster,
      processesSql,
      { min: String(Math.max(0, input.minDurationSecs)) },
      signal
    );
    const processes = rows.map(processOf);
    return {
      provider: 'clickhouse',
      collectedAt: new Date(this.#now()).toISOString(),
      durationMs: Math.max(0, this.#now() - started),
      processes: processes.slice(0, PROCESSES_LIMIT),
      truncated: processes.length > PROCESSES_LIMIT,
      hostName: probe.hostName,
      cluster
    };
  }

  /** The last hour's finished and failed queries: 200 rows, then their texts only. */
  async queryLog(
    target: ClickhouseTarget,
    sort: MonitorStatementsSort,
    signal: AbortSignal
  ): Promise<ClickhouseQueryLog> {
    const started = this.#now();
    const cache = this.#cacheOf(target);
    const probe = await this.#probe(target, cache, signal);
    const answer = (extra: Partial<ClickhouseQueryLog>): ClickhouseQueryLog => ({
      provider: 'clickhouse',
      collectedAt: new Date(this.#now()).toISOString(),
      durationMs: Math.max(0, this.#now() - started),
      entries: [],
      truncated: false,
      unavailable: null,
      ...extra
    });
    try {
      const sortKey = queryLogSortOf(sort);
      const { rows, cluster } = await this.#clusterRead(
        target,
        cache,
        probe.cluster,
        (c) => queryLogSql(c, sortKey),
        {},
        signal
      );
      const kept = rows.slice(0, QUERY_LOG_LIMIT);
      const ids = [...new Set(kept.map((row) => text(row['query_id'])))];
      const texts = new Map<string, Row>();
      let textMissing: MonitorUnavailable | null = null;
      if (ids.length > 0) {
        try {
          const read = await this.#request(
            target,
            queryLogTextSql(cluster),
            { ids: arrayParameter(ids) },
            signal,
            cluster !== null
          );
          for (const row of read.rows) texts.set(loggedKeyOf(row), row);
        } catch (error) {
          // The rows stay; their text is not read, and the answer says why.
          if (signal.aborted || !(error instanceof ClickhouseServerError)) throw error;
          textMissing = chUnavailableOf('queryLog', error);
        }
      }
      return answer({
        entries: kept.map((row) => {
          const found = texts.get(loggedKeyOf(row));
          return loggedQueryOf({
            ...row,
            exception: found?.['exception'] ?? null,
            query_text: found?.['query_text'] ?? null
          });
        }),
        truncated: rows.length > QUERY_LOG_LIMIT,
        ...(textMissing ? { textUnavailable: textMissing } : {})
      });
    } catch (error) {
      if (signal.aborted || !(error instanceof ClickhouseServerError)) throw error;
      return answer({
        unavailable:
          error.code === CLICKHOUSE_CODES.UNKNOWN_TABLE
            ? { section: 'queryLog', reason: 'missing', hint: QUERY_LOG_OFF_HINT }
            : chUnavailableOf('queryLog', error)
      });
    }
  }

  /**
   * Kill one query after reading it on the replica the request reaches; monitor queries are never
   * killed, and protected profiles confirm on the query's database. A KILL that lands on another
   * replica says so, never "ended".
   */
  async kill(
    target: ClickhouseTarget,
    input: Pick<ClickhouseKillInput, 'queryId' | 'host'>,
    writeProtected: boolean,
    bypass: boolean,
    signal: AbortSignal
  ): Promise<ClickhouseKillOutcome> {
    if (input.queryId.startsWith(MONITOR_QUERY_ID_PREFIX)) return { kind: 'own' };
    // The user's own `readonly`: with 1 the server lets it kill its own queries only (Code 497).
    const { readonly } = await this.#probe(target, this.#cacheOf(target), signal);
    try {
      const read = await this.#request(
        target,
        PROCESS_TARGET_SQL,
        { id: input.queryId },
        signal,
        false
      );
      const found = read.rows[0] ?? {};
      const reached = found['host'] ?? null;
      if (Number(found['found'] ?? 0) === 0) {
        if (input.host && reached !== null && !sameHost(reached, input.host)) {
          return { kind: 'elsewhere', queryHost: input.host, reached };
        }
        return { kind: 'ended' };
      }
      if (text(found['initial_query_id']).startsWith(MONITOR_QUERY_ID_PREFIX)) {
        return { kind: 'own' };
      }
      if (writeProtected && !bypass) {
        return { kind: 'protected', database: text(found['current_database']) };
      }
      const killed = await this.#request(target, KILL_SQL, { id: input.queryId }, signal, false);
      if (killed.rows.some((row) => row['query_id'] === input.queryId))
        return { kind: 'requested' };
      // The KILL reached another server than the read, which found the query.
      if (read.serverName && killed.serverName && read.serverName !== killed.serverName) {
        return { kind: 'elsewhere', queryHost: reached, reached: killed.serverName };
      }
      return { kind: 'ended' };
    } catch (error) {
      if (signal.aborted || !(error instanceof ClickhouseServerError)) throw error;
      if (error.code === CLICKHOUSE_CODES.ACCESS_DENIED) {
        return readonly === 1 ? { kind: 'readonly' } : { kind: 'denied' };
      }
      if (error.code === CLICKHOUSE_CODES.READONLY) return { kind: 'readonly' };
      throw error;
    }
  }

  /** Once per generation; a failure is not kept, and a newer generation probes again. */
  #probe(target: ClickhouseTarget, cache: ProfileCache, signal: AbortSignal): Promise<Probe> {
    const kept = cache.probe;
    if (kept) {
      return kept.then((probe) => {
        if (cache.generation !== null && probe.generation !== cache.generation) {
          if (cache.probe === kept) cache.probe = undefined;
          return this.#probe(target, cache, signal);
        }
        return probe;
      });
    }
    // A new probe forgets what the older generation found.
    cache.failedParts.clear();
    cache.clusterRetryAt = 0;
    const probing = this.#readProbe(target, cache, signal);
    cache.probe = probing;
    probing.catch(() => {
      if (cache.probe === probing) cache.probe = undefined;
    });
    return probing;
  }

  async #readProbe(
    target: ClickhouseTarget,
    cache: ProfileCache,
    signal: AbortSignal
  ): Promise<Probe> {
    const unavailable: MonitorUnavailable[] = [];
    const facts = await this.#request(
      target,
      'SELECT hostName() AS host, timezone() AS timezone',
      {},
      signal,
      false
    );
    const first = facts.rows[0] ?? {};
    let cluster: string | null = null;
    let hosts: string[] = [];
    try {
      const row = (await this.#request(target, CLUSTER_SQL, {}, signal, false)).rows[0];
      const found = row?.['cluster'] ?? null;
      if (found !== null) {
        try {
          await this.#request(
            target,
            clusterCheckSql(found),
            {},
            signal,
            true,
            this.#clusterReadMs
          );
          cluster = found;
          hosts = hostsOf(row?.['hosts']);
        } catch (error) {
          if (signal.aborted) throw error;
          if (!(error instanceof ClickhouseServerError) && !(error instanceof LateReadError)) {
            throw error;
          }
          if (error instanceof LateReadError || isReplicaFailure(error)) {
            // A down or late replica keeps the cluster; reads back off for 30 s.
            cluster = found;
            hosts = hostsOf(row?.['hosts']);
            cache.clusterRetryAt = this.#now() + CLUSTER_RETRY_MS;
          } else {
            unavailable.push({
              ...chUnavailableOf('cluster', error),
              hint:
                error.code === CLICKHOUSE_CODES.ACCESS_DENIED
                  ? `The monitor cannot read the other replicas of the cluster ${found}, so it reads the connected replica only. A user needs the grant READ ON REMOTE to read them.`
                  : clusterDownHint(found)
            });
          }
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      unavailable.push({
        ...chUnavailableOf('cluster', error),
        hint: 'The connected user may not read system.clusters, so the monitor reads the connected replica only.'
      });
    }
    let settings: ClickhouseSnapshot['settings'] = null;
    try {
      settings = settingsOf((await this.#request(target, SETTINGS_SQL, {}, signal, false)).rows);
    } catch (error) {
      if (signal.aborted) throw error;
      unavailable.push(chUnavailableOf('settings', error));
    }
    return {
      generation: facts.generation,
      hostName: first['host'] ?? null,
      timezone: first['timezone'] ?? null,
      cluster,
      hosts,
      settings,
      readonly: facts.userReadonly,
      unavailable
    };
  }

  /** One request; on failure each part runs alone, and unreadable parts are dropped. */
  async #tick(
    target: ClickhouseTarget,
    cache: ProfileCache,
    probe: Probe,
    signal: AbortSignal,
    unavailable: MonitorUnavailable[]
  ): Promise<{ rows: Row[]; cluster: string | null }> {
    unavailable.push(...cache.failedParts.values());
    const parts = SAMPLE_PARTS.filter((part) => !cache.failedParts.has(part));
    if (parts.length === 0) return { rows: [], cluster: null };
    try {
      return await this.#clusterRead(
        target,
        cache,
        probe.cluster,
        (c) => sampleSql(c, parts),
        {},
        signal,
        unavailable
      );
    } catch (error) {
      if (signal.aborted || !(error instanceof ClickhouseServerError)) throw error;
    }
    const cluster = this.#usable(cache, probe.cluster);
    const rows: Row[] = [];
    for (const part of parts) {
      try {
        rows.push(
          ...(
            await this.#request(target, samplePartSql(part, cluster), {}, signal, cluster !== null)
          ).rows
        );
      } catch (error) {
        if (signal.aborted || !(error instanceof ClickhouseServerError)) throw error;
        const missing = chUnavailableOf(part, error);
        // A refused grant or an unknown table stays so; another failure is tried again.
        if (missing.reason === 'privilege' || missing.reason === 'version') {
          cache.failedParts.set(part, missing);
        }
        unavailable.push(missing);
      }
    }
    return { rows, cluster };
  }

  /** The cluster to read now: none while the reads of every replica back off. */
  #usable(cache: ProfileCache, cluster: string | null): string | null {
    return cluster !== null && this.#now() >= cache.clusterRetryAt ? cluster : null;
  }

  /** A 2.5 s bound; failure or lateness falls back to the connected replica for 30 s. */
  async #clusterRead(
    target: ClickhouseTarget,
    cache: ProfileCache,
    cluster: string | null,
    sqlOf: (cluster: string | null) => string,
    params: Readonly<Record<string, string>>,
    signal: AbortSignal,
    into?: MonitorUnavailable[]
  ): Promise<{ rows: Row[]; cluster: string | null }> {
    const usable = this.#usable(cache, cluster);
    if (usable !== null) {
      try {
        const answer = await this.#request(
          target,
          sqlOf(usable),
          params,
          signal,
          true,
          this.#clusterReadMs
        );
        return { rows: answer.rows, cluster: usable };
      } catch (error) {
        if (signal.aborted) throw error;
        if (!(error instanceof LateReadError) && !isReplicaFailure(error)) throw error;
        cache.clusterRetryAt = this.#now() + CLUSTER_RETRY_MS;
      }
    }
    if (cluster !== null) {
      into?.push({ section: 'replicasDown', reason: 'failed', hint: clusterDownHint(cluster) });
    }
    const answer = await this.#request(target, sqlOf(null), params, signal, false);
    return { rows: answer.rows, cluster: null };
  }

  /** In parallel and background, at most once per floor; a failure keeps the older value. */
  #refreshSlow(target: ClickhouseTarget, cache: ProfileCache, cluster: string | null): void {
    const read = (
      key: keyof typeof CH_SLOW_FLOORS_MS,
      work: (signal: AbortSignal) => Promise<unknown>
    ) =>
      this.#slowRead(cache, key, CH_SLOW_FLOORS_MS[key], () =>
        work(AbortSignal.timeout(SLOW_READ_MS))
      );
    const rows = (sql: string, signal: AbortSignal) =>
      this.#request(target, sql, {}, signal, cluster !== null).then((answer) => answer.rows);
    void Promise.all([
      read('disks', async (s) => (await rows(disksSql(cluster), s)).map(diskOf)),
      read('parts', async (s) => (await rows(partsSql(cluster), s)).map(partsOf)),
      read('replicas', async (s) => (await rows(replicasSql(cluster), s)).map(replicaOf)),
      read('merges', async (s) => {
        const [merges, mutations] = await Promise.all([
          rows(mergesSql(cluster), s),
          rows(mutationsSql(cluster), s)
        ]);
        return { merges: merges.map(mergeOf), mutations: mutations.map(mutationOf) };
      })
    ]);
  }

  /** Rows by column name; past `lateMs` the request ends with `LateReadError`. */
  async #request(
    target: ClickhouseTarget,
    query: string,
    params: Readonly<Record<string, string>>,
    signal: AbortSignal,
    cluster: boolean,
    lateMs?: number
  ): Promise<Answer> {
    const late = lateMs === undefined ? null : AbortSignal.timeout(lateMs);
    const bound = late ? AbortSignal.any([signal, late]) : signal;
    const lease = await this.#deps.contexts.lease(target, bound, { outsideQueue: true });
    const cache = this.#cache.get(target.connectionId);
    if (cache && cache.revision === target.revision) cache.generation = lease.generation;
    try {
      const send = (settings: Record<string, string | number>) =>
        this.#send(lease.endpoint, {
          query: `${query}\nFORMAT ${FORMAT}`,
          queryId: `${MONITOR_QUERY_ID_PREFIX}${this.#nextId()}`,
          settings,
          params,
          signal: late ? AbortSignal.any([lease.signal, late]) : lease.signal,
          headerTimeoutMs: Math.min(HEADER_TIMEOUT_MS, lateMs ?? HEADER_TIMEOUT_MS)
        });
      const settings = monitorSettings(lease, cluster);
      let answer: ClickhouseAnswer | null = null;
      // A settings constraint (452) drops the one setting it names; the others stay.
      for (let tries = 0; answer === null; tries++) {
        try {
          answer = await send(settings);
        } catch (error) {
          const name =
            error instanceof ClickhouseServerError && tries < MAX_DROPPED_SETTINGS
              ? constrainedSetting(error, settings)
              : null;
          if (name === null) throw error;
          delete settings[name];
        }
      }
      const rows: Row[] = [];
      let names: string[] = [];
      for await (const item of readRows(answer.body, answer.exceptionTag)) {
        if (item.kind === 'head') names = item.names;
        else {
          const row: Row = {};
          item.tokens.forEach((token, index) => {
            row[names[index] ?? String(index)] = tokenText(token);
          });
          rows.push(row);
        }
      }
      return {
        rows,
        userReadonly: lease.userReadonly,
        generation: lease.generation,
        serverName: answer.serverName ?? null
      };
    } catch (error) {
      if (late?.aborted && !signal.aborted) throw new LateReadError();
      throw error;
    } finally {
      lease.release();
    }
  }

  #cacheOf(target: ClickhouseTarget): ProfileCache {
    const known = this.#cache.get(target.connectionId);
    if (known && known.revision === target.revision) return known;
    const fresh: ProfileCache = {
      revision: target.revision,
      generation: null,
      slow: new Map(),
      clusterRetryAt: 0,
      failedParts: new Map()
    };
    this.#cache.set(target.connectionId, fresh);
    return fresh;
  }

  /** Reserved before the first await, so concurrent samples read once. */
  async #slowRead(
    cache: ProfileCache,
    key: string,
    floorMs: number,
    read: () => Promise<unknown>
  ): Promise<void> {
    const kept = cache.slow.get(key);
    if (kept && (kept.pending || this.#now() - kept.at < floorMs)) return;
    let settle: () => void = () => {};
    const entry: SlowEntry = {
      at: this.#now(),
      value: kept?.value ?? null,
      unavailable: [],
      pending: new Promise<void>((resolve) => {
        settle = resolve;
      })
    };
    cache.slow.set(key, entry);
    try {
      entry.value = await read();
    } catch (error) {
      entry.unavailable = [chUnavailableOf(key, error)];
    } finally {
      delete entry.pending;
      settle();
    }
  }
}

/** The replicas of `CLUSTER_SQL`'s `hosts`: an array as its JSON text. */
function hostsOf(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** ClickHouse's codes of a replica the read could not reach. */
const REPLICA_CODES: ReadonlySet<number> = new Set([
  209, // SOCKET_TIMEOUT
  210, // NETWORK_ERROR
  159, // TIMEOUT_EXCEEDED
  279, // ALL_CONNECTION_TRIES_FAILED
  519 // NO_REMOTE_SHARD_AVAILABLE
]);

function isReplicaFailure(error: unknown): boolean {
  return error instanceof ClickhouseServerError && REPLICA_CODES.has(error.code);
}
