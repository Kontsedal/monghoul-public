/** The Cluster Monitor of MongoDB: its status, current operations, kill and profiler routes. */
import { TRPCError } from '@trpc/server';
import z from 'zod';
import {
  assertNotWriteProtected,
  bypassWriteProtection
} from '../connections/writeProtectionGuard';
import type { FeatureEntryDeps } from '../providers/mongodb/client/featureEntry';
import {
  isTopologyError,
  type MonitoringClientPool
} from '../providers/mongodb/client/monitoringClientPool';
import { StaleProfileRevisionError } from '../providers/providerUnavailable';
import { procedure, requireFeatureProfile } from '../trpc';
import { assertKillAllowed } from './killProtection';
import { serverStatusOf } from './mongodbServerStatus';

export interface MongodbMonitoringDeps extends FeatureEntryDeps {
  /** The pool's invalidate drops a client a topology error broke. */
  monitoringClientPool: MonitoringClientPool;
}

function truncateCommandShape(command: unknown): string {
  try {
    const str = JSON.stringify(command, (_key, value) => {
      if (Array.isArray(value) && value.length > 5) {
        return [...value.slice(0, 5), `... ${value.length - 5} more`];
      }
      return value;
    });
    return str && str.length > 500 ? `${str.slice(0, 500)}...` : (str ?? '');
  } catch {
    return '';
  }
}

function safeJSONSerialize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof RegExp) return value.toString();
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '<binary>';
  if (Array.isArray(value)) return value.map(safeJSONSerialize);
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = safeJSONSerialize(v);
    }
    return result;
  }
  return value;
}

/** What a refused server command throws. */
interface ServerFailure {
  message?: string;
  code?: number | string;
  codeName?: string;
}

function throwIfForbidden(error: unknown, contextMessage: string): void {
  const err = error as ServerFailure | null | undefined;
  if (
    err?.message?.includes('not authorized') ||
    err?.message?.includes('Unauthorized') ||
    err?.codeName === 'Unauthorized' ||
    err?.code === 13
  ) {
    throw new TRPCError({ code: 'FORBIDDEN', message: contextMessage });
  }
}

const MONITOR_APP_NAME = 'Monghoul Monitor';

export function mongodbMonitoringProcedures(deps: MongodbMonitoringDeps) {
  /**
   * The profile, its feature and its monitoring client. An edit of the client that lands between
   * the profile read and the pool answers StaleProfileRevisionError; the profile is read once more
   * and the newer configuration serves the read.
   */
  const monitored = async (connectionId: string) => {
    for (let attempt = 0; ; attempt++) {
      const { connection, feature } = await requireFeatureProfile(deps, connectionId, 'monitoring');
      try {
        return { connection, client: await feature.client(connection) };
      } catch (error) {
        if (attempt > 0 || !(error instanceof StaleProfileRevisionError)) throw error;
      }
    }
  };

  return {
    getServerStatus: procedure.input(z.object({ connectionId: z.string() })).query(async (req) => {
      const { client } = await monitored(req.input.connectionId);

      try {
        const adminDb = client.db('admin');

        const [serverStatus, replSetStatus] = await Promise.all([
          adminDb.command({ serverStatus: 1 }),
          adminDb.command({ replSetGetStatus: 1 }).catch(() => null)
        ]);
        return serverStatusOf(serverStatus, replSetStatus);
      } catch (err) {
        if (isTopologyError(err)) {
          await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
        }
        throw err;
      }
    }),

    getCurrentOps: procedure
      .input(
        z.object({
          connectionId: z.string(),
          minDurationSecs: z.number().min(0).default(0),
          excludeInternal: z.boolean().default(true)
        })
      )
      .query(async (req) => {
        const { client } = await monitored(req.input.connectionId);

        try {
          const adminDb = client.db('admin');

          const pipeline: Record<string, unknown>[] = [
            {
              $currentOp: {
                allUsers: true,
                idleConnections: false,
                idleCursors: false,
                idleSessions: false
              }
            },
            { $match: { active: true } }
          ];

          if (req.input.minDurationSecs > 0) {
            pipeline.push({
              $match: { secs_running: { $gte: req.input.minDurationSecs } }
            });
          }

          // Always exclude Monghoul's own monitoring operations
          pipeline.push({ $match: { appName: { $ne: MONITOR_APP_NAME } } });

          if (req.input.excludeInternal) {
            pipeline.push({
              $match: {
                $and: [
                  { type: { $nin: ['none', 'idleSession'] } },
                  {
                    desc: {
                      $not: {
                        $regex:
                          'repl|RstlKillOpThread|NoopWriter|OplogApplier|OplogFetcher|rsSync|rsBackgroundSync'
                      }
                    }
                  },
                  // Exclude local/config namespaces
                  { ns: { $not: { $regex: '^(local\\.|config\\.)' } } },
                  { ns: { $ne: 'admin.$cmd.aggregate' } },
                  // Exclude monitoring/heartbeat commands
                  { 'command.serverStatus': { $exists: false } },
                  { 'command.replSetGetStatus': { $exists: false } },
                  { 'command.isMaster': { $exists: false } },
                  { 'command.hello': { $exists: false } },
                  { 'command.ismaster': { $exists: false } },
                  { 'command.ping': { $exists: false } }
                ]
              }
            });
          }

          pipeline.push(
            {
              $project: {
                opid: 1,
                type: 1,
                ns: 1,
                secs_running: 1,
                microsecs_running: 1,
                op: 1,
                command: 1,
                planSummary: 1,
                client: 1,
                client_s: 1,
                appName: 1,
                desc: 1,
                waitingForLock: 1,
                numYields: 1
              }
            },
            { $limit: 500 }
          );

          const ops = await adminDb.aggregate(pipeline).toArray();

          return {
            operations: ops.map((op) => ({
              opid: op['opid'] ?? '',
              type: op['type'] ?? op['op'] ?? '',
              namespace: op['ns'] ?? '',
              durationSecs: op['secs_running'] ?? 0,
              durationMicros: op['microsecs_running'] ?? 0,
              planSummary: op['planSummary'] ?? '',
              commandShape: truncateCommandShape(op['command']),
              rawCommand: safeJSONSerialize(op['command']) as Record<string, unknown> | null,
              client: op['client'] ?? op['client_s'] ?? '',
              appName: op['appName'] ?? '',
              description: op['desc'] ?? '',
              waitingForLock: op['waitingForLock'] ?? false,
              numYields: op['numYields'] ?? 0
            })),
            collectedAt: new Date().toISOString()
          };
        } catch (err) {
          if (isTopologyError(err)) {
            await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
          }
          throwIfForbidden(
            err,
            'Not authorized to view current operations. The connected user needs the clusterMonitor role or inprog privilege.'
          );
          throw err;
        }
      }),

    killOp: procedure
      .input(
        z.object({
          connectionId: z.string(),
          opid: z.union([z.string(), z.number()]),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, client } = await monitored(req.input.connectionId);

        try {
          const adminDb = client.db('admin');
          await assertKillAllowed(
            adminDb,
            connection,
            req.input.opid,
            req.input.bypassWriteProtection
          );
          await adminDb.command({ killOp: 1, op: req.input.opid });
          return { success: true as const };
        } catch (err) {
          if (isTopologyError(err)) {
            await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
          }
          throwIfForbidden(
            err,
            'Not authorized to kill operations. The connected user needs the killop privilege.'
          );
          throw err;
        }
      }),

    listDatabaseNames: procedure
      .input(z.object({ connectionId: z.string() }))
      .query(async (req) => {
        const { client } = await monitored(req.input.connectionId);

        try {
          const result = await client.db('admin').admin().listDatabases();
          return {
            databases: (result.databases ?? [])
              .map((db) => db.name as string)
              .filter((name: string) => name !== 'local' && name !== 'config' && name !== 'admin')
          };
        } catch (err) {
          if (isTopologyError(err)) {
            await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
          }
          throwIfForbidden(
            err,
            'Not authorized to list databases. The connected user needs the listDatabases privilege.'
          );
          throw err;
        }
      }),

    getProfilerStatus: procedure
      .input(z.object({ connectionId: z.string(), dbName: z.string() }))
      .query(async (req) => {
        const { client } = await monitored(req.input.connectionId);

        try {
          const result = await client.db(req.input.dbName).command({ profile: -1 });
          return { level: result['was'] ?? 0, slowms: result['slowms'] ?? 100 };
        } catch (err) {
          if (isTopologyError(err)) {
            await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
          }
          throwIfForbidden(err, 'Not authorized to read profiler status. Requires dbAdmin role.');
          throw err;
        }
      }),

    setProfilingLevel: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          level: z.number().min(0).max(2),
          slowms: z.number().min(0).optional(),
          bypassWriteProtection
        })
      )
      .mutation(async (req) => {
        const { connection, client } = await monitored(req.input.connectionId);
        // The profiler switch changes the database, as `db.setProfilingLevel()` in a query tab
        // does, so write protection holds for it too. The renderer asks first and
        // sends the flag; the database is the target.
        assertNotWriteProtected(
          connection,
          'setProfilingLevel',
          req.input.dbName,
          undefined,
          req.input.bypassWriteProtection
        );

        try {
          const cmd: Record<string, unknown> = { profile: req.input.level };
          if (req.input.slowms !== undefined) cmd['slowms'] = req.input.slowms;
          const result = await client.db(req.input.dbName).command(cmd);
          return { ok: !!result['ok'], was: result['was'] ?? 0 };
        } catch (err) {
          if (isTopologyError(err)) {
            await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
          }
          throwIfForbidden(err, 'Not authorized to change profiling level. Requires dbAdmin role.');
          throw err;
        }
      }),

    getProfilerData: procedure
      .input(
        z.object({
          connectionId: z.string(),
          dbName: z.string(),
          limit: z.number().min(1).max(500).default(100),
          minMillis: z.number().min(0).default(0)
        })
      )
      .query(async (req) => {
        const { client } = await monitored(req.input.connectionId);

        try {
          const db = client.db(req.input.dbName);
          const query: Record<string, unknown> = {};
          if (req.input.minMillis > 0) query['millis'] = { $gte: req.input.minMillis };

          const entries = await db
            .collection('system.profile')
            .find(query)
            .sort({ ts: -1 })
            .limit(req.input.limit)
            .toArray();

          return {
            entries: entries.map((entry) => ({
              ts: entry['ts']?.toISOString?.() ?? new Date().toISOString(),
              millis: entry['millis'] ?? 0,
              op: entry['op'] ?? '',
              ns: entry['ns'] ?? '',
              planSummary: entry['planSummary'] ?? '',
              keysExamined: entry['keysExamined'] ?? 0,
              docsExamined: entry['docsExamined'] ?? 0,
              nreturned: entry['nreturned'] ?? 0,
              responseLength: entry['responseLength'] ?? 0,
              client: entry['client'] ?? '',
              appName: entry['appName'] ?? '',
              user: entry['user'] ?? '',
              command: safeJSONSerialize(entry['command']) as Record<string, unknown> | null,
              commandShape: truncateCommandShape(entry['command'])
            }))
          };
        } catch (err) {
          if (isTopologyError(err)) {
            await deps.monitoringClientPool.dropClient(req.input.connectionId, client);
          }
          throwIfForbidden(
            err,
            'Not authorized to read profiler data. Requires read access to system.profile collection.'
          );
          throw err;
        }
      })
  };
}
