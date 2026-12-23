/**
 * One request to ClickHouse's HTTP interface, the whole transport. Credentials go in headers, never
 * the URL. TLS checks the saved host even through a tunnel, and redirects are errors, so
 * credentials reach only the checked endpoint. Every request carries a `query_id`.
 */
import { randomUUID } from 'node:crypto';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { ClickhouseServerError, parseServerError } from './clickhouseErrors';
import { exceptionBlockError } from './clickhouseRows';

/** Where and as whom a request goes. */
export interface ClickhouseEndpoint {
  /** `http` or `https`. */
  readonly protocol: 'http' | 'https';
  /** The host the request dials: the saved host, or 127.0.0.1 through a tunnel. */
  readonly dialHost: string;
  readonly port: number;
  /** The host the certificate must name: the saved host. */
  readonly identityHost: string;
  readonly username: string;
  readonly password: string;
  /** A CA file's PEM text; null trusts the system CAs. Only for `https`. */
  readonly caPem: string | null;
  /** The time to wait for the answer's headers when the request names no other time. */
  readonly connectTimeoutMs: number;
}

/** One statement and how to run it. */
export interface ClickhouseRequestInput {
  readonly query: string;
  readonly queryId?: string;
  /** The current database of the statement; null leaves the user's default. */
  readonly database?: string | null;
  /** Settings in the URL. Empty for a user whose settings are read only. */
  readonly settings?: Readonly<Record<string, string | number>>;
  /** Sent as `param_<name>`, apart from settings, so no value can name a setting. */
  readonly params?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  /** INSERT data as the POST body; `query` then goes in the URL. */
  readonly body?: string | Uint8Array;
  /**
   * The wait for headers, which come with the first output block; defaults to the connect timeout.
   */
  readonly headerTimeoutMs?: number;
}

/** The answer's head and its body stream. */
export interface ClickhouseAnswer {
  readonly status: number;
  readonly queryId: string | null;
  readonly summary: string | null;
  readonly exceptionCode: number | null;
  /** The tag that marks an exception block at the end of a streamed body (26.x). */
  readonly exceptionTag: string | null;
  readonly format: string | null;
  readonly timezone: string | null;
  /** The replica that answered, for the Cluster Monitor's Kill behind a load balancer. */
  readonly serverName?: string | null;
  readonly body: ReadableStream<Uint8Array>;
}

/** ClickHouse's default `max_query_size`: a longer text sends a larger one. */
const DEFAULT_QUERY_SIZE = 262_144;

/** The settings a long statement needs: the server parses at most `max_query_size` bytes. */
export function querySizeSettings(sql: string): Record<string, number> {
  const bytes = Buffer.byteLength(sql, 'utf8');
  return bytes + 1024 > DEFAULT_QUERY_SIZE ? { max_query_size: bytes + 4096 } : {};
}

/** The most bytes read from an error answer's body before the rest is cancelled. */
const ERROR_BODY_BYTES = 16 * 1024 * 1024;
/** The bytes of an error body's head and tail that the error reader keeps. */
export const ERROR_TEXT_BYTES = 64 * 1024;
/** The characters of a body that is not ClickHouse's error that its message keeps. */
export const ERROR_HEAD_CHARS = 200;

/** A request that did not get an answer: the cause names the reason, never the password. */
export class ClickhouseTransportError extends Error {
  readonly reason: 'timeout' | 'aborted' | 'tls' | 'network';
  readonly code: string | null;

  constructor(
    message: string,
    reason: 'timeout' | 'aborted' | 'tls' | 'network',
    code: string | null
  ) {
    super(message);
    this.name = 'ClickhouseTransportError';
    this.reason = reason;
    this.code = code;
  }
}

/** The URL of a request: the endpoint, the database, the query ID and the settings. */
export function requestUrl(endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput): string {
  const host = endpoint.dialHost.includes(':') ? `[${endpoint.dialHost}]` : endpoint.dialHost;
  const url = new URL(`${endpoint.protocol}://${host}:${endpoint.port}/`);
  if (input.database) url.searchParams.set('database', input.database);
  if (input.queryId) url.searchParams.set('query_id', input.queryId);
  // An INSERT's data is the body, so its statement goes in the URL.
  if (input.body !== undefined) url.searchParams.set('query', input.query);
  for (const [name, value] of Object.entries(input.settings ?? {})) {
    url.searchParams.set(name, String(value));
  }
  for (const [name, value] of Object.entries(input.params ?? {})) {
    url.searchParams.set(`param_${name}`, value);
  }
  return url.toString();
}

/** Bun's `fetch` TLS options for the endpoint, or undefined for plain HTTP. */
export function tlsOptionsOf(endpoint: ClickhouseEndpoint): Record<string, unknown> | undefined {
  if (endpoint.protocol !== 'https') return undefined;
  const identity = endpoint.identityHost
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  return {
    rejectUnauthorized: true,
    ...(endpoint.caPem === null ? {} : { ca: endpoint.caPem }),
    serverName: identity,
    checkServerIdentity: (_host: string, cert: PeerCertificate) =>
      checkServerIdentity(identity, cert)
  };
}

/** Runs `cleanup` once when the body ends, fails or is cancelled. */
function withCleanup(
  body: ReadableStream<Uint8Array>,
  cleanup: () => void
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    cleanup();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          finish();
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => {});
    }
  });
}

const TLS_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_NOT_YET_VALID'
]);

function transportError(
  error: unknown,
  timedOut: boolean,
  aborted: boolean
): ClickhouseTransportError {
  const code = (error as { code?: unknown }).code;
  const codeText = typeof code === 'string' ? code : null;
  if (timedOut) {
    return new ClickhouseTransportError('The server did not answer in time.', 'timeout', codeText);
  }
  if (aborted) return new ClickhouseTransportError('The request was stopped.', 'aborted', codeText);
  if (codeText === 'UnexpectedRedirect') {
    return new ClickhouseTransportError(
      "The server answered with a redirect, which Monghoul does not follow. Check the host and the port: they must reach ClickHouse's HTTP interface.",
      'network',
      codeText
    );
  }
  if (codeText && TLS_CODES.has(codeText)) {
    return new ClickhouseTransportError(
      `The server's certificate was refused (${codeText}).`,
      'tls',
      codeText
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return new ClickhouseTransportError(message, 'network', codeText);
}

/** A header is a byte string, so each UTF-8 byte goes as one character. */
export function headerBytes(text: string): string {
  let out = '';
  for (const byte of new TextEncoder().encode(text)) out += String.fromCharCode(byte);
  return out;
}

/**
 * The header timeout covers the headers; the caller's signal stops request and body at any time.
 */
export async function sendRequest(
  endpoint: ClickhouseEndpoint,
  input: ClickhouseRequestInput
): Promise<ClickhouseAnswer> {
  const control = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    control.abort();
  }, input.headerTimeoutMs ?? endpoint.connectTimeoutMs);
  const stop = () => control.abort();
  if (input.signal?.aborted) control.abort();
  input.signal?.addEventListener('abort', stop, { once: true });
  // A new query ID when the caller has none: see the header comment.
  const url = requestUrl(endpoint, { ...input, queryId: input.queryId ?? randomUUID() });
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      body: input.body ?? input.query,
      headers: {
        'X-ClickHouse-User': headerBytes(endpoint.username),
        'X-ClickHouse-Key': headerBytes(endpoint.password),
        'Content-Type': 'text/plain; charset=utf-8'
      },
      signal: control.signal,
      redirect: 'error',
      tls: tlsOptionsOf(endpoint)
    } as RequestInit);
  } catch (error) {
    input.signal?.removeEventListener('abort', stop);
    throw transportError(error, timedOut, input.signal?.aborted === true);
  } finally {
    clearTimeout(timer);
  }
  const release = () => input.signal?.removeEventListener('abort', stop);
  const header = (name: string) => response.headers.get(name);
  const code = header('X-ClickHouse-Exception-Code');
  const body = withCleanup(
    response.body ??
      new ReadableStream<Uint8Array>({
        start: (c) => c.close()
      }),
    release
  );
  return {
    status: response.status,
    queryId: header('X-ClickHouse-Query-Id'),
    summary: header('X-ClickHouse-Summary'),
    exceptionCode: code === null ? null : Number(code),
    exceptionTag: header('X-ClickHouse-Exception-Tag'),
    format: header('X-ClickHouse-Format'),
    timezone: header('X-ClickHouse-Timezone'),
    serverName: header('X-ClickHouse-Server-Display-Name'),
    body
  };
}

/** Reads a body as text up to `limit` bytes, then cancels the rest. */
export async function readText(
  body: ReadableStream<Uint8Array>,
  limit = ERROR_BODY_BYTES
): Promise<string> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.byteLength;
      if (size >= limit) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(Math.min(size, limit));
  let at = 0;
  for (const part of parts) {
    const room = all.byteLength - at;
    if (room <= 0) break;
    all.set(part.subarray(0, room), at);
    at += Math.min(room, part.byteLength);
  }
  return new TextDecoder().decode(all);
}

/**
 * The server's error from a non-200 answer, read from a bounded head and tail of the body: the
 * tagged exception block, else the `Code:` line, else the header's code. Never rows.
 */
export async function serverErrorOf(
  answer: ClickhouseAnswer,
  endpoint?: ClickhouseEndpoint
): Promise<ClickhouseServerError> {
  const reader = answer.body.getReader();
  const headParts: Uint8Array[] = [];
  let headBytes = 0;
  let tail = new Uint8Array(0);
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (headBytes < ERROR_TEXT_BYTES) {
        const part = value.subarray(0, ERROR_TEXT_BYTES - headBytes);
        headParts.push(part);
        headBytes += part.byteLength;
      }
      const joined = new Uint8Array(tail.byteLength + value.byteLength);
      joined.set(tail);
      joined.set(value, tail.byteLength);
      tail = joined.subarray(Math.max(0, joined.byteLength - ERROR_TEXT_BYTES));
      if (total >= ERROR_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } catch {
    // A body that fails while it is read: what came before it is all there is.
  } finally {
    reader.releaseLock();
  }
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const mark = new TextEncoder().encode('__exception__');
  for (
    let at = tail.indexOf(mark[0] as number);
    at !== -1;
    at = tail.indexOf(mark[0] as number, at + 1)
  ) {
    if (at > 0 && tail[at - 1] !== 0x0a) continue;
    const error = exceptionBlockError(tail.subarray(at), answer.exceptionTag);
    if (error) return error;
  }
  const head = new Uint8Array(headBytes);
  let offset = 0;
  for (const part of headParts) {
    head.set(part, offset);
    offset += part.byteLength;
  }
  const headText = decoder.decode(head);
  // A text error starts with the server's `Code:` head; a long one keeps its head here.
  if (/^\s*Code:\s*\d+\./.test(headText)) return parseServerError(headText, answer.exceptionCode);
  // The error text on its own line after the names and types lines, or after rows.
  const tailText = decoder.decode(tail);
  const line = /(?:^|\n)(Code:\s*\d+\.[\s\S]*)$/.exec(
    total <= ERROR_TEXT_BYTES ? headText : tailText
  );
  if (line?.[1]) return parseServerError(line[1], answer.exceptionCode);
  // No code: not ClickHouse's answer (a proxy's 502), so its head is the message.
  if (answer.exceptionCode === null) {
    // The credentials go before the cut, so no part of a password stays at its end.
    const head = endpoint ? hideCredentials(headText.trim(), endpoint) : headText.trim();
    const said = head.slice(0, ERROR_HEAD_CHARS);
    return new ClickhouseServerError({
      code: 0,
      codeName: null,
      message: said
        ? `The server answered HTTP ${answer.status}, not a ClickHouse error: ${said}`
        : `The server answered HTTP ${answer.status} with an empty body.`,
      position: null
    });
  }
  const code = answer.exceptionCode;
  return new ClickhouseServerError({
    code,
    codeName: null,
    message: `The server answered HTTP ${answer.status} with error code ${code}, and its message could not be read.`,
    position: null
  });
}

/** Sends one request; a status that is not 200 throws the server's error from the body. */
export async function sendChecked(
  endpoint: ClickhouseEndpoint,
  input: ClickhouseRequestInput
): Promise<ClickhouseAnswer> {
  const answer = await sendRequest(endpoint, input);
  if (answer.status !== 200) {
    throw withoutCredentials(await serverErrorOf(answer, endpoint), endpoint);
  }
  return answer;
}

/** `text` with the endpoint's password and user name as `[hidden]`. */
function hideCredentials(text: string, endpoint: ClickhouseEndpoint): string {
  let hidden = text;
  // Every password is taken out; a user name of one or two letters would only break the text.
  if (endpoint.password !== '') hidden = hidden.split(endpoint.password).join('[hidden]');
  if (endpoint.username.length >= 3) hidden = hidden.split(endpoint.username).join('[hidden]');
  return hidden;
}

/**
 * Strip the password and user from a message a proxy may have echoed; ClickHouse's own user name
 * stays.
 */
export function withoutCredentials(
  error: ClickhouseServerError,
  endpoint: ClickhouseEndpoint
): ClickhouseServerError {
  if (error.code !== 0) return error;
  const message = hideCredentials(error.message, endpoint);
  if (message === error.message) return error;
  return new ClickhouseServerError({
    code: error.code,
    codeName: error.codeName,
    message,
    position: error.position
  });
}
