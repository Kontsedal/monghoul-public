import { describe, expect, it } from 'bun:test';
import { parseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  type ClickhouseEndpoint,
  headerBytes,
  readText,
  requestUrl,
  tlsOptionsOf
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { parseSummary } from '@sidecar/providers/clickhouse/run/clickhouseSummary';

/** The transport's pure parts: the URL, TLS, the error text, the summary. */

const ENDPOINT: ClickhouseEndpoint = {
  protocol: 'http',
  dialHost: '127.0.0.1',
  port: 8123,
  identityHost: 'db.example.com',
  username: 'u',
  password: 'p',
  caPem: null,
  connectTimeoutMs: 1000
};

describe('requestUrl', () => {
  it('puts the database, the query ID and the settings in the URL, and never a credential', () => {
    const url = requestUrl(ENDPOINT, {
      query: 'SELECT 1',
      queryId: 'op-1',
      database: 'my db',
      settings: { readonly: 2, max_execution_time: 30 }
    });
    expect(url).toBe(
      'http://127.0.0.1:8123/?database=my+db&query_id=op-1&readonly=2&max_execution_time=30'
    );
    expect(url).not.toContain('u:');
    expect(url).not.toContain('SELECT');
  });

  it('brackets an IPv6 dial host', () => {
    expect(requestUrl({ ...ENDPOINT, dialHost: '::1' }, { query: 'x' })).toBe('http://[::1]:8123/');
  });
});

describe('tlsOptionsOf', () => {
  it('has no TLS options for plain HTTP', () => {
    expect(tlsOptionsOf(ENDPOINT)).toBeUndefined();
  });

  it('checks the saved host, lowercased with no dot at the end, and takes the CA', () => {
    const options = tlsOptionsOf({
      ...ENDPOINT,
      protocol: 'https',
      identityHost: 'DB.Example.com.',
      caPem: 'PEM'
    });
    expect(options).toMatchObject({
      rejectUnauthorized: true,
      ca: 'PEM',
      serverName: 'db.example.com'
    });
    expect(typeof options?.['checkServerIdentity']).toBe('function');
  });

  it('checks the certificate against the saved host whatever host it is asked about', () => {
    const options = tlsOptionsOf({
      ...ENDPOINT,
      protocol: 'https',
      identityHost: 'DB.Example.com.'
    });
    const check = options?.['checkServerIdentity'] as (host: string, cert: unknown) => unknown;
    const cert = { subject: { CN: 'ignored' }, subjectaltname: 'DNS:db.example.com' };
    expect(check('127.0.0.1', cert)).toBeUndefined();
    const other = tlsOptionsOf({ ...ENDPOINT, protocol: 'https', identityHost: 'other.example' });
    const refuse = other?.['checkServerIdentity'] as (host: string, cert: unknown) => unknown;
    expect(refuse('db.example.com', cert)).toBeInstanceOf(Error);
  });

  it('trusts the system CAs when no CA is given', () => {
    const options = tlsOptionsOf({ ...ENDPOINT, protocol: 'https' });
    expect(options).not.toHaveProperty('ca');
  });
});

describe('headerBytes', () => {
  it('sends the UTF-8 bytes of a credential one byte a character', () => {
    expect(headerBytes('pé')).toBe('pÃ©');
    expect(headerBytes('plain')).toBe('plain');
  });
});

describe('readText', () => {
  it('reads at most the limit and cancels the rest', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('abcdefgh'));
      },
      cancel() {
        cancelled = true;
      }
    });
    expect(await readText(body, 12)).toBe('abcdefghabcd');
    expect(cancelled).toBe(true);
  });

  it('cancels at exactly the limit, with no more to wait for', async () => {
    let cancelled = false;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent < 2) {
          controller.enqueue(new TextEncoder().encode('abcdefgh'));
          sent += 1;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
        controller.close();
      },
      cancel() {
        cancelled = true;
      }
    });
    expect(await readText(body, 16)).toBe('abcdefghabcdefgh');
    expect(cancelled).toBe(true);
  });
});

describe('parseServerError', () => {
  it('reads the code, the name, the message and a syntax error position', () => {
    const error = parseServerError(
      'Code: 62. DB::Exception: Syntax error: failed at position 1 (SELEC): SELEC 1 FROM x. Expected one of: Query, Query with output, EXPLAIN. (SYNTAX_ERROR) (version 26.8.34.13 (official build))'
    );
    expect(error).toMatchObject({ code: 62, codeName: 'SYNTAX_ERROR', position: 1 });
    expect(error.message).toBe('Syntax error: failed at position 1 (SELEC): SELEC 1 FROM x.');
  });

  it('reads an error with no position', () => {
    const error = parseServerError(
      "Code: 164. DB::Exception: Cannot modify 'readonly' setting in readonly mode. (READONLY) (version 26.8.34.13 (official build))\n"
    );
    expect(error).toMatchObject({ code: 164, codeName: 'READONLY', position: null });
    expect(error.message).toBe("Cannot modify 'readonly' setting in readonly mode.");
  });

  it('keeps the words and the position of an error that is not a syntax error', () => {
    const error = parseServerError(
      'Code: 395. DB::Exception: User value. Expected one of: a, b; failed at position 123. (FUNCTION_THROW_IF_VALUE_IS_NON_ZERO) (version 26.8.34.13 (official build))'
    );
    expect(error).toMatchObject({ code: 395, position: null });
    expect(error.message).toBe('User value. Expected one of: a, b; failed at position 123.');
  });

  it('takes the header code for a text with no head, and cuts a long message', () => {
    const error = parseServerError('x'.repeat(5000), 210);
    expect(error.code).toBe(210);
    expect(error.codeName).toBeNull();
    expect(error.message).toHaveLength(4001);
  });

  it('cuts a message only when it is longer than 4000 characters', () => {
    expect(parseServerError('x'.repeat(4000), 210).message).toBe('x'.repeat(4000));
    expect(parseServerError('x'.repeat(4001), 210).message).toBe(`${'x'.repeat(4000)}…`);
  });

  it('says the code when the message is empty', () => {
    const error = parseServerError('Code: 60. DB::Exception: (UNKNOWN_TABLE)');
    expect(error).toMatchObject({ code: 60, codeName: 'UNKNOWN_TABLE' });
    expect(error.message).toBe('The server answered with error code 60.');
  });
});

describe('parseSummary', () => {
  it('keeps the counts as decimal text', () => {
    expect(
      parseSummary(
        '{"read_rows":"3","read_bytes":"11","written_rows":"18446744073709551615","written_bytes":"11","total_rows_to_read":"0","result_rows":"3","result_bytes":"11","elapsed_ns":"53232488"}'
      )
    ).toEqual({
      readRows: '3',
      readBytes: '11',
      writtenRows: '18446744073709551615',
      writtenBytes: '11',
      resultRows: '3',
      resultBytes: '11',
      elapsedNs: '53232488'
    });
  });

  it('answers null for a missing or bad header, and null for a bad count', () => {
    expect(parseSummary(null)).toBeNull();
    expect(parseSummary('not json')).toBeNull();
    expect(parseSummary('[1]')).toBeNull();
    expect(parseSummary('{"read_rows":"-1","written_rows":7}')).toMatchObject({
      readRows: null,
      writtenRows: '7'
    });
  });
});
