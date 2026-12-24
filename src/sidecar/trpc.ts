import { initTRPC, TRPCError } from '@trpc/server';
import type { HostKeyErrorData } from '../shared/connectionTypes';
import { transformer } from '../shared/transformer';
import type { ConnectionData } from './connections/connectionsModel';
import { logger } from './platform/logger';
import { HostKeyChangedError, HostKeyUntrustedError } from './platform/sshHostKey';
import type { ConnectionService } from './providers/mongodb/catalog/connectionService';
import { type FeatureEntryDeps, featureProfile } from './providers/mongodb/client/featureEntry';
import type { MongoFeatures } from './providers/mongodb/mongodbFeatures';
import { PASSWORD_REQUIRED, PasswordRequiredError } from './providers/profile/sessionPasswords';
import {
  CatalogParentError,
  CatalogRefreshCancelledError,
  CatalogTokenError,
  MutationError,
  OperationExpiredError,
  ProfileConflictError,
  ProfileNotFoundError,
  ProviderBusyError,
  ProviderCapabilityError,
  ProviderUnavailableError,
  RequestConflictError,
  SqlSelectionError,
  StaleProfileRevisionError,
  StaleRequestRevisionError,
  StatementNotSupportedError,
  TabUnavailableError
} from './providers/providerUnavailable';

/**
 * The stable application code of a provider-layer error (`shared/providers/providerErrors.ts`),
 * or `undefined`. The error formatter puts it in the error's data as `appCode`, so a caller can
 * match on the code and not on the sentence: a taken name and a stale revision are both CONFLICT.
 */
export function providerErrorCode(cause: unknown): string | undefined {
  if (
    cause instanceof ProfileConflictError ||
    cause instanceof ProfileNotFoundError ||
    cause instanceof ProviderUnavailableError ||
    cause instanceof ProviderCapabilityError ||
    cause instanceof HostKeyUntrustedError ||
    cause instanceof HostKeyChangedError ||
    cause instanceof RequestConflictError ||
    cause instanceof ProviderBusyError ||
    cause instanceof OperationExpiredError ||
    cause instanceof CatalogRefreshCancelledError ||
    cause instanceof CatalogTokenError ||
    cause instanceof CatalogParentError ||
    cause instanceof StaleProfileRevisionError ||
    cause instanceof StaleRequestRevisionError ||
    cause instanceof SqlSelectionError ||
    cause instanceof StatementNotSupportedError ||
    cause instanceof TabUnavailableError ||
    cause instanceof MutationError
  ) {
    return cause.code;
  }
  return undefined;
}

/**
 * The keys of a host-key refusal, for the renderer's trust dialog and its error text. Fingerprints
 * are public, and the host is the user's own SSH server.
 */
function hostKeyData(cause: unknown): HostKeyErrorData | undefined {
  if (cause instanceof HostKeyUntrustedError) return { offered: cause.offered, recorded: null };
  if (cause instanceof HostKeyChangedError) {
    return { offered: cause.offered, recorded: cause.recorded };
  }
  return undefined;
}

/**
 * The catalog token refusals that mean the listing or the cache moved on, which the caller handles
 * by reading from the first page. A malformed, unsigned or foreign token stays an
 * error: no client sends one.
 */
const MOVED_ON: ReadonlySet<string> = new Set(['revision', 'expired', 'superseded', 'snapshot']);

/** A refusal the caller expects and handles, which the log keeps out of its errors. */
export function isExpectedRefusal(cause: unknown): boolean {
  return cause instanceof CatalogTokenError && MOVED_ON.has(cause.reason);
}

/** The formatter's log line: an expected refusal at info, every other failure at error. */
export function logProcedureError(
  error: { cause?: unknown },
  data: { code: string; path?: string | undefined }
): void {
  if (isExpectedRefusal(error.cause)) {
    const { reason } = error.cause as CatalogTokenError;
    logger.info({ code: data.code, path: data.path, reason }, 'tRPC refusal');
    return;
  }
  logger.error({ error: error.cause ?? error, code: data.code, path: data.path }, 'tRPC error');
}

const t = initTRPC.create({
  transformer,
  errorFormatter({ shape, error }) {
    logProcedureError(error, shape.data);
    // A refused typed password: the prompt says so, with the server's words.
    const passwordRefused = findPasswordRequired(error.cause ?? error)?.refused;
    const appCode = providerErrorCode(error.cause);
    if (!appCode) {
      return passwordRefused ? { ...shape, data: { ...shape.data, passwordRefused } } : shape;
    }
    const hostKey = hostKeyData(error.cause);
    // A refused statement says why, so the editor can word it.
    const reason =
      error.cause instanceof StatementNotSupportedError ? error.cause.reason : undefined;
    return {
      ...shape,
      data: {
        ...shape.data,
        appCode,
        ...(hostKey ? { hostKey } : {}),
        ...(reason ? { reason } : {}),
        ...(passwordRefused ? { passwordRefused } : {})
      }
    };
  }
});

/** How far down a `cause` chain to look. A wrapper or two, not an unbounded walk. */
const MAX_CAUSE_DEPTH = 5;

function findCause<T>(error: unknown, match: (value: unknown) => value is T): T | undefined {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (match(current)) return current;
    if (!(current instanceof Error) || current.cause === undefined) return undefined;
    current = current.cause;
  }
  return undefined;
}

function findPasswordRequired(error: unknown): PasswordRequiredError | undefined {
  return findCause(error, (value) => value instanceof PasswordRequiredError);
}

/**
 * Turn a `PasswordRequiredError` from anywhere into the one signal the renderer acts on: a
 * connection saved with Save password off raises it (`applySessionPassword`) when a client opens
 * without one. A middleware because a dozen procedures open clients and a new one must prompt too;
 * otherwise the tree would show "This connection does not store its password" with nothing to
 * click. `connect` keeps its own mapping (it also answers a rejected password); this is a no-op for
 * its `TRPCError`.
 */
const surfacePasswordRequired = t.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const cause = findPasswordRequired(result.error.cause ?? result.error);
  if (!cause) return result;
  throw new TRPCError({ code: 'UNAUTHORIZED', message: PASSWORD_REQUIRED, cause });
});

/**
 * A profile of a provider this build does not register answers its stable code from every
 * procedure, whichever reader found it. So does a provider without a feature a route needs
 * (CAPABILITY_UNAVAILABLE). The message names the code.
 */
const surfaceProviderUnavailable = t.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const cause = result.error.cause;
  if (
    !(
      cause instanceof ProviderUnavailableError ||
      cause instanceof ProviderCapabilityError ||
      cause instanceof TabUnavailableError
    )
  ) {
    return result;
  }
  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: cause.message, cause });
});

/**
 * An SSH host-key refusal answers its own code and text from every procedure that opens a client.
 * The pool and the client factory wrap the tunnel error in a sentence of their own and keep it as
 * the cause; this finds it under that wrapper. The renderer reads the code and the keys from the
 * error's data, and shows the trust dialog or the text.
 */
const surfaceHostKey = t.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const cause = findCause(
    result.error.cause ?? result.error,
    (value): value is HostKeyUntrustedError | HostKeyChangedError =>
      value instanceof HostKeyUntrustedError || value instanceof HostKeyChangedError
  );
  if (!cause) return result;
  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: cause.message, cause });
});

export const router = t.router;
export const procedure = t.procedure
  .use(surfacePasswordRequired)
  .use(surfaceProviderUnavailable)
  .use(surfaceHostKey);
export const createCallerFactory = t.createCallerFactory;

/**
 * A route's feature entry: `featureProfile` with a missing profile answered as
 * NOT_FOUND, the text `requireConnection` gives. A profile of another provider, or of a provider
 * without the feature, answers its stable code through `surfaceProviderUnavailable`.
 */
export async function requireFeatureProfile<K extends keyof MongoFeatures>(
  deps: FeatureEntryDeps,
  connectionId: string,
  name: K
) {
  try {
    return await featureProfile(deps, connectionId, name);
  } catch (error) {
    if (error instanceof ProfileNotFoundError) {
      throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
    }
    throw error;
  }
}

export async function requireConnection(
  connectionService: ConnectionService,
  connectionId: string
): Promise<ConnectionData> {
  const connection = await connectionService.getById(connectionId);
  if (!connection) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Connection ${connectionId} not found`
    });
  }
  return connection;
}
