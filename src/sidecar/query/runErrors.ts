import { TRPCError } from '@trpc/server';
import {
  OperationExpiredError,
  ProviderBusyError,
  RequestConflictError
} from '../providers/providerUnavailable';
import type { AnyCoordinatedOutcome } from '../providers/run/queryRunTypes';

/**
 * A refusal the tab does not show, because a run of the tab is in flight, reaches the user as the
 * route's error, so a Run is never silently nothing. Every tab's Run route asks it.
 */
export function throwUnshownRefusal(outcome: AnyCoordinatedOutcome): void {
  if (outcome.state === 'rejected' && !outcome.published) {
    throw new TRPCError({ code: 'FORBIDDEN', message: outcome.message });
  }
}

/**
 * The operation registry's refusals as tRPC errors. The `cause` carries the
 * stable code to the renderer as `appCode`. `tab.execute` and `providerTabs.execute` share it.
 */
export function runErrorToTRPC(error: unknown): never {
  if (error instanceof RequestConflictError) {
    throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
  }
  if (error instanceof ProviderBusyError) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: error.message, cause: error });
  }
  if (error instanceof OperationExpiredError) {
    throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
  }
  throw error;
}
