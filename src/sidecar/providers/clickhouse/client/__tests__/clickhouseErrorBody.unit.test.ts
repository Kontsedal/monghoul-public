import { describe, expect, it } from 'bun:test';
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  ERROR_HEAD_CHARS,
  serverErrorOf
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';

/**
 * An error answer that is not ClickHouse's: a proxy's 502 or the reply server's 501 has no
 * exception code, and its body's head is the only reason, so the message keeps it. With a code, the
 * body can be rows, and they never become the message.
 */

function answer(status: number, body: string, exceptionCode: number | null): ClickhouseAnswer {
  return {
    status,
    queryId: null,
    summary: null,
    exceptionCode,
    exceptionTag: null,
    format: null,
    timezone: null,
    body: new Response(body).body as ReadableStream<Uint8Array>
  };
}

describe('serverErrorOf with a body that is not ClickHouse error text', () => {
  it('keeps the head of an answer with no exception code', async () => {
    const error = await serverErrorOf(
      answer(502, '  <html>Bad gateway from the proxy</html>', null)
    );
    expect(error.code).toBe(0);
    expect(error.message).toBe(
      'The server answered HTTP 502, not a ClickHouse error: <html>Bad gateway from the proxy</html>'
    );
  });

  it('keeps at most the head characters, and says when the body is empty', async () => {
    const long = await serverErrorOf(answer(501, 'x'.repeat(5000), null));
    expect(long.message.endsWith(`: ${'x'.repeat(ERROR_HEAD_CHARS)}`)).toBe(true);
    const empty = await serverErrorOf(answer(503, ' \n', null));
    expect(empty.message).toBe('The server answered HTTP 503 with an empty body.');
  });

  it('with an exception code, rows never become the message', async () => {
    const rows = '["n"]\n["UInt64"]\n[0]\n[1]\n';
    const error = await serverErrorOf(answer(500, rows, 241));
    expect(error.code).toBe(241);
    expect(error.message).not.toContain('[0]');
  });

  it('hides a password that crosses the head cut, so no prefix of it stays', async () => {
    const endpoint: ClickhouseEndpoint = {
      protocol: 'http',
      dialHost: '127.0.0.1',
      port: 8123,
      identityHost: '127.0.0.1',
      username: 'reader',
      password: 'Secret-Pass-0123456789',
      caPem: null,
      connectTimeoutMs: 1000
    };
    const echo = `${'x'.repeat(ERROR_HEAD_CHARS - 25)}Authorization: ${endpoint.password} as reader`;
    const error = await serverErrorOf(answer(502, echo, null), endpoint);
    expect(error.message).not.toContain('Secret');
    expect(error.message).not.toContain('reader');
    expect(error.message).toContain('[hidden]');
  });
});
