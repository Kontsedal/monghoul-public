import { describe, expect, it } from 'bun:test';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import {
  type ClickhouseAnswer,
  type ClickhouseRequestInput,
  ClickhouseTransportError
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { mutationTableOf } from '@sidecar/providers/clickhouse/run/clickhouseExecutor';
import {
  CLICKHOUSE_NO_ANSWER_TEXT,
  CLICKHOUSE_PARTIAL_TEXT,
  CLOSED_AFTER_SEND_TEXT,
  type ClickhouseWriteRun,
  ClickhouseWrites,
  MUTATION_QUEUED_TEXT,
  SERVER_USER_READONLY_TEXT,
  STOPPED_AFTER_SEND_TEXT,
  TIME_LIMIT_AFTER_SEND_TEXT,
  writeSettings
} from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';

/**
 * ClickHouse's write executor: the receipt's steps before the one send, the settings, and the
 * outcome from the answer: committed, rolled back when the server refused before it started, a
 * queued mutation, or unknown.
 */

const enc = new TextEncoder();

const TARGET = {
  connectionId: 'ch1',
  revision: 3,
  config: { queryTimeoutMs: 30_000, accessMode: 'read-write' },
  password: 'secret'
} as unknown as ClickhouseTarget;

function answer(
  status: number,
  text = '',
  fields: Partial<ClickhouseAnswer> = {}
): ClickhouseAnswer {
  return {
    status,
    queryId: 'op1',
    summary: null,
    exceptionCode: null,
    exceptionTag: null,
    format: 'TabSeparated',
    timezone: 'UTC',
    ...fields,
    body: new ReadableStream({
      start(controller) {
        if (text !== '') controller.enqueue(enc.encode(text));
        controller.close();
      }
    })
  };
}

const serverError = (code: number, name: string) =>
  answer(500, `Code: ${code}. DB::Exception: It failed. (${name}) (version 26.8.34.13)`, {
    exceptionCode: code
  });

type Step = string;

function setup(
  answers: Array<
    ClickhouseAnswer | Error | ((input: ClickhouseRequestInput) => Promise<ClickhouseAnswer>)
  >,
  options: { userReadonly?: 0 | 1 | 2; failStep?: 'executing' | 'commit-pending' } = {}
) {
  const sent: ClickhouseRequestInput[] = [];
  const steps: Step[] = [];
  const control = new AbortController();
  const lifecycle = new AbortController();
  const writes = new ClickhouseWrites({
    lease: async () =>
      ({
        endpoint: { username: 'monghoul_writer', password: 'secret' } as never,
        userReadonly: options.userReadonly ?? 0,
        settings: {},
        signal: control.signal,
        lifecycle: lifecycle.signal,
        generation: {},
        release: () => steps.push('release')
      }) satisfies ClickhouseLease,
    send: async (_endpoint, input) => {
      sent.push(input);
      steps.push(`send ${input.query.slice(0, 24)}`);
      const next = answers.shift();
      if (!next) throw new Error('no answer left');
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next(input);
      return next;
    }
  });
  const run = (fields: Partial<ClickhouseWriteRun> = {}) =>
    writes.run({
      operationId: 'op1',
      requestDigest: 'digest',
      target: TARGET,
      database: 'events',
      text: 'INSERT INTO t VALUES (1)',
      statementClass: 'dml',
      command: 'INSERT',
      resultLimit: 100,
      deadlineAt: Date.now() + 32_000,
      signal: control.signal,
      receipt: {
        markExecuting: () => {
          steps.push('executing');
          return options.failStep !== 'executing';
        },
        markCommitPending: () => {
          steps.push('commit-pending');
          return options.failStep !== 'commit-pending';
        },
        settle: (outcome, facts) => {
          steps.push(`settle ${outcome}${facts?.affectedRows ? ` ${facts.affectedRows}` : ''}`);
          return true;
        }
      },
      ...fields
    });
  return { run, sent, steps, control, lifecycle };
}

describe('the settings of a write', () => {
  it('waits for the end, sets the time limit, and adds the mutation wait or the INSERT token', () => {
    expect(writeSettings({ command: 'INSERT', operationId: 'op1' }, 1_500)).toEqual({
      wait_end_of_query: 1,
      max_execution_time: 1.5,
      timeout_overflow_mode: 'throw',
      insert_deduplication_token: 'op1',
      // The server's default can be on.
      async_insert: 0
    });
    expect(writeSettings({ command: 'ALTER TABLE UPDATE', operationId: 'op1' }, 30_000)).toEqual({
      wait_end_of_query: 1,
      max_execution_time: 30,
      timeout_overflow_mode: 'throw',
      mutations_sync: 2
    });
    // No readonly, and no async_insert setting on a write that is no INSERT.
    const drop = writeSettings({ command: 'DROP TABLE', operationId: 'op1' }, 30_000);
    expect(Object.keys(drop).sort()).toEqual([
      'max_execution_time',
      'timeout_overflow_mode',
      'wait_end_of_query'
    ]);
  });
});

describe('the ClickHouse write executor', () => {
  it('marks executing and commit-pending before the one send; 200 commits with the INSERT count', async () => {
    const { run, sent, steps } = setup([
      answer(200, '', { summary: '{"written_rows":"3","read_rows":"3"}' })
    ]);
    const result = await run();
    expect(steps).toEqual([
      'executing',
      'commit-pending',
      'send INSERT INTO t VALUES (1)',
      'settle committed 3',
      'release'
    ]);
    expect(sent[0]).toMatchObject({
      query: 'INSERT INTO t VALUES (1)',
      queryId: 'op1',
      database: 'events',
      settings: { wait_end_of_query: 1, insert_deduplication_token: 'op1' }
    });
    expect(result).toMatchObject({
      providerId: 'clickhouse',
      status: 'success',
      writeOutcome: 'committed',
      command: 'INSERT',
      affectedRows: '3',
      payload: { kind: 'command', command: 'INSERT', affectedRows: '3' }
    });
  });

  it('reports no count for a DELETE, an ALTER and DDL, which report 0 whatever they changed', async () => {
    const { run } = setup([answer(200, '', { summary: '{"written_rows":"0"}' })]);
    const result = await run({ text: 'DELETE FROM t WHERE id = 1', command: 'DELETE' });
    expect(result).toMatchObject({ writeOutcome: 'committed', affectedRows: null });
  });

  it('a server error before the statement started is rolled back: nothing changed', async () => {
    const { run, steps } = setup([serverError(60, 'UNKNOWN_TABLE')]);
    const result = await run({
      text: 'ALTER TABLE nosuch ADD COLUMN c UInt8',
      command: 'ALTER TABLE',
      statementClass: 'ddl'
    });
    expect(steps).toContain('settle rolled-back');
    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'rolled-back',
      error: { code: 'RESOURCE_NOT_FOUND', serverCode: 60 }
    });
  });

  it('a value error and a range error are unknown, also for an INSERT VALUES', async () => {
    // A materialized view can fail with a value error after its source took the row, and a
    // range error can come from a row read late.
    for (const [code, name] of [
      [6, 'CANNOT_PARSE_TEXT'],
      [41, 'CANNOT_PARSE_DATETIME'],
      [69, 'ARGUMENT_OUT_OF_BOUND'],
      [43, 'ILLEGAL_TYPE_OF_ARGUMENT']
    ] as const) {
      const result = await setup([serverError(code, name)]).run();
      expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
      expect(result.error?.message).toContain(CLICKHOUSE_PARTIAL_TEXT);
    }
  });

  it('a one-object error of a write in parts is unknown', async () => {
    const list = setup([serverError(60, 'UNKNOWN_TABLE')]);
    const dropped = await list.run({
      text: 'DROP TABLE d1, nosuch',
      command: 'DROP TABLE',
      statementClass: 'ddl',
      inParts: true
    });
    expect(dropped.writeOutcome).toBe('unknown');
  });

  it('an INSERT and a write in parts are unknown on the parser and access errors too', async () => {
    // `formatQuery` raises 62 per row after earlier blocks were saved, and a materialized view
    // raises it after its source took the row.
    const ddl = {
      text: 'CREATE TABLE t2 (a UInt8) ENGINE = Memory',
      command: 'CREATE TABLE',
      statementClass: 'ddl'
    } as const;
    for (const [code, name] of [
      [62, 'SYNTAX_ERROR'],
      [497, 'ACCESS_DENIED'],
      [164, 'READONLY']
    ] as const) {
      expect((await setup([serverError(code, name)]).run()).writeOutcome).toBe('unknown');
      expect(
        (await setup([serverError(code, name)]).run({ ...ddl, inParts: true })).writeOutcome
      ).toBe('unknown');
      // A write of one step that fills no rows stays rolled back.
      expect((await setup([serverError(code, name)]).run(ddl)).writeOutcome).toBe('rolled-back');
    }
    // A name over the server's limit (69) is refused before a one-step DDL runs.
    expect((await setup([serverError(69, 'ARGUMENT_OUT_OF_BOUND')]).run(ddl)).writeOutcome).toBe(
      'rolled-back'
    );
  });

  it('a 200 answer that ends with an error is unknown, not committed', async () => {
    const { run, steps } = setup([
      answer(200, "Code: 6. DB::Exception: Cannot parse string 'x' as Int32. (CANNOT_PARSE_TEXT)", {
        exceptionCode: 6,
        summary: '{"written_rows":"37806402"}'
      })
    ]);
    const result = await run({ text: 'INSERT INTO p SELECT * FROM big', inParts: true });
    expect(steps).toContain('settle unknown');
    expect(result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', serverCode: 6 }
    });
  });

  it('an error after the statement started is unknown, with the server text and the reason', async () => {
    const { run, steps } = setup([serverError(241, 'MEMORY_LIMIT_EXCEEDED')]);
    const result = await run({ text: 'INSERT INTO t SELECT * FROM big', command: 'INSERT' });
    expect(steps).toContain('settle unknown');
    expect(result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', serverCode: 241 }
    });
    expect(result.error?.message).toContain('It failed.');
  });

  it('a lost answer is unknown', async () => {
    const { run } = setup([new ClickhouseTransportError('socket hang up', 'network', null)]);
    const result = await run();
    expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
    // The server does not stop a write whose request ended.
    expect(result.error?.message).toContain(CLICKHOUSE_NO_ANSWER_TEXT);
    expect(result.error?.message).toContain('the server may still run this write');
  });

  it('a mutation whose wait passed the time limit is unknown with a notice when the server holds one', async () => {
    const { run, sent } = setup([serverError(159, 'TIMEOUT_EXCEEDED'), answer(200, '1\n')]);
    const result = await run({
      text: 'ALTER TABLE db.t UPDATE a = 1 WHERE b = 2',
      command: 'ALTER TABLE UPDATE',
      mutationTable: { database: 'db', table: 't' }
    });
    // The queued mutation can be another user's, and it can still fail: never committed.
    expect(result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: {
        code: 'WRITE_OUTCOME_UNKNOWN',
        message: MUTATION_QUEUED_TEXT,
        serverCodeName: 'TIMEOUT_EXCEEDED'
      },
      notices: [{ severity: 'NOTICE', code: 'MUTATION_QUEUED', message: MUTATION_QUEUED_TEXT }]
    });
    expect(result).not.toHaveProperty('commitAcknowledgedAt');
    expect(sent[1]?.settings).toMatchObject({ param_db: 'db', param_t: 't', readonly: 2 });
    // Only a mutation made since the send counts: an old failed one stays not done.
    // The server's clock dates it: the app sends the seconds it waited.
    expect(sent[1]?.query).toContain('create_time >= now() - toIntervalSecond({ago:UInt32})');
    expect(Number(sent[1]?.settings?.['param_ago'])).toBeLessThanOrEqual(2);
  });

  it('a server clock behind the app still finds the mutation', async () => {
    // The fake server holds a mutation made at the send by its own clock, 30 s behind the app's.
    const serverNow = () => Math.floor(Date.now() / 1000) - 30;
    let created = 0;
    const { run } = setup([
      async () => {
        created = serverNow();
        return serverError(159, 'TIMEOUT_EXCEEDED');
      },
      async (input) => {
        const settings = input.settings ?? {};
        const since =
          'param_ago' in settings
            ? serverNow() - Number(settings['param_ago'])
            : Number(settings['param_since']);
        return answer(200, created >= since ? '1\n' : '0\n');
      }
    ]);
    const result = await run({
      text: 'ALTER TABLE db.t UPDATE a = 1 WHERE b = 2',
      command: 'ALTER TABLE UPDATE',
      mutationTable: { database: 'db', table: 't' }
    });
    expect(result.error?.message).toBe(MUTATION_QUEUED_TEXT);
  });

  it('a timeout with no mutation left, or of another write, is unknown', async () => {
    const none = setup([serverError(159, 'TIMEOUT_EXCEEDED'), answer(200, '0\n')]);
    const mutation = await none.run({
      command: 'ALTER TABLE DELETE',
      mutationTable: { database: 'db', table: 't' }
    });
    expect(mutation.writeOutcome).toBe('unknown');
    const insert = setup([serverError(159, 'TIMEOUT_EXCEEDED')]);
    expect((await insert.run()).writeOutcome).toBe('unknown');
  });

  it('a server user with readonly 1 or 2 is refused before anything is marked', async () => {
    for (const userReadonly of [1, 2] as const) {
      const { run, sent, steps } = setup([], { userReadonly });
      const result = await run();
      expect(sent).toEqual([]);
      expect(steps).toEqual(['settle not-dispatched', 'release']);
      expect(result).toMatchObject({
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code: 'WRITE_DISABLED', message: SERVER_USER_READONLY_TEXT }
      });
    }
  });

  it('the final recheck, a receipt that cannot move, and a stop before the send send nothing', async () => {
    const changed = setup([]);
    const recheck = await changed.run({ beforeSend: () => 'The connection settings changed.' });
    expect(changed.sent).toEqual([]);
    expect(recheck).toMatchObject({
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_NOT_COMMITTED' }
    });

    const executing = setup([], { failStep: 'executing' });
    expect((await executing.run()).writeOutcome).toBe('not-dispatched');
    expect(executing.sent).toEqual([]);

    // `executing` cannot move back to not-dispatched: a failed commit-pending is rolled back.
    const pending = setup([], { failStep: 'commit-pending' });
    expect((await pending.run()).writeOutcome).toBe('rolled-back');
    expect(pending.steps).toContain('settle rolled-back');
    expect(pending.sent).toEqual([]);

    const stopped = setup([]);
    stopped.control.abort(new QueryCancelledError('user'));
    const result = await stopped.run();
    expect(stopped.sent).toEqual([]);
    expect(result).toMatchObject({ status: 'cancelled', writeOutcome: 'not-dispatched' });
  });

  it('the time limit after the send says so, not Stop', async () => {
    const { run, control } = setup([
      (input) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () =>
            reject(new ClickhouseTransportError('aborted', 'aborted', null))
          );
          queueMicrotask(() => control.abort(new QueryTimeoutError(30_000)));
        }),
      answer(200, '')
    ]);
    const result = await run();
    expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
    expect(result.error?.message).toBe(TIME_LIMIT_AFTER_SEND_TEXT);
  });

  it('a stop after the send sends the KILL, and the outcome is unknown', async () => {
    const { run, sent, control } = setup([
      (input) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () =>
            reject(new ClickhouseTransportError('aborted', 'aborted', null))
          );
          queueMicrotask(() => control.abort(new QueryCancelledError('user')));
        }),
      answer(200, '')
    ]);
    const result = await run();
    expect(sent[1]?.query).toContain('KILL QUERY');
    expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
    expect(result.error?.message).toBe(STOPPED_AFTER_SEND_TEXT);
  });

  it('a Disconnect after the send sends the KILL first, and the server may still run the write', async () => {
    const { run, sent, steps, lifecycle } = setup([
      (input) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () =>
            reject(new ClickhouseTransportError('aborted', 'aborted', null))
          );
          queueMicrotask(() => lifecycle.abort(new Error('The connection was closed.')));
        }),
      answer(200, '')
    ]);
    const result = await run();
    // The KILL goes out before the request ends.
    expect(steps.slice(2, 4)).toEqual([
      'send INSERT INTO t VALUES (1)',
      'send KILL QUERY WHERE query_i'
    ]);
    expect(sent[1]?.settings).toMatchObject({ param_id: 'op1' });
    expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
    expect(result.error?.message).toBe(CLOSED_AFTER_SEND_TEXT);
  });

  it('a Disconnect whose KILL the server answers before the request ends says the same', async () => {
    // Under load the KILL ends the query and the server answers the INSERT with code 394 before the
    // request's abort. The result must still say the Disconnect's text, not the server's.
    const held: { lifecycle?: AbortController; answerInsert?: (a: ClickhouseAnswer) => void } = {};
    const { run, lifecycle } = setup([
      () =>
        new Promise<ClickhouseAnswer>((resolve) => {
          held.answerInsert = resolve;
          queueMicrotask(() => held.lifecycle?.abort(new Error('The connection was closed.')));
        }),
      async () => {
        held.answerInsert?.(serverError(394, 'QUERY_WAS_CANCELLED'));
        return answer(200, '');
      }
    ]);
    held.lifecycle = lifecycle;
    const result = await run();
    expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
    expect(result.error?.message).toBe(CLOSED_AFTER_SEND_TEXT);
  });

  it('an older server that does not know input_format gets the write again without it', async () => {
    const { run, sent } = setup([
      answer(
        500,
        "Code: 115. DB::Exception: Setting input_format is neither a builtin setting nor started with the prefix 'SQL_' registered for user-defined settings. (UNKNOWN_SETTING)",
        { exceptionCode: 115 }
      ),
      answer(200, '')
    ]);
    const result = await run({
      settings: { input_format: 'TabSeparated', precise_float_parsing: 1 }
    });
    expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
    expect(sent[0]?.settings).toHaveProperty('input_format', 'TabSeparated');
    expect(sent[1]?.settings).not.toHaveProperty('input_format');
    expect(sent[1]?.settings).toHaveProperty('precise_float_parsing', 1);
    // Another unknown setting is the error: it is not the app's to drop.
    const other = setup([
      answer(
        500,
        "Code: 115. DB::Exception: Setting precise_float_parsing is neither a builtin setting nor started with the prefix 'SQL_' registered for user-defined settings. (UNKNOWN_SETTING)",
        { exceptionCode: 115 }
      )
    ]);
    expect((await other.run({ settings: { precise_float_parsing: 1 } })).status).not.toBe(
      'success'
    );
    expect(other.sent).toHaveLength(1);
  });

  it('a settings constraint on the time limit drops it and sends once more; nothing ran before', async () => {
    const { run, sent } = setup([
      answer(
        500,
        "Code: 452. DB::Exception: Setting max_execution_time shouldn't be greater than 10. (SETTING_CONSTRAINT_VIOLATION)",
        { exceptionCode: 452 }
      ),
      answer(200, '')
    ]);
    const result = await run({
      command: 'DROP TABLE',
      text: 'DROP TABLE t',
      statementClass: 'ddl'
    });
    expect(result.writeOutcome).toBe('committed');
    expect(sent[1]?.settings).not.toHaveProperty('max_execution_time');
  });

  describe('a change between a refused attempt and its retry', () => {
    const constrained = () =>
      answer(
        500,
        "Code: 452. DB::Exception: Setting max_execution_time shouldn't be greater than 10. (SETTING_CONSTRAINT_VIOLATION)",
        { exceptionCode: 452 }
      );
    const inserts = (sent: ClickhouseRequestInput[]) =>
      sent.filter((input) => input.query.startsWith('INSERT')).length;

    it('a Stop sends no retry: nothing ran, and the run is stopped', async () => {
      const stop = setup([
        async () => {
          stop.control.abort(new QueryCancelledError('user'));
          return constrained();
        },
        answer(200, ''),
        answer(200, '')
      ]);
      const result = await stop.run();
      expect(inserts(stop.sent)).toBe(1);
      expect(result).toMatchObject({ status: 'cancelled', writeOutcome: 'rolled-back' });
      expect(stop.steps).toContain('settle rolled-back');
    });

    it('a Disconnect sends no retry', async () => {
      const close = setup([
        async () => {
          close.lifecycle.abort(new Error('The connection was closed.'));
          return constrained();
        },
        answer(200, ''),
        answer(200, '')
      ]);
      const result = await close.run();
      expect(inserts(close.sent)).toBe(1);
      expect(result.writeOutcome).toBe('rolled-back');
    });

    it('the time limit sends no retry', async () => {
      const late = setup([
        async () => {
          await Bun.sleep(30);
          return constrained();
        },
        answer(200, '')
      ]);
      const result = await late.run({ deadlineAt: Date.now() + 15 });
      expect(inserts(late.sent)).toBe(1);
      expect(result).toMatchObject({
        writeOutcome: 'rolled-back',
        error: { code: 'QUERY_TIMEOUT' }
      });
    });

    it('a changed profile sends no retry', async () => {
      let attempted = false;
      const changed = setup([
        async () => {
          attempted = true;
          return constrained();
        },
        answer(200, '')
      ]);
      const result = await changed.run({
        beforeSend: () => (attempted ? 'The connection settings changed.' : null)
      });
      expect(inserts(changed.sent)).toBe(1);
      expect(result).toMatchObject({
        writeOutcome: 'rolled-back',
        error: { code: 'WRITE_NOT_COMMITTED', message: 'The connection settings changed.' }
      });
    });
  });

  it('a settings constraint on a setting the INSERT sent and needs is a refusal before start', async () => {
    const constraint = (name: string) =>
      answer(
        500,
        `Code: 452. DB::Exception: Setting ${name} should not be changed. (SETTING_CONSTRAINT_VIOLATION)`,
        { exceptionCode: 452 }
      );
    const { run, sent, steps } = setup([constraint('input_format_null_as_default')]);
    const result = await run({ settings: { input_format_null_as_default: 0 } });
    expect(sent).toHaveLength(1);
    expect(steps).toContain('settle rolled-back');
    expect(result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    // A setting the request did not send stays unknown for an INSERT.
    const other = await setup([constraint('max_threads')]).run();
    expect(other.writeOutcome).toBe('unknown');
  });

  it('RENAME DATABASE to a name over the file-name limit is a refusal before start', async () => {
    const tooLong = answer(
      500,
      'Code: 425. DB::ErrnoException: Cannot rename /var/lib/clickhouse/metadata/a.sql to /var/lib/clickhouse/metadata/bbb.sql: , errno: 36, strerror: File name too long. (SYSTEM_ERROR) (version 26.8.34.13 (official build))',
      { exceptionCode: 425 }
    );
    const rename = {
      text: 'RENAME DATABASE `a` TO `bbb`',
      command: 'RENAME DATABASE',
      statementClass: 'ddl'
    } as const;
    const result = await setup([tooLong]).run(rename);
    expect(result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    expect(result.error?.message).toContain('File name too long');
    // Another system error, and the same error of another write, stay unknown.
    expect((await setup([serverError(425, 'SYSTEM_ERROR')]).run(rename)).writeOutcome).toBe(
      'unknown'
    );
    expect(
      (
        await setup([tooLong]).run({
          text: 'CREATE TABLE t2 (a UInt8) ENGINE = Memory',
          command: 'CREATE TABLE',
          statementClass: 'ddl'
        })
      ).writeOutcome
    ).toBe('unknown');
  });
});

describe('the table of a mutation', () => {
  it('reads db.t or t from ALTER TABLE ... UPDATE or DELETE, and nothing for another write', () => {
    expect(
      mutationTableOf('ALTER TABLE UPDATE', 'ALTER TABLE db.t UPDATE a = 1 WHERE 1', 'x')
    ).toEqual({
      database: 'db',
      table: 't'
    });
    expect(
      mutationTableOf('ALTER TABLE DELETE', 'ALTER TABLE `odd.name é` DELETE WHERE 1', 'events')
    ).toEqual({ database: 'events', table: 'odd.name é' });
    expect(mutationTableOf('INSERT', 'INSERT INTO t VALUES (1)', 'events')).toBeUndefined();
  });
});
