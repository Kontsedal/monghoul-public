/** Stable error codes of the provider layer, so callers match a constant, not a sentence. */

/** A saved profile names a provider this build does not register. Its data stays stored. */
export const PROVIDER_UNAVAILABLE = 'PROVIDER_UNAVAILABLE';
/** A write named a revision the profile no longer has. */
export const PROFILE_CONFLICT = 'PROFILE_CONFLICT';
/** An SSH server offered an unrecorded host key; only the connect prompt trusts one. */
export const HOST_KEY_UNTRUSTED = 'HOST_KEY_UNTRUSTED';
/** An SSH server offered a key other than the recorded one, and the connection was refused. */
export const HOST_KEY_CHANGED = 'HOST_KEY_CHANGED';
/** An operation id reused with other input; new input needs a new id. */
export const REQUEST_CONFLICT = 'REQUEST_CONFLICT';
/** The operation registry is full; nothing was evicted to admit this one. */
export const PROVIDER_BUSY = 'PROVIDER_BUSY';
/** An id whose outcome is gone, or from an earlier runtime. Nothing is replayed. */
export const OPERATION_EXPIRED = 'OPERATION_EXPIRED';
/** An MCP client's id is not `<generation>.<part>`; nothing started. */
export const INVALID_OPERATION_ID = 'INVALID_OPERATION_ID';
/** The provider lacks the feature; checked before any client or remote call. */
export const CAPABILITY_UNAVAILABLE = 'CAPABILITY_UNAVAILABLE';
/** The named profile does not exist. */
export const PROFILE_NOT_FOUND = 'PROFILE_NOT_FOUND';
/** A catalog refresh was stopped; nothing was written and the sidebar shows no error. */
export const OPERATION_CANCELLED = 'OPERATION_CANCELLED';
/** A catalog page token this listing cannot use; list again from the first page. */
export const CATALOG_TOKEN_INVALID = 'CATALOG_TOKEN_INVALID';
/** The server refused the catalog (no CONNECT or USAGE); denied is not empty. */
export const CATALOG_ACCESS_DENIED = 'CATALOG_ACCESS_DENIED';
/** A stored tab payload this build cannot read; no write changes its row. */
export const TAB_UNAVAILABLE = 'TAB_UNAVAILABLE';
/** The schema a listing asked for does not exist now. */
export const CATALOG_NOT_FOUND = 'CATALOG_NOT_FOUND';
/** Column metadata over the result budget: more than `SQL_MAX_COLUMNS`, or too many bytes. */
export const RESULT_METADATA_LIMIT = 'RESULT_METADATA_LIMIT';
/** A statement the allowlist refuses or the server is too old for. Nothing is sent. */
export const STATEMENT_NOT_SUPPORTED = 'STATEMENT_NOT_SUPPORTED';
/** A read the app's stop interrupted; nothing runs it again. */
export const QUERY_INTERRUPTED = 'QUERY_INTERRUPTED';
/**
 * The server refused the connect, so the connection never opened and nothing was sent. A
 * connection that broke after it opened is `CONNECTION_LOST`.
 */
export const CONNECTION_REFUSED = 'CONNECTION_REFUSED';

/** The COMMIT went out with no reply; nothing retries it. */
export const WRITE_OUTCOME_UNKNOWN = 'WRITE_OUTCOME_UNKNOWN';
/** A write on a read-only profile: refused before any lease. */
export const WRITE_DISABLED = 'WRITE_DISABLED';
/** A serialization failure or a deadlock (40001, 40P01) rolled a write back. */
export const WRITE_CONFLICT = 'WRITE_CONFLICT';
/** A write still runs on this tab: another Run waits until it ends. */
export const WRITE_IN_PROGRESS = 'WRITE_IN_PROGRESS';
/** A receipt write before COMMIT failed, so the write did not commit. */
export const WRITE_NOT_RECORDED = 'WRITE_NOT_RECORDED';
/** The final recheck before COMMIT refused the write, and it rolled back. */
export const WRITE_NOT_COMMITTED = 'WRITE_NOT_COMMITTED';
/** A write the database rolled back, answered from its receipt. */
export const WRITE_ROLLED_BACK = 'WRITE_ROLLED_BACK';
/** A write that never reached the database, answered from its receipt. */
export const WRITE_NOT_SENT = 'WRITE_NOT_SENT';

/**
 * A grid edit's codes: snapshot gone, table changed, preview used, row changed, change set
 * mismatch.
 */
export const EDIT_SNAPSHOT_EXPIRED = 'EDIT_SNAPSHOT_EXPIRED';
export const SCHEMA_CHANGED = 'SCHEMA_CHANGED';
export const MUTATION_CONSUMED = 'MUTATION_CONSUMED';
export const ROW_CONFLICT = 'ROW_CONFLICT';
export const EDIT_INPUT_INVALID = 'EDIT_INPUT_INVALID';
/** A preview past its 60 s, or one a newer prepare or Discard replaced: review again. */
export const PREVIEW_EXPIRED = 'PREVIEW_EXPIRED';

/** Shared by the sidecar and the draft UI for a mutation that may still run. */
export const MUTATION_QUEUED_CODE = 'MUTATION_QUEUED';
