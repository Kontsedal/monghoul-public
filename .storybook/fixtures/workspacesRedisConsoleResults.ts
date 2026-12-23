/**
 * The Redis console's stored results: a console
 * tab of the `Sessions` profile's db0 with a result of each kind, as the console route stores
 * one. A restored result reads nothing from the server, so a scene shows it as it is.
 */
import type { RedisReplyJson } from '../../src/shared/providers/redis/redisReply';
import type { RedisResult } from '../../src/shared/providers/redis/redisResult';
import { panel, workspace } from './workspace';
import { redisConsoleTab } from './workspacesRedisConsole';

const enc = new TextEncoder();

const bulk = (text: string): RedisReplyJson => {
  const bytes = enc.encode(text);
  return {
    kind: 'bulk',
    bytes: { base64: btoa(String.fromCharCode(...bytes)), size: bytes.length }
  };
};

const integer = (text: string): RedisReplyJson => ({ kind: 'integer', text });

/** A console table of `entry` and `value` rows, as the route builds one of a flat reply. */
function tableOf(rows: [string, string | null][], reason: 'complete' | 'row-limit' = 'complete') {
  return {
    kind: 'tabular' as const,
    columns: [
      {
        id: 'c0',
        ordinal: 0,
        name: 'entry',
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text' as const
      },
      {
        id: 'c1',
        ordinal: 1,
        name: 'value',
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text' as const
      }
    ],
    rows,
    completeness: {
      rowsComplete: reason === 'complete',
      valuesComplete: true,
      reason,
      continuation: null,
      rerunRequired: false
    }
  };
}

/** A result of the console's text at revision 3, with `patch` over it. */
const result = (patch: Partial<RedisResult>): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-console-1',
  requestDigest: 'digest',
  status: 'success',
  executedAt: '2026-11-01T21:00:00.000Z',
  executionTimeMs: 2,
  connectionTimeMs: 1,
  database: '0',
  requestRevision: 3,
  commandClass: 'read',
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

const TEXT = 'HGETALL user:1\nXRANGE events:signup - + COUNT 3\nGET greeting\nLLEN cart:7';

/** A workspace of the console with `stored` as its result. */
const withResult = (stored: RedisResult, text = TEXT) =>
  workspace([
    panel('panel-main', [
      redisConsoleTab({ console: { text, requestRevision: 3 }, result: stored })
    ])
  ]);

/** HGETALL in RESP3: a map, shown in the table by its keys. */
export const REDIS_CONSOLE_TABLE = withResult(
  result({
    command: 'HGETALL',
    reply: {
      kind: 'map',
      entries: [
        [bulk('name'), bulk('Ada Lovelace')],
        [bulk('email'), bulk('ada@example.com')],
        [bulk('plan'), bulk('pro')],
        [bulk('visits'), bulk('42')]
      ]
    },
    table: tableOf([
      ['name', 'Ada Lovelace'],
      ['email', 'ada@example.com'],
      ['plan', 'pro'],
      ['visits', '42']
    ])
  })
);

/** XRANGE: entries that nest, shown in the tree. */
export const REDIS_CONSOLE_TREE = withResult(
  result({
    command: 'XRANGE',
    reply: {
      kind: 'array',
      items: ['1793500000000-0', '1793500000500-0', '1793500001000-0'].map((id, index) => ({
        kind: 'array' as const,
        items: [
          bulk(id),
          {
            kind: 'array' as const,
            items: [bulk('user'), bulk(`user:${index + 1}`), bulk('source'), bulk('web')]
          }
        ]
      }))
    }
  })
);

/** GET: one bulk string, shown raw with its kind and size. */
export const REDIS_CONSOLE_RAW = withResult(
  result({ command: 'GET', executionTimeMs: 1, reply: bulk('Hello from Redis') })
);

/** HGETALL on a list: the server's WRONGTYPE error. */
export const REDIS_CONSOLE_ERROR = withResult(
  result({
    command: 'HGETALL',
    status: 'error',
    error: {
      code: 'QUERY_FAILED',
      prefix: 'WRONGTYPE',
      message: 'WRONGTYPE Operation against a key holding the wrong kind of value',
      retryable: false
    }
  })
);

/** KEYS: refused before it was sent, with the reason. */
export const REDIS_CONSOLE_REFUSED = withResult(
  result({
    command: 'KEYS',
    status: 'error',
    error: {
      code: 'STATEMENT_NOT_SUPPORTED',
      message: 'KEYS reads every key of the database and blocks the server. Use SCAN instead.',
      retryable: false
    }
  }),
  'KEYS session:*'
);

/** A stop the server did not confirm, with the notice of what it may still do. */
export const REDIS_CONSOLE_STOPPED = withResult(
  result({
    command: 'BLPOP',
    status: 'cancelled',
    cancellation: { reason: 'user', confirmation: 'client-disconnected' },
    notices: [{ code: 'may-finish', text: 'The server may have finished the command.' }]
  }),
  'BLPOP queue:emails 0'
);

/**
 * LRANGE cut at the item limit, with the COUNT notice: the strips and the badge. The scene keeps
 * three rows so it loads fast, so the strip says the true number of the rows it holds, 3 of
 * 120,000. The real limit is 10,000 items.
 */
export const REDIS_CONSOLE_CUT = withResult(
  result({
    command: 'LRANGE',
    completeness: { complete: false, reason: 'item-limit' },
    notices: [
      {
        code: 'not-checked',
        text: 'The server did not give its list of commands, so the command was not checked against it.'
      }
    ],
    reply: {
      kind: 'array',
      items: [bulk('job:1'), bulk('job:2'), bulk('job:3')],
      cut: { kept: 3, total: 120000 }
    },
    table: tableOf(
      [
        ['1', 'job:1'],
        ['2', 'job:2'],
        ['3', 'job:3']
      ],
      'row-limit'
    )
  }),
  'LRANGE queue:jobs 0 -1'
);

/** XREAD whose BLOCK was cut to the time limit, and no entry came: the empty words. */
export const REDIS_CONSOLE_EMPTY_WAIT = withResult(
  result({
    command: 'XREAD',
    executionTimeMs: 1000,
    reply: { kind: 'null' },
    notices: [
      {
        code: 'block-cut',
        text: 'BLOCK 0 was cut to 1000 ms, the time left of the command time limit.'
      }
    ]
  }),
  'XREAD BLOCK 0 STREAMS events:signup $'
);

/** LLEN: an integer, every digit kept as text. */
export const REDIS_CONSOLE_INTEGER = withResult(
  result({ command: 'LLEN', reply: integer('9007199254740993') })
);

/** HGETALL of page views: the value column's numeric text drawn as a bar chart. */
export const REDIS_CONSOLE_CHART = workspace([
  panel('panel-main', [
    redisConsoleTab({
      console: {
        text: 'HGETALL views:2026-11',
        requestRevision: 3,
        resultView: 'chart',
        chart: { chartType: 'bar', xAxisField: 'entry', yAxisField: 'value', aggregation: 'sum' }
      },
      result: result({
        command: 'HGETALL',
        reply: {
          kind: 'map',
          entries: [
            ['home', '1840'],
            ['pricing', '962'],
            ['docs', '1311'],
            ['blog', '574'],
            ['signup', '403']
          ].map(([page, count]) => [bulk(page as string), bulk(count as string)])
        },
        table: tableOf([
          ['home', '1840'],
          ['pricing', '962'],
          ['docs', '1311'],
          ['blog', '574'],
          ['signup', '403']
        ])
      })
    })
  ])
]);

/** A connection that does not save command results: the reply stayed off disk. */
export const REDIS_CONSOLE_NOT_SAVED = withResult(
  result({ command: 'HGETALL', rowsWithheld: true })
);

/** A reply of the text before the last edit: the Previous result badge. */
export const REDIS_CONSOLE_PREVIOUS = withResult(
  result({ command: 'GET', requestRevision: 2, reply: bulk('Hello from Redis') })
);

/** An error item of an EXEC array, as the server sent it. */
const errorItem = (text: string): RedisReplyJson => {
  const bytes = enc.encode(text);
  return {
    kind: 'error',
    bytes: { base64: btoa(String.fromCharCode(...bytes)), size: bytes.length }
  };
};

/** HSET of a field that existed: the server's count of new fields is 0. */
export const REDIS_CONSOLE_WRITE = withResult(
  result({
    command: 'HSET',
    commandClass: 'write',
    writeOutcome: 'committed',
    reply: integer('0')
  }),
  'HSET user:1 name Ada'
);

/** A block whose INCR failed: each reply, the notice and the badge. */
export const REDIS_CONSOLE_BLOCK_FAILED = withResult(
  result({
    command: 'MULTI',
    commandClass: 'write',
    writeOutcome: 'committed',
    reply: {
      kind: 'array',
      items: [
        { kind: 'simple', bytes: { base64: btoa('OK'), size: 2 } },
        errorItem('ERR value is not an integer or out of range'),
        integer('3')
      ]
    },
    notices: [
      { code: 'block-failed', text: 'At least one command in the block failed; the others ran.' }
    ]
  }),
  'MULTI\nSET visits:today 1\nINCR user:1:name\nRPUSH queue:emails a b c\nEXEC'
);

/** A write whose reply never came: it may have run, and it has no Retry. */
export const REDIS_CONSOLE_UNKNOWN = withResult(
  result({
    command: 'DEL',
    commandClass: 'write',
    status: 'unknown',
    writeOutcome: 'unknown',
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message:
        "Monghoul did not get the server's reply, so the command may have run. Check the keys before you run it again.",
      retryable: false
    }
  }),
  'DEL session:9f2c'
);
