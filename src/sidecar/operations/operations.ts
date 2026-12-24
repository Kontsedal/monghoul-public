import z from 'zod';
import { procedure, router } from '../trpc';
import type { OperationsModel } from './operationsModel';

export interface OperationsDeps {
  operationsModel: OperationsModel;
}

export function createOperationsRouter(deps: OperationsDeps) {
  const { operationsModel } = deps;

  return router({
    /** Every operation the sidecar currently has in flight, plus those lingering with a verdict. */
    listOperations: procedure.query(() => operationsModel.getAll()),

    cancelTask: procedure.input(z.object({ operationId: z.string() })).mutation((req) => ({
      stopped: operationsModel.requestCancel(req.input.operationId).stopped
    }))
  });
}
