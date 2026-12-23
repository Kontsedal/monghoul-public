/**
 * The PostgreSQL card spec. Lead cards: Connections, Transactions, Cache, Locks and waits. Band
 * cards: Tuples, Temp files, WAL, Checkpoints, Autovacuum, a picked database's table statistics,
 * database sizes, memory settings and pg_stat_statements. No stand-ins for MongoDB cards without a
 * source (no Network card, no memory gauge). An unavailable section becomes a "Not available"
 * notice with the server's hint; an unreported number prints `—`, never `0`.
 */

import { formatPercent } from '@renderer/utils/formatters';
import { formatNumber, formatSeconds, getSparkData, readOptional } from '../clusterMonitor.helpers';
import type { MetricCardSpec, MetricItemSpec, MonitorCards } from '../monitorModel';
import {
  bytesOf,
  type Input,
  msOf,
  NOT_REPORTED,
  noticeFor,
  reader,
  readers,
  sectionCard
} from './postgresql.monitorCardParts';
import { membersCard, totals } from './postgresql.monitorMembers';
import {
  CONNECTIONS_CRITICAL,
  CONNECTIONS_WARN,
  cacheHitPercent,
  formatHitPercent,
  isUnavailable,
  ordinaryConnectionLimit,
  type PostgresqlMonitorModel
} from './postgresql.monitorModel';

/** `None` when `section` was read, else `NOT_REPORTED`: an unread value is unknown. */
function noneWhenRead(model: PostgresqlMonitorModel, section: string): string {
  return isUnavailable(model, section) || model.sections?.[section as 'connections'] == null
    ? NOT_REPORTED
    : 'None';
}

import { databasesCard, statementsCard, tablesCard } from './postgresql.monitorTables';

function connectionsCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return sectionCard(
    model,
    ['connections'],
    {
      key: 'connections',
      tier: 'lead',
      title: 'Connections',
      icon: 'hub',
      tooltip:
        'Client sessions of the server. Watch the usage of max_connections: a full server refuses new sessions.'
    },
    () => {
      const items: MetricItemSpec[] = [
        {
          ...r.gauge(
            'connected',
            'Connected',
            'backends',
            'Client sessions connected to a database, this monitor included (pg_stat_database).'
          ),
          emphasis: true
        },
        r.gauge('active', 'Active', 'active', 'Sessions that run a statement now.'),
        r.gauge('idle', 'Idle', 'idle', 'Sessions that wait for the client.'),
        {
          ...r.gauge(
            'idleInTransaction',
            'Idle in transaction',
            'idleInTransaction',
            'Sessions in an open transaction that run nothing. They hold their locks and keep vacuum from removing rows.'
          ),
          ...longestIdle(model)
        }
      ];
      const backends = readOptional(model, 'backends');
      const limit = ordinaryConnectionLimit(model);
      if (backends !== null && limit !== null && limit > 0) {
        const percent = (backends / limit) * 100;
        // The ordinary roles' slots, and the chip's thresholds.
        items.push({
          kind: 'bar',
          key: 'usage',
          label: `Usage of ${formatNumber(limit)} ordinary slots`,
          percent,
          display: formatPercent(percent),
          thresholds: { warn: CONNECTIONS_WARN, critical: CONNECTIONS_CRITICAL }
        });
      }
      const own = noticeFor(model, 'connections-own', ['otherSessions'], 'Your own sessions only');
      if (own) items.push(own);
      return items;
    }
  );
}

function longestIdle(model: PostgresqlMonitorModel): { subValue?: string } {
  const seconds = readOptional(model, 'longestIdleInTransactionSeconds');
  return seconds === null ? {} : { subValue: `longest ${formatSeconds(seconds)}` };
}

function transactionsCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return sectionCard(
    model,
    ['database'],
    {
      key: 'transactions',
      tier: 'lead',
      title: 'Transactions / sec',
      icon: 'speed',
      tooltip:
        'Transactions of every database, from the change of pg_stat_database between two samples.'
    },
    () => [
      {
        ...r.rate('commits', 'Commits', 'xactCommit', 'Transactions committed per second.'),
        emphasis: true
      },
      r.rate('rollbacks', 'Rollbacks', 'xactRollback', 'Transactions rolled back per second.'),
      {
        ...r.plain(
          'deadlocks',
          'Deadlocks',
          'deadlocks',
          'Deadlocks since the statistics were reset. A rising count means two sessions lock rows in opposite order.'
        ),
        sparkData: getSparkData(input.samples, reader('deadlocks')),
        sparkTimestamps: input.sparkTs
      },
      r.plain(
        'longestTransaction',
        'Longest transaction',
        'longestTransactionSeconds',
        'The oldest open transaction of a session the role can read.',
        formatSeconds,
        // "None" only when the read succeeded and found none.
        noneWhenRead(model, 'connections')
      ),
      r.plain(
        'longestQuery',
        'Longest query',
        'longestQuerySeconds',
        'The statement that has run longest now.',
        formatSeconds,
        noneWhenRead(model, 'connections')
      )
    ]
  );
}

function cacheCard(input: Input): MetricCardSpec {
  const { model, rates } = input;
  const r = readers(input);
  return sectionCard(
    model,
    ['cache'],
    {
      key: 'cache',
      tier: 'lead',
      title: 'Cache',
      icon: 'storage',
      tooltip:
        'Block reads the shared buffers answered. Below 99% on a busy server, the working set may not fit shared_buffers.'
    },
    () => {
      const hit = cacheHitPercent(model, rates);
      return [
        {
          kind: 'row',
          key: 'hitRatio',
          label: 'Hit ratio',
          value: hit ? formatHitPercent(hit.percent) : NOT_REPORTED,
          subValue: !hit
            ? 'no reads yet'
            : hit.percent < 99
              ? 'low — check shared_buffers'
              : hit.recent
                ? undefined
                : 'since reset',
          tooltip:
            'Blocks found in the shared buffers per block read, over the last interval. Before two samples, since the statistics were reset.',
          emphasis: true
        },
        r.rate('hits', 'Hits / sec', 'blocksHit', 'Blocks the shared buffers answered per second.'),
        r.rate(
          'reads',
          'Reads / sec',
          'blocksRead',
          'Blocks read from the operating system per second. Some of them come from its page cache.'
        ),
        r.plain(
          'sharedBuffers',
          'Shared buffers',
          'sharedBuffersBytes',
          'The setting shared_buffers: the memory PostgreSQL keeps for its block cache.',
          bytesOf
        )
      ];
    }
  );
}

function locksCard(input: Input): MetricCardSpec {
  const { model } = input;
  const r = readers(input);
  return sectionCard(
    model,
    ['locks'],
    {
      key: 'locks',
      tier: 'lead',
      title: 'Locks and Waits',
      icon: 'lock',
      tooltip:
        'Sessions that wait for a lock another session holds. A wait counts from the moment the lock was asked for.'
    },
    () => {
      const blocked = model.sections?.locks?.blocked ?? [];
      const waiting = readOptional(model, 'lockWaiting') ?? 0;
      return [
        {
          ...r.gauge('waiting', 'Blocked', 'lockWaiting', 'Sessions that wait for a lock now.'),
          emphasis: true
        },
        r.plain(
          'longestWait',
          'Longest wait',
          'longestWaitSeconds',
          'The longest lock wait now.',
          formatSeconds,
          // A waiter whose wait start is not set yet has no length: unknown, not none.
          waiting > 0 ? NOT_REPORTED : 'None'
        ),
        {
          kind: 'list',
          key: 'blocked',
          heading: 'Blocked sessions',
          columns: [
            { key: 'pid', label: 'PID' },
            { key: 'by', label: 'Blocked by', align: 'end' },
            { key: 'wait', label: 'Wait', align: 'end' }
          ],
          rows: blocked.slice(0, 5).map((session) => ({
            key: String(session.pid),
            cells: {
              pid: `${session.pid}${session.database ? ` · ${session.database}` : ''}`,
              by: session.blockedBy.length > 0 ? session.blockedBy.join(', ') : NOT_REPORTED,
              wait: session.waitSeconds === null ? NOT_REPORTED : formatSeconds(session.waitSeconds)
            }
          })),
          empty: 'No session waits for a lock.',
          ...(waiting > 5 ? { more: `${waiting - 5} more` } : {})
        }
      ];
    }
  );
}

function bandCards(input: Input, now: number): MetricCardSpec[] {
  const { model } = input;
  const r = readers(input);
  const sections = model.sections;
  return [
    sectionCard(
      model,
      ['database'],
      {
        key: 'tuples',
        tier: 'band',
        title: 'Tuples / sec',
        icon: 'document',
        tooltip: 'Rows read and written in every database, per second.'
      },
      () => [
        r.rate(
          'returned',
          'Returned',
          'tupReturned',
          'Rows read by sequential scans and index scans.'
        ),
        r.rate('fetched', 'Fetched', 'tupFetched', 'Rows fetched through an index.'),
        r.rate('inserted', 'Inserted', 'tupInserted', 'Rows inserted.'),
        r.rate('updated', 'Updated', 'tupUpdated', 'Rows updated.'),
        r.rate('deleted', 'Deleted', 'tupDeleted', 'Rows deleted.')
      ]
    ),
    sectionCard(
      model,
      ['database'],
      {
        key: 'temp',
        tier: 'band',
        title: 'Temp Files',
        icon: 'temp',
        tooltip:
          'Sorts and hashes larger than work_mem write temporary files. A steady flow means work_mem is too small for the queries.'
      },
      () => [
        r.rate('files', 'Files / sec', 'tempFiles', 'Temporary files written per second.'),
        r.rate(
          'bytes',
          'Bytes / sec',
          'tempBytes',
          'Temporary file data written per second.',
          true
        ),
        r.plain(
          'conflicts',
          'Conflicts',
          'conflicts',
          'Queries a standby cancelled because they conflicted with replay, since the statistics were reset.'
        )
      ]
    ),
    sectionCard(
      model,
      ['wal'],
      {
        key: 'wal',
        tier: 'band',
        title: 'WAL',
        icon: 'wal',
        tooltip:
          'The write-ahead log. Every change goes to it first; its rate is the write load of the server.'
      },
      () => [
        r.rate('bytes', 'Bytes / sec', 'walBytes', 'WAL written per second.', true),
        r.rate('records', 'Records / sec', 'walRecords', 'WAL records written per second.'),
        r.rate(
          'fpi',
          'Full pages / sec',
          'walFpi',
          'Full page images per second. A page changed first after a checkpoint is written whole.'
        ),
        r.plain(
          'buffersFull',
          'Buffers full',
          'walBuffersFull',
          'Times the WAL buffers were full and a session had to write them, since the reset. A rising count means wal_buffers is small.'
        )
      ]
    ),
    sectionCard(
      model,
      ['checkpoint'],
      {
        key: 'checkpoints',
        tier: 'band',
        title: 'Checkpoints',
        icon: 'checkpoint',
        tooltip:
          'A checkpoint writes the changed pages to disk. Timed ones are normal; requested ones come when the WAL reaches max_wal_size.'
      },
      () => checkpointItems(model, r)
    ),
    autovacuumCard(input),
    tablesCard(input, now),
    databasesCard(model),
    sectionCard(
      model,
      ['settings'],
      {
        key: 'settings',
        tier: 'band',
        title: 'Memory Settings',
        icon: 'settings',
        tooltip:
          'PostgreSQL reports no memory use through a view. These are the settings that bound it.'
      },
      () => [
        r.plain('workMem', 'work_mem', 'workMemBytes', 'Memory of one sort or hash.', bytesOf),
        r.plain(
          'maintenanceWorkMem',
          'maintenance_work_mem',
          'maintenanceWorkMemBytes',
          'Memory of VACUUM, CREATE INDEX and ALTER TABLE.',
          bytesOf
        ),
        r.plain(
          'effectiveCacheSize',
          'effective_cache_size',
          'effectiveCacheSizeBytes',
          'What the planner assumes the caches hold.',
          bytesOf
        ),
        r.plain(
          'maxWalSize',
          'max_wal_size',
          'maxWalSizeBytes',
          'The WAL size that requests a checkpoint.',
          bytesOf
        ),
        r.plain('maxConnections', 'max_connections', 'maxConnections', 'The session limit.'),
        r.plain(
          'roleReservedConnections',
          'reserved_connections',
          'roleReservedConnections',
          'The slots for the roles with pg_use_reserved_connections (16 and newer).'
        )
      ]
    ),
    statementsCard(model, sections)
  ];
}

function checkpointItems(
  model: PostgresqlMonitorModel,
  r: ReturnType<typeof readers>
): MetricItemSpec[] {
  const timed = readOptional(model, 'checkpointsTimed');
  const requested = readOptional(model, 'checkpointsRequested');
  const requestedRow = r.plain(
    'requested',
    'Requested',
    'checkpointsRequested',
    'Checkpoints the WAL size or a command asked for, since the reset.'
  );
  if (timed !== null && requested !== null && requested > timed) {
    requestedRow.subValue = 'raise max_wal_size';
  }
  const items: MetricItemSpec[] = [
    r.plain(
      'timed',
      'Timed',
      'checkpointsTimed',
      'Checkpoints at checkpoint_timeout, since the reset.'
    ),
    requestedRow,
    r.rate(
      'buffers',
      'Buffers / sec',
      'checkpointBuffers',
      'Buffers the checkpointer wrote per second.'
    ),
    r.plain(
      'writeTime',
      'Write time',
      'checkpointWriteMs',
      'Time spent writing, since the reset.',
      msOf
    ),
    r.plain(
      'syncTime',
      'Sync time',
      'checkpointSyncMs',
      'Time spent in fsync, since the reset.',
      msOf
    )
  ];
  return items;
}

function autovacuumCard(input: Input): MetricCardSpec {
  const { model } = input;
  return sectionCard(
    model,
    ['database'],
    {
      key: 'autovacuum',
      tier: 'band',
      title: 'Autovacuum',
      icon: 'vacuum',
      tooltip:
        'Vacuum removes dead rows and freezes old transaction IDs. If the oldest ID age reaches autovacuum_freeze_max_age, the server forces a vacuum; at about 2 billion it stops taking writes.'
    },
    () => {
      const items: MetricItemSpec[] = [];
      const age = readOptional(model, 'oldestXidAge');
      const max = readOptional(model, 'autovacuumFreezeMaxAge');
      if (age !== null && max !== null && max > 0) {
        items.push({
          kind: 'bar',
          key: 'wraparound',
          label: 'Oldest XID age',
          percent: (age / max) * 100,
          display: `${formatNumber(age)} of ${formatNumber(max)}`
        });
      } else {
        items.push({
          kind: 'row',
          key: 'wraparound',
          label: 'Oldest XID age',
          value: age === null ? NOT_REPORTED : formatNumber(age),
          tooltip: 'The age of the oldest unfrozen transaction ID of any database.'
        });
      }
      const tables = model.sections?.tables ?? null;
      const dead = readOptional(model, 'deadRows');
      const live = readOptional(model, 'liveRows');
      items.push({
        kind: 'row',
        key: 'deadRows',
        label: tables ? `Dead rows in ${tables.database}` : 'Dead rows',
        value: dead === null ? NOT_REPORTED : formatNumber(dead),
        subValue:
          dead !== null && live !== null && dead + live > 0
            ? `${formatPercent((dead / (dead + live)) * 100)} of rows`
            : undefined,
        tooltip: 'Rows vacuum has not removed yet, in the database the Tables card shows.'
      });
      return items;
    }
  );
}

/** The PostgreSQL card spec: the lead and band cards, the replication, the lifetime totals. */
export function postgresqlCards(input: Input): MonitorCards {
  const now = new Date(input.model.collectedAt).getTime();
  return {
    flow: [
      connectionsCard(input),
      transactionsCard(input),
      cacheCard(input),
      locksCard(input),
      ...bandCards(input, now)
    ],
    members: membersCard(input.model),
    totals: totals(input.model)
  };
}
