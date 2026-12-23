import { describe, expect, it } from 'bun:test';
import { CONNECTION_STAGES } from '@shared/activity';
import {
  BUN_FETCH_CODES,
  CLICKHOUSE_SERVER_CODES,
  CLICKHOUSE_TRANSPORT,
  connectionFailureOf,
  MONGODB_NAMES,
  NODE_CODES,
  POSTGRESQL_STATES,
  REDIS_FAILURES,
  REDIS_PREFIXES
} from '@sidecar/operations/connectionFailure';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import { ClickhouseTransportError } from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { SqliteHostFailure } from '@sidecar/providers/sqlite/host/sqliteHostProcess';

/**
 * The stage and the safe code of a failed connection attempt: one case for each entry of each
 * engine's table, read from the error classes the transports throw.
 */

const coded = (message: string, code: unknown, fields: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { code, ...fields });
const named = (name: string, message: string, fields: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { name, ...fields });

describe('every engine: SSH, a missing password, Node codes, TLS codes', () => {
  it('reads each Node code, for every engine', () => {
    for (const providerId of ['postgresql', 'clickhouse', 'redis', 'mongodb', 'sqlite']) {
      for (const [code, [stage, safe]] of Object.entries(NODE_CODES)) {
        expect([providerId, code, connectionFailureOf(providerId, coded('x', code))]).toEqual([
          providerId,
          code,
          { stage, code: safe }
        ]);
      }
    }
  });

  it("reads Bun 1.4.2's fetch code of a closed port as a refused connection", () => {
    for (const [code, [stage, safe]] of Object.entries(BUN_FETCH_CODES)) {
      const error = new ClickhouseTransportError('Unable to connect.', 'network', code);
      expect(connectionFailureOf('clickhouse', error)).toEqual({ stage, code: safe });
    }
    expect(BUN_FETCH_CODES['ConnectionRefused']).toEqual(NODE_CODES['ECONNREFUSED']);
  });

  it('reads a Node code a message names when no error carries it', () => {
    expect(connectionFailureOf('mongodb', new Error('getaddrinfo ENOTFOUND db.example'))).toEqual({
      stage: 'resolving',
      code: 'HOST_NOT_FOUND'
    });
    expect(
      connectionFailureOf('postgresql', new Error('wrapped', { cause: coded('x', 'ETIMEDOUT') }))
    ).toEqual({ stage: 'tcp', code: 'TIMED_OUT' });
  });

  it('reads each TLS code as tls', () => {
    for (const code of [
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'ERR_SSL_WRONG_VERSION_NUMBER',
      'CERT_HAS_EXPIRED',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'HOSTNAME_MISMATCH',
      'EPROTO'
    ]) {
      expect(connectionFailureOf('postgresql', coded('x', code))).toEqual({
        stage: 'tls',
        code: 'TLS_FAILED'
      });
    }
  });

  it('SSH wins over the inner error, and a host key refusal has its own code', () => {
    const inner = coded('getaddrinfo ENOTFOUND bastion', 'ENOTFOUND');
    expect(
      connectionFailureOf(
        'mongodb',
        new Error('SSH tunnel creation failed: getaddrinfo', { cause: inner })
      )
    ).toEqual({ stage: 'tunnel', code: 'SSH_TUNNEL_FAILED' });
    for (const name of [
      'HostKeyUntrustedError',
      'HostKeyChangedError',
      'HostKeyServerChangedError'
    ]) {
      expect(connectionFailureOf('redis', named(name, 'key'))).toEqual({
        stage: 'tunnel',
        code: 'SSH_HOST_KEY'
      });
    }
  });

  it('a missing password is auth', () => {
    expect(connectionFailureOf('mongodb', named('PasswordRequiredError', 'x'))).toEqual({
      stage: 'auth',
      code: 'PASSWORD_REQUIRED'
    });
  });

  it('an error no entry names is null', () => {
    expect(connectionFailureOf('postgresql', new Error('The server answered no identity.'))).toBe(
      null
    );
    expect(connectionFailureOf('postgresql', 'not an error')).toBe(null);
    expect(connectionFailureOf('other', coded('x', 'E_OTHER'))).toBe(null);
  });

  it('every entry names a stage of the closed list and a safe code', () => {
    const entries = [
      ...Object.values(NODE_CODES),
      ...Object.values(BUN_FETCH_CODES),
      ...Object.values(POSTGRESQL_STATES),
      ...Object.values(CLICKHOUSE_SERVER_CODES),
      ...Object.values(CLICKHOUSE_TRANSPORT),
      ...Object.values(REDIS_PREFIXES),
      ...Object.values(REDIS_FAILURES),
      ...Object.values(MONGODB_NAMES)
    ];
    for (const [stage, code] of entries) {
      expect(CONNECTION_STAGES).toContain(stage);
      expect(code).toMatch(/^[A-Z0-9_]{1,64}$/);
    }
  });
});

describe('PostgreSQL', () => {
  it('reads each SQLSTATE of the table and keeps it', () => {
    for (const [state, [stage, code]] of Object.entries(POSTGRESQL_STATES)) {
      expect(connectionFailureOf('postgresql', coded('x', state))).toEqual({
        stage,
        code,
        sqlState: state
      });
    }
  });

  it('another state of the connection class is connect, with its state', () => {
    expect(connectionFailureOf('postgresql', coded('x', '08006'))).toEqual({
      stage: 'connect',
      code: 'CONNECT_FAILED',
      sqlState: '08006'
    });
    expect(connectionFailureOf('postgresql', coded('x', '42P01'))).toBe(null);
  });

  it("reads the driver's TLS refusal and its connect timeout by their words", () => {
    expect(
      connectionFailureOf('postgresql', new Error('The server does not support SSL connections'))
    ).toEqual({ stage: 'tls', code: 'TLS_FAILED' });
    expect(
      connectionFailureOf(
        'postgresql',
        new Error('Connection terminated due to connection timeout')
      )
    ).toEqual({ stage: 'connect', code: 'TIMED_OUT' });
    // The connect's own deadline covers the whole handshake, so it names no finer stage.
    expect(
      connectionFailureOf(
        'postgresql',
        new Error('Connection timed out while connecting to the server.')
      )
    ).toEqual({ stage: 'connect', code: 'TIMED_OUT' });
  });
});

describe('ClickHouse', () => {
  it('reads each server code of the table', () => {
    for (const [code, [stage, safe]] of Object.entries(CLICKHOUSE_SERVER_CODES)) {
      const error = new ClickhouseServerError({
        code: Number(code),
        codeName: null,
        message: 'x',
        position: null
      });
      expect(connectionFailureOf('clickhouse', error)).toEqual({ stage, code: safe });
    }
    const other = new ClickhouseServerError({
      code: 62,
      codeName: 'SYNTAX_ERROR',
      message: 'x',
      position: 1
    });
    expect(connectionFailureOf('clickhouse', other)).toBe(null);
  });

  it('reads each transport reason, and a network error by its Node code first', () => {
    for (const [reason, [stage, code]] of Object.entries(CLICKHOUSE_TRANSPORT)) {
      const error = new ClickhouseTransportError('x', reason as 'tls', null);
      expect(connectionFailureOf('clickhouse', error)).toEqual({ stage, code });
    }
    expect(
      connectionFailureOf('clickhouse', new ClickhouseTransportError('x', 'network', 'ENOTFOUND'))
    ).toEqual({ stage: 'resolving', code: 'HOST_NOT_FOUND' });
    expect(
      connectionFailureOf('clickhouse', new ClickhouseTransportError('x', 'aborted', null))
    ).toBe(null);
  });
});

describe('Redis', () => {
  it('reads each refused login prefix, and a database out of range', () => {
    for (const [prefix, [stage, code]] of Object.entries(REDIS_PREFIXES)) {
      expect(connectionFailureOf('redis', new RedisServerError(prefix, 'x'))).toEqual({
        stage,
        code
      });
    }
    expect(
      connectionFailureOf('redis', new RedisServerError('ERR', 'ERR DB index is out of range'))
    ).toEqual({ stage: 'select-target', code: 'DATABASE_NOT_FOUND' });
    expect(
      connectionFailureOf('redis', new Error('Database 99 does not exist on this server.'))
    ).toEqual({ stage: 'select-target', code: 'DATABASE_NOT_FOUND' });
    expect(connectionFailureOf('redis', new RedisServerError('NOPERM', 'x'))).toBe(null);
  });

  it('reads each connection failure, and a connect failure by the Node code it names', () => {
    for (const [kind, [stage, code]] of Object.entries(REDIS_FAILURES)) {
      expect(connectionFailureOf('redis', new RedisConnectionError(kind as 'tls', 'x'))).toEqual({
        stage,
        code
      });
    }
    expect(
      connectionFailureOf(
        'redis',
        new RedisConnectionError('connect', 'Could not connect: connect ECONNREFUSED [redacted]')
      )
    ).toEqual({ stage: 'tcp', code: 'CONNECTION_REFUSED' });
  });
});

describe('MongoDB', () => {
  it('a refused login is auth, by its code or its code name', () => {
    expect(connectionFailureOf('mongodb', named('MongoServerError', 'x', { code: 18 }))).toEqual({
      stage: 'auth',
      code: 'AUTH_FAILED'
    });
    expect(
      connectionFailureOf(
        'mongodb',
        named('MongoServerError', 'x', { code: 1, codeName: 'AuthenticationFailed' })
      )
    ).toEqual({ stage: 'auth', code: 'AUTH_FAILED' });
    expect(connectionFailureOf('mongodb', named('MongoServerError', 'x', { code: 13 }))).toBe(null);
  });

  it("the test's own deadline is a connect that timed out", () => {
    expect(connectionFailureOf('mongodb', new Error('Connection timeout'))).toEqual({
      stage: 'connect',
      code: 'TIMED_OUT'
    });
  });

  it('a deadline that kept the driver`s last server error names that stage', () => {
    const dns = Object.assign(new Error('getaddrinfo ENOTFOUND db.invalid'), { code: 'ENOTFOUND' });
    expect(
      connectionFailureOf(
        'mongodb',
        new Error(`Connection timeout: ${dns.message}`, { cause: dns })
      )
    ).toEqual({ stage: 'resolving', code: 'HOST_NOT_FOUND' });
    // A cause that names nothing leaves the deadline's own stage.
    expect(
      connectionFailureOf(
        'mongodb',
        new Error('Connection timeout: odd', { cause: new Error('odd') })
      )
    ).toEqual({ stage: 'connect', code: 'TIMED_OUT' });
  });

  it('a selection that ran out of time reads the servers` last errors in its reason', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const selection = named('MongoServerSelectionError', 'Server selection timed out', {
      reason: { servers: new Map([['h:1', { error: refused }]]) }
    });
    expect(connectionFailureOf('mongodb', selection)).toEqual({
      stage: 'tcp',
      code: 'CONNECTION_REFUSED'
    });
  });

  it('reads each driver name of the table, after a Node code the message names', () => {
    for (const [name, [stage, code]] of Object.entries(MONGODB_NAMES)) {
      expect(connectionFailureOf('mongodb', named(name, 'Server selection timed out'))).toEqual({
        stage,
        code
      });
    }
    expect(
      connectionFailureOf(
        'mongodb',
        named('MongoServerSelectionError', 'connect ECONNREFUSED 127.0.0.1:1')
      )
    ).toEqual({ stage: 'tcp', code: 'CONNECTION_REFUSED' });
  });
});

describe('SQLite', () => {
  it("a file open is connect, with the host's own code", () => {
    expect(
      connectionFailureOf('sqlite', new SqliteHostFailure('SQLITE_NOTADB', 'file is not a db'))
    ).toEqual({ stage: 'connect', code: 'SQLITE_NOTADB' });
    expect(
      connectionFailureOf(
        'sqlite',
        new Error('This file is not a SQLite database.', {
          cause: new SqliteHostFailure('FILE_MISSING', 'x')
        })
      )
    ).toEqual({ stage: 'connect', code: 'FILE_MISSING' });
    expect(connectionFailureOf('sqlite', new SqliteHostFailure('bad code!', 'x'))).toEqual({
      stage: 'connect',
      code: 'FILE_OPEN_FAILED'
    });
  });
});

describe('TLS in the message', () => {
  it("TLS against a plain server is tls, not the socket's ECONNRESET, on every engine", () => {
    const reset = Object.assign(
      new Error('Client network socket disconnected before secure TLS connection was established'),
      { code: 'ECONNRESET' }
    );
    for (const providerId of ['mongodb', 'postgresql', 'clickhouse', 'redis']) {
      expect(
        connectionFailureOf(providerId, new Error('connect failed', { cause: reset }))
      ).toEqual({ stage: 'tls', code: 'TLS_FAILED' });
    }
    expect(connectionFailureOf('redis', new Error('SSL routines::wrong version number'))).toEqual({
      stage: 'tls',
      code: 'TLS_FAILED'
    });
    expect(connectionFailureOf('postgresql', new Error('Cannot read the CA file ca.pem.'))).toEqual(
      { stage: 'tls', code: 'TLS_FAILED' }
    );
  });

  it('a TLS failure inside an SSH tunnel stays the tunnel', () => {
    const inner = new Error('before secure TLS connection was established');
    const ssh = new Error('SSH tunnel creation failed', { cause: inner });
    expect(connectionFailureOf('postgresql', ssh)?.stage).toBe('tunnel');
  });
});
