/**
 * The reply server's running queries: the endless read, the read that fails part way, the slow read,
 * the process list and KILL QUERY.
 */
import {
  DB,
  enc,
  errorText,
  exceptionBlock,
  fail,
  jsonRows,
  meets,
  type Replies,
  randomTag
} from './reply-format';

interface Process {
  readonly user: string;
  readonly query: string;
  kill(): void;
}

export function createProcessReplies(): Replies {
  const processes = new Map<string, Process>();

  return ({ request, text, params, queryId, user, ok, rule }) => {
    const readSettings = !user.readonly;
    let m: RegExpExecArray | null;

    m = rule(/^SELECT count\(\) FROM system\.processes WHERE query_id = '([^']+)' FORMAT TSVRaw$/, {
      database: DB,
      settings: {}
    });
    if (m) {
      return ok(`${processes.has(m[1] ?? '') ? 1 : 0}\n`);
    }
    if (
      readSettings &&
      rule(
        /^SELECT number, toString\(number\) FROM numbers\(1000000000\) FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { settings: 'read', queryId: true }
      )
    ) {
      // A read that never ends: rows in blocks until the client closes the request.
      let n = 0;
      let stopped = false;
      const end = () => {
        stopped = true;
        processes.delete(queryId);
      };
      processes.set(queryId, { user: user.name, query: text, kill: end });
      request.signal.addEventListener('abort', end, { once: true });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode('["number", "toString(number)"]\n["UInt64", "String"]\n'));
        },
        async pull(controller) {
          if (stopped) {
            controller.close();
            return;
          }
          let block = '';
          for (let i = 0; i < 2000; i += 1, n += 1) block += `["${n}", "${n}"]\n`;
          controller.enqueue(enc.encode(block));
          await Bun.sleep(1);
        },
        cancel: end
      });
      return ok(body, { 'X-ClickHouse-Exception-Tag': randomTag() });
    }
    if (
      readSettings &&
      rule(
        /^SELECT number, repeat\('x', 100\) FROM numbers\(3000000\) WHERE throwIf\(number = 2900000\) = 0 SETTINGS max_block_size = 10000 FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { settings: 'read' }
      )
    ) {
      // As the server: rows and the exception block. The body then ends, where the server resets
      // the connection: a reset here would drop the block before the reader saw it.
      const tag = randomTag();
      const x = 'x'.repeat(100);
      let n = 0;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode(`["number", "repeat('x', 100)"]\n["UInt64", "String"]\n`));
        },
        pull(controller) {
          if (n >= 30_000) {
            controller.enqueue(
              enc.encode(
                exceptionBlock(
                  tag,
                  errorText(
                    395,
                    'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO',
                    "Value passed to 'throwIf' function is non-zero"
                  )
                )
              )
            );
            controller.close();
            return;
          }
          let block = '';
          for (let i = 0; i < 10_000; i += 1, n += 1) block += `["${n}", "${x}"]\n`;
          controller.enqueue(enc.encode(block));
        }
      });
      return ok(body, { 'X-ClickHouse-Exception-Tag': tag });
    }
    if (
      readSettings &&
      rule(
        /^SELECT sleepEachRow\(0\.5\), number FROM numbers\(120\) SETTINGS max_block_size = 1 FORMAT JSONCompactEachRowWithNamesAndTypes$/,
        { settings: 'read', queryId: true }
      )
    ) {
      // As the server: the output waits in its buffer, so no header goes before the end. A KILL
      // answers QUERY_WAS_CANCELLED; a closed request ends it.
      return new Promise<Response>((done) => {
        const timer = setTimeout(() => finish(ok('')), 60_000);
        const finish = (response: Response) => {
          clearTimeout(timer);
          processes.delete(queryId);
          done(response);
        };
        processes.set(queryId, {
          user: user.name,
          query: text,
          kill: () => finish(fail(500, 394, 'QUERY_WAS_CANCELLED', 'Query was cancelled.', queryId))
        });
        request.signal.addEventListener('abort', () => finish(ok('')), { once: true });
      });
    }
    m =
      /^KILL QUERY WHERE query_id = '([^']+)' (SYNC FORMAT JSONCompactEachRowWithNamesAndTypes|ASYNC FORMAT TSVRaw)$/.exec(
        text
      );
    if (m && meets(params, { database: DB, settings: {} })) {
      if (user.readonly) {
        return fail(
          403,
          497,
          'ACCESS_DENIED',
          `${user.name}: Not enough privileges. To execute this query, it's necessary to have the grant SELECT ON system.processes.`,
          queryId
        );
      }
      const head = ['kill_status', 'query_id', 'user', 'query'];
      const types = ['String', 'String', 'String', 'String'];
      const target = processes.get(m[1] ?? '');
      if (!target) return ok(jsonRows(head, types, []));
      target.kill();
      return ok(jsonRows(head, types, [['finished', m[1], target.user, target.query]]));
    }
    return null;
  };
}
