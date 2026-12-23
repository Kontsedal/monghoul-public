/**
 * The KILL of one ClickHouse query by its `query_id`, for a Stop of a read and of a
 * map's read.
 */
import {
  type ClickhouseAnswer,
  type ClickhouseEndpoint,
  type ClickhouseRequestInput,
  readText,
  sendRequest
} from './clickhouseHttp';

/** How long a Stop's KILL request waits for its whole answer. */
export const CLICKHOUSE_KILL_TIMEOUT_MS = 2_000;

/** The most of a KILL's answer the read takes: its rows name the queries it stopped. */
const KILL_ANSWER_BYTES = 64 * 1024;

/**
 * `KILL QUERY WHERE query_id = {id} ASYNC` on its own request, with the text format only (a
 * `readonly = 1` user may set that one), answered within `CLICKHOUSE_KILL_TIMEOUT_MS`. True only
 * when a row of its answer names the query: a KILL that found no query answers 200 with
 * no row. A user with no KILL right (Code 497), a `readonly = 1` user and a lost server answer
 * false.
 */
export async function killClickhouseQuery(
  endpoint: ClickhouseEndpoint,
  queryId: string,
  send: (
    endpoint: ClickhouseEndpoint,
    input: ClickhouseRequestInput
  ) => Promise<ClickhouseAnswer> = sendRequest
): Promise<boolean> {
  try {
    const answer = await send(endpoint, {
      query: 'KILL QUERY WHERE query_id = {id:String} ASYNC',
      settings: { param_id: queryId, default_format: 'TabSeparated' },
      // Its own signal: the run's is aborted, and a body that stops must not hold the Stop.
      signal: AbortSignal.timeout(CLICKHOUSE_KILL_TIMEOUT_MS),
      headerTimeoutMs: CLICKHOUSE_KILL_TIMEOUT_MS
    });
    if (answer.status !== 200) {
      await answer.body.cancel().catch(() => {});
      return false;
    }
    const text = await readText(answer.body, KILL_ANSWER_BYTES);
    return text.split('\n').some((line) => line.split('\t')[1] === queryId);
  } catch {
    return false;
  }
}
