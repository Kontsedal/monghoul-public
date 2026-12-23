/**
 * The MongoDB card spec: every card, row, tooltip and threshold the metrics view
 * shows for a MongoDB server.
 *
 * Split from `mongodb.monitorAdapter.ts` on the line between "what the sample says" (the model and
 * the health strip, there) and "what the cards print" (here).
 */

import { formatPercent } from '@renderer/utils/formatters';
import {
  formatBytes,
  formatNumber,
  formatRate,
  getRateSparkData,
  getSparkData,
  readKey
} from '../clusterMonitor.helpers';
import type {
  MembersCardSpec,
  MetricCardSpec,
  MetricItemSpec,
  MonitorCardInput,
  MonitorCards,
  MonitorModel,
  MonitorTotal
} from '../monitorModel';

/** A sparkline reader for one key of a model sample. */
const reader =
  (name: string) =>
  (model: MonitorModel): number =>
    readKey(model, name);

/**
 * The four cards that lead: connections, operations, scan efficiency, the WiredTiger cache.
 *
 * ## Why these four
 *
 * Memory is two rows, physical and virtual, and neither carries a threshold anyone acts on: it is
 * context, so it sits in the band. The cache leads because it has an eviction trigger, a fill
 * percentage that crosses it, and two page rates: it is the card someone opens this tab to read.
 *
 * Scan efficiency earns a lead slot on one row alone. Scan-to-return ratio is the metric that
 * predicts an index problem before anything else on the screen moves, which is exactly what a
 * lead tier is for.
 *
 * ## What "lead" means mechanically
 *
 * One `emphasis` row per card — a larger value and a wider sparkline — and a `ThresholdBar`
 * wherever the card has a real denominator.
 */
function leadCards({ model, samples, sparkTs, rateSparkTs, rates }: MonitorCardInput) {
  const g = (name: string) => model.gauges[name] ?? 0;
  // A rate needs two samples: the first shows no number, not a false 0.
  const rate = (name: string) => (rates ? formatRate(rates[name] ?? 0) : '—');

  const current = g('connectionsCurrent');
  const available = g('connectionsAvailable');
  const connectionTotal = current + available;
  const connectionUsage = connectionTotal > 0 ? (current / connectionTotal) * 100 : 0;
  const hasCache = !model.unavailable.some((u) => u.section === 'cache');
  const cacheSize = g('cacheSize');
  const cacheUsed = g('cacheUsed');
  const cacheFill = hasCache && cacheSize > 0 ? (cacheUsed / cacheSize) * 100 : 0;
  /* `null` rather than 0: no reads is not a ratio of zero, and the row says so in words. */
  const docsReturned = rates?.['docsReturned'] ?? 0;
  const scanRatio = rates && docsReturned > 0 ? (rates['docsScanned'] ?? 0) / docsReturned : null;

  const connectionItems: MetricItemSpec[] = [
    {
      kind: 'row',
      key: 'current',
      label: 'Current',
      value: formatNumber(current),
      tooltip: 'Clients connected right now, including this monitoring connection',
      sparkData: getSparkData(samples, reader('connectionsCurrent')),
      sparkTimestamps: sparkTs,
      emphasis: true
    },
    {
      kind: 'row',
      key: 'available',
      label: 'Available',
      value: formatNumber(available),
      tooltip: 'Remaining connection slots. When 0, new connections will be rejected'
    }
  ];
  if (available > 0) {
    /* `formatPercent`, not `Math.round`: a healthy pool is 148 of 51,200 connections, which
       rounded to `0%` above an apparently empty bar. A metric that reads zero when it is
       fine is one nobody can use to tell fine from broken. */
    connectionItems.push({
      kind: 'bar',
      key: 'usage',
      label: 'Usage',
      percent: connectionUsage,
      display: formatPercent(connectionUsage)
    });
  }

  const cards: MetricCardSpec[] = [
    {
      key: 'connections',
      tier: 'lead',
      title: 'Connections',
      icon: 'hub',
      tooltip: 'Client connections to MongoDB. Watch for pool exhaustion when usage nears 100%.',
      items: connectionItems
    },
    {
      key: 'operations',
      tier: 'lead',
      title: 'Operations / sec',
      icon: 'speed',
      tooltip:
        'Rate of database operations computed from the change between consecutive polls. Sudden spikes may indicate increased load.',
      items: [
        {
          kind: 'row',
          key: 'query',
          label: 'Query',
          value: rate('query'),
          tooltip: 'find() and findOne() operations per second',
          sparkData: getRateSparkData(samples, reader('query')),
          sparkTimestamps: rateSparkTs,
          emphasis: true
        },
        {
          kind: 'row',
          key: 'insert',
          label: 'Insert',
          value: rate('insert'),
          tooltip: 'insertOne() and insertMany() operations per second',
          sparkData: getRateSparkData(samples, reader('insert')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'update',
          label: 'Update',
          value: rate('update'),
          tooltip: 'updateOne(), updateMany(), and replaceOne() operations per second',
          sparkData: getRateSparkData(samples, reader('update')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'delete',
          label: 'Delete',
          value: rate('delete'),
          tooltip: 'deleteOne() and deleteMany() operations per second',
          sparkData: getRateSparkData(samples, reader('delete')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'command',
          label: 'Command',
          value: rate('command'),
          tooltip: 'Administrative and internal commands (isMaster, buildInfo, serverStatus, etc.)',
          sparkData: getRateSparkData(samples, reader('command')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'getmore',
          label: 'Getmore',
          value: rate('getmore'),
          tooltip:
            'Requests to fetch the next batch from an open cursor (e.g., iterating large result sets)',
          sparkData: getRateSparkData(samples, reader('getmore')),
          sparkTimestamps: rateSparkTs
        }
      ]
    },
    /* Scan efficiency — the ratio leads, because it is the row that predicts trouble. */
    {
      key: 'scan',
      tier: 'lead',
      title: 'Scan Efficiency',
      icon: 'filter',
      tooltip:
        'How efficiently queries use indexes. Ideally, scanned docs should be close to returned docs. A high ratio means queries are examining many documents to find few matches.',
      items: [
        /*
          Rendered even when there is nothing to divide. Gating the row on `docsReturned > 0`
          would make the card a two-row card beside a ten-row one on an idle server, and a lead
          card that changes its own height with traffic cannot be laid out.
        */
        {
          kind: 'row',
          key: 'scanToReturn',
          label: 'Scan-to-return',
          tooltip:
            'Docs scanned per doc returned. 1x is perfect index usage. >10x strongly suggests missing or inefficient indexes.',
          value: scanRatio === null ? '—' : `${formatRate(scanRatio)}x`,
          subValue:
            scanRatio === null
              ? 'no reads yet'
              : scanRatio > 10
                ? 'high — check indexes'
                : undefined,
          emphasis: true
        },
        {
          kind: 'row',
          key: 'keysScanned',
          label: 'Keys scanned / sec',
          value: rate('keysScanned'),
          tooltip:
            "Index entries examined per second. High values with low returns suggest indexes that don't fully cover queries.",
          sparkData: getRateSparkData(samples, reader('keysScanned')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'docsScanned',
          label: 'Docs scanned / sec',
          value: rate('docsScanned'),
          tooltip:
            'Collection documents examined per second. If much higher than docs returned, queries are doing collection scans.',
          sparkData: getRateSparkData(samples, reader('docsScanned')),
          sparkTimestamps: rateSparkTs
        }
      ]
    }
  ];

  if (hasCache) cards.push(cacheCard(model, samples, sparkTs, rateSparkTs, rate, cacheFill));
  return cards;
}

function cacheCard(
  model: MonitorModel,
  samples: MonitorCardInput['samples'],
  sparkTs: number[],
  rateSparkTs: number[],
  rate: (name: string) => string,
  cacheFill: number
): MetricCardSpec {
  const g = (name: string) => model.gauges[name] ?? 0;
  const readTotal = g('readTicketsTotal');
  const readAvailable = g('readTicketsAvailable');
  const writeTotal = g('writeTicketsTotal');
  const writeAvailable = g('writeTicketsAvailable');
  const items: MetricItemSpec[] = [
    {
      kind: 'row',
      key: 'used',
      label: 'Used',
      value: formatBytes(g('cacheUsed')),
      subValue: `of ${formatBytes(g('cacheSize'))}`,
      tooltip:
        'How much of the cache is occupied. >80% triggers heavier eviction, >95% is critical.',
      sparkData: getSparkData(samples, reader('cacheUsed')),
      sparkTimestamps: sparkTs,
      emphasis: true
    }
  ];
  if (g('cacheSize') > 0) {
    items.push({
      kind: 'bar',
      key: 'cacheFill',
      label: 'Cache fill',
      percent: cacheFill,
      display: `${Math.round(cacheFill)}%`
    });
  }
  items.push(
    {
      kind: 'row',
      key: 'dirty',
      label: 'Dirty',
      value: formatBytes(g('dirtyBytes')),
      tooltip:
        'Modified pages not yet written to disk. High values increase checkpoint duration and recovery time.',
      sparkData: getSparkData(samples, reader('dirtyBytes')),
      sparkTimestamps: sparkTs
    },
    {
      kind: 'row',
      key: 'pagesRead',
      label: 'Pages read / sec',
      value: rate('wtPagesRead'),
      tooltip:
        'Pages loaded from disk into cache. High rates may mean the cache is too small for the working set.',
      sparkData: getRateSparkData(samples, reader('wtPagesRead')),
      sparkTimestamps: rateSparkTs
    },
    {
      kind: 'row',
      key: 'pagesWritten',
      label: 'Pages written / sec',
      value: rate('wtPagesWritten'),
      tooltip: 'Pages flushed from cache to disk, including during checkpoints.',
      sparkData: getRateSparkData(samples, reader('wtPagesWritten')),
      sparkTimestamps: rateSparkTs
    }
  );
  /*
    Hidden entirely when the server does not report tickets (the sidecar reads them where each
    server version keeps them). `total: 0` means "not reported" and says nothing: a
    default total of 128 with 0 available would paint two full red bars reading `0 / 128 free`,
    the alarm state, on the calmest possible cluster.

    The useful question is how close to zero AVAILABLE has got, and `104 / 128` makes a reader do
    the division. The bar shows PRESSURE, the tickets in use, so a full bar means contention,
    matching every other bar on the screen where full is bad.
  */
  if (readTotal + writeTotal > 0) {
    items.push({
      kind: 'group',
      key: 'tickets',
      heading: 'Tickets (concurrency)',
      layout: 'ruled',
      items: [
        {
          kind: 'bar',
          key: 'readTickets',
          label: 'Read tickets in use',
          percent: readTotal > 0 ? ((readTotal - readAvailable) / readTotal) * 100 : 0,
          display: `${readTotal - readAvailable} / ${readTotal} in use`
        },
        {
          kind: 'bar',
          key: 'writeTickets',
          label: 'Write tickets in use',
          percent: writeTotal > 0 ? ((writeTotal - writeAvailable) / writeTotal) * 100 : 0,
          display: `${writeTotal - writeAvailable} / ${writeTotal} in use`
        }
      ]
    });
  }
  return {
    key: 'cache',
    tier: 'lead',
    title: 'WiredTiger Cache',
    icon: 'storage',
    tooltip:
      'In-memory cache for hot data. When full, WiredTiger evicts pages to make room — high eviction pressure degrades performance.',
    items
  };
}

/**
 * The five cards you scan rather than read — memory, network, documents, cursors, the global
 * lock. Replication is NOT here: it is full-width, and a column flow has no column-span, so the
 * container renders it after the band.
 *
 * No card here claims an `emphasis` row. Row counts run from two (memory) to six (the lock, with
 * its two sub-headings). The lifetime totals of network, documents and cursors are folded away
 * (`MonitorCards.totals`). **Cursors keeps `Timed out`**, the one cumulative counter whose trend
 * is the signal: its own tooltip says a rising count means clients are not iterating cursors to
 * completion, so it holds its sparkline.
 */
function bandCards({ model, samples, sparkTs, rateSparkTs, rates }: MonitorCardInput) {
  const g = (name: string) => model.gauges[name] ?? 0;
  // A rate needs two samples: the first shows no number, not a false 0.
  const rate = (name: string) => (rates ? formatRate(rates[name] ?? 0) : '—');
  const bytes = (name: string) => (rates ? formatBytes(rates[name] ?? 0) : '0 B');

  const cards: MetricCardSpec[] = [
    {
      key: 'memory',
      tier: 'band',
      title: 'Memory',
      icon: 'memory',
      tooltip:
        'RAM used by the mongod process as reported by the OS. Steadily growing physical memory may indicate a memory leak or growing working set.',
      items: [
        {
          kind: 'row',
          key: 'physical',
          label: 'Physical',
          value: `${g('memoryResident')} MB`,
          tooltip:
            'Actual physical RAM consumed by mongod. This is the most meaningful memory metric.',
          sparkData: getSparkData(samples, reader('memoryResident')),
          sparkTimestamps: sparkTs
        },
        {
          kind: 'row',
          key: 'virtual',
          label: 'Virtual',
          value: `${g('memoryVirtual')} MB`,
          tooltip:
            "Total address space including RAM, swap, and memory-mapped files. Usually much larger than physical — that's normal.",
          sparkData: getSparkData(samples, reader('memoryVirtual')),
          sparkTimestamps: sparkTs
        }
      ]
    },
    {
      key: 'network',
      tier: 'band',
      title: 'Network',
      icon: 'swap',
      tooltip:
        'Data transferred between MongoDB and its clients. Unusually high traffic may indicate large queries or missing projections.',
      items: [
        {
          kind: 'row',
          key: 'in',
          label: 'In / sec',
          value: bytes('netIn'),
          tooltip: 'Data received by the server from clients (queries, inserts, etc.)',
          sparkData: getRateSparkData(samples, reader('netIn')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'out',
          label: 'Out / sec',
          value: bytes('netOut'),
          tooltip: 'Data sent from the server to clients (query results, responses)',
          sparkData: getRateSparkData(samples, reader('netOut')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'requests',
          label: 'Requests / sec',
          value: rate('requests'),
          tooltip: 'Total network requests handled per second',
          sparkData: getRateSparkData(samples, reader('requests')),
          sparkTimestamps: rateSparkTs
        }
      ]
    },
    {
      key: 'documents',
      tier: 'band',
      title: 'Documents / sec',
      icon: 'document',
      tooltip:
        'Rate of document-level operations across all collections. Compare with Operations/sec to understand the document-per-operation ratio.',
      items: [
        {
          kind: 'row',
          key: 'returned',
          label: 'Returned',
          value: rate('docsReturned'),
          tooltip: 'Documents sent back to clients from queries',
          sparkData: getRateSparkData(samples, reader('docsReturned')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'inserted',
          label: 'Inserted',
          value: rate('docsInserted'),
          tooltip: 'Documents added via insert operations per second',
          sparkData: getRateSparkData(samples, reader('docsInserted')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'updated',
          label: 'Updated',
          value: rate('docsUpdated'),
          tooltip: 'Documents modified via update operations per second',
          sparkData: getRateSparkData(samples, reader('docsUpdated')),
          sparkTimestamps: rateSparkTs
        },
        {
          kind: 'row',
          key: 'deleted',
          label: 'Deleted',
          value: rate('docsDeleted'),
          tooltip: 'Documents removed via delete operations per second',
          sparkData: getRateSparkData(samples, reader('docsDeleted')),
          sparkTimestamps: rateSparkTs
        }
      ]
    },
    {
      key: 'cursors',
      tier: 'band',
      title: 'Cursors',
      icon: 'cursor',
      tooltip:
        'Server-side iterators for query results. Each open cursor holds resources. Leaked cursors (not properly closed) waste memory.',
      items: [
        {
          kind: 'row',
          key: 'open',
          label: 'Open',
          value: formatNumber(g('cursorsOpen')),
          tooltip:
            'Currently active cursors. A sudden spike may indicate cursor leaks in application code.',
          sparkData: getSparkData(samples, reader('cursorsOpen')),
          sparkTimestamps: sparkTs
        },
        {
          kind: 'row',
          key: 'noTimeout',
          label: 'No timeout',
          value: formatNumber(g('cursorsNoTimeout')),
          tooltip:
            "Cursors with noCursorTimeout flag — they won't auto-expire. Too many can exhaust server resources.",
          sparkData: getSparkData(samples, reader('cursorsNoTimeout')),
          sparkTimestamps: sparkTs
        },
        /* Cumulative, and it STAYS — the only lifetime counter whose trend is the signal. */
        {
          kind: 'row',
          key: 'timedOut',
          label: 'Timed out',
          value: formatNumber(model.counters['cursorsTimedOut'] ?? 0),
          tooltip:
            'Cursors closed by the server after 10 min of inactivity. A rising count may indicate clients not iterating cursors to completion.',
          sparkData: getSparkData(samples, reader('cursorsTimedOut')),
          sparkTimestamps: sparkTs
        }
      ]
    },
    /*
      No `ThresholdBar` in the lock card, and it is the one card where that was considered and
      rejected: a bar needs a denominator and a lock queue has no maximum. "How full is the
      queue" is not a question it can answer. Depth is already toned on the health strip.
    */
    {
      key: 'lock',
      tier: 'band',
      title: 'Global Lock',
      icon: 'lock',
      tooltip:
        'Server-wide lock contention. Non-zero queue values mean operations are waiting for locks — a sign of contention.',
      items: [
        {
          kind: 'group',
          key: 'active',
          heading: 'Active Clients',
          layout: 'stack',
          items: [
            {
              kind: 'row',
              key: 'activeReaders',
              label: 'Readers',
              value: formatNumber(g('activeReaders')),
              tooltip: 'Clients currently performing read operations',
              sparkData: getSparkData(samples, reader('activeReaders')),
              sparkTimestamps: sparkTs
            },
            {
              kind: 'row',
              key: 'activeWriters',
              label: 'Writers',
              value: formatNumber(g('activeWriters')),
              tooltip: 'Clients currently performing write operations',
              sparkData: getSparkData(samples, reader('activeWriters')),
              sparkTimestamps: sparkTs
            }
          ]
        },
        {
          kind: 'group',
          key: 'queue',
          heading: 'Queue',
          layout: 'ruledStack',
          items: [
            {
              kind: 'row',
              key: 'queueReaders',
              label: 'Readers',
              value: formatNumber(g('queueReaders')),
              tooltip: 'Read operations waiting for a lock. Should be 0 in normal operation.',
              sparkData: getSparkData(samples, reader('queueReaders')),
              sparkTimestamps: sparkTs
            },
            {
              kind: 'row',
              key: 'queueWriters',
              label: 'Writers',
              value: formatNumber(g('queueWriters')),
              tooltip: 'Write operations waiting for a lock. Should be 0 in normal operation.',
              sparkData: getSparkData(samples, reader('queueWriters')),
              sparkTimestamps: sparkTs
            }
          ]
        }
      ]
    }
  ];
  return cards;
}

function membersCard(model: MonitorModel): MembersCardSpec | null {
  if (model.server.group === null) return null;
  return {
    title: `Replica Set: ${model.server.group}`,
    tooltip:
      'Health and status of each replica set member. Green dot = healthy. Lag shows how far a secondary is behind the primary — high lag means stale reads.',
    members: model.members
  };
}

/**
 * The five cumulative figures, folded under "Lifetime totals". They do not move perceptibly
 * inside a session, so they are not in the live cards. `Cursors → Timed out` is not here: its trend
 * is
 * the signal, so it keeps its sparkline in its card.
 */
function totals(model: MonitorModel): MonitorTotal[] {
  const c = (name: string) => model.counters[name] ?? 0;
  return [
    {
      label: 'Connections created',
      value: formatNumber(c('connectionsCreated')),
      tooltip: 'Total connections opened since server start'
    },
    {
      label: 'Network in',
      value: formatBytes(c('netIn')),
      tooltip: 'Cumulative data received from clients since server start'
    },
    {
      label: 'Network out',
      value: formatBytes(c('netOut')),
      tooltip: 'Cumulative data sent to clients since server start'
    },
    {
      label: 'Documents returned',
      value: formatNumber(c('docsReturned')),
      tooltip: 'Cumulative documents returned to clients since server start'
    },
    {
      label: 'Documents inserted',
      value: formatNumber(c('docsInserted')),
      tooltip: 'Cumulative documents inserted since server start'
    }
  ];
}

/** The MongoDB card spec: lead and band cards, the replica set, the lifetime totals. */
export function mongodbCards(input: MonitorCardInput): MonitorCards {
  return {
    flow: [...leadCards(input), ...bandCards(input)],
    members: membersCard(input.model),
    totals: totals(input.model)
  };
}
