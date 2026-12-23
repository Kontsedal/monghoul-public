import { describe, expect, it } from 'bun:test';
import {
  CLICKHOUSE_CODES,
  ClickhouseServerError
} from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  isDeadlineTimeout as clickhouseDeadlineTimeout,
  withoutStatementSecrets
} from '@sidecar/providers/clickhouse/transfer/clickhouseTableExport';
import {
  budgetBatchRows,
  isDeadlineTimeout as postgresqlDeadlineTimeout
} from '@sidecar/providers/postgresql/transfer/postgresqlTableExport';
import { readSignal, rowBytes } from '@sidecar/providers/sql/transfer/sqlTableReader';

/**
 * The parts of the table readers that need no server: an error with the statement's secrets
 * hidden, the FETCH size under a byte budget, and the read's deadline signal. The live reads are
 * in `tests/integration/providers/*TableExport.test.ts`.
 */

describe('the table readers', () => {
  it("a ClickHouse error loses the statement's credentials, and keeps its code", () => {
    const text =
      "SELECT * FROM url('https://user:review-secret@example.invalid/x.csv', 'CSV', 'a String')";
    const error = Object.assign(
      new Error(
        "Code: 62. Syntax error in https://user:review-secret@example.invalid/x.csv near 'review-secret'"
      ),
      { code: 62 }
    );
    const clean = withoutStatementSecrets(error, text) as Error & { code?: number };
    expect(clean.message).not.toContain('review-secret');
    expect(clean.code).toBe(62);
    expect(clean.stack).not.toContain('review-secret');
    // An error with no secret in it is the same error.
    const plain = new Error('Code: 60. Unknown table');
    expect(withoutStatementSecrets(plain, 'SELECT * FROM t')).toBe(plain);
  });

  it('a FETCH under a byte budget holds what the budget leaves at the largest row', () => {
    expect(budgetBatchRows(1_000_000, 0, 0)).toBe(5);
    expect(budgetBatchRows(1_000_000, 20, 10_000)).toBe(40);
    expect(budgetBatchRows(10, 20, 10_000)).toBe(1);
    expect(budgetBatchRows(10_000_000, 400, 100)).toBe(500);
    // 20 small rows, then large ones. The next FETCH is at most twice the rows so far, not 500, and
    // the first large row sizes the ones after it.
    expect(budgetBatchRows(16 * 1024 * 1024 - 200, 20, 10)).toBe(40);
    expect(budgetBatchRows(16 * 1024 * 1024, 40, 1024 * 1024)).toBe(16);
    expect(rowBytes(['é', null, 'ab'])).toBe(4);
  });

  it("the read's signal ends at the deadline, and says it was the deadline", async () => {
    const caller = new AbortController();
    const timed = readSignal(caller.signal, Date.now() + 20);
    await Bun.sleep(60);
    expect(timed.signal.aborted).toBe(true);
    expect(timed.timedOut()).toBe(true);
    const stopped = readSignal(caller.signal, Date.now() + 60_000);
    caller.abort();
    expect(stopped.signal.aborted).toBe(true);
    expect(stopped.timedOut()).toBe(false);
  });

  it("the server's timeout at the deadline is the deadline; an earlier cancel is not", () => {
    const deadlineAt = 100_000;
    const at = deadlineAt - 10;
    const early = deadlineAt - 30_000;
    const pgTimeout = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014'
    });
    expect(postgresqlDeadlineTimeout(true, pgTimeout, deadlineAt, at)).toBe(true);
    // An administrator's cancel half a minute before the deadline keeps the server's text.
    expect(postgresqlDeadlineTimeout(true, pgTimeout, deadlineAt, early)).toBe(false);
    // The 60 s FETCH limit, not the deadline, set the server's limit: the server's text stays.
    expect(postgresqlDeadlineTimeout(false, pgTimeout, deadlineAt, at)).toBe(false);
    expect(
      postgresqlDeadlineTimeout(
        true,
        Object.assign(new Error('x'), { code: '42P01' }),
        deadlineAt,
        at
      )
    ).toBe(false);
    expect(postgresqlDeadlineTimeout(true, null, deadlineAt, at)).toBe(false);
    const chTimeout = new ClickhouseServerError({
      code: CLICKHOUSE_CODES.TIMEOUT_EXCEEDED,
      codeName: 'TIMEOUT_EXCEEDED',
      message: 'Timeout exceeded: elapsed 1.0 seconds',
      position: null
    });
    expect(clickhouseDeadlineTimeout(true, chTimeout, deadlineAt, at)).toBe(true);
    expect(clickhouseDeadlineTimeout(true, chTimeout, deadlineAt, early)).toBe(false);
    expect(clickhouseDeadlineTimeout(false, chTimeout, deadlineAt, at)).toBe(false);
    expect(clickhouseDeadlineTimeout(true, new Error('Timeout exceeded'), deadlineAt, at)).toBe(
      false
    );
  });

  it('a read clears its deadline timer when it ends', async () => {
    const read = readSignal(new AbortController().signal, Date.now() + 30);
    read.dispose();
    await Bun.sleep(60);
    expect(read.signal.aborted).toBe(false);
  });
});
