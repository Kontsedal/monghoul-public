import { afterAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  type ClickhouseEndpoint,
  ClickhouseTransportError,
  ERROR_TEXT_BYTES,
  sendChecked,
  sendRequest,
  serverErrorOf
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { startReplyServer } from '../../../../../../scripts/harness/clickhouse/reply-server';

/**
 * One request against local servers: no redirect is followed, an error answer gives the server's
 * error and never rows, and the caller's abort listener goes when the body ends.
 */

const seen: Array<{ server: string; user: string | null; key: string | null; body: string }> = [];
const servers: Array<{ stop(closeActive?: boolean): void }> = [];
afterAll(() => {
  for (const server of servers) server.stop(true);
});

function serve(name: string, handler: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const body = await request.clone().text();
      seen.push({
        server: name,
        user: request.headers.get('X-ClickHouse-User'),
        key: request.headers.get('X-ClickHouse-Key'),
        body
      });
      return handler(request);
    }
  });
  servers.push(server);
  return server.port as number;
}

const endpointAt = (port: number): ClickhouseEndpoint => ({
  protocol: 'http',
  dialHost: '127.0.0.1',
  port,
  identityHost: '127.0.0.1',
  username: 'u',
  password: 'secret-p',
  caPem: null,
  connectTimeoutMs: 5000
});

const other = serve('other', () => new Response('1\n'));
const redirecting = serve(
  'redirecting',
  () => new Response(null, { status: 307, headers: { Location: `http://127.0.0.1:${other}/` } })
);

describe('sendRequest', () => {
  it('does not follow a redirect, so no credential reaches another origin', async () => {
    const error = await rejection(sendRequest(endpointAt(redirecting), { query: 'SELECT 1' }));
    expect(error).toBeInstanceOf(ClickhouseTransportError);
    expect(seen.filter((request) => request.server === 'other')).toEqual([]);
  });

  it("says in plain words that the server redirected, not Bun's own text", async () => {
    const error = await rejection(sendRequest(endpointAt(redirecting), { query: 'SELECT 1' }));
    expect((error as ClickhouseTransportError).code).toBe('UnexpectedRedirect');
    expect((error as Error).message).toBe(
      "The server answered with a redirect, which Monghoul does not follow. Check the host and the port: they must reach ClickHouse's HTTP interface."
    );
  });

  it('sends a new query ID when the caller has none, so the URL is never a bare / (playground)', async () => {
    const urls: string[] = [];
    // The public playground's proxy: a request with no URL parameter goes to its web page.
    const port = serve('bare-redirects', (request) => {
      urls.push(request.url);
      return new URL(request.url).search === ''
        ? new Response(null, { status: 302, headers: { Location: '/play' } })
        : new Response('1\n');
    });
    const first = await sendRequest(endpointAt(port), { query: 'SELECT 1' });
    const second = await sendRequest(endpointAt(port), { query: 'SELECT 1' });
    expect(await new Response(first.body).text()).toBe('1\n');
    await second.body.cancel();
    const ids = urls.map((url) => new URL(url).searchParams.get('query_id'));
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).not.toBe(ids[0]);
    const named = await sendRequest(endpointAt(port), { query: 'SELECT 1', queryId: 'op-7' });
    await named.body.cancel();
    expect(new URL(urls[2] as string).searchParams.get('query_id')).toBe('op-7');
  });

  it('removes the abort listener when the body ends, and keeps it while it is open', async () => {
    const port = serve('plain', () => new Response('1\n'));
    const control = new AbortController();
    const added: unknown[] = [];
    const removed: unknown[] = [];
    const signal = control.signal;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
      added.push(listener);
      add(type as 'abort', listener as never, options as never);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((type: string, listener: unknown, options?: unknown) => {
      removed.push(listener);
      remove(type as 'abort', listener as never, options as never);
    }) as typeof signal.removeEventListener;
    for (let i = 0; i < 3; i += 1) {
      const answer = await sendRequest(endpointAt(port), { query: 'SELECT 1', signal });
      expect(removed).toHaveLength(i);
      expect(await new Response(answer.body).text()).toBe('1\n');
      expect(removed).toHaveLength(i + 1);
    }
    expect(added).toHaveLength(3);
  });
});

/** A signal that counts how many abort listeners it holds. */
function countingSignal(): { signal: AbortSignal; control: AbortController; live: () => number } {
  const control = new AbortController();
  const signal = control.signal;
  let live = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((type: string, listener: unknown, options?: unknown) => {
    live += 1;
    add(type as 'abort', listener as never, options as never);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: unknown, options?: unknown) => {
    live -= 1;
    remove(type as 'abort', listener as never, options as never);
  }) as typeof signal.removeEventListener;
  return { signal, control, live: () => live };
}

describe('an INSERT with a body', () => {
  it('sends the statement in the URL and the bytes as the body; no body leaves the URL as it was', async () => {
    const urls: string[] = [];
    const bodies: Uint8Array[] = [];
    const port = serve('body', async (request) => {
      urls.push(request.url);
      bodies.push(new Uint8Array(await request.clone().arrayBuffer()));
      return new Response('');
    });
    const data = new TextEncoder().encode('1\ta\\tb\tü\n2\t\\N\t\\0\n');
    const answer = await sendRequest(endpointAt(port), {
      query: 'INSERT INTO `db`.`t` (`a`, `b`, `c`) FORMAT TabSeparated',
      body: data
    });
    await answer.body.cancel();
    expect(new URL(urls[0] as string).searchParams.get('query')).toBe(
      'INSERT INTO `db`.`t` (`a`, `b`, `c`) FORMAT TabSeparated'
    );
    expect([...(bodies[0] as Uint8Array)]).toEqual([...data]);
    const plain = await sendRequest(endpointAt(port), { query: 'SELECT 1' });
    await plain.body.cancel();
    expect(new URL(urls[1] as string).searchParams.has('query')).toBe(false);
    expect(new TextDecoder().decode(bodies[1])).toBe('SELECT 1');
  });
});

describe('sendRequest timeouts, abort and TLS', () => {
  it('waits for the headers as long as headerTimeoutMs, not the connect timeout', async () => {
    const port = serve('slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return new Response('1\n');
    });
    const endpoint = { ...endpointAt(port), connectTimeoutMs: 20 };
    const answer = await sendRequest(endpoint, { query: 'SELECT 1', headerTimeoutMs: 3000 });
    expect(await new Response(answer.body).text()).toBe('1\n');
    const timeout = await rejection<ClickhouseTransportError>(
      sendRequest(endpoint, { query: 'SELECT 1' })
    );
    expect(timeout.reason).toBe('timeout');
  });

  it('removes the abort listener when the request fails before an answer', async () => {
    const gone = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = gone.port as number;
    gone.stop(true);
    const { signal, live } = countingSignal();
    const error = await rejection<ClickhouseTransportError>(
      sendRequest(endpointAt(port), { query: 'SELECT 1', signal })
    );
    expect(error).toBeInstanceOf(ClickhouseTransportError);
    expect(live()).toBe(0);
  });

  it('does not send a request when the signal is already aborted', async () => {
    const port = serve('never-reached', () => new Response('1\n'));
    const control = new AbortController();
    control.abort();
    const error = await rejection<ClickhouseTransportError>(
      sendRequest(endpointAt(port), { query: 'SELECT 1', signal: control.signal })
    );
    expect(error.reason).toBe('aborted');
    expect(seen.filter((request) => request.server === 'never-reached')).toEqual([]);
  });

  it('checks the certificate against the saved host, not the dialled host', async () => {
    const certs = join(REPO_ROOT, 'docker/clickhouse/certs');
    const reply = startReplyServer({}, { port: 0 });
    try {
      const secure: ClickhouseEndpoint = {
        ...endpointAt(reply.tlsPort),
        protocol: 'https',
        identityHost: 'localhost',
        caPem: readFileSync(join(certs, 'ca.crt'), 'utf8')
      };
      const query = { query: 'SELECT 1', database: 'monghoul_ch_test' };
      // The reply server answers a wrong user with an HTTP error: the TLS step passed.
      const ok = await sendRequest(secure, query);
      expect(ok.status).toBe(403);
      await ok.body.cancel();
      const wrong = await rejection<ClickhouseTransportError>(
        sendRequest({ ...secure, identityHost: 'other.example' }, query)
      );
      expect(wrong).toBeInstanceOf(ClickhouseTransportError);
      expect(wrong.reason).toBe('tls');
    } finally {
      reply.stop();
    }
  });
});

describe('the error of an answer that is not 200', () => {
  const tag = 'ovfagjxvpsumxndy';
  const message =
    "Code: 395. DB::Exception: Value passed to 'throwIf' function is non-zero. (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO) (version 26.8.34.13 (official build))";
  const length = new TextEncoder().encode(`${message}\n`).byteLength;
  const block = `__exception__\r\n${tag}\r\n${message}\n${length} ${tag}\r\n__exception__\r\n`;
  const rows = Array.from({ length: 20_000 }, (_, i) => `[${i}, 0]\n`).join('');

  it('takes the tagged block after rows, never the rows', async () => {
    const port = serve(
      'rows-then-block',
      () =>
        new Response(rows + block, {
          status: 500,
          headers: { 'X-ClickHouse-Exception-Code': '395', 'X-ClickHouse-Exception-Tag': tag }
        })
    );
    const error = await rejection<ClickhouseServerError>(
      sendChecked(endpointAt(port), { query: 'SELECT 1' })
    );
    expect(error).toMatchObject({ code: 395, codeName: 'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO' });
    expect(error.message).not.toContain('[0, 0]');
  });

  it("gives the header's code, not the rows, when no message can be found", async () => {
    const port = serve(
      'rows-only',
      () => new Response(rows, { status: 500, headers: { 'X-ClickHouse-Exception-Code': '241' } })
    );
    const error = await rejection<ClickhouseServerError>(
      sendChecked(endpointAt(port), { query: 'SELECT 1' })
    );
    expect(error.code).toBe(241);
    expect(error.message).toBe(
      'The server answered HTTP 500 with error code 241, and its message could not be read.'
    );
  });

  it('takes the error text after the names and types lines', async () => {
    const port = serve(
      'head-then-text',
      () =>
        new Response(`["number"]\n["UInt64"]\n${message}\n`, {
          status: 500,
          headers: { 'X-ClickHouse-Exception-Code': '395', 'X-ClickHouse-Exception-Tag': tag }
        })
    );
    const error = await rejection<ClickhouseServerError>(
      sendChecked(endpointAt(port), { query: 'SELECT 1' })
    );
    expect(error).toMatchObject({ code: 395, codeName: 'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO' });
    expect(error.message).not.toContain('UInt64');
  });

  it('takes the error text after rows longer than the kept head', async () => {
    const port = serve(
      'rows-then-text',
      () =>
        new Response(`${rows}${message}\n`, {
          status: 500,
          headers: { 'X-ClickHouse-Exception-Code': '395' }
        })
    );
    const error = await rejection<ClickhouseServerError>(
      sendChecked(endpointAt(port), { query: 'SELECT 1' })
    );
    expect(error).toMatchObject({ code: 395, codeName: 'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO' });
  });

  it('reads a plain error text', async () => {
    const port = serve(
      'text',
      () =>
        new Response(`${message}\n`, {
          status: 500,
          headers: { 'X-ClickHouse-Exception-Code': '395' }
        })
    );
    const error = await rejection<ClickhouseServerError>(
      sendChecked(endpointAt(port), { query: 'SELECT 1' })
    );
    expect(error).toMatchObject({ code: 395, codeName: 'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO' });
  });

  it('gives the server error for any status that is not 200', async () => {
    const port = serve(
      'partial',
      () =>
        new Response(`${message}\n`, {
          status: 206,
          headers: { 'X-ClickHouse-Exception-Code': '395' }
        })
    );
    const error = await rejection<ClickhouseServerError>(
      sendChecked(endpointAt(port), { query: 'SELECT 1' })
    );
    expect(error).toMatchObject({ code: 395, codeName: 'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO' });
  });
});

describe('serverErrorOf on a built answer', () => {
  const encode = (text: string) => new TextEncoder().encode(text);

  function answerOf(
    chunks: Uint8Array[],
    extra: { exceptionCode?: number | null; exceptionTag?: string | null } = {},
    onCancel: () => void = () => {}
  ) {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent < chunks.length) {
          controller.enqueue(chunks[sent] as Uint8Array);
          sent += 1;
          return;
        }
        // Not closed at once, so a reader that cancels at its limit is told apart from one that
        // reads on until the end.
        await new Promise((resolve) => setTimeout(resolve, 50));
        controller.close();
      },
      cancel: onCancel
    });
    return {
      status: 500,
      queryId: null,
      summary: null,
      exceptionCode: extra.exceptionCode ?? null,
      exceptionTag: extra.exceptionTag ?? null,
      format: null,
      timezone: null,
      body
    };
  }

  it('does not take a marker inside a line for a block', async () => {
    const body = encode('junk__exception__\r\nFake message\n13 t\r\n__exception__\r\n');
    const error = await serverErrorOf(answerOf([body], { exceptionCode: 241 }));
    expect(error.code).toBe(241);
    expect(error.message).not.toContain('Fake message');
  });

  it('reads an error text that has blanks before its Code head', async () => {
    const text = '  Code: 60. DB::Exception: Gone. (UNKNOWN_TABLE)\n';
    const error = await serverErrorOf(answerOf([encode(text)]));
    expect(error).toMatchObject({ code: 60, codeName: 'UNKNOWN_TABLE' });
  });

  it('keeps only the first 64 KiB of one big chunk as the head', async () => {
    const start = 'Code: 60. DB::Exception: ';
    const end = ' (UNKNOWN_TABLE)';
    const text = start + 'x'.repeat(ERROR_TEXT_BYTES - start.length - end.length) + end;
    expect(text.length).toBe(ERROR_TEXT_BYTES);
    const rows = '\n[1, 2]'.repeat(ERROR_TEXT_BYTES);
    const error = await serverErrorOf(answerOf([encode(text + rows)]));
    expect(error).toMatchObject({ code: 60, codeName: 'UNKNOWN_TABLE' });
    expect(error.message).not.toContain('[1, 2]');
  });

  it('stops reading and cancels at exactly the body limit', async () => {
    const megabyte = new Uint8Array(1024 * 1024).fill(0x20);
    let cancelled = false;
    const chunks = Array.from({ length: 16 }, () => megabyte);
    await serverErrorOf(
      answerOf(chunks, { exceptionCode: 241 }, () => {
        cancelled = true;
      })
    );
    expect(cancelled).toBe(true);
  });
});
