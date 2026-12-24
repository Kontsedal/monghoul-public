import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { ClickhouseLease } from '../client/clickhouseContexts';
import type {
  ClickhouseAnswer,
  ClickhouseEndpoint,
  ClickhouseRequestInput
} from '../client/clickhouseHttp';
import { readRows } from '../client/clickhouseRows';

/**
 * The estimate of an Explain's statement (`EXPLAIN ESTIMATE`), sent after the plan on the plan's
 * lease: the parts, rows and marks over
 * every table it reads, as decimal text; undefined when the server gives none (a table that is
 * not a MergeTree) or the read fails, which never fails the Explain. It sends the settings the
 * plan's read went out with, so a settings constraint does not refuse it.
 */
export async function clickhouseEstimateOf(
  send: (endpoint: ClickhouseEndpoint, input: ClickhouseRequestInput) => Promise<ClickhouseAnswer>,
  lease: Pick<ClickhouseLease, 'endpoint'>,
  read: {
    statement: string;
    database: string;
    params?: Readonly<Record<string, string>>;
    deadlineAt: number;
    /** The format every read answers in (`CLICKHOUSE_READ_FORMAT`). */
    format: string;
  },
  signal: AbortSignal,
  settings: Record<string, string | number>
): Promise<SqlResult['estimate']> {
  try {
    const answer = await send(lease.endpoint, {
      query: `EXPLAIN ESTIMATE ${read.statement}`,
      database: read.database,
      settings,
      // The statement keeps its placeholders, so the estimate sends the same values.
      ...(read.params ? { params: read.params } : {}),
      signal,
      headerTimeoutMs: Math.max(1, read.deadlineAt - Date.now())
    });
    if (answer.status !== 200 || answer.format !== read.format) {
      await answer.body.cancel().catch(() => {});
      return undefined;
    }
    let names: string[] = [];
    const sums = { parts: 0n, rows: 0n, marks: 0n };
    let any = false;
    for await (const item of readRows(answer.body, answer.exceptionTag)) {
      if (item.kind === 'head') {
        names = item.names;
        continue;
      }
      for (const key of ['parts', 'rows', 'marks'] as const) {
        const token = item.tokens[names.indexOf(key)];
        if (token?.t !== 'number' && token?.t !== 'text') return undefined;
        sums[key] += BigInt(token.text);
      }
      any = true;
    }
    if (!any) return undefined;
    return { parts: String(sums.parts), rows: String(sums.rows), marks: String(sums.marks) };
  } catch {
    return undefined;
  }
}
