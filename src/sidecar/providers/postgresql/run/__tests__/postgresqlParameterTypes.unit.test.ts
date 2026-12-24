import { describe, expect, it, jest } from 'bun:test';
import { readOnly } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import {
  DESCRIBE_DEADLINE_MS,
  DESCRIBE_LOCK_MS,
  DESCRIBE_STATEMENTS_MAX,
  DESCRIBE_STOPPED_TEXT,
  PostgresqlParameterTypes,
  prepareTypes,
  readParameterTypes,
  statementsToDescribe
} from '@sidecar/providers/postgresql/run/postgresqlParameterTypes';
import { PasswordRequiredError } from '@sidecar/providers/profile/sessionPasswords';
import { rejection } from '@tests/helpers/rejection';
import type pg from 'pg';

/**
 * The types PostgreSQL gives a draft's `$n`, against a fake client that records each statement:
 * only PREPARE reaches the user's text, in the extended protocol, every prepared statement is
 * deallocated, and the transaction rolls back. The live cases are in
 * `tests/integration/providers/postgresql/run/postgresqlParameterTypes.integration.test.ts`.
 */

interface Row {
  name: string;
  number: number;
  type: string;
  base: string;
  category: string;
  labels: string | null;
}

/** A client whose PREPARE of a text with `fail` throws, and whose type read answers `rows`. */
function fakeClient(
  options: {
    fail?: string;
    failCode?: { text: string; code: string };
    rows?: (names: string[]) => Row[];
  } = {}
) {
  const sent: { text: string; extended: boolean; values?: unknown[] }[] = [];
  const client = {
    query: async (config: string | { text: string; queryMode?: string }, values?: unknown[]) => {
      const text = typeof config === 'string' ? config : config.text;
      const extended = typeof config !== 'string' && config.queryMode === 'extended';
      sent.push({ text, extended, ...(values ? { values } : {}) });
      if (text.startsWith('PREPARE') && options.fail && text.includes(options.fail)) {
        throw new Error('could not determine data type of parameter $2');
      }
      if (text.startsWith('PREPARE') && options.failCode && text.includes(options.failCode.text)) {
        throw Object.assign(new Error('canceling statement due to lock timeout'), {
          code: options.failCode.code
        });
      }
      if (text.includes('pg_prepared_statements')) {
        return { rows: options.rows?.((values?.[0] as string[]) ?? []) ?? [] };
      }
      return { rows: [] };
    }
  };
  return { client: client as unknown as pg.Client, sent };
}

/** One read with no deadline: its answer. */
const readAnswer = async (
  client: pg.Client,
  statements: Parameters<typeof readParameterTypes>[1],
  schema: string | null
) => (await readParameterTypes(client, statements, schema, { deadlineAt: Infinity })).answer;

const row = (name: string, number: number, base: string, patch: Partial<Row> = {}): Row => ({
  name,
  number,
  type: base,
  base,
  category: base === 'integer' ? 'N' : 'S',
  labels: null,
  ...patch
});

describe('statementsToDescribe', () => {
  it('keeps the statements that use a $n and can be prepared, in order', async () => {
    const statements = await statementsToDescribe(
      [
        'SELECT 1',
        'SELECT * FROM t WHERE a = $2 AND b = $1',
        'INSERT INTO t VALUES ($1)',
        'EXPLAIN SELECT $1',
        'CREATE TABLE x (a int DEFAULT $1)',
        "SELECT '$1'"
      ].join(';\n')
    );
    expect(statements).toEqual([
      { text: 'SELECT * FROM t WHERE a = $2 AND b = $1', numbers: [1, 2] },
      { text: 'INSERT INTO t VALUES ($1)', numbers: [1] }
    ]);
  });

  it('a text that does not parse gives null; at most ten statements', async () => {
    expect(await statementsToDescribe('SELECT FROM WHERE $1 (')).toBeNull();
    const many = Array.from({ length: 12 }, (_, i) => `SELECT $1 + ${i}`).join(';');
    expect(await statementsToDescribe(many)).toHaveLength(DESCRIBE_STATEMENTS_MAX);
  });
});

describe('readParameterTypes', () => {
  it('prepares each statement in the extended protocol, reads the types and deallocates', async () => {
    const { client, sent } = fakeClient({
      rows: (names) => [
        row(names[0]!, 1, 'integer'),
        row(names[0]!, 2, 'order_status', {
          base: 'order_status',
          category: 'E',
          labels: '["new","paid"]'
        }),
        row(names[1]!, 1, 'text')
      ]
    });
    const answer = await readAnswer(
      client,
      [
        { text: 'SELECT * FROM orders WHERE id = $1 AND status = $2', numbers: [1, 2] },
        { text: 'SELECT $1::text', numbers: [1] }
      ],
      'sales'
    );
    // The first statement's type of $1 wins.
    expect(answer).toEqual({
      state: 'described',
      types: {
        '1': { type: 'integer', base: 'integer', category: 'N' },
        '2': { type: 'order_status', base: 'order_status', category: 'E', labels: ['new', 'paid'] }
      },
      unknown: {}
    });
    const prepares = sent.filter((each) => each.text.startsWith('PREPARE'));
    expect(prepares).toHaveLength(2);
    expect(prepares.every((each) => each.extended)).toBe(true);
    expect(prepares[0]!.text).toMatch(
      /^PREPARE monghoul_describe_[0-9a-f]{32}_0 \(unknown, unknown\) AS SELECT \* FROM orders WHERE id = \$1/
    );
    // The draft's schema for the PREPARE, the catalog path for the read.
    expect(sent.find((each) => each.text.includes('set_config'))?.values).toEqual(['"sales"']);
    const read = sent.findIndex((each) => each.text.includes('pg_prepared_statements'));
    expect(sent[read - 3]?.text).toBe('SET LOCAL search_path = pg_catalog, pg_temp');
    const deallocated = sent.filter((each) => each.text.startsWith('DEALLOCATE'));
    expect(deallocated.map((each) => each.text.slice(11))).toEqual(
      prepares.map((each) => each.text.split(' ')[1] as string)
    );
    // A statement that uses $3 alone declares the gap as text, and takes only $3's type.
    expect(prepareTypes([3])).toBe('text, text, unknown');
    expect(prepareTypes([1, 3])).toBe('unknown, text, unknown');
    // No statement but PREPARE holds the user's text, and nothing executes it.
    expect(sent.filter((each) => each.text.includes('FROM orders'))).toEqual([prepares[0]!]);
    expect(sent.some((each) => /^EXECUTE/i.test(each.text))).toBe(false);
  });

  it('a statement the server cannot prepare gives its numbers the reason; the others keep theirs', async () => {
    const { client, sent } = fakeClient({
      fail: 'missing',
      rows: (names) => [row(names[0]!, 1, 'integer')]
    });
    const answer = await readAnswer(
      client,
      [
        { text: 'SELECT $1 + 1', numbers: [1] },
        { text: 'SELECT $2 FROM missing WHERE $3 > 0', numbers: [2, 3] }
      ],
      null
    );
    expect(answer).toEqual({
      state: 'described',
      types: { '1': { type: 'integer', base: 'integer', category: 'N' } },
      unknown: {
        '2': 'could not determine data type of parameter $2',
        '3': 'could not determine data type of parameter $2'
      }
    });
    expect(sent.map((each) => each.text)).toContain('ROLLBACK TO SAVEPOINT monghoul_describe');
    // No schema: the role's default path.
    expect(sent.map((each) => each.text)).toContain('SET LOCAL search_path TO DEFAULT');
    expect(sent.filter((each) => each.text.startsWith('DEALLOCATE'))).toHaveLength(1);
  });

  it('a type the server leaves unknown is unknown; with nothing prepared nothing is read', async () => {
    const unknownType = fakeClient({ rows: (names) => [row(names[0]!, 1, 'unknown')] });
    expect(
      await readAnswer(unknownType.client, [{ text: 'SELECT $1', numbers: [1] }], null)
    ).toEqual({
      state: 'described',
      types: {},
      unknown: { '1': 'The server gives this parameter no type.' }
    });
    const none = fakeClient({ fail: 'SELECT' });
    await readAnswer(none.client, [{ text: 'SELECT $1', numbers: [1] }], null);
    expect(none.sent.some((each) => each.text.includes('pg_prepared_statements'))).toBe(false);
    expect(none.sent.some((each) => each.text.startsWith('DEALLOCATE'))).toBe(false);
  });

  it('a failed type read still deallocates, after a rollback to its savepoint', async () => {
    const { client, sent } = fakeClient();
    const failing = client as unknown as { query: (...args: unknown[]) => Promise<unknown> };
    const query = failing.query;
    failing.query = async (...args: unknown[]) => {
      const text = typeof args[0] === 'string' ? args[0] : '';
      if (text.includes('pg_prepared_statements')) {
        sent.push({ text, extended: false });
        throw new Error('canceling statement due to statement timeout');
      }
      return query(...args);
    };
    const error = await rejection(readAnswer(client, [{ text: 'SELECT $1', numbers: [1] }], null));
    expect(error.message).toContain('statement timeout');
    const texts = sent.map((each) => each.text);
    const rolledBack = texts.indexOf('ROLLBACK TO SAVEPOINT monghoul_describe_read');
    expect(rolledBack).toBeGreaterThan(0);
    expect(texts.findIndex((text) => text.startsWith('DEALLOCATE'))).toBeGreaterThan(rolledBack);
  });
});

describe('readOnly with rollback', () => {
  it('ends a read that worked with ROLLBACK, and a plain read with COMMIT', async () => {
    for (const rollback of [true, false]) {
      const { client, sent } = fakeClient();
      expect(await readOnly(client, 5000, async () => 'read', { rollback })).toBe('read');
      expect(sent.map((each) => each.text)).toEqual([
        'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY',
        'SET LOCAL search_path = pg_catalog, pg_temp',
        'SET LOCAL statement_timeout = 5000',
        rollback ? 'ROLLBACK' : 'COMMIT'
      ]);
    }
  });
});

describe('PostgresqlParameterTypes', () => {
  function setup(options: { locked?: boolean; fails?: boolean; lockOn?: string } = {}) {
    let revision = 4;
    const reads: { database: string; options: unknown; signal: boolean }[] = [];
    const targets: string[] = [];
    const types = new PostgresqlParameterTypes({
      contexts: {
        withMetadataClient: (async (
          _target: unknown,
          database: string,
          signal: AbortSignal | undefined,
          read: (client: pg.Client) => Promise<unknown>,
          readOptions: unknown
        ) => {
          reads.push({ database, options: readOptions, signal: signal instanceof AbortSignal });
          if (options.fails) throw new Error('connect ECONNREFUSED');
          return read(
            fakeClient({
              rows: (names) => [row(names[0]!, 1, 'integer')],
              ...(options.lockOn ? { failCode: { text: options.lockOn, code: '55P03' } } : {})
            }).client
          );
        }) as never
      },
      targetOf: async (connectionId) => {
        targets.push(connectionId);
        if (options.locked) throw new PasswordRequiredError(connectionId);
        return { connectionId, revision } as never;
      },
      revisionOf: async () => revision
    });
    return { types, reads, targets, bump: () => revision++ };
  }
  const input = (text = 'SELECT $1 + 1') => ({
    connectionId: 'pg-1',
    database: 'shop',
    schema: 'public',
    text
  });

  it('reads on a metadata client of the database, under the time limit, and rolls back', async () => {
    const { types, reads } = setup();
    expect(await types.describe(input())).toEqual({
      state: 'described',
      types: { '1': { type: 'integer', base: 'integer', category: 'N' } },
      unknown: {},
      revision: 4
    });
    expect(reads).toEqual([
      {
        database: 'shop',
        options: { limitMs: DESCRIBE_DEADLINE_MS, rollback: true, onClient: expect.any(Function) },
        signal: true
      }
    ]);
  });

  it('keeps an answer by text and revision; another text or revision asks again', async () => {
    const { types, reads, bump } = setup();
    await types.describe(input());
    await types.describe(input());
    expect(reads).toHaveLength(1);
    await types.describe(input('SELECT $1 + 2'));
    expect(reads).toHaveLength(2);
    bump();
    await types.describe(input());
    expect(reads).toHaveLength(3);
  });

  it('a profile that needs its password connects nothing and asks for nothing', async () => {
    const { types, reads } = setup({ locked: true });
    expect(await types.describe(input())).toEqual({
      state: 'none',
      reason: 'locked',
      revision: 4
    });
    expect(reads).toHaveLength(0);
  });

  it('no $n, a text that does not parse, and a failed read', async () => {
    const plain = setup();
    expect(await plain.types.describe(input('SELECT 1'))).toEqual({
      state: 'described',
      types: {},
      unknown: {},
      revision: 4
    });
    expect(await plain.types.describe(input('SELECT (('))).toEqual({
      state: 'none',
      reason: 'unparsed',
      revision: null
    });
    expect(plain.targets).toEqual([]);
    const failing = setup({ fails: true });
    expect(await failing.types.describe(input())).toEqual({
      state: 'none',
      reason: 'failed',
      revision: 4
    });
    // A failure is not kept: the next focus asks again.
    await failing.types.describe(input());
    expect(failing.reads).toHaveLength(2);
  });
});

describe('bounds and one deadline', () => {
  it('a number over $100 is refused before any list is built and before any client', async () => {
    expect(() => prepareTypes([100_000])).toThrow(RangeError);
    expect(() => prepareTypes([0, 1])).toThrow(RangeError);
    expect(() => prepareTypes([])).toThrow(RangeError);
    const statements = await statementsToDescribe('SELECT $1::int, $1000000000::int');
    expect(statements).toEqual([
      {
        text: 'SELECT $1::int, $1000000000::int',
        numbers: [1],
        refusal: 'The statement uses $1000000000. A statement takes at most 100 parameters.'
      }
    ]);
    const reads: unknown[] = [];
    const types = new PostgresqlParameterTypes({
      contexts: {
        withMetadataClient: (async () => {
          reads.push('client');
          return { answer: { state: 'described', types: {}, unknown: {} }, stopped: false };
        }) as never
      },
      targetOf: async () => {
        reads.push('target');
        return { revision: 2 } as never;
      },
      revisionOf: async () => 2
    });
    expect(
      await types.describe({
        connectionId: 'pg-1',
        database: 'shop',
        schema: null,
        text: 'SELECT $1::int, $1000000000::int'
      })
    ).toEqual({
      state: 'described',
      types: {},
      unknown: { '1': 'The statement uses $1000000000. A statement takes at most 100 parameters.' },
      revision: 2
    });
    expect(reads).toEqual([]);
  });

  it('each PREPARE gets the time left and a short lock limit; a lock wait stops the rest', async () => {
    const { client, sent } = fakeClient({
      failCode: { text: 'FROM locked', code: '55P03' },
      rows: (names) => [row(names[0]!, 1, 'integer')]
    });
    let clock = 1000;
    const read = await readParameterTypes(
      client,
      [
        { text: 'SELECT $1 + 1', numbers: [1] },
        { text: 'SELECT * FROM locked WHERE id = $2', numbers: [2] },
        { text: 'SELECT $3 + 1', numbers: [3] }
      ],
      null,
      {
        deadlineAt: 1000 + DESCRIBE_DEADLINE_MS,
        now: () => {
          clock += 100;
          return clock;
        }
      }
    );
    expect(read.stopped).toBe(true);
    expect(read.answer.types).toEqual({ '1': { type: 'integer', base: 'integer', category: 'N' } });
    expect(read.answer.unknown).toEqual({
      '2': 'canceling statement due to lock timeout',
      '3': DESCRIBE_STOPPED_TEXT
    });
    const texts = sent.map((each) => each.text);
    // Two PREPAREs: the third statement is never sent.
    expect(texts.filter((text) => text.startsWith('PREPARE'))).toHaveLength(2);
    expect(texts).toContain(`SET LOCAL statement_timeout = ${DESCRIBE_DEADLINE_MS - 100}`);
    expect(texts).toContain(`SET LOCAL lock_timeout = ${DESCRIBE_LOCK_MS}`);
    // The prepared one is still deallocated.
    expect(texts.filter((text) => text.startsWith('DEALLOCATE'))).toHaveLength(1);
  });

  it("the profile's query timeout caps each PREPARE's limit", async () => {
    const { client, sent } = fakeClient({ rows: (names) => [row(names[0]!, 1, 'integer')] });
    await readParameterTypes(client, [{ text: 'SELECT $1 + 1', numbers: [1] }], null, {
      deadlineAt: 1000 + DESCRIBE_DEADLINE_MS,
      now: () => 1000,
      limitMs: 1000
    });
    expect(sent.map((each) => each.text)).toContain('SET LOCAL statement_timeout = 1000');
  });

  it('past the deadline no PREPARE is sent', async () => {
    const { client, sent } = fakeClient();
    const read = await readParameterTypes(client, [{ text: 'SELECT $1', numbers: [1] }], null, {
      deadlineAt: 0,
      now: () => 1
    });
    expect(read).toEqual({
      answer: { state: 'described', types: {}, unknown: { '1': DESCRIBE_STOPPED_TEXT } },
      stopped: true
    });
    expect(sent).toEqual([]);
  });

  it('an answer a lock stopped is not kept: the next focus asks again', async () => {
    const reads: number[] = [];
    const types = new PostgresqlParameterTypes({
      contexts: {
        withMetadataClient: (async (
          _target: unknown,
          _database: string,
          _signal: unknown,
          read: (client: pg.Client) => Promise<unknown>
        ) => {
          reads.push(1);
          return read(fakeClient({ failCode: { text: 'SELECT', code: '55P03' } }).client);
        }) as never
      },
      targetOf: async () => ({ revision: 3 }) as never,
      revisionOf: async () => 3
    });
    const input = { connectionId: 'pg-1', database: 'shop', schema: null, text: 'SELECT $1 + 1' };
    const first = await types.describe(input);
    expect(first.state === 'described' && first.unknown['1']).toBe(
      'canceling statement due to lock timeout'
    );
    await types.describe(input);
    expect(reads).toHaveLength(2);
  });

  it('the deadline starts when the client is in hand: a slow connect does not spend it', async () => {
    // The profile's connect timeout bounds the connect. A connect of 6 s on a slow network must
    // still leave the describe its whole deadline, or the strip never gets the types.
    let clock = 1000;
    const types = new PostgresqlParameterTypes({
      contexts: {
        withMetadataClient: (async (
          _target: unknown,
          _database: string,
          _signal: unknown,
          read: (client: pg.Client) => Promise<unknown>,
          readOptions: { onClient?: () => void }
        ) => {
          clock += DESCRIBE_DEADLINE_MS + 1000;
          readOptions.onClient?.();
          return read(fakeClient({ rows: (names) => [row(names[0]!, 1, 'integer')] }).client);
        }) as never
      },
      targetOf: async () => ({ revision: 3 }) as never,
      revisionOf: async () => 3,
      now: () => clock
    });
    const answer = await types.describe({
      connectionId: 'pg-1',
      database: 'shop',
      schema: null,
      text: 'SELECT $1 + 1'
    });
    expect(answer).toEqual({
      state: 'described',
      types: { '1': { type: 'integer', base: 'integer', category: 'N' } },
      unknown: {},
      revision: 3
    });
  });

  it('a read that hangs with the client in hand is aborted after the deadline and its grace', async () => {
    jest.useFakeTimers();
    try {
      let seen: AbortSignal | undefined;
      let connected: () => void = () => {};
      const types = new PostgresqlParameterTypes({
        contexts: {
          withMetadataClient: (async (
            _target: unknown,
            _database: string,
            signal: AbortSignal,
            _read: unknown,
            readOptions: { onClient?: () => void }
          ) => {
            seen = signal;
            await new Promise<void>((resolve) => {
              connected = resolve;
            });
            readOptions.onClient?.();
            // The read never answers: only the abort ends it.
            return new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
          }) as never
        },
        targetOf: async () => ({ revision: 3 }) as never,
        revisionOf: async () => 3
      });
      const answer = types.describe({
        connectionId: 'pg-1',
        database: 'shop',
        schema: null,
        text: 'SELECT $1 + 1'
      });
      while (seen === undefined) await Promise.resolve();
      // A long connect: the deadline has not started, so nothing aborts.
      jest.advanceTimersByTime(30_000);
      expect(seen.aborted).toBe(false);
      connected();
      await Promise.resolve();
      jest.advanceTimersByTime(DESCRIBE_DEADLINE_MS + 1999);
      expect(seen.aborted).toBe(false);
      jest.advanceTimersByTime(1);
      expect(seen.aborted).toBe(true);
      expect(await answer).toEqual({ state: 'none', reason: 'failed', revision: 3 });
    } finally {
      jest.useRealTimers();
    }
  });
});
