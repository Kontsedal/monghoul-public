/**
 * The ClickHouse reply server. ClickHouse has no Windows server, so CI's Windows target runs the
 * compiled harness against this server instead: it answers the harness's checks over HTTP and HTTPS
 * the way ClickHouse 26.8 does on the wire, with the status codes, the headers, the error texts and
 * the exception block that the gate recorded. The real server resets the connection after the
 * block, and the reset can drop it; this server ends the body after the block, so the reader's
 * block path runs on Windows, and the typed read's body as the exact bytes `record-replies.ts` took
 * from the fixture. It proves the compiled binary's transport on Windows (fetch, TLS with a CA and
 * the saved host, the streamed reader, an abort, the error parse); the real-server checks of the
 * win-x64 binary run against the fixture and are kept in the record.
 *
 *   bun run scripts/harness/clickhouse/reply-server.ts [--port 28368] [--certs docker/clickhouse/certs]
 *
 * HTTPS listens on the next port. It takes the users from the harness's variables (HARNESS_CLICKHOUSE_USER
 * and HARNESS_CLICKHOUSE_PASSWORD, HARNESS_CLICKHOUSE_READONLY_USER and HARNESS_CLICKHOUSE_READONLY_PASSWORD) and holds no
 * credential of its own. It is a test tool and never ships.
 *
 * A request matches a rule only by its whole statement, its database and its settings, so a changed
 * check fails here as it would on the server: an unknown statement answers HTTP 501 with the
 * statement, a read without the read settings answers 501, and a write's table keeps duplicate rows
 * as a MergeTree table does, with the insert token as the only deduplication.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type Exchange,
  fail,
  headersOf,
  meets,
  type Need,
  noReply,
  type User
} from './reply-format';
import { createProcessReplies } from './reply-processes';
import { createReadReplies } from './reply-reads';
import { createWriteTargetReplies } from './reply-write-target';

const ROOT = resolve(import.meta.dir, '../../..');
const VALUE_TYPES = join(ROOT, 'tests/fixtures/clickhouse/value-types-reply.b64');

/** The settings a `readonly = 1` user has, which it may send with the same value. */
const READONLY_USER_VALUES: Record<string, string> = {
  readonly: '1',
  max_execution_time: '0',
  output_format_json_quote_decimals: '0'
};

export interface ReplyServer {
  readonly port: number;
  readonly tlsPort: number;
  stop(): void;
}

/** Starts the server; the users come from `env`. */
export function startReplyServer(
  env: Record<string, string | undefined>,
  options: { port?: number; certs?: string } = {}
): ReplyServer {
  const users = new Map<string, { password: string; user: User }>();
  const writer = env['HARNESS_CLICKHOUSE_USER'];
  const readonlyUser = env['HARNESS_CLICKHOUSE_READONLY_USER'];
  if (writer) {
    users.set(writer, {
      password: env['HARNESS_CLICKHOUSE_PASSWORD'] ?? '',
      user: { name: writer, readonly: false }
    });
  }
  if (readonlyUser) {
    users.set(readonlyUser, {
      password: env['HARNESS_CLICKHOUSE_READONLY_PASSWORD'] ?? '',
      user: { name: readonlyUser, readonly: true }
    });
  }
  const valueTypes = Buffer.from(readFileSync(VALUE_TYPES, 'utf8').trim(), 'base64');
  const reads = createReadReplies(valueTypes);
  const processes = createProcessReplies();
  const writeTarget = createWriteTargetReplies();
  let counter = 0;

  function handle(request: Request): Response | Promise<Response> {
    const url = new URL(request.url);
    const params = url.searchParams;
    const queryId = params.get('query_id') ?? `reply-${++counter}`;
    const name = request.headers.get('X-ClickHouse-User') ?? '';
    const key = request.headers.get('X-ClickHouse-Key') ?? '';
    const known = users.get(name);
    if (!known || known.password !== key) {
      return fail(
        403,
        516,
        'AUTHENTICATION_FAILED',
        `${name}: Authentication failed: password is incorrect, or there is no user with such name.`,
        queryId
      );
    }
    const user = known.user;
    if (user.readonly) {
      for (const setting of params.keys()) {
        if (setting === 'database' || setting === 'query_id') continue;
        if (READONLY_USER_VALUES[setting] === params.get(setting)) continue;
        return fail(
          500,
          164,
          'READONLY',
          `Cannot modify '${setting}' setting in readonly mode.`,
          queryId
        );
      }
    }
    return request.text().then((text) => answer(request, text, params, queryId, user));
  }

  function answer(
    request: Request,
    text: string,
    params: URLSearchParams,
    queryId: string,
    user: User
  ): Response | Promise<Response> {
    const ok = (
      body: string | Uint8Array | ReadableStream<Uint8Array>,
      extra: Record<string, string> = {}
    ) => new Response(body, { status: 200, headers: headersOf(queryId, extra) });
    const rule = (pattern: RegExp, need: Need): RegExpExecArray | null => {
      const match = pattern.exec(text);
      return match && meets(params, need) ? match : null;
    };
    const exchange: Exchange = { request, text, params, queryId, user, ok, rule };
    return reads(exchange) ?? processes(exchange) ?? writeTarget(exchange) ?? noReply(text);
  }

  const port = options.port ?? 28368;
  const certs = options.certs ?? join(ROOT, 'docker/clickhouse/certs');
  const plain = Bun.serve({ port, hostname: '127.0.0.1', fetch: handle, idleTimeout: 120 });
  const secure = Bun.serve({
    port: port === 0 ? 0 : port + 1,
    hostname: '127.0.0.1',
    fetch: handle,
    idleTimeout: 120,
    tls: {
      cert: readFileSync(join(certs, 'server.crt'), 'utf8'),
      key: readFileSync(join(certs, 'server.key'), 'utf8')
    }
  });
  return {
    port: plain.port ?? port,
    tlsPort: secure.port ?? port + 1,
    stop() {
      plain.stop(true);
      secure.stop(true);
    }
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const port = option('--port');
  const certs = option('--certs');
  const server = startReplyServer(process.env, {
    ...(port ? { port: Number(port) } : {}),
    ...(certs ? { certs: resolve(certs) } : {})
  });
  console.log(`ClickHouse reply server: http ${server.port}, https ${server.tlsPort}`);
}
