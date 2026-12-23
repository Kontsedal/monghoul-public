/**
 * A command engine's request: the text
 * the user typed, in the engine's own quoting, and the database it runs against. Redis is the
 * first command engine; `kv-test` is the key-value test engine, whose name is no
 * `test-` name, so it never type-checks as a SQL provider. The sidecar tokenizes the text at the
 * run, so every reader of a request (the review digest, the log, the trail, history, favorites)
 * reads one `text`, as for SQL.
 */

/** The engines a command request names. */
export type CommandProviderId = 'redis' | 'kv-test';

/** The key-value test engine's ID; no production registry holds it. */
export const KV_TEST_PROVIDER_ID = 'kv-test';

/** The most UTF-8 bytes of a command request's text, as `SQL_SOURCE_BYTES` for SQL. */
export const COMMAND_TEXT_BYTES = 1024 * 1024;

export interface CommandRequest {
  version: 1;
  providerId: CommandProviderId;
  kind: 'command';
  /** The database the text runs against: Redis's index, as text. */
  database: string;
  text: string;
}

/** Whether an ID names a command engine. */
export function isCommandProviderId(
  providerId: string | undefined
): providerId is CommandProviderId {
  return providerId === 'redis' || providerId === KV_TEST_PROVIDER_ID;
}
