import { describe, expect, it } from 'bun:test';
import { CONNECTION_CANCELLED } from '@sidecar/providers/mongodb/client/connectionPool';
import { CONNECT_TIMEOUT_TEXT } from '@sidecar/providers/postgresql/client/postgresqlConnect';
import { providerErrorOf } from '@sidecar/providers/postgresql/client/postgresqlErrors';
import { PostgresqlTypeNames } from '@sidecar/providers/postgresql/run/postgresqlReads';
import {
  ProviderBusyError,
  StaleProfileRevisionError
} from '@sidecar/providers/providerUnavailable';
import type pg from 'pg';

/**
 * Server and driver errors as safe provider errors, and the type-name cache. No server is needed.
 */

/** A server ErrorResponse: it has a severity, as `pg`'s `DatabaseError` does. */
const server = (code: string, message: string, more: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { code, severity: 'ERROR', ...more });

describe('the application codes', () => {
  it('maps each known SQLSTATE and keeps the SQLSTATE', () => {
    const rows: [string, string, string, boolean][] = [
      ['42601', 'syntax error at or near "x"', 'QUERY_SYNTAX', false],
      ['42501', 'permission denied for table t', 'PERMISSION_DENIED', false],
      ['42P01', 'relation "t" does not exist', 'RESOURCE_NOT_FOUND', false],
      ['3D000', 'database "d" does not exist', 'DATABASE_NOT_FOUND', false],
      ['28P01', 'password authentication failed', 'AUTHENTICATION_FAILED', false],
      ['08006', 'connection failure', 'CONNECTION_LOST', true],
      ['57P01', 'terminating connection due to administrator command', 'CONNECTION_LOST', true],
      [
        '25P03',
        'terminating connection due to idle-in-transaction timeout',
        'CONNECTION_LOST',
        true
      ],
      ['22012', 'division by zero', 'DATABASE_ERROR', false],
      ['25006', 'cannot execute INSERT in a read-only transaction', 'DATABASE_ERROR', false]
    ];
    for (const [sqlState, message, code, retryable] of rows) {
      expect(providerErrorOf(server(sqlState, message), 'SELECT 1')).toEqual({
        code,
        message,
        retryable,
        sqlState
      });
    }
  });

  it('57014 is a timeout when the deadline passed, else a cancel, in any server language', () => {
    const translated = server('57014', 'Abbruch der Anweisung wegen Zeitüberschreitung');
    expect(providerErrorOf(translated, 'SELECT 1', { deadlinePassed: true })).toMatchObject({
      code: 'QUERY_TIMEOUT',
      retryable: true
    });
    expect(providerErrorOf(translated, 'SELECT 1', { deadlinePassed: false })).toMatchObject({
      code: 'QUERY_CANCELLED',
      retryable: false
    });
  });

  it("a lease's own errors keep their codes", () => {
    expect(providerErrorOf(new ProviderBusyError(), 'SELECT 1')).toMatchObject({
      code: 'PROVIDER_BUSY',
      retryable: true
    });
    expect(providerErrorOf(new StaleProfileRevisionError('p'), 'SELECT 1')).toMatchObject({
      code: 'PROFILE_CONFLICT',
      retryable: false
    });
    for (const message of [
      CONNECT_TIMEOUT_TEXT,
      CONNECTION_CANCELLED,
      'connect ETIMEDOUT 10.0.0.1:5432'
    ]) {
      expect({ message, code: providerErrorOf(new Error(message), 'SELECT 1').code }).toEqual({
        message,
        code: 'CONNECTION_LOST'
      });
    }
  });

  it('a refused connect never opened a connection: CONNECTION_REFUSED, not CONNECTION_LOST', () => {
    expect(providerErrorOf(new Error('connect ECONNREFUSED 127.0.0.1:1'), 'SELECT 1')).toEqual({
      code: 'CONNECTION_REFUSED',
      message: 'connect ECONNREFUSED 127.0.0.1:1',
      retryable: true
    });
    // Node's error for a host whose every address refused has the code and no message.
    const both = Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' });
    expect(providerErrorOf(both, 'SELECT 1').code).toBe('CONNECTION_REFUSED');
  });

  it('a driver or socket error has no SQLSTATE: a closed connection is CONNECTION_LOST', () => {
    expect(providerErrorOf(new Error('Connection terminated unexpectedly'), 'SELECT 1')).toEqual({
      code: 'CONNECTION_LOST',
      message: 'Connection terminated unexpectedly',
      retryable: true
    });
    expect(
      providerErrorOf(
        new Error('Client has encountered a connection error and is not queryable'),
        'SELECT 1'
      ).code
    ).toBe('CONNECTION_LOST');
    expect(providerErrorOf(new Error('something else'), 'SELECT 1')).toEqual({
      code: 'DATABASE_ERROR',
      message: 'something else',
      retryable: false
    });
    // A code that is not a SQLSTATE is not one.
    expect(providerErrorOf(server('ECONNRESET', 'read ECONNRESET'), 'SELECT 1').code).toBe(
      'CONNECTION_LOST'
    );
  });

  it('bounds the message, the detail, the hint and the constraint at 4 KiB', () => {
    const long = 'é'.repeat(5000);
    const error = providerErrorOf(
      server('23505', long, { detail: long, hint: long, constraint: long }),
      'SELECT 1'
    );
    for (const text of [error.message, error.detail!, error.hint!, error.constraint!]) {
      expect(Buffer.byteLength(text, 'utf8')).toBe(4096);
    }
  });
});

describe('a socket error', () => {
  it('a code of five capitals with no severity is no SQLSTATE: EPIPE is a lost connection', () => {
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32 });
    const error = providerErrorOf(epipe, 'SELECT 1');
    expect(error.sqlState).toBeUndefined();
    expect(error.code).toBe('CONNECTION_LOST');
  });
});

describe('the position', () => {
  it('turns a 1-based character index into a UTF-16 offset of the executed text', () => {
    const text = "SELECT '😀', x FROM nope";
    // The server counts characters: "nope" starts at character 20, 1-based.
    const at = [...text].indexOf('n', 10) + 1;
    const error = providerErrorOf(
      server('42P01', 'relation "nope" does not exist', { position: String(at) }),
      text
    );
    expect(text.slice(error.position!)).toBe('nope');
  });

  it('keeps the end of the input and drops a place past it', () => {
    const text = 'SELECT (';
    expect(providerErrorOf(server('42601', 'x', { position: '9' }), text).position).toBe(8);
    expect(providerErrorOf(server('42601', 'x', { position: '10' }), text)).not.toHaveProperty(
      'position'
    );
    expect(providerErrorOf(server('42601', 'x', { position: '0' }), text)).not.toHaveProperty(
      'position'
    );
    expect(providerErrorOf(server('42601', 'x', { position: 'x' }), text)).not.toHaveProperty(
      'position'
    );
  });
});

describe('the type names', () => {
  function fakeClient(
    answers: Array<Array<{ oid: string; typname: string; typcategory: string }>>
  ) {
    const asked: string[][] = [];
    const client = {
      query: async (_text: string, values: [string[]]) => {
        asked.push(values[0]);
        return { rows: answers.shift() ?? [] };
      }
    } as unknown as pg.Client;
    return { client, asked };
  }

  it('asks once for the types it does not know, and keeps them for the database', async () => {
    const names = new PostgresqlTypeNames();
    const { client, asked } = fakeClient([
      [
        { oid: '20', typname: 'int8', typcategory: 'N' },
        { oid: '25', typname: 'text', typcategory: 'S' }
      ],
      [{ oid: '16', typname: 'bool', typcategory: 'B' }]
    ]);
    const first = await names.resolve(client, 'db-a', [20, 25, 20]);
    expect(first.get(20)).toEqual({ name: 'int8', typcategory: 'N' });
    await names.resolve(client, 'db-a', [20, 25]);
    await names.resolve(client, 'db-a', [16]);
    expect(asked).toEqual([['20', '25'], ['16']]);
  });

  it('keeps each database apart, and forgets a database after its time', async () => {
    const names = new PostgresqlTypeNames(0);
    const { client, asked } = fakeClient([[], [], []]);
    await names.resolve(client, 'db-a', [50000]);
    await names.resolve(client, 'db-b', [50000]);
    await Bun.sleep(2);
    await names.resolve(client, 'db-a', [50000]);
    expect(asked).toHaveLength(3);
  });

  it('keeps at most the bound of databases', async () => {
    const names = new PostgresqlTypeNames(60_000, 2);
    const { client, asked } = fakeClient([
      [{ oid: '1', typname: 'a', typcategory: 'U' }],
      [{ oid: '1', typname: 'b', typcategory: 'U' }],
      [{ oid: '1', typname: 'c', typcategory: 'U' }],
      [{ oid: '1', typname: 'a', typcategory: 'U' }]
    ]);
    await names.resolve(client, 'db-a', [1]);
    await names.resolve(client, 'db-b', [1]);
    await names.resolve(client, 'db-c', [1]);
    // db-a was the oldest and went; it asks again.
    await names.resolve(client, 'db-a', [1]);
    expect(asked).toHaveLength(4);
  });
});
