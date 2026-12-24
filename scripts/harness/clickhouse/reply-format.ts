/**
 * The wire format of the ClickHouse reply server: the headers, the error text, the exception block
 * and the JSON rows as ClickHouse 26.8 writes them, and how a request matches a rule.
 */
export const VERSION = '26.8.34.13';
export const DB = 'monghoul_ch_test';

/** The read settings the harness sends (`scripts/harness/clickhouse/checks.ts`, READ_SETTINGS). */
const READ_SETTINGS: Record<string, string> = {
  readonly: '2',
  max_execution_time: '30',
  output_format_json_quote_64bit_integers: '1',
  output_format_json_quote_decimals: '1',
  output_format_decimal_trailing_zeros: '1',
  output_format_json_quote_denormals: '1',
  cancel_http_readonly_queries_on_client_close: '1'
};

export interface User {
  readonly name: string;
  readonly readonly: boolean;
}

export const enc = new TextEncoder();

export function summary(writtenRows = 0): string {
  return JSON.stringify({
    read_rows: '0',
    read_bytes: '0',
    written_rows: String(writtenRows),
    written_bytes: '0',
    total_rows_to_read: '0',
    result_rows: '0',
    result_bytes: '0',
    elapsed_ns: '1000000',
    memory_usage: '0'
  });
}

export function headersOf(
  queryId: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    'Content-Type': 'text/plain; charset=UTF-8',
    'X-ClickHouse-Query-Id': queryId,
    'X-ClickHouse-Summary': summary(),
    'X-ClickHouse-Timezone': 'UTC',
    'X-ClickHouse-Server-Display-Name': 'harness-reply',
    ...extra
  };
}

export function errorText(code: number, name: string, message: string): string {
  return `Code: ${code}. DB::Exception: ${message} (${name}) (version ${VERSION} (official build))`;
}

export function fail(
  status: number,
  code: number,
  name: string,
  message: string,
  queryId: string
): Response {
  return new Response(`${errorText(code, name, message)}\n`, {
    status,
    headers: headersOf(queryId, { 'X-ClickHouse-Exception-Code': String(code) })
  });
}

/** The answer to a statement that no rule matches. */
export const noReply = (text: string): Response =>
  new Response(`ClickHouse reply server: no reply for: ${text}\n`, { status: 501 });

/** An exception block as the server frames it: the length counts the message and its newline. */
export function exceptionBlock(tag: string, message: string): string {
  const length = enc.encode(`${message}\n`).byteLength;
  return `__exception__\r\n${tag}\r\n${message}\n${length} ${tag}\r\n__exception__\r\n`;
}

export function jsonRows(names: string[], types: string[], rows: unknown[][]): string {
  const line = (values: unknown[]) =>
    `[${values.map((v) => (typeof v === 'number' ? String(v) : JSON.stringify(v))).join(', ')}]\n`;
  return line(names) + line(types) + rows.map(line).join('');
}

export const randomTag = (): string =>
  Array.from({ length: 16 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    ''
  );

/** What a rule needs besides its statement: the database and the settings, exactly. */
export interface Need {
  database?: typeof DB;
  /** `read`: exactly the read settings; else exactly these settings (empty: none). */
  settings: 'read' | Record<string, string | RegExp>;
  /**
   * The caller names the query ID (a Kill or a cancel reads it back). Every request sends one,
   * a new UUID when the caller has none (2.0.3), so this only documents the rule.
   */
  queryId?: boolean;
}

export function meets(params: URLSearchParams, need: Need): boolean {
  if ((params.get('database') ?? undefined) !== need.database) return false;
  const wanted: Record<string, string | RegExp> =
    need.settings === 'read' ? READ_SETTINGS : need.settings;
  const sent = [...params.keys()].filter((key) => key !== 'database' && key !== 'query_id');
  if (sent.length !== Object.keys(wanted).length) return false;
  for (const [key, value] of Object.entries(wanted)) {
    const got = params.get(key);
    if (got === null) return false;
    if (typeof value === 'string' ? got !== value : !value.test(got)) return false;
  }
  return params.has('query_id');
}

/** One statement as it arrived from a known user, with its 200 answer and its rule match. */
export interface Exchange {
  readonly request: Request;
  readonly text: string;
  readonly params: URLSearchParams;
  readonly queryId: string;
  readonly user: User;
  ok(
    body: string | Uint8Array | ReadableStream<Uint8Array>,
    extra?: Record<string, string>
  ): Response;
  /** The match when the whole statement, the database and the settings fit the rule. */
  rule(pattern: RegExp, need: Need): RegExpExecArray | null;
}

/** Answers the statements of one group; null for a statement of another. */
export type Replies = (exchange: Exchange) => Response | Promise<Response> | null;
