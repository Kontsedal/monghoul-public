/**
 * What the Cluster Monitor tab reads: a `serverStatus` snapshot, the replica-set members, the
 * running ops and the profiler. The numbers are interesting rather than healthy (a small read
 * queue, a lagging secondary, a cache past its eviction trigger, one slow operation), because a
 * healthy cluster paints every gauge the same.
 */

import { uneven } from './monitoringSignal';

const COLLECTED_AT = '2026-10-31T09:59:00.000Z';
const UPTIME_SECONDS = 1_307_141; // 15d 3h 5m

export const SERVER_STATUS = {
  host: 'shop-prod-shard-00-00.f8k2n.mongodb.net:27017',
  version: '7.0.14',
  uptime: UPTIME_SECONDS,
  localTime: COLLECTED_AT,
  process: 'mongod',
  storageEngine: 'wiredTiger',
  connections: { current: 148, available: 51_052, totalCreated: 3_284_561 },
  memory: { resident: 3_840, virtual: 5_120 },
  opcounters: {
    insert: 8_429_100,
    query: 47_231_400,
    update: 12_893_200,
    delete: 1_429_300,
    getmore: 3_821_100,
    command: 89_421_000
  },
  network: { bytesIn: 28_429_000_000, bytesOut: 142_890_000_000, numRequests: 163_824_500 },
  globalLock: {
    // A queue that is not empty: two readers waiting is what the gauge exists to show.
    currentQueue: { total: 2, readers: 2, writers: 0 },
    activeClients: { total: 19, readers: 15, writers: 4 }
  },
  wiredTiger: {
    cacheSize: 3_221_225_472,
    // 78% full — over the in-memory eviction trigger, so the cache gauge is in its warning band.
    cacheUsed: 2_512_556_032,
    dirtyBytes: 96_468_992,
    pagesRead: 4_821_000,
    pagesWritten: 1_293_000,
    evictedUnmodified: 128_000,
    evictedModified: 42_000,
    readTicketsAvailable: 104,
    readTicketsTotal: 128,
    writeTicketsAvailable: 126,
    writeTicketsTotal: 128
  },
  cursors: { open: 31, noTimeout: 2, timedOut: 1_847 },
  documentMetrics: {
    returned: 39_421_000,
    inserted: 8_429_100,
    updated: 12_893_200,
    deleted: 1_429_300
  },
  queryExecutor: { scanned: 89_421_000, scannedObjects: 67_293_000 },
  replication: {
    setName: 'atlas-shop-prod-shard-0',
    myState: 1,
    members: [
      {
        name: 'shop-prod-shard-00-00.f8k2n.mongodb.net:27017',
        stateStr: 'PRIMARY',
        health: 1,
        self: true,
        uptime: UPTIME_SECONDS,
        pingMs: 0,
        lagSeconds: 0,
        optimeDate: COLLECTED_AT,
        lastHeartbeat: null
      },
      {
        name: 'shop-prod-shard-00-01.f8k2n.mongodb.net:27017',
        stateStr: 'SECONDARY',
        health: 1,
        self: false,
        uptime: UPTIME_SECONDS - 240,
        pingMs: 1,
        lagSeconds: 0,
        optimeDate: COLLECTED_AT,
        lastHeartbeat: '2026-10-31T09:58:59.000Z'
      },
      {
        // One second behind, so the lag column has a non-zero value to format and colour.
        name: 'shop-prod-shard-00-02.f8k2n.mongodb.net:27017',
        stateStr: 'SECONDARY',
        health: 1,
        self: false,
        uptime: UPTIME_SECONDS - 410,
        pingMs: 3,
        lagSeconds: 1,
        optimeDate: '2026-10-31T09:58:59.000Z',
        lastHeartbeat: '2026-10-31T09:58:58.000Z'
      }
    ]
  },
  collectedAt: COLLECTED_AT
};

/**
 * `$currentOp` output as the router projects it (`namespace`, `durationSecs`, `commandShape`), not
 * as the server spells it, because the raw names never reach the renderer. One slow operation and
 * two ordinary ones.
 */
export const CURRENT_OPS = {
  operations: [
    {
      opid: 418_294_012,
      type: 'getmore',
      namespace: 'shop.orders',
      durationSecs: 42,
      durationMicros: 42_118_400,
      planSummary: 'COLLSCAN',
      commandShape: '{ getMore: …, collection: "orders", batchSize: 1000 }',
      rawCommand: { getMore: 8_129_401_293, collection: 'orders', batchSize: 1000 },
      client: '10.4.19.221:52118',
      appName: 'reporting-worker',
      description: 'conn184291',
      waitingForLock: false,
      numYields: 8_412
    },
    {
      opid: 418_294_881,
      type: 'query',
      namespace: 'analytics.events',
      durationSecs: 3,
      durationMicros: 3_204_100,
      planSummary: 'IXSCAN { ts: -1 }',
      commandShape: '{ find: "events", filter: { name: "purchase" }, limit: 1000 }',
      rawCommand: { find: 'events', filter: { name: 'purchase' }, limit: 1000 },
      client: '10.4.19.108:41902',
      appName: 'monghoul',
      description: 'conn184402',
      waitingForLock: false,
      numYields: 12
    },
    {
      // Blocked on a lock — the one row whose waiting flag is set, so the column means something.
      opid: 418_294_902,
      type: 'update',
      namespace: 'shop.customers',
      durationSecs: 0,
      durationMicros: 41_200,
      planSummary: 'IXSCAN { email: 1 }',
      commandShape: '{ update: "customers" }',
      rawCommand: { update: 'customers' },
      client: '10.4.19.77:38104',
      appName: 'checkout-api',
      description: 'conn184418',
      waitingForLock: true,
      numYields: 0
    }
  ],
  collectedAt: COLLECTED_AT
};

/** The router drops `local`, `config` and `admin` before answering. */
export const DATABASE_NAMES = { databases: ['shop', 'analytics'] };

/** Level 1 — profiling slow operations only, which is the setting the toggle shows as partial. */
export const PROFILER_STATUS = { level: 1, slowms: 100 };

export const PROFILER_ENTRIES = {
  entries: [
    {
      ts: '2026-10-31T09:57:41.204Z',
      millis: 1_284,
      op: 'query',
      ns: 'shop.orders',
      planSummary: 'COLLSCAN',
      keysExamined: 0,
      docsExamined: 1_847_291,
      nreturned: 42,
      responseLength: 18_402,
      client: '10.4.19.221:52118',
      appName: 'reporting-worker',
      user: 'app_user@admin',
      command: { find: 'orders', filter: { 'shipping.country': 'DE' } },
      commandShape: '{ find: "orders", filter: { "shipping.country": "DE" } }'
    },
    {
      ts: '2026-10-31T09:53:12.881Z',
      millis: 402,
      op: 'command',
      ns: 'analytics.events',
      planSummary: 'IXSCAN { name: 1, ts: -1 }',
      keysExamined: 184_200,
      docsExamined: 184_200,
      nreturned: 30,
      responseLength: 4_120,
      client: '10.4.19.108:41902',
      appName: 'monghoul',
      user: 'app_user@admin',
      command: { aggregate: 'events' },
      commandShape: '{ aggregate: "events" }'
    },
    {
      ts: '2026-10-31T09:44:03.118Z',
      millis: 118,
      op: 'update',
      ns: 'shop.customers',
      planSummary: 'IXSCAN { email: 1 }',
      keysExamined: 1,
      docsExamined: 1,
      nreturned: 0,
      responseLength: 84,
      client: '10.4.19.77:38104',
      appName: 'checkout-api',
      user: 'checkout_api@shop',
      command: { update: 'customers' },
      commandShape: '{ update: "customers" }'
    }
  ]
};

/**
 * A serverStatus that moves, for the sparklines. The monitor builds its history from successive
 * `collectedAt` values, so a static fixture gives one entry and no sparkline or rate shows. Each
 * call advances the clock by the poll interval and walks every subsystem the grid reads.
 *
 * Each counter gets its own period and amplitude, seeded off `tick` alone: deterministic for the
 * screenshot catalog, and out of phase so no two cards look alike. A constant increment would draw
 * flat rate sparks. Bounded values oscillate inside their real ranges.
 *
 * Whether a story refetches is the story's job: `Tab Views/Cluster Monitor With History` uses Pause
 * and Resume, which refetches.
 */
export function movingServerStatus(): () => typeof SERVER_STATUS {
  let tick = 0;
  return () => {
    tick += 1;
    const t = new Date(Date.parse(COLLECTED_AT) + tick * 5_000).toISOString();

    /**
     * A counter whose RATE varies: the per-tick increment is `per` modulated by a sine of the
     * tick, so successive deltas differ and the rate spark has a shape. Summed rather than
     * multiplied by `tick`, so the series is monotonic — these are cumulative counters and a
     * counter that goes backwards makes `computeRate` produce a negative rate.
     */
    const wave = (base: number, per: number, phase: number): number => {
      let total = base;
      for (let n = 1; n <= tick; n++) {
        total += Math.round(per * (1 + 0.55 * uneven(n, phase)));
      }
      return total;
    };

    /** A bounded value that oscillates inside its own range instead of growing. */
    const swing = (base: number, amplitude: number, phase: number): number =>
      Math.round(base + amplitude * uneven(tick, phase));

    const wt = SERVER_STATUS.wiredTiger;
    return {
      ...SERVER_STATUS,
      localTime: t,
      collectedAt: t,
      uptime: UPTIME_SECONDS + tick * 5,
      connections: {
        ...SERVER_STATUS.connections,
        current: swing(SERVER_STATUS.connections.current + 12, 22, 0),
        available: SERVER_STATUS.connections.available - swing(12, 22, 0),
        totalCreated: wave(SERVER_STATUS.connections.totalCreated, 90, 0.4)
      },
      opcounters: {
        insert: wave(SERVER_STATUS.opcounters.insert, 140, 0),
        query: wave(SERVER_STATUS.opcounters.query, 1_900, 1.1),
        update: wave(SERVER_STATUS.opcounters.update, 320, 2.2),
        delete: wave(SERVER_STATUS.opcounters.delete, 25, 3.3),
        getmore: wave(SERVER_STATUS.opcounters.getmore, 210, 4.4),
        command: wave(SERVER_STATUS.opcounters.command, 2_600, 5.5)
      },
      /*
       * `documentMetrics` and `queryExecutor` move too: Scan Efficiency's headline row needs
       * `rates.docsReturned > 0`. Scanned grows far faster than returned, so the ratio is in the
       * double digits, the state the card exists to catch.
       */
      documentMetrics: {
        returned: wave(SERVER_STATUS.documentMetrics.returned, 2_400, 1.3),
        inserted: wave(SERVER_STATUS.documentMetrics.inserted, 320, 2.5),
        updated: wave(SERVER_STATUS.documentMetrics.updated, 740, 3.7),
        deleted: wave(SERVER_STATUS.documentMetrics.deleted, 60, 4.9)
      },
      queryExecutor: {
        scanned: wave(SERVER_STATUS.queryExecutor.scanned, 96_000, 0.2),
        scannedObjects: wave(SERVER_STATUS.queryExecutor.scannedObjects, 71_000, 1.6)
      },
      // Was static, so all three network rows read `0` — the one place the grid looked broken
      // rather than quiet.
      network: {
        bytesIn: wave(SERVER_STATUS.network.bytesIn, 4_100_000, 0.7),
        bytesOut: wave(SERVER_STATUS.network.bytesOut, 19_500_000, 1.9),
        numRequests: wave(SERVER_STATUS.network.numRequests, 5_400, 3.1)
      },
      memory: {
        ...SERVER_STATUS.memory,
        resident: swing(SERVER_STATUS.memory.resident, 90, 1.4),
        virtual: swing(SERVER_STATUS.memory.virtual, 60, 2.6)
      },
      globalLock: {
        currentQueue: (() => {
          const readers = Math.max(0, swing(2, 3, 0.5));
          const writers = Math.max(0, swing(1, 2, 2.4));
          return { total: readers + writers, readers, writers };
        })(),
        activeClients: (() => {
          const readers = Math.max(1, swing(15, 6, 1.2));
          const writers = Math.max(0, swing(4, 3, 3.0));
          return { total: readers + writers, readers, writers };
        })()
      },
      wiredTiger: {
        ...wt,
        // Oscillates across the 78% eviction trigger rather than sitting on it, so the cache
        // gauge is photographed both inside and outside its warning band.
        cacheUsed: swing(wt.cacheUsed, 180_000_000, 0.3),
        dirtyBytes: swing(wt.dirtyBytes, 34_000_000, 1.7),
        pagesRead: wave(wt.pagesRead, 1_450, 2.1),
        pagesWritten: wave(wt.pagesWritten, 380, 4.0),
        evictedUnmodified: wave(wt.evictedUnmodified, 210, 0.9),
        evictedModified: wave(wt.evictedModified, 64, 2.8),
        readTicketsAvailable: Math.max(0, swing(96, 22, 1.1)),
        writeTicketsAvailable: Math.max(0, swing(118, 10, 2.9))
      }
    };
  };
}

const IDLE_COLLECTED_AT = '2026-10-31T09:59:00.000Z';
const IDLE_UPTIME = 406_080; // 4d 16h 48m

/**
 * A server with nothing happening. A busy server fills every card to about the same height, so any
 * layout looks tidy; an idle one does not (Scan Efficiency drops its headline row). The idle case
 * here:
 *
 * - `replication: null`: a standalone `mongod`, so no replica-set card.
 * - No concurrency tickets: `total: 0`, not a default of 128, which would paint two full red bars.
 *   MongoDB 7.0 moved them out of `wiredTiger`.
 * - A cache at 0%: 4.5 MB of 14.6 GB, which `ThresholdBar` cannot draw.
 */
export const IDLE_SERVER_STATUS = {
  host: 'mongo',
  version: '8.0.15',
  uptime: IDLE_UPTIME,
  localTime: IDLE_COLLECTED_AT,
  process: 'mongod',
  storageEngine: 'wiredTiger',
  connections: { current: 7, available: 838_853, totalCreated: 412 },
  memory: { resident: 208, virtual: 3_625 },
  opcounters: { insert: 0, query: 0, update: 0, delete: 0, getmore: 0, command: 214_800 },
  network: { bytesIn: 41_200_000, bytesOut: 21_400_000_000, numRequests: 214_900 },
  globalLock: {
    currentQueue: { total: 0, readers: 0, writers: 0 },
    activeClients: { total: 0, readers: 0, writers: 0 }
  },
  wiredTiger: {
    cacheSize: 15_676_573_286,
    cacheUsed: 4_718_592,
    dirtyBytes: 51_712,
    pagesRead: 1_240,
    pagesWritten: 8_910,
    evictedUnmodified: 0,
    evictedModified: 0,
    // Not reported by this server, and 0/0 is how that is now said. See the note above.
    readTicketsAvailable: 0,
    readTicketsTotal: 0,
    writeTicketsAvailable: 0,
    writeTicketsTotal: 0
  },
  cursors: { open: 0, noTimeout: 0, timedOut: 0 },
  documentMetrics: { returned: 0, inserted: 0, updated: 0, deleted: 0 },
  queryExecutor: { scanned: 0, scannedObjects: 0 },
  replication: null,
  collectedAt: IDLE_COLLECTED_AT
};

/**
 * The idle server, advancing, so its sparklines and rates show. Only the driver's heartbeat traffic
 * moves (`command`, `numRequests` and the byte counters); `query`, `insert`, `update` and `delete`
 * stay at zero.
 */
export function idleServerStatus(): () => typeof IDLE_SERVER_STATUS {
  let tick = 0;
  return () => {
    tick += 1;
    const t = new Date(Date.parse(IDLE_COLLECTED_AT) + tick * 5_000).toISOString();
    /** A heartbeat: mostly steady, with the occasional larger beat so the spark is not a line. */
    const beat = (base: number, per: number, phase: number): number => {
      let total = base;
      for (let n = 1; n <= tick; n++) {
        total += Math.round(per * (1 + 0.35 * Math.sin(n * 1.7 + phase)));
      }
      return total;
    };
    const wt = IDLE_SERVER_STATUS.wiredTiger;
    return {
      ...IDLE_SERVER_STATUS,
      localTime: t,
      collectedAt: t,
      uptime: IDLE_UPTIME + tick * 5,
      opcounters: {
        ...IDLE_SERVER_STATUS.opcounters,
        command: beat(IDLE_SERVER_STATUS.opcounters.command, 10, 0.3)
      },
      network: {
        bytesIn: beat(IDLE_SERVER_STATUS.network.bytesIn, 940, 1.2),
        bytesOut: beat(IDLE_SERVER_STATUS.network.bytesOut, 501_000, 2.4),
        numRequests: beat(IDLE_SERVER_STATUS.network.numRequests, 10, 0.3)
      },
      wiredTiger: {
        ...wt,
        cacheUsed: wt.cacheUsed + tick * 24_576,
        dirtyBytes: tick % 4 === 0 ? 102_400 : 51_712,
        pagesRead: beat(wt.pagesRead, 1, 0.8),
        pagesWritten: beat(wt.pagesWritten, 3, 1.9)
      }
    };
  };
}
