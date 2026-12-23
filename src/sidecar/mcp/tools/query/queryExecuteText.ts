/**
 * `query_execute`'s description: each engine's request, its write rules and the answer's states.
 * The order of the parts is the order a client reads; `queryTools.ts` registers the tool with it.
 */

/** ClickHouse has no transaction: an outcome is committed, rolled back or unknown. */
const CLICKHOUSE_WRITE_TOOL_TEXT =
  " A ClickHouse write (INSERT, DELETE, ALTER TABLE UPDATE or DELETE, UPDATE, allowed DDL) has no transaction: writeOutcome committed, rolled-back (the server refused it before it started) or unknown (part of it may be saved: read the data before you run it again). A mutation whose wait ended while the server holds a mutation of its table that is not done answers unknown with a MUTATION_QUEUED notice: it can be this write or another one, and it can still fail on a part, so read system.mutations before you run it again. A destructive write and a write to a protected connection always need the user's review.";

/** A SQL write's rules, for PostgreSQL. */
const SQL_WRITE_TOOL_TEXT =
  ", or a write (INSERT, UPDATE, DELETE, MERGE, allowed DDL) in its own transaction, with its command, affectedRows and writeOutcome. A destructive write and a write to a protected connection always need the user's review. The outcome unknown means the COMMIT reply was lost: never run it again with a new operationId.";

/** A Redis write's rules: Redis has no rollback. */
const REDIS_WRITE_TOOL_TEXT =
  "; a write runs once, with writeOutcome committed, not-dispatched (nothing was sent) or unknown (the reply was lost and it may have run: read the keys, and never run it again with a new operationId), and an error reply changed nothing; a MULTI block has no rollback, so a block-failed notice means a command in it failed and the others ran, and a block-reply-cut notice means a failed command after the cut of the reply does not show; a destructive write (such as DEL of several keys, LTRIM, or SET over a key of another type) and a write to a protected connection always need the user's review, and a read-only connection rejects a write with WRITE_DISABLED";

/** The tool's whole description, one engine after another. */
export const QUERY_EXECUTE_DESCRIPTION = [
  'Run a query. MongoDB: JavaScript in request.text, a single expression such as `db.collection(\'users\').find({age: {$gt: 25}}).limit(10)` or a multi-line script with `return` at the end; ObjectId(), faker and luxon are available; a cursor returns at most 1000 documents unless limits.resultLimit says otherwise. PostgreSQL: request {version: 1, providerId: "postgresql", kind: "sql", database, schema (or null for the default search path), text, parameters}; parameters is [] or the values of $1, $2, ... in order, as [{"typeOid": null, "text": "42"}] (text null is NULL), bound as data and never pasted into the SQL; text is one statement: a read (SELECT, EXPLAIN, EXPLAIN ANALYZE of a SELECT, or SHOW), with at most limits.resultLimit rows (1-10000, default the connection\'s cap) back as exact text',
  SQL_WRITE_TOOL_TEXT,
  ' ClickHouse: request {version: 1, providerId: "clickhouse", kind: "sql", database, schema: null, text, parameters}; parameters is [] or the values of the {name:Type} placeholders of a read, as [{"name": "id", "typeOid": null, "text": "42"}] (NULL only for a Nullable type; a write takes none; under a database allowlist an Identifier placeholder is refused); text is one statement: a read (SELECT, WITH, SHOW, DESCRIBE, EXISTS, EXPLAIN or CHECK TABLE) with no SETTINGS, FORMAT or INTO OUTFILE clause, run under readonly = 2, with its rows back as exact text.',
  CLICKHOUSE_WRITE_TOOL_TEXT,
  ' SQLite: request {version: 1, providerId: "sqlite", kind: "sql", database: "main", schema: null, text, parameters}; the file has one database, main; parameters is [] or the values of the placeholders ?, ?1, :name, @name or $name, as [{"name": ":id", "typeOid": null, "text": "42"}] (a plain number binds as a number), never pasted into the SQL; text is one statement: a read (SELECT, WITH, EXPLAIN QUERY PLAN, or a PRAGMA that only reads) with its rows back as exact text, a BLOB as {"kind": "bytes", "hex", "originalBytes"}; a write (INSERT, UPDATE, DELETE or DDL) runs in its own transaction, with writeOutcome committed, rolled-back, or unknown when a stop came after the send. ATTACH, DETACH and PRAGMA database_list are refused.',
  ' Redis: request {version: 1, providerId: "redis", kind: "command", database: "0", text}; database is the index as text; text is one command, or one MULTI ... EXEC block, in redis-cli quoting, such as HGETALL "user:42"; a command that leaves or empties the database (SELECT, MOVE, SWAPDB, COPY ... DB, MIGRATE, FLUSHALL, FLUSHDB) or handles a credential (AUTH, HELLO, ACL SETUSER) is refused with the reason, and so is a read of the whole server (INFO, SLOWLOG GET, ACL LOG, MEMORY STATS, CLIENT LIST) under an allowlist of some databases',
  REDIS_WRITE_TOOL_TEXT,
  '; the reply comes back typed, bytes as base64 with their size and numbers as text; Redis takes no limits.resultLimit.',
  ' Choose a new operationId for each new query: the generation from server_info, a dot, then 1-64 letters, digits, _ or -. Send the same operationId again only to retry the same call; it never runs twice. The answer has a state: completed (with outcome and the bounded result), accepted (still running: poll operation_get, then result_get), review-required (the user reviews it in a tab: poll operation_get), or rejected (with error.code).'
].join('');
