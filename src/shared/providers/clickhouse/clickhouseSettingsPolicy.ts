/**
 * Which settings a ClickHouse read's own SETTINGS clause may not set. A
 * clause wins over the app's URL settings, so a name the app relies on is refused before any
 * request, and the app's settings stay in force. Every other setting runs as the user wrote it.
 * A denylist and not an allowlist: ClickHouse has about a thousand settings and adds more each
 * release, and `readonly = 2` keeps a read from changing data whatever it sets.
 */

/** Why the app keeps a setting, by group. */
const WHY = {
  guard: 'Monghoul runs every read as read-only',
  time: "the connection's time limit sets it",
  overflow: 'a break would cut the result and give no error',
  format: 'Monghoul reads every result in one format',
  http: 'Monghoul needs it to read the answer and to stop the query',
  secrets: 'a read does not show stored secrets',
  extremes: 'the grid reads one block of rows',
  profile: 'a settings profile can set every name Monghoul keeps',
  filters: 'its SQL could read a table the connection does not allow'
} as const;

const NAMES: ReadonlyMap<string, keyof typeof WHY> = new Map([
  ['readonly', 'guard'],
  ['allow_ddl', 'guard'],
  // A query's SETTINGS may name a whole settings profile.
  ['profile', 'profile'],
  // SQL in a string: an assistant could read outside its allowlist.
  ['additional_table_filters', 'filters'],
  ['additional_result_filter', 'filters'],
  ['max_execution_time', 'time'],
  ['max_execution_time_leaf', 'time'],
  ['default_format', 'format'],
  ['date_time_output_format', 'format'],
  ['interval_output_format', 'format'],
  ['cancel_http_readonly_queries_on_client_close', 'http'],
  ['wait_end_of_query', 'http'],
  ['send_progress_in_http_headers', 'http'],
  ['enable_http_compression', 'http'],
  ['add_http_cors_header', 'http'],
  // The HTTP settings of the app's own answer; `url()`'s own http_* settings run.
  ['http_wait_end_of_query', 'http'],
  ['http_response_buffer_size', 'http'],
  ['http_headers_progress_interval_ms', 'http'],
  ['http_write_exception_in_output_format', 'http'],
  ['http_zlib_compression_level', 'http'],
  ['format_display_secrets_in_show_and_select', 'secrets'],
  ['extremes', 'extremes']
]);

const PREFIXES: readonly (readonly [string, keyof typeof WHY])[] = [
  ['output_format_', 'format'],
  ['http_native_compression_', 'http']
];

/**
 * The refusal of a read that sets `name` in its SETTINGS clause, or null when it may. The match
 * ignores case: the server's is exact, so another case is the server's unknown-setting error.
 */
export function deniedReadSetting(name: string): string | null {
  const key = name.toLowerCase();
  const group =
    NAMES.get(key) ??
    // `_overflow_mode_leaf` too: a distributed read could be cut with no error.
    (key.includes('_overflow_mode') ? 'overflow' : undefined) ??
    PREFIXES.find(([prefix]) => key.startsWith(prefix))?.[1];
  return group ? `Monghoul sets ${name}: ${WHY[group]}. Remove it from SETTINGS.` : null;
}
