/**
 * One sample of a MongoDB server for the Cluster Monitor, from the answers of `serverStatus` and
 * `replSetGetStatus`.
 */
import { readConcurrencyTickets } from './concurrencyTickets';

/** A member of `replSetGetStatus`, with the fields the tab shows. */
interface ReplicaMember {
  name?: string;
  stateStr?: string;
  health?: number;
  self?: boolean;
  uptime?: number;
  pingMs?: number;
  optimeDate?: Date;
  lastHeartbeat?: Date;
}

/** A command's answer, whose fields differ by server version. */
// biome-ignore lint/suspicious/noExplicitAny: the driver types a command's answer this way.
type CommandAnswer = Record<string, any>;

export function serverStatusOf(serverStatus: CommandAnswer, replSetStatus: CommandAnswer | null) {
  // WiredTiger cache stats (null if not WiredTiger engine)
  const wt = serverStatus['wiredTiger'];
  const wtCache = wt?.cache;

  /*
   * Concurrency tickets, from WHICHEVER place this server keeps them: MongoDB 7.0 moved them
   * (`concurrencyTickets.ts`).
   */
  const tickets = readConcurrencyTickets(serverStatus);

  const cursors = serverStatus['metrics']?.cursor;

  const docMetrics = serverStatus['metrics']?.document;

  const queryExec = serverStatus['metrics']?.queryExecutor;

  // Replication lag — compute from member optimeDate vs primary optimeDate
  let replicationData = null;
  if (replSetStatus) {
    const primaryMember = (replSetStatus['members'] ?? []).find(
      (m: ReplicaMember) => m.stateStr === 'PRIMARY'
    );
    const primaryOptimeMs = primaryMember?.optimeDate
      ? new Date(primaryMember.optimeDate).getTime()
      : 0;

    replicationData = {
      setName: replSetStatus['set'] ?? '',
      myState: replSetStatus['myState'] ?? 0,
      members: (replSetStatus['members'] ?? []).map((m: ReplicaMember) => {
        const memberOptimeMs = m.optimeDate ? new Date(m.optimeDate).getTime() : 0;
        const lagMs =
          primaryOptimeMs > 0 && memberOptimeMs > 0 ? primaryOptimeMs - memberOptimeMs : 0;
        return {
          name: m.name ?? '',
          stateStr: m.stateStr ?? '',
          health: m.health ?? 0,
          self: m.self ?? false,
          uptime: m.uptime ?? 0,
          pingMs: m.pingMs ?? 0,
          lagSeconds: Math.max(0, Math.round(lagMs / 1000)),
          optimeDate: m.optimeDate?.toISOString?.() ?? null,
          lastHeartbeat: m.lastHeartbeat?.toISOString?.() ?? null
        };
      })
    };
  }

  return {
    host: serverStatus['host'] ?? '',
    version: serverStatus['version'] ?? '',
    uptime: serverStatus['uptime'] ?? 0,
    localTime: serverStatus['localTime']?.toISOString?.() ?? new Date().toISOString(),
    process: serverStatus['process'] ?? '',
    storageEngine: serverStatus['storageEngine']?.name ?? 'unknown',

    connections: {
      current: serverStatus['connections']?.current ?? 0,
      available: serverStatus['connections']?.available ?? 0,
      totalCreated: serverStatus['connections']?.totalCreated ?? 0
    },

    memory: {
      resident: serverStatus['mem']?.resident ?? 0,
      virtual: serverStatus['mem']?.virtual ?? 0
    },

    opcounters: {
      insert: serverStatus['opcounters']?.insert ?? 0,
      query: serverStatus['opcounters']?.query ?? 0,
      update: serverStatus['opcounters']?.update ?? 0,
      delete: serverStatus['opcounters']?.delete ?? 0,
      getmore: serverStatus['opcounters']?.getmore ?? 0,
      command: serverStatus['opcounters']?.command ?? 0
    },

    network: {
      bytesIn: serverStatus['network']?.bytesIn ?? 0,
      bytesOut: serverStatus['network']?.bytesOut ?? 0,
      numRequests: serverStatus['network']?.numRequests ?? 0
    },

    globalLock: {
      currentQueue: {
        total: serverStatus['globalLock']?.currentQueue?.total ?? 0,
        readers: serverStatus['globalLock']?.currentQueue?.readers ?? 0,
        writers: serverStatus['globalLock']?.currentQueue?.writers ?? 0
      },
      activeClients: {
        total: serverStatus['globalLock']?.activeClients?.total ?? 0,
        readers: serverStatus['globalLock']?.activeClients?.readers ?? 0,
        writers: serverStatus['globalLock']?.activeClients?.writers ?? 0
      }
    },

    wiredTiger: wtCache
      ? {
          cacheSize: wtCache['maximum bytes configured'] ?? 0,
          cacheUsed: wtCache['bytes currently in the cache'] ?? 0,
          dirtyBytes: wtCache['tracked dirty bytes in the cache'] ?? 0,
          pagesRead: wtCache['pages read into cache'] ?? 0,
          pagesWritten: wtCache['pages written from cache'] ?? 0,
          evictedUnmodified: wtCache['unmodified pages evicted'] ?? 0,
          evictedModified: wtCache['modified pages evicted'] ?? 0,
          readTicketsAvailable: tickets.readAvailable,
          readTicketsTotal: tickets.readTotal,
          writeTicketsAvailable: tickets.writeAvailable,
          writeTicketsTotal: tickets.writeTotal
        }
      : null,

    cursors: {
      open: cursors?.open?.total ?? serverStatus['cursors']?.totalOpen ?? 0,
      noTimeout: cursors?.open?.noTimeout ?? serverStatus['cursors']?.totalNoTimeout ?? 0,
      timedOut: cursors?.timedOut ?? serverStatus['cursors']?.timedOut ?? 0
    },

    documentMetrics: {
      returned: docMetrics?.returned ?? 0,
      inserted: docMetrics?.inserted ?? 0,
      updated: docMetrics?.updated ?? 0,
      deleted: docMetrics?.deleted ?? 0
    },

    queryExecutor: {
      scanned: queryExec?.scanned ?? 0,
      scannedObjects: queryExec?.scannedObjects ?? 0
    },

    replication: replicationData,

    collectedAt: new Date().toISOString()
  };
}
