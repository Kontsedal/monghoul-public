/** Errors of profile reads and provider routes; `trpc.ts` maps each to its stable code. */
import {
  CAPABILITY_UNAVAILABLE,
  CATALOG_ACCESS_DENIED,
  CATALOG_NOT_FOUND,
  CATALOG_TOKEN_INVALID,
  type EDIT_INPUT_INVALID,
  type EDIT_SNAPSHOT_EXPIRED,
  INVALID_OPERATION_ID,
  type MUTATION_CONSUMED,
  OPERATION_CANCELLED,
  OPERATION_EXPIRED,
  type PREVIEW_EXPIRED,
  PROFILE_CONFLICT,
  PROFILE_NOT_FOUND,
  PROVIDER_BUSY,
  PROVIDER_UNAVAILABLE,
  REQUEST_CONFLICT,
  type ROW_CONFLICT,
  type SCHEMA_CHANGED,
  STATEMENT_NOT_SUPPORTED,
  TAB_UNAVAILABLE
} from '@shared/providers/providerErrors';

export class ProviderUnavailableError extends Error {
  readonly code = PROVIDER_UNAVAILABLE;
  readonly connectionId: string;
  readonly providerId: string;

  /**
   * `no-uri`: a MongoDB row with no URI. `mongodb-only`: another provider's row on a MongoDB path.
   * `unknown-config`: a config this build cannot read, kept as stored.
   */
  constructor(
    connectionId: string,
    providerId: string,
    reason: 'unregistered' | 'no-uri' | 'mongodb-only' | 'unknown-config' = 'unregistered'
  ) {
    super(
      reason === 'no-uri'
        ? `Connection ${connectionId} is unavailable (${PROVIDER_UNAVAILABLE}): its saved ${providerId} profile has no URI.`
        : reason === 'mongodb-only'
          ? `Connection ${connectionId} is unavailable (${PROVIDER_UNAVAILABLE}): it is a ${providerId} connection, and this action works on MongoDB connections only.`
          : reason === 'unknown-config'
            ? `Connection ${connectionId} is unavailable (${PROVIDER_UNAVAILABLE}): this version of Monghoul cannot read its saved ${providerId} configuration.`
            : `Connection ${connectionId} is unavailable (${PROVIDER_UNAVAILABLE}): it was saved with the provider "${providerId}", which this version of Monghoul does not support.`
    );
    this.name = 'ProviderUnavailableError';
    this.connectionId = connectionId;
    this.providerId = providerId;
  }
}

/** The provider lacks a feature the route needs. */
export class ProviderCapabilityError extends Error {
  readonly code = CAPABILITY_UNAVAILABLE;
  readonly connectionId: string;
  readonly providerId: string;
  readonly feature: string;

  constructor(connectionId: string, providerId: string, feature: string) {
    super(
      `Connection ${connectionId} cannot do this (${CAPABILITY_UNAVAILABLE}): its provider "${providerId}" has no ${feature} feature.`
    );
    this.name = 'ProviderCapabilityError';
    this.connectionId = connectionId;
    this.providerId = providerId;
    this.feature = feature;
  }
}

/** A write named a revision the profile no longer has; nothing was written. */
export class ProfileConflictError extends Error {
  readonly code = PROFILE_CONFLICT;
  readonly connectionId: string;
  readonly expectedRevision: number;
  readonly currentRevision: number;

  constructor(connectionId: string, expectedRevision: number, currentRevision: number) {
    super(
      `Connection ${connectionId} changed before this save (${PROFILE_CONFLICT}): the save expected revision ${expectedRevision}, and it is now at ${currentRevision}.`
    );
    this.name = 'ProfileConflictError';
    this.connectionId = connectionId;
    this.expectedRevision = expectedRevision;
    this.currentRevision = currentRevision;
  }
}

/** No such profile; an unregistered provider's row throws `ProviderUnavailableError`. */
export class ProfileNotFoundError extends Error {
  readonly code = PROFILE_NOT_FOUND;
  readonly profileId: string;
  constructor(profileId: string) {
    super(`Connection ${profileId} not found`);
    this.name = 'ProfileNotFoundError';
    this.profileId = profileId;
  }
}

/** The text of a run that read a profile before an edit of its client. */
export const STALE_PROFILE_TEXT =
  'The connection settings changed while this was starting. Run it again.';

/** A revision a client edit has ended, so no new work runs on an old configuration. */
export class StaleProfileRevisionError extends Error {
  /** The same code as a save over a newer revision: both read a revision an edit ended. */
  readonly code = PROFILE_CONFLICT;
  readonly profileId: string;
  constructor(profileId: string) {
    super(STALE_PROFILE_TEXT);
    this.name = 'StaleProfileRevisionError';
    this.profileId = profileId;
  }
}

/** An operation id reused with other input; the message never names the input. */
export class RequestConflictError extends Error {
  readonly code = REQUEST_CONFLICT;
  readonly operationId: string;

  constructor(operationId: string) {
    super(
      `Operation ${operationId} was already used with other input (${REQUEST_CONFLICT}). Use a new operation ID for a new request.`
    );
    this.name = 'RequestConflictError';
    this.operationId = operationId;
  }
}

/** The tab's payload is unreadable; title, place and close still change. */
export class TabUnavailableError extends Error {
  readonly code = TAB_UNAVAILABLE;

  constructor(tabId: string) {
    super(
      `Tab ${tabId} cannot be read by this version of Monghoul (${TAB_UNAVAILABLE}); it is not changed`
    );
    this.name = 'TabUnavailableError';
  }
}

/** A statement that does not run; the renderer words `reason`. */
export class StatementNotSupportedError extends Error {
  readonly code = STATEMENT_NOT_SUPPORTED;
  readonly reason: string;

  constructor(reason: string, message: string) {
    super(message);
    this.name = 'StatementNotSupportedError';
    this.reason = reason;
  }
}

/** The source changed since the caller saved it; nothing ran. */
export class StaleRequestRevisionError extends Error {
  readonly code = REQUEST_CONFLICT;
  readonly requestRevision: number;

  constructor(tabId: string, requestRevision: number) {
    super(
      `Tab ${tabId} has request revision ${requestRevision} now (${REQUEST_CONFLICT}); save the source and run again.`
    );
    this.name = 'StaleRequestRevisionError';
    this.requestRevision = requestRevision;
  }
}

/** No one statement at the selection or caret. */
export class SqlSelectionError extends Error {
  readonly code: 'EMPTY_QUERY' | 'MULTIPLE_STATEMENTS' | 'PARSE_ERROR';

  constructor(code: SqlSelectionError['code'], message: string) {
    super(message);
    this.name = 'SqlSelectionError';
    this.code = code;
  }
}

/** The operation registry is full. */
export class ProviderBusyError extends Error {
  readonly code = PROVIDER_BUSY;

  constructor() {
    super(
      `Too many operations are running at once (${PROVIDER_BUSY}). Wait for running work to finish, then run it again.`
    );
    this.name = 'ProviderBusyError';
  }
}

/** A stopped catalog refresh; the code tells the sidebar nothing failed. */
export class CatalogRefreshCancelledError extends Error {
  readonly code = OPERATION_CANCELLED;

  constructor() {
    super('Operation cancelled');
    this.name = 'CatalogRefreshCancelledError';
  }
}

/** A malformed MCP operation id; the message never repeats it. */
export class InvalidOperationIdError extends Error {
  readonly code = INVALID_OPERATION_ID;

  constructor() {
    super(
      `An operationId is the generation server_info gives, a dot, then 1 to 64 letters, digits, _ or - (${INVALID_OPERATION_ID}).`
    );
    this.name = 'InvalidOperationIdError';
  }
}

/** An operation ID whose outcome is not kept any more, or from an earlier runtime. */
export class OperationExpiredError extends Error {
  readonly code = OPERATION_EXPIRED;
  readonly operationId: string;

  constructor(operationId: string) {
    super(
      `The outcome of operation ${operationId} is no longer available (${OPERATION_EXPIRED}). Run it again with a new operation ID.`
    );
    this.name = 'OperationExpiredError';
    this.operationId = operationId;
  }
}

/** Why a catalog page token was refused. Only the message reaches the caller. */
export type CatalogTokenRefusal =
  'malformed' | 'signature' | 'listing' | 'revision' | 'expired' | 'superseded' | 'snapshot';

/** A page token or palette cursor this listing cannot use; list again from the first page. */
export class CatalogTokenError extends Error {
  readonly code = CATALOG_TOKEN_INVALID;
  readonly reason: CatalogTokenRefusal;

  constructor(reason: CatalogTokenRefusal) {
    super(
      reason === 'expired'
        ? 'The catalog listing expired. List it again.'
        : reason === 'superseded'
          ? 'A newer listing of this catalog list started. List it again.'
          : reason === 'revision'
            ? 'The connection changed since this listing started. List it again.'
            : reason === 'snapshot'
              ? 'The cached catalog changed. Read it again.'
              : 'The catalog page token does not belong to this listing. List it again.'
    );
    this.name = 'CatalogTokenError';
    this.reason = reason;
  }
}

/** A parent the server refuses or no longer has; the cache keeps its rows. */
export class CatalogParentError extends Error {
  readonly code: typeof CATALOG_ACCESS_DENIED | typeof CATALOG_NOT_FOUND;

  constructor(reason: 'denied' | 'missing', what: 'database' | 'schema' | 'object') {
    super(
      reason === 'missing'
        ? `The ${what} no longer exists.`
        : `The server refused access to this ${what} for the connection's user.`
    );
    this.name = 'CatalogParentError';
    this.code = reason === 'missing' ? CATALOG_NOT_FOUND : CATALOG_ACCESS_DENIED;
  }
}

/** The text of a run on a tab whose write still runs. */
export const WRITE_BUSY_TEXT = 'A write still runs on this tab. Wait until it ends.';

/** The codes a grid edit's refusal carries. */
export type MutationErrorCode =
  | typeof EDIT_SNAPSHOT_EXPIRED
  | typeof SCHEMA_CHANGED
  | typeof MUTATION_CONSUMED
  | typeof PREVIEW_EXPIRED
  | typeof ROW_CONFLICT
  | typeof EDIT_INPUT_INVALID;

/** A grid edit's snapshot is past its time, or a rerun or a profile edit replaced it. */
export const SNAPSHOT_EXPIRED_TEXT = 'The result is too old to edit. Run the query again to edit.';

/** A grid edit refused before or at apply; the message is for the user, the code for the client. */
export class MutationError extends Error {
  readonly code: MutationErrorCode;

  constructor(code: MutationErrorCode, message: string) {
    super(message);
    this.name = 'MutationError';
    this.code = code;
  }
}
