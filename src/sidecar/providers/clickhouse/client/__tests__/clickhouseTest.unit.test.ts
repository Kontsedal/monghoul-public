import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import type { SSHTunnel, TunnelInfo } from '@sidecar/platform/sshTunnelService';
import type { ClickhouseTarget } from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import { ClickhouseTransportError } from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import {
  clickhouseConnectError,
  testClickhouse
} from '@sidecar/providers/clickhouse/client/clickhouseTest';
import { createAttemptLog } from '@tests/helpers/app/attemptLog';
import { rejection } from '@tests/helpers/rejection';

/**
 * Test Connection of a ClickHouse profile on a fake HTTP server: the identity query and its reply,
 * the user's words for a failure, and the tunnel that always closes.
 */

interface Seen {
  url: URL;
  query: string;
}

let seen: Seen[] = [];
let respond: (seen: Seen) => Response | Promise<Response> = () => new Response('');
let server: ReturnType<typeof Bun.serve>;

const HEAD = '["version()","currentUser()","timezone()"]\n["String","String","String"]\n';

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const entry = { url: new URL(request.url), query: await request.text() };
      seen.push(entry);
      return respond(entry);
    }
  });
});
afterAll(() => server.stop(true));

beforeEach(() => {
  seen = [];
  respond = () => new Response('');
  closes = 0;
});

let closes = 0;
const tunnels = {
  async createTunnel(): Promise<TunnelInfo> {
    return {
      id: 't',
      localPort: server.port as number,
      close: async () => {
        closes++;
      }
    };
  }
} as unknown as SSHTunnel;
const noTunnels = {} as SSHTunnel;

function target(over: Partial<ClickhouseConfig> = {}): ClickhouseTarget {
  return {
    connectionId: 'ch-1',
    revision: 1,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: server.port as number,
      database: 'analytics',
      username: 'config-user',
      tls: { mode: 'disable' },
      connectTimeoutMs: 2000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only',
      ...over
    },
    password: 'secret',
    sshPassword: undefined
  };
}

function sshTarget(): ClickhouseTarget {
  return {
    ...target({
      host: 'ch.internal',
      ssh: { host: 'jump', port: 22, username: 'jumper', authMethod: 'password' }
    }),
    sshPassword: 'pw'
  };
}

const live = () => new AbortController().signal;

describe('testClickhouse', () => {
  it('answers the version, the user and the time zone from the identity row, in that order', async () => {
    respond = () => new Response(`${HEAD}["24.8.1","server-user","Europe/Kyiv"]\n`);
    const answer = await testClickhouse(target(), noTunnels, live());
    expect(answer).toMatchObject({
      providerId: 'clickhouse',
      serverVersion: '24.8.1',
      username: 'server-user',
      timezone: 'Europe/Kyiv',
      database: 'analytics'
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query).toBe(
      'SELECT version(), currentUser(), timezone() FORMAT JSONCompactEachRowWithNamesAndTypes'
    );
    expect(seen[0]?.url.searchParams.get('database')).toBe('analytics');
    expect(seen[0]?.url.searchParams.has('readonly')).toBe(false);
  });

  it('reports the time the test took', async () => {
    respond = async () => {
      await Bun.sleep(30);
      return new Response(`${HEAD}["24.8.1","u","UTC"]\n`);
    };
    const answer = await testClickhouse(target(), noTunnels, live());
    expect(answer.connectionTimeMs).toBeGreaterThanOrEqual(20);
  });

  it('shows a value that is not text as an empty string', async () => {
    respond = () =>
      new Response(
        `${HEAD.replace('"String","String","String"', '"String","Nullable(String)","String"')}["24.8.1",null,"UTC"]\n`
      );
    const answer = await testClickhouse(target(), noTunnels, live());
    expect(answer.username).toBe('');
    expect(answer.serverVersion).toBe('24.8.1');
    expect(answer.timezone).toBe('UTC');
  });

  it('refuses a reply with fewer than three values', async () => {
    respond = () => new Response(`${HEAD}["24.8.1","u"]\n`);
    expect((await rejection<Error>(testClickhouse(target(), noTunnels, live()))).message).toBe(
      'The server answered no identity.'
    );
    respond = () => new Response(`${HEAD}["24.8.1"]\n`);
    expect((await rejection<Error>(testClickhouse(target(), noTunnels, live()))).message).toBe(
      'The server answered no identity.'
    );
    respond = () => new Response(HEAD);
    expect((await rejection<Error>(testClickhouse(target(), noTunnels, live()))).message).toBe(
      'The server answered no identity.'
    );
  });

  it('turns a refused password into the user words', async () => {
    respond = () =>
      new Response(
        'Code: 516. DB::Exception: monghoul: Authentication failed. (AUTHENTICATION_FAILED)',
        {
          status: 403,
          headers: { 'X-ClickHouse-Exception-Code': '516' }
        }
      );
    const error = await rejection<Error>(testClickhouse(target(), noTunnels, live()));
    expect(error.message).toContain('The server refused the user name or the password (code 516)');
  });

  it('throws the reason of the caller abort, not a connect error', async () => {
    const stop = new AbortController();
    stop.abort(new Error('stopped by the user'));
    const error = await rejection<Error>(testClickhouse(target(), noTunnels, stop.signal));
    expect(error.message).toBe('stopped by the user');
  });

  it('closes the tunnel after a success and after a failure', async () => {
    respond = () => new Response(`${HEAD}["24.8.1","u","UTC"]\n`);
    await testClickhouse(sshTarget(), tunnels, live());
    expect(closes).toBe(1);
    respond = () => new Response('', { status: 500 });
    await rejection(testClickhouse(sshTarget(), tunnels, live()));
    expect(closes).toBe(2);
  });
});

describe('clickhouseConnectError', () => {
  const server516 = new ClickhouseServerError({
    code: 516,
    codeName: 'AUTHENTICATION_FAILED',
    message: 'bad password',
    position: null
  });

  it('names a refused password with its code and keeps the server text', () => {
    const error = clickhouseConnectError(server516, target());
    expect(error).not.toBe(server516);
    expect(error.message).toBe(
      'The server refused the user name or the password (code 516): bad password'
    );
  });

  it('returns another server error as it is', () => {
    const other = new ClickhouseServerError({
      code: 60,
      codeName: 'UNKNOWN_TABLE',
      message: 'no table',
      position: null
    });
    expect(clickhouseConnectError(other, target())).toBe(other);
  });

  it('names the host and the port for a network error and a late answer', () => {
    const base = target({ host: '[::1]', port: 8123 });
    const network = new ClickhouseTransportError('connection refused', 'network', null);
    expect(clickhouseConnectError(network, base).message).toBe(
      'Cannot reach the ClickHouse server at ::1:8123: connection refused'
    );
    const late = new ClickhouseTransportError('slow', 'timeout', null);
    expect(clickhouseConnectError(late, base).message).toBe(
      'The ClickHouse server at ::1:8123 did not answer in time.'
    );
  });

  it('returns a transport error of another reason as it is', () => {
    for (const reason of ['aborted', 'tls'] as const) {
      const error = new ClickhouseTransportError('x', reason, null);
      expect(clickhouseConnectError(error, target())).toBe(error);
    }
  });

  it('keeps an Error and wraps any other value with its text', () => {
    const plain = new Error('plain');
    expect(clickhouseConnectError(plain, target())).toBe(plain);
    const wrapped = clickhouseConnectError('just text', target());
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe('just text');
  });
});

describe('the log row of a ClickHouse test', () => {
  const log = createAttemptLog('clickhouse-test-log');
  afterAll(() => log.close());
  const PASSWORD = 'fake-ch-pass-9';
  const SECRETS = ['127.0.0.1', 'config-user', PASSWORD, 'jump', 'jumper', 'pw'];
  const record = (at: ClickhouseTarget, signal = live(), through = noTunnels) =>
    log.test('clickhouse', SECRETS, (steps) => testClickhouse(at, through, signal, steps), signal);

  it('a good test is a success with one connect step; SSH adds the tunnel step', async () => {
    respond = () => new Response(`${HEAD}["24.8.1","u","UTC"]\n`);
    const direct = await record(target());
    expect(log.activity(direct)).toMatchObject({ category: 'connection', state: 'success' });
    expect(log.steps(direct)).toEqual([
      { phase: 'connect', outcome: 'success', metadata: { transport: 'direct' } }
    ]);
    const tunneled = await record(sshTarget(), live(), tunnels);
    expect(log.steps(tunneled).map((step) => [step.phase, step.outcome])).toEqual([
      ['tunnel', 'success'],
      ['connect', 'success']
    ]);
  });

  it('a refused password is the auth stage, with the user words and no password', async () => {
    respond = () =>
      new Response(
        `Code: 516. DB::Exception: config-user: Authentication failed with ${PASSWORD}`,
        { status: 403, headers: { 'X-ClickHouse-Exception-Code': '516' } }
      );
    const id = await record({ ...target(), password: PASSWORD });
    expect(log.activity(id)).toMatchObject({
      state: 'error',
      error: { phase: 'auth', code: 'AUTH_FAILED' }
    });
    expect(log.activity(id).error?.message).toContain('The server refused the user name');
    expect(log.text(id)).not.toContain('config-user');
    expect(log.text(id)).not.toContain(PASSWORD);
  });

  it('a closed port is the tcp stage, and the row keeps no host or port', async () => {
    const closed = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = closed.port as number;
    closed.stop(true);
    const id = await record(target({ port }));
    expect(log.activity(id).error).toMatchObject({ phase: 'tcp' });
    expect(log.text(id)).not.toContain('127.0.0.1');
    expect(log.text(id)).not.toContain(`:${port}`);
  });

  it('a tunnel that fails is the tunnel stage', async () => {
    const failing = {
      createTunnel: async () => {
        throw new Error('All configured authentication methods failed');
      }
    } as unknown as SSHTunnel;
    const id = await record(sshTarget(), live(), failing);
    expect(log.activity(id).error).toMatchObject({ phase: 'tunnel', code: 'CONNECT_FAILED' });
    expect(log.steps(id)).toEqual([
      { phase: 'tunnel', outcome: 'error', metadata: { code: 'CONNECT_FAILED', transport: 'ssh' } }
    ]);
  });

  it('a Cancel during the request ends the row cancelled, with no error', async () => {
    const stop = new AbortController();
    respond = async () => {
      stop.abort(new Error('stopped by the user'));
      await Bun.sleep(50);
      return new Response(`${HEAD}["24.8.1","u","UTC"]\n`);
    };
    const id = await record(target(), stop.signal);
    expect(log.activity(id).state).toBe('cancelled');
    expect(log.activity(id).error).toBeUndefined();
    expect(log.steps(id).map((step) => step.outcome)).toEqual(['cancelled']);
  });
});
