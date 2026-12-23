import z from 'zod';
import { procedure, router } from '../trpc';
import { type MongodbMonitoringDeps, mongodbMonitoringProcedures } from './mongodbMonitoring';
import { type SqlMonitoringEntryDeps, sqlMonitoringEntry } from './sqlMonitoringFeature';

export interface MonitoringDeps extends MongodbMonitoringDeps {
  /** The monitors of the engines other than MongoDB, by provider ID. */
  sqlMonitoring?: SqlMonitoringEntryDeps['sqlMonitoring'];
}

/** What the neutral `operations` procedure takes. */
const operationsInput = z.object({
  connectionId: z.string(),
  minDurationSecs: z.number().min(0).max(86_400).default(0),
  includeIdleInTransaction: z.boolean().default(true)
});

/**
 * What the neutral `cancelOperation` procedure takes: a PostgreSQL session by its pid and start,
 * a ClickHouse query by its ID, or a Redis client by its id and address. The engine refuses another engine's shape.
 */
const cancelOperationInput = z.union([
  z.object({
    connectionId: z.string(),
    pid: z.number().int().positive(),
    backendStart: z.string().min(1).max(64),
    action: z.enum(['cancel', 'terminate']),
    bypassWriteProtection: z.literal(true).optional()
  }),
  z.object({
    connectionId: z.string(),
    queryId: z.string().min(1).max(256),
    host: z.string().min(1).max(256).optional(),
    action: z.literal('kill'),
    bypassWriteProtection: z.literal(true).optional()
  }),
  // A Redis client by its id and its address: a reused id with another address is not
  // the client the user chose.
  z.object({
    connectionId: z.string(),
    clientId: z.string().regex(/^\d{1,20}$/),
    addr: z.string().min(1).max(512),
    action: z.literal('kill'),
    bypassWriteProtection: z.literal(true).optional()
  })
]);

/** What the neutral `statements` procedure takes. */
const statementsInput = z.object({
  connectionId: z.string(),
  sort: z
    .enum([
      'totalTime',
      'meanTime',
      'calls',
      'rows',
      'blocksRead',
      'duration',
      'readRows',
      'memory'
    ])
    .default('totalTime')
});

/** What the neutral `snapshot` procedure takes. */
const snapshotInput = z.object({
  connectionId: z.string(),
  database: z.string().min(1).optional(),
  sections: z.enum(['tick', 'slow']).default('tick')
});

export function createMonitoringRouter(deps: MonitoringDeps) {
  /** The monitor of an engine other than MongoDB, checked before any work. */
  const sqlMonitored = sqlMonitoringEntry(deps);

  return router({
    /**
     * One sample of an engine other than MongoDB. MongoDB's seven procedures
     * below stay its own; a MongoDB profile is refused here.
     */
    snapshot: procedure.input(snapshotInput).query(async (req) => {
      const { connectionId, database, sections } = req.input;
      return sqlMonitored(connectionId, req.signal, (feature, signal) =>
        feature.snapshot(connectionId, database ? { database, sections } : { sections }, signal)
      );
    }),

    /**
     * The Live list of an engine other than MongoDB: its sessions, the longest
     * first. MongoDB's is `getCurrentOps`.
     */
    operations: procedure.input(operationsInput).query(async (req) => {
      const { connectionId, minDurationSecs, includeIdleInTransaction } = req.input;
      return sqlMonitored(connectionId, req.signal, (feature, signal) =>
        feature.operations(connectionId, { minDurationSecs, includeIdleInTransaction }, signal)
      );
    }),

    /**
     * Cancel or Terminate a session of another engine's Live list. The
     * provider, then the feature judges the profile's access mode and write protection, the
     * target and the role's right. No operation row and no log row.
     */
    cancelOperation: procedure.input(cancelOperationInput).mutation(async (req) => {
      const { connectionId, ...input } = req.input;
      return sqlMonitored(connectionId, req.signal, (feature, signal) =>
        feature.cancelOperation(connectionId, input, signal)
      );
    }),

    /**
     * The Statements mode of an engine other than MongoDB: its statement
     * statistics, the first 200 by `sort`, or the steps to enable them. MongoDB's third mode is
     * its profiler.
     */
    statements: procedure.input(statementsInput).query(async (req) => {
      const { connectionId, sort } = req.input;
      return sqlMonitored(connectionId, req.signal, (feature, signal) =>
        feature.statements(connectionId, { sort }, signal)
      );
    }),

    /** The databases an engine's table statistics can read, for the picker. */
    listMonitorDatabases: procedure
      .input(z.object({ connectionId: z.string() }))
      .query(async (req) => {
        const { connectionId } = req.input;
        return {
          databases: await sqlMonitored(connectionId, req.signal, (feature, signal) =>
            feature.databases(connectionId, signal)
          )
        };
      }),

    ...mongodbMonitoringProcedures(deps)
  });
}
