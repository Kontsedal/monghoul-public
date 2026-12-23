import { describe, expect, it } from 'bun:test';
import type { PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import type { ClickhouseTarget } from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import {
  type ClickhouseRequestInput,
  querySizeSettings
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { buildClickhouseEditBatch } from '@sidecar/providers/clickhouse/writes/clickhouseEditStatements';
import {
  type ClickhouseMutationRun,
  ClickhouseMutationWrites,
  ROW_RACE_TEXT
} from '@sidecar/providers/clickhouse/writes/clickhouseMutationApply';
import {
  CH_ROW_CONFLICT_TEXT,
  CH_ROW_COUNT_TEXT,
  CH_ROWS_AMBIGUOUS_TEXT,
  NOT_SEEN_DETAIL,
  OLDER_ROW_DETAIL
} from '@sidecar/providers/clickhouse/writes/clickhouseMutationStatus';
import type { PreparedClickhouseBatch } from '@sidecar/providers/clickhouse/writes/clickhouseMutations';
import {
  ClickhouseWrites,
  MUTATION_GOES_ON_TEXT
} from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import {
  ATTRIBUTES,
  CAPTURE,
  del,
  doneAnswer,
  errorAnswer,
  factsAnswer,
  fakeLease,
  insert,
  ROWS,
  rowsAnswer,
  SNAPSHOT,
  tableRows,
  update,
  v
} from '@tests/helpers/app/clickhouseGridBatch';

/**
 * The apply of a ClickHouse grid batch: the stage order, the check that sends no write on a
 * conflict or another row count, the receipt's phase for each outcome, and the status of each
 * change from the read after the write.
 */

const TARGET = {
  connectionId: 'ch1',
  revision: 3,
  config: { queryTimeoutMs: 30_000, accessMode: 'read-write' }
} as unknown as ClickhouseTarget;

const prepared = (changes: PgRowChange[]): PreparedClickhouseBatch => {
  const batch = buildClickhouseEditBatch(
    { snapshotId: 'snap', capture: CAPTURE, rowOf: SNAPSHOT.rowOf },
    { snapshotId: 'snap', changes }
  );
  return {
    previewId: 'p1',
    tabId: 'tab1',
    operationId: 'read1',
    snapshotId: 'snap',
    connectionId: 'ch1',
    revision: 3,
    database: 'shop',
    table: 'items',
    digest: batch.digest,
    expiresAt: Date.now() + 60_000,
    capture: CAPTURE,
    batch
  };
};

type Answer = Awaited<ReturnType<typeof doneAnswer>>;

interface Server {
  /** The rows the check read finds; the read's rows of the named keys when absent. */
  check?: (string | null)[][];
  /** The rows the read after finds. */
  confirm?: (string | null)[][] | Error;
  /** The values read's row; each typed text when absent. */
  values?: (string | null)[];
  /** The rows that hold a new row's key before the INSERT; none when absent. */
  baseline?: (string | null)[][];
  /** A write's answer by its stage, or a throw (a lost reply). */
  write?: Partial<Record<'DELETE' | 'ALTER' | 'INSERT', Answer | Error>>;
  /** Another column list: the table changed. */
  attributes?: typeof ATTRIBUTES;
  userReadonly?: 0 | 1 | 2;
}

/** The read's rows whose key the statement names. */
function keyed(query: string): (string | null)[][] {
  const keys = (/ IN \(([^)]*)\)/.exec(query)?.[1] ?? '').split(', ');
  return ROWS.filter((row) => keys.includes(row[0] as string));
}

function setup(server: Server = {}) {
  const sent: ClickhouseRequestInput[] = [];
  const steps: string[] = [];
  let current: PreparedClickhouseBatch | null = null;
  const send = async (_endpoint: unknown, input: ClickhouseRequestInput): Promise<Answer> => {
    sent.push(input);
    const facts = factsAnswer(input.query, server.attributes);
    if (facts) return facts;
    if (input.query.startsWith('SELECT count() FROM system.mutations')) {
      return { ...doneAnswer(), body: new Response('0\n').body! } as Answer;
    }
    // The server's answer to `WHERE id IN (...)`: the read's rows of the named keys.
    if (input.queryId?.endsWith(':check3')) return tableRows(server.check ?? keyed(input.query));
    if (input.queryId?.endsWith(':check4')) {
      const typed = (current?.batch.changes ?? []).flatMap((change) =>
        change.cells.flatMap(({ value }) => (value.kind === 'value' ? [value.text] : []))
      );
      const row = server.values ?? typed;
      return rowsAnswer(
        row.map((_, i) => `v${i}`),
        row.map(() => 'String'),
        [row]
      );
    }
    if (input.queryId?.endsWith(':check5')) return tableRows(server.baseline ?? []);
    if (input.queryId?.endsWith(':confirm')) {
      if (server.confirm instanceof Error) throw server.confirm;
      return tableRows(server.confirm ?? []);
    }
    const kind = /^(DELETE|ALTER|INSERT)/.exec(input.query)?.[1] as 'DELETE' | 'ALTER' | 'INSERT';
    const answer = server.write?.[kind];
    if (answer instanceof Error) throw answer;
    return answer ?? doneAnswer();
  };
  const lease = { ...fakeLease(steps), userReadonly: server.userReadonly ?? 0 };
  const writes = new ClickhouseMutationWrites({
    writes: new ClickhouseWrites({ lease: async () => lease, send }),
    lease: async () => lease,
    send
  });
  const control = new AbortController();
  let ambiguous = 0;
  const run = (changes: PgRowChange[], fields: Partial<ClickhouseMutationRun> = {}) => {
    current = prepared(changes);
    return writes.run({
      operationId: 'op1',
      requestDigest: 'digest',
      target: TARGET,
      batch: current,
      resultLimit: 50,
      deadlineAt: Date.now() + 30_000,
      signal: control.signal,
      onAmbiguous: () => {
        ambiguous += 1;
      },
      receipt: {
        markExecuting: () => {
          steps.push('executing');
          return true;
        },
        markCommitPending: () => {
          steps.push('commit-pending');
          return true;
        },
        settle: (outcome, facts) => {
          steps.push(`settle ${outcome}${facts?.affectedRows ? ` ${facts.affectedRows}` : ''}`);
          return true;
        }
      },
      ...fields
    });
  };
  const kinds = () =>
    sent.map((input) =>
      input.query.startsWith('SELECT engine')
        ? 'tables'
        : input.query.startsWith('SELECT name, type')
          ? 'columns'
          : input.query.startsWith('SELECT count() FROM system.mutations')
            ? 'mutations'
            : input.queryId?.endsWith(':check3')
              ? 'check'
              : input.queryId?.endsWith(':check4')
                ? 'values'
                : input.queryId?.endsWith(':check5')
                  ? 'baseline'
                  : input.queryId?.endsWith(':confirm')
                    ? 'confirm'
                    : (/^(DELETE|ALTER|INSERT)/.exec(input.query)?.[1] ?? input.query)
    );
  return { run, sent, steps, kinds, ambiguousCount: () => ambiguous, control };
}

const writeKinds = (kinds: string[]) => kinds.filter((k) => /^(DELETE|ALTER|INSERT)$/.test(k));

describe('a batch whose changes all apply', () => {
  it('checks, sends the stages in order, reads them back and commits', async () => {
    const t = setup({
      confirm: [
        ['2', '6', 'x', '2.00'],
        ['10', '1', null, '9.90']
      ],
      // The server writes the typed `9.9` as `9.90`.
      values: ['x', '10', '1', '9.90']
    });
    const result = await t.run([
      del('t0'),
      update('t1', { note: v('x') }),
      insert('d1', { id: v('10'), qty: v('1'), price: v('9.9') })
    ]);
    expect(t.kinds()).toEqual([
      'tables',
      'columns',
      'check',
      'values',
      'baseline',
      'DELETE',
      'ALTER',
      'INSERT',
      'confirm'
    ]);
    expect(t.steps).toEqual(['executing', 'commit-pending', 'settle committed 3', 'release']);
    expect(result.status).toBe('success');
    expect(result.writeOutcome).toBe('committed');
    expect(result.command).toBe('ROW CHANGES');
    expect(result.affectedRows).toBe('3');
    // A decimal reads back in the server's own form (`9.90` for `9.9`).
    expect(result.changes?.map((c) => [c.kind, c.status])).toEqual([
      ['delete', 'applied'],
      ['update', 'applied'],
      ['insert', 'applied']
    ]);
    expect(result.notices?.map((n) => n.message)).toEqual([ROW_RACE_TEXT]);
    // Each stage has its own query ID, for its KILL; the ALTER waits for the mutation.
    const alter = t.sent.find((input) => input.query.startsWith('ALTER')) as ClickhouseRequestInput;
    expect(alter.queryId).toBe('op1:update');
    expect(alter.settings?.['mutations_sync']).toBe(2);
    const insertSent = t.sent.find((input) => input.query.startsWith('INSERT'));
    expect(insertSent?.settings?.['insert_deduplication_token']).toBe('op1');
  });

  it('names no race when only new rows went out', async () => {
    const t = setup({ confirm: [['10', '1', null, '9.90']] });
    const result = await t.run([insert('d1', { id: v('10'), qty: v('1'), price: v('9.90') })]);
    expect(t.kinds()).toEqual(['tables', 'columns', 'values', 'baseline', 'INSERT', 'confirm']);
    expect(result.writeOutcome).toBe('committed');
    expect(result.notices).toBeUndefined();
  });
});

describe('the check sends no write', () => {
  it('refuses a row another session changed', async () => {
    const t = setup({ check: [['1', '99', 'a', '1.50'], ROWS[1] as (string | null)[]] });
    const result = await t.run([update('t0', { note: v('x') }), update('t1', { note: v('y') })]);
    expect(writeKinds(t.kinds())).toEqual([]);
    expect(t.steps).toEqual(['executing', 'settle rolled-back', 'release']);
    expect(result.status).toBe('error');
    expect(result.writeOutcome).toBe('rolled-back');
    expect(result.error).toMatchObject({ code: 'ROW_CONFLICT', message: CH_ROW_CONFLICT_TEXT });
    expect(result.error?.changeIndex).toBe(0);
  });

  it('refuses a row that is gone', async () => {
    const t = setup({ check: [] });
    const result = await t.run([del('t2')]);
    expect(writeKinds(t.kinds())).toEqual([]);
    expect(result.error).toMatchObject({ code: 'ROW_CONFLICT', changeIndex: 0 });
  });

  it('refuses a key that more rows share now, and ends the snapshot', async () => {
    const t = setup({ check: [ROWS[0] as (string | null)[], ['1', '8', 'b', '0.00']] });
    const result = await t.run([del('t0')]);
    expect(writeKinds(t.kinds())).toEqual([]);
    expect(result.error).toMatchObject({ code: 'ROW_CONFLICT', message: CH_ROWS_AMBIGUOUS_TEXT });
    expect(t.ambiguousCount()).toBe(1);
  });

  it('refuses a row count other than the staged one', async () => {
    const t = setup({ check: [ROWS[0] as (string | null)[], ['9', '1', null, '1.00']] });
    const result = await t.run([del('t0')]);
    expect(writeKinds(t.kinds())).toEqual([]);
    expect(result.error).toMatchObject({ code: 'ROW_CONFLICT', message: CH_ROW_COUNT_TEXT });
    expect(result.error?.changeIndex).toBeUndefined();
  });

  it('refuses a table whose columns changed', async () => {
    const t = setup({
      attributes: ATTRIBUTES.map((a) => (a.name === 'qty' ? { ...a, type: 'Int32' } : a))
    });
    const result = await t.run([del('t0')]);
    expect(t.kinds()).toEqual(['tables', 'columns']);
    expect(result.error?.code).toBe('SCHEMA_CHANGED');
    expect(result.writeOutcome).toBe('rolled-back');
  });

  it('refuses the server user with readonly before any request', async () => {
    const t = setup({ userReadonly: 2 });
    const result = await t.run([del('t0')]);
    expect(t.sent).toEqual([]);
    expect(result.writeOutcome).toBe('not-dispatched');
    expect(result.error?.code).toBe('WRITE_DISABLED');
  });

  it('sends nothing when the final recheck refuses', async () => {
    const t = setup();
    const result = await t.run([del('t0')], {
      beforeSend: () => 'The connection settings changed while the write ran.'
    });
    expect(writeKinds(t.kinds())).toEqual([]);
    expect(result.writeOutcome).toBe('rolled-back');
    expect(result.error?.code).toBe('WRITE_NOT_COMMITTED');
  });
});

describe('a batch that ends in part', () => {
  it('is rolled back when the first stage is refused before it starts', async () => {
    const t = setup({ write: { DELETE: errorAnswer(497, 'ACCESS_DENIED') } });
    const result = await t.run([del('t0'), update('t1', { note: v('x') })]);
    expect(writeKinds(t.kinds())).toEqual(['DELETE']);
    expect(t.steps).toContain('settle rolled-back');
    expect(result.status).toBe('error');
    expect(result.error?.serverCode).toBe(497);
    // The refusal is the stage's, so it names no row.
    expect(result.error?.changeIndex).toBeUndefined();
  });

  it('is unknown when a later stage is refused, with the status of each change', async () => {
    const t = setup({
      write: { ALTER: errorAnswer(497, 'ACCESS_DENIED') },
      confirm: [ROWS[1] as (string | null)[]]
    });
    const result = await t.run([
      del('t0'),
      update('t1', { note: v('x') }),
      insert('d1', { id: v('10'), qty: v('1'), price: v('1.00') })
    ]);
    expect(writeKinds(t.kinds())).toEqual(['DELETE', 'ALTER']);
    expect(t.steps).toContain('settle unknown');
    expect(result.status).toBe('unknown');
    expect(result.error?.code).toBe('WRITE_OUTCOME_UNKNOWN');
    expect(result.payload).toBeUndefined();
    expect(result.changes?.map((c) => [c.kind, c.status])).toEqual([
      ['delete', 'applied'],
      ['update', 'not-applied'],
      ['insert', 'not-applied']
    ]);
  });

  it('a mutation whose reply is lost and whose row keeps its old value is not seen yet', async () => {
    const t = setup({
      write: { ALTER: new Error('socket hang up') },
      confirm: [ROWS[1] as (string | null)[]]
    });
    const result = await t.run([update('t1', { note: v('x') })]);
    expect(t.kinds()).toContain('mutations');
    expect(result.status).toBe('unknown');
    // The server can still apply a queued mutation: the read that came first is not final.
    expect(result.changes?.[0]).toMatchObject({ status: 'unknown', detail: NOT_SEEN_DETAIL });
    expect(result.error?.message).toContain(MUTATION_GOES_ON_TEXT);
  });

  it('a DELETE whose reply is lost and whose row is still there is not seen yet', async () => {
    const t = setup({
      write: { DELETE: new Error('socket hang up') },
      confirm: [ROWS[0] as (string | null)[]]
    });
    const result = await t.run([del('t0')]);
    expect(result.changes?.[0]).toMatchObject({ status: 'unknown', detail: NOT_SEEN_DETAIL });
  });

  it('an INSERT the server answered with an error has ended: a row not found is not applied', async () => {
    const t = setup({ write: { INSERT: errorAnswer(53, 'TYPE_MISMATCH') }, confirm: [] });
    const result = await t.run([insert('d1', { id: v('10'), qty: v('1'), price: v('1.00') })]);
    expect(result.status).toBe('unknown');
    expect(result.changes?.[0]).toMatchObject({
      status: 'not-applied',
      detail: 'The new row is not in the table.'
    });
  });

  it('commits a lost INSERT reply when the read after the write finds the row', async () => {
    const t = setup({
      write: { INSERT: new Error('socket hang up') },
      confirm: [['10', '1', null, '1.00']],
      values: ['10', '1', '1.00']
    });
    const result = await t.run([insert('d1', { id: v('10'), qty: v('1'), price: v('1') })]);
    expect(t.kinds()).toContain('baseline');
    expect(result.status).toBe('success');
    expect(t.steps).toContain('settle committed 1');
  });

  it('a lost INSERT reply is applied only when the read after finds more rows than before', async () => {
    const same = ['1', '5', 'a', '1.50'];
    const changes = [insert('d1', { id: v('1'), qty: v('5'), note: v('a'), price: v('1.50') })];
    const old = setup({
      write: { INSERT: new Error('socket hang up') },
      baseline: [same],
      confirm: [same]
    });
    const result = await old.run(changes);
    expect(result.status).toBe('unknown');
    expect(result.changes?.[0]).toMatchObject({ status: 'unknown', detail: OLDER_ROW_DETAIL });
    const added = setup({
      write: { INSERT: new Error('socket hang up') },
      baseline: [same],
      confirm: [same, same]
    });
    expect((await added.run(changes)).status).toBe('success');
  });

  it("compares a new value with the server's own text of it", async () => {
    // The server writes an upper-case UUID, an uncompressed IPv6 or a short time in its own form.
    const t = setup({ values: ['X'], confirm: [['2', '6', 'X', '2.00']] });
    const result = await t.run([update('t1', { note: v('x') })]);
    expect(result.status).toBe('success');
    const typed = setup({ confirm: [['2', '6', 'X', '2.00']] });
    expect((await typed.run([update('t1', { note: v('x') })])).status).toBe('unknown');
  });

  it('is unknown when the read after the write fails', async () => {
    const t = setup({ confirm: new Error('socket hang up') });
    const result = await t.run([update('t1', { note: v('x') })]);
    expect(result.status).toBe('unknown');
    expect(result.changes?.[0]).toMatchObject({ status: 'unknown' });
  });

  it('marks a change unknown when another session changed the row', async () => {
    const t = setup({ confirm: [['2', '6', 'other', '2.00']] });
    const result = await t.run([update('t1', { note: v('x') })]);
    expect(result.status).toBe('unknown');
    expect(result.changes?.[0]).toMatchObject({ status: 'unknown' });
  });
});

describe('the size of a stage', () => {
  it('raises max_query_size only for a text near the default', () => {
    expect(querySizeSettings('SELECT 1')).toEqual({});
    const long = `SELECT '${'x'.repeat(300_000)}'`;
    expect(querySizeSettings(long)['max_query_size']).toBeGreaterThan(300_000);
  });
});
