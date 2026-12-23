import { TRPCError } from '@trpc/server';
import z from 'zod';
import { type GrantRedeemer, redeemGrant } from '../dataTransfer/grantedPaths';
import { procedure, router } from '../trpc';
import { exportActivities } from './activity/activityExport';
import { activityFilterSchema } from './activity/activityFilter';
import { ActivityCursorError } from './activity/activityReads';
import type { OperationLogsModel } from './operationLogsModel';

export interface OperationLogsDeps {
  operationLogsModel: OperationLogsModel;
  /** The dialog grants an export redeems; absent in a test that exports nothing. */
  dialogGrants?: GrantRedeemer;
}

/** A cursor or a boundary from another request is the caller's mistake. */
function badCursor<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof ActivityCursorError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
    }
    throw error;
  }
}

const token = z.string().min(1).max(2048);
const filterInput = z.strictObject({ filter: activityFilterSchema });
const scopedInput = z.strictObject({ filter: activityFilterSchema, boundary: token.optional() });

export function createOperationLogsRouter(deps: OperationLogsDeps) {
  const { operationLogsModel } = deps;

  return router({
    /**
     * The activity routes. Each one reads every row: no route sets a view window. Retention is the
     * user's `setRetentionLimit` below.
     */
    listActivities: procedure
      .input(
        z.strictObject({
          filter: activityFilterSchema,
          pageSize: z.number().int().min(1).max(200).default(50),
          cursor: token.optional(),
          boundary: token.optional()
        })
      )
      .query(({ input }) =>
        badCursor(() =>
          operationLogsModel.listActivities({
            filter: input.filter,
            window: undefined,
            pageSize: input.pageSize,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.boundary === undefined ? {} : { boundary: input.boundary })
          })
        )
      ),

    countActivities: procedure.input(scopedInput).query(({ input }) =>
      badCursor(() =>
        operationLogsModel.countActivities({
          filter: input.filter,
          window: undefined,
          ...(input.boundary === undefined ? {} : { boundary: input.boundary })
        })
      )
    ),

    activityFacets: procedure.input(scopedInput).query(({ input }) =>
      badCursor(() =>
        operationLogsModel.activityFacets({
          filter: input.filter,
          window: undefined,
          ...(input.boundary === undefined ? {} : { boundary: input.boundary })
        })
      )
    ),

    /** The total and the counts by state, category and origin. */
    activityCounts: procedure.input(scopedInput).query(({ input }) =>
      badCursor(() =>
        operationLogsModel.activityCounts({
          filter: input.filter,
          window: undefined,
          ...(input.boundary === undefined ? {} : { boundary: input.boundary })
        })
      )
    ),

    getActivity: procedure.input(z.strictObject({ logId: token })).query(({ input }) => {
      const detail = operationLogsModel.getActivity(input.logId, undefined);
      if (!detail) throw new TRPCError({ code: 'NOT_FOUND', message: 'Activity not found' });
      return detail;
    }),

    listActivitySteps: procedure
      .input(z.strictObject({ operationId: token }))
      .query(({ input }) => {
        const steps = operationLogsModel.listActivitySteps(input.operationId, undefined);
        if (!steps) throw new TRPCError({ code: 'NOT_FOUND', message: 'Activity not found' });
        return steps;
      }),

    /**
     * Writes the whole filtered result to the file the save dialog granted, as JSON or CSV, with
     * the steps. A captured request goes in only with `includeRequests`.
     */
    exportActivities: procedure
      .input(
        z.strictObject({
          filter: activityFilterSchema,
          format: z.enum(['json', 'csv']),
          includeRequests: z.boolean().default(false),
          grant: token
        })
      )
      .mutation(async ({ input, signal }) => {
        if (!deps.dialogGrants) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Export is not available' });
        }
        const path = redeemGrant(deps.dialogGrants, input.grant, 'write');
        const rows = await exportActivities(operationLogsModel, {
          filter: input.filter,
          window: undefined,
          format: input.format,
          includeRequests: input.includeRequests,
          path,
          ...(signal ? { signal } : {})
        });
        return { rows };
      }),

    /** What `clearActivities` removes for this filter now: the records and their steps. */
    describeClearActivities: procedure
      .input(filterInput)
      .query(({ input }) => operationLogsModel.describeClearActivities(input.filter, undefined)),

    /** Removes the matching visible groups that have ended, whole. */
    clearActivities: procedure
      .input(filterInput)
      .mutation(({ input }) => operationLogsModel.clearActivities(input.filter, undefined)),

    delete: procedure.input(z.string()).mutation(async (req) => {
      await operationLogsModel.delete(req.input);
      return { success: true };
    }),

    bulkDelete: procedure.input(z.array(z.string()).min(1).max(500)).mutation(async (req) => {
      await operationLogsModel.bulkDelete(req.input);
      return { success: true };
    }),

    clear: procedure.mutation(async () => {
      await operationLogsModel.clear();
      return { success: true };
    }),

    storageSize: procedure.query(() => operationLogsModel.getStorageSize()),

    getRetentionLimit: procedure.query(() => operationLogsModel.getRetentionLimit()),

    /**
     * `-1` is unlimited; anything else is a row count. `.int()` matters: `cleanupOldEntries`
     * interpolates it into `LIMIT ${limit}`, SQLite rejects a fractional LIMIT, and the value is
     * stored before that cleanup throws, so `3.5` would break every later log write. `0` is
     * refused: it reads back as 500 (`getRetentionLimit`'s falsy default), and as `LIMIT 0` it
     * would delete every row on every insert; no UI offers it.
     */
    setRetentionLimit: procedure
      .input(
        z
          .number()
          .int('The retention limit must be a whole number')
          .min(-1)
          .max(10000)
          .refine((value) => value !== 0, {
            message: 'Use -1 for unlimited; 0 is not a supported retention limit'
          })
      )
      .mutation(async (req) => {
        await operationLogsModel.setRetentionLimit(req.input);
        return { success: true };
      }),

    getResponseStorageConfig: procedure.query(() => operationLogsModel.getResponseStorageConfig()),

    setResponseStorageConfig: procedure
      .input(
        z.object({
          mode: z.enum(['none', 'stripped', 'full']),
          maxSizeKb: z.number().min(1).max(1000)
        })
      )
      .mutation(async (req) => {
        await operationLogsModel.setResponseStorageConfig(req.input);
        return { success: true };
      })
  });
}
