/**
 * The Redis key browser workspaces: a `keys` tab of the `Sessions`
 * profile's db0, as `redisTabs.open` makes one, and the scan's answers. A restored tab scans
 * nothing, so a scene clicks Scan for its keys.
 */
import type { RedisKeyFact, RedisScanPage } from '../../src/shared/providers/redis/redisCatalog';
import type { RedisInspectorRead } from '../../src/shared/providers/redis/redisInspector';
import type { RedisTab } from '../../src/shared/providers/redis/redisTab';
import { SESSIONS_REDIS_ID } from './redisCatalog';
import { panel, workspace } from './workspace';

/** The db0 keys tab, with `patch` over it. */
const redisKeysTab = (patch: Partial<RedisTab> = {}): RedisTab => ({
  id: 'tab-redis-keys',
  type: 'redis',
  title: 'db0 keys',
  order: 0,
  active: true,
  connectionId: SESSIONS_REDIS_ID,
  providerId: 'redis',
  database: '0',
  view: 'keys',
  keys: { pattern: '*', listMode: 'list' },
  ...patch
});

export const REDIS_KEYS = workspace([panel('panel-main', [redisKeysTab()])]);

/** The keys tab saved with a module's type, which the filter bar shows under Other. */
export const REDIS_KEYS_OTHER_TYPE = workspace([
  panel('panel-main', [
    redisKeysTab({ keys: { pattern: 'bloom:*', typeFilter: 'MBbloom--', listMode: 'list' } })
  ])
]);

/**
 * The seed's keys of db0, as a shop's cache holds them. The first twelve are the cases the
 * inspector scenes open; the rest give the folders of the grouped view more than one key each.
 */
const KEYS = [
  'session:42',
  'session:43',
  'session:44',
  'user:1',
  'user:2',
  'user:1:orders',
  'cart:7',
  'rate:login:10.0.0.7',
  'queue:emails',
  'leaderboard:weekly',
  'feature-flags',
  'config:app',
  'session:47',
  'session:51',
  'user:3',
  'user:7',
  'cart:12',
  'cart:19',
  'product:118',
  'product:204',
  'product:311',
  'queue:invoices',
  'rate:api:checkout',
  'leaderboard:monthly'
];

/** One Scan action's answer: the seed's keys of db0, and a binary key; the cursor goes on. */
export const REDIS_SCAN_PAGE: RedisScanPage = {
  providerId: 'redis',
  database: 0,
  keys: [
    ...KEYS.map((key) => btoa(key)),
    btoa(String.fromCharCode(0x63, 0x61, 0x63, 0x68, 0x65, 0x3a, 0xff, 0xfe))
  ],
  cursor: '1536',
  ended: 'keys',
  calls: 3,
  elapsedMs: 12
};

/** Each seed key's type and TTL, by its text; `session:44` expired, `rate:` refused. */
const FACTS: Record<string, Omit<RedisKeyFact, 'key'>> = {
  'session:42': { state: 'ok', type: 'hash', pttl: '1792000' },
  'session:43': { state: 'ok', type: 'hash', pttl: '86000' },
  'session:44': { state: 'gone' },
  'user:1': { state: 'ok', type: 'hash', pttl: '-1' },
  'user:2': { state: 'ok', type: 'hash', pttl: '-1' },
  'user:1:orders': { state: 'ok', type: 'list', pttl: '-1' },
  'cart:7': { state: 'ok', type: 'hash', pttl: '3542000000' },
  'rate:login:10.0.0.7': { state: 'denied' },
  'queue:emails': { state: 'ok', type: 'list', pttl: '-1' },
  'leaderboard:weekly': { state: 'ok', type: 'zset', pttl: '-1' },
  'feature-flags': { state: 'ok', type: 'set', pttl: '-1' },
  'config:app': { state: 'ok', type: 'ReJSON-RL', pttl: '-1' },
  'str:json': { state: 'ok', type: 'string', pttl: '-1' },
  'session:47': { state: 'ok', type: 'hash', pttl: '1544000' },
  'session:51': { state: 'ok', type: 'hash', pttl: '612000' },
  'user:3': { state: 'ok', type: 'hash', pttl: '-1' },
  'user:7': { state: 'ok', type: 'hash', pttl: '-1' },
  'cart:12': { state: 'ok', type: 'hash', pttl: '2210000000' },
  'cart:19': { state: 'ok', type: 'hash', pttl: '960000000' },
  'product:118': { state: 'ok', type: 'string', pttl: '300000' },
  'product:204': { state: 'ok', type: 'string', pttl: '244000' },
  'product:311': { state: 'ok', type: 'string', pttl: '58000' },
  'queue:invoices': { state: 'ok', type: 'list', pttl: '-1' },
  'rate:api:checkout': { state: 'ok', type: 'string', pttl: '41000' },
  'leaderboard:monthly': { state: 'ok', type: 'zset', pttl: '-1' }
};

/** The size command of each type, for the inspector's read with `sizes`. */
const SIZE_COMMANDS: Record<string, string> = {
  hash: 'HLEN',
  list: 'LLEN',
  set: 'SCARD',
  zset: 'ZCARD',
  stream: 'XLEN'
};

/**
 * `providerCatalog.redisKeyFacts`: the facts of the keys asked, a stream for any other. A read
 * with `sizes` adds the encoding, the size and the memory of a key that is there.
 */
export function redisKeyFactsFrom(input: { keys: string[]; sizes?: boolean }): {
  facts: RedisKeyFact[];
} {
  return {
    facts: input.keys.map((key) => {
      let text = '';
      try {
        text = atob(key);
      } catch {}
      const fact: RedisKeyFact = {
        key,
        ...(FACTS[text] ?? { state: 'ok', type: 'stream', pttl: '-1' })
      };
      const command = SIZE_COMMANDS[fact.type ?? ''];
      if (!input.sizes || fact.state !== 'ok' || !command) return fact;
      return {
        ...fact,
        encoding: 'listpack',
        size: { command, count: String(text.length * 3) },
        memory: String(text.length * 96)
      };
    })
  };
}

/** The time of every inspector answer in a scene, so a shot never moves. */
const READ_AT = 1_793_500_000_000;

type Cell =
  | string
  | null
  | { kind: 'bytes'; hex: string; originalBytes: number }
  | {
      kind: 'truncated';
      prefix: string;
      originalBytes: number;
    };

/** A Redis table of `columns` (name, category) and `rows`, with its completeness. */
function tableOf(columns: [string, 'text' | 'integer' | 'float'][], rows: Cell[][]) {
  const cut = rows.some((row) =>
    row.some(
      (cell) =>
        typeof cell === 'object' &&
        cell !== null &&
        (cell.kind === 'truncated' || cell.hex.length < cell.originalBytes * 2)
    )
  );
  return {
    kind: 'tabular' as const,
    columns: columns.map(([name, category], ordinal) => ({
      id: `c${ordinal}`,
      ordinal,
      name,
      typeName: category === 'text' ? 'bulk' : category === 'float' ? 'double' : 'integer',
      format: 'redis-text',
      category
    })),
    rows,
    completeness: {
      rowsComplete: true,
      valuesComplete: !cut,
      reason: cut ? ('value-limit' as const) : ('complete' as const),
      continuation: null,
      rerunRequired: false
    }
  };
}

/** The size of each table key of the mock world, as its pages hold it. */
const TABLE_SIZES: Record<string, string> = {
  'session:42': '6',
  'session:43': '1',
  'user:2': '3',
  'cart:7': '3',
  'queue:emails': '6',
  'leaderboard:weekly': '5',
  'feature-flags': '3'
};

/**
 * The table pages of the inspector: `session:42` a hash with field TTLs over two pages,
 * the second with a field the first had, a value that is not UTF-8 and one cut at 1 MiB;
 * `user:2` a hash on a server with no field TTLs; `cart:7` a hash that expires in 40 days;
 * `queue:emails` a list; `leaderboard:weekly` a sorted set with a 17-digit score; `feature-flags`
 * a set.
 */
function tablePage(text: string, facts: RedisKeyFact, cursor: string): RedisInspectorRead | null {
  const count = TABLE_SIZES[text];
  const fact: RedisKeyFact =
    count && facts.size ? { ...facts, size: { command: facts.size.command, count } } : facts;
  const page = (
    table: ReturnType<typeof tableOf>,
    unit: 'fields' | 'items' | 'members',
    next: string | null,
    extra?: { fieldTtls: 'read' | 'unavailable' | 'denied' }
  ): RedisInspectorRead => ({
    state: 'ok',
    fact,
    value: { shape: 'table', table, ...(extra ? { extra } : {}) },
    page: {
      cursor,
      next,
      unit,
      kept: table.rows.length,
      cut: table.completeness.valuesComplete ? null : 'values'
    },
    observedAt: READ_AT
  });
  const hashColumns: [string, 'text' | 'integer'][] = [
    ['field', 'text'],
    ['value', 'text'],
    ['ttl', 'integer']
  ];
  if (text === 'session:42') {
    return cursor === '0'
      ? page(
          tableOf(hashColumns, [
            ['token', 'f3a9c27e81d44b0c', '1792000'],
            ['user', '7', null],
            ['agent', 'Mozilla/5.0 (X11; Linux x86_64)', null],
            ['flags', 'beta,new-checkout', '86000']
          ]),
          'fields',
          '17',
          { fieldTtls: 'read' }
        )
      : // The second page's field TTLs were denied: its rows show Not read.
        page(
          tableOf(hashColumns.slice(0, 2), [
            ['user', '7'],
            ['avatar', { kind: 'bytes', hex: '89504e470d0a1a0a', originalBytes: 8 }],
            [
              'history',
              {
                kind: 'truncated',
                prefix: '[{"at":"2026-10-30","page":"/cart"}',
                originalBytes: 2_400_000
              }
            ]
          ]),
          'fields',
          null,
          { fieldTtls: 'denied' }
        );
  }
  if (text === 'session:43') {
    // A first page with a next one: Load more meets the key as a string (the Changed scene).
    return page(tableOf(hashColumns, [['token', 'f9e8d7', null]]), 'fields', '17', {
      fieldTtls: 'read'
    });
  }
  if (text === 'user:2') {
    return page(
      tableOf(
        [
          ['field', 'text'],
          ['value', 'text']
        ],
        [
          ['name', 'Grace'],
          ['email', 'grace@example.com'],
          ['visits', '12']
        ]
      ),
      'fields',
      null,
      { fieldTtls: 'unavailable' }
    );
  }
  // A cart that expires in 40 days, as the scene `Inspector Expires` shows.
  if (text === 'cart:7') {
    return page(
      tableOf(hashColumns, [
        ['sku:A-1', '2', null],
        ['sku:B-9', '1', null],
        ['coupon', 'AUTUMN10', null]
      ]),
      'fields',
      null,
      { fieldTtls: 'read' }
    );
  }
  if (text === 'queue:emails') {
    return page(
      tableOf(
        [
          ['index', 'integer'],
          ['value', 'text']
        ],
        Array.from({ length: 6 }, (_, i) => [String(i), `{"to":"user${i + 1}@example.com"}`])
      ),
      'items',
      null
    );
  }
  if (text === 'leaderboard:weekly') {
    return page(
      tableOf(
        [
          ['rank', 'integer'],
          ['member', 'text'],
          ['score', 'float']
        ],
        [
          ['0', 'bottom', '-inf'],
          ['1', 'ada', '0.1'],
          ['2', 'grace', '1.5'],
          ['3', 'linus', '12345678901234568'],
          ['4', 'top', 'inf']
        ]
      ),
      'members',
      null
    );
  }
  if (text === 'feature-flags') {
    return page(
      tableOf([['member', 'text']], [['new-ui'], ['beta-search'], ['dark-mode']]),
      'members',
      null
    );
  }
  return null;
}

/** A bulk reply of `text`. */
const bulkOf = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { kind: 'bulk' as const, bytes: { base64: btoa(binary), size: bytes.length } };
};

/**
 * The shop's app settings as a JSON document, with a number past 2^53 (the build ID) for the JSON
 * scenes, as the name `config:app` promises.
 */
const SETTINGS_JSON =
  '{"checkout":{"provider":"stripe","currency":"EUR","maxItems":50},"shipping":{"carriers":["dhl","ups"],"freeOver":49},"features":{"newSearch":true,"giftWrap":false},"buildId":12345678901234567890,"maintenance":null}';

/**
 * The JSON, stream and other values of the inspector: `config:app` a JSON document,
 * `json:big` one over 1 MiB with its top-level keys and a path read, `cache:\xff\xfe` a stream
 * with groups and consumers, `bloom:seen` a Bloom filter, and `str:json` a string that holds JSON.
 */
function valuePage(
  text: string,
  input: { key: string; cursor: string; path?: string },
  fact: RedisKeyFact
): RedisInspectorRead | null {
  const ok = (
    value: Extract<RedisInspectorRead, { state: 'ok' }>['value'],
    unit: 'bytes' | 'items' | 'entries' = 'bytes',
    kept = 0
  ): RedisInspectorRead => ({
    state: 'ok',
    fact,
    value,
    page: { cursor: input.cursor, next: null, unit, kept, cut: null },
    observedAt: READ_AT
  });
  if (text === 'config:app') {
    return ok(
      {
        shape: 'reply',
        reply: bulkOf(SETTINGS_JSON),
        extra: { jsonType: 'object', memory: '212' }
      },
      'bytes',
      SETTINGS_JSON.length
    );
  }
  if (text === 'json:big') {
    const jsonFact: RedisKeyFact = {
      key: fact.key,
      state: 'ok',
      type: 'ReJSON-RL',
      pttl: '-1',
      encoding: 'raw',
      memory: '4718592'
    };
    if (input.path) {
      return {
        ...ok({
          shape: 'reply',
          reply: bulkOf('[{"sku":"A-1","qty":2}]'),
          extra: { jsonType: 'object', memory: '4718592' }
        }),
        fact: jsonFact
      };
    }
    return {
      ...ok(
        {
          shape: 'table',
          table: tableOf([['key', 'text']], [['orders'], ['customers'], ['catalog'], ['meta']]),
          extra: { jsonType: 'object', memory: '4718592' }
        },
        'items',
        4
      ),
      fact: jsonFact
    };
  }
  if (text === 'str:json') {
    return {
      ...ok({ shape: 'reply', reply: bulkOf(SETTINGS_JSON) }, 'bytes', SETTINGS_JSON.length),
      fact: {
        ...fact,
        // As a string page has them: a value over 44 bytes is `raw`, and its memory is its size
        // and the key's 48 bytes of overhead.
        encoding: 'raw',
        size: { command: 'STRLEN', count: String(SETTINGS_JSON.length) },
        memory: String(SETTINGS_JSON.length + 48)
      }
    };
  }
  if (text === 'bloom:seen') {
    return {
      ...ok({ shape: 'none', infoCommand: 'BF.INFO' }, 'items'),
      fact: {
        key: fact.key,
        state: 'ok',
        type: 'MBbloom--',
        pttl: '-1',
        encoding: 'raw',
        memory: '3016'
      }
    };
  }
  if (fact.type === 'stream') {
    fact = { ...fact, size: { command: 'XLEN', count: '3' } };
    const entries = tableOf(
      [
        ['id', 'text'],
        ['kind', 'text'],
        ['order', 'text']
      ],
      [
        ['1-1', 'created', '7'],
        ['1-2', 'paid', '7'],
        ['1-3', 'shipped', null]
      ]
    );
    return ok(
      {
        shape: 'table',
        table: entries,
        extra: {
          info: {
            kind: 'map',
            entries: [
              [bulkOf('length'), { kind: 'integer', text: '3' }],
              [bulkOf('last-generated-id'), bulkOf('1-3')],
              [bulkOf('groups'), { kind: 'integer', text: '2' }]
            ]
          },
          groups: tableOf(
            [
              ['group', 'text'],
              ['consumers', 'integer'],
              ['pending', 'integer'],
              ['last-delivered-id', 'text'],
              ['entries-read', 'integer'],
              ['lag', 'integer']
            ],
            [
              ['billing', '1', '2', '1-2', '2', '1'],
              ['shipping', '0', '0', '0-0', '0', null]
            ]
          ),
          consumers: tableOf(
            [
              ['group', 'text'],
              ['consumer', 'text'],
              ['pending', 'integer'],
              ['idle', 'integer']
            ],
            [['billing', 'worker-1', '2', '1500']]
          ),
          groupsState: 'read',
          consumersState: 'read',
          groupsCut: false
        }
      },
      'entries',
      3
    );
  }
  return null;
}

/** The string keys Go to key reads in the string scenes, as their bytes. */
const STRINGS: Record<string, Uint8Array> = {
  greeting: new TextEncoder().encode(
    'Hello, Ada!\n\tYour order 7 ships today.\nPath: C:\\data\\orders\n\u00c9t\u00e9 \u{1f600}'
  ),
  'blob:bin': Uint8Array.from([
    0xff,
    0xfe,
    0x00,
    ...new TextEncoder().encode('bytes'),
    0x1b,
    0x5b,
    0x33,
    0x31,
    0x6d,
    0x0d,
    0x80,
    0x41
  ]),
  'str:long': new TextEncoder().encode(
    Array.from({ length: 120 }, (_, i) => `line ${i + 1}: the quick brown fox jumps`).join('\n')
  ),
  // A one-time code that expires 1.5 s after its read: the countdown reaches zero.
  'otp:9': new TextEncoder().encode('482913')
};

/** The PTTL of a string key; the others have none. */
const STRING_PTTL: Record<string, string> = { 'otp:9': '1500' };

/** A string's page from `cursor`: 4 KiB of `str:long` a page, the others whole. */
function stringPage(input: { key: string; cursor: string }, text: string): RedisInspectorRead {
  const bytes = STRINGS[text] as Uint8Array;
  const long = text === 'str:long';
  const start = Number(input.cursor);
  const page = bytes.subarray(start, long ? start + 4096 : bytes.length);
  const binary = text === 'blob:bin';
  let binaryText = '';
  for (const byte of page) binaryText += String.fromCharCode(byte);
  return {
    state: 'ok',
    fact: {
      key: input.key,
      state: 'ok',
      type: 'string',
      pttl: STRING_PTTL[text] ?? '-1',
      encoding: binary ? 'embstr' : 'raw',
      size: { command: 'STRLEN', count: String(bytes.length) },
      memory: String(bytes.length + (long ? 4152 : 48))
    },
    value: {
      shape: 'reply',
      reply: { kind: 'bulk', bytes: { base64: btoa(binaryText), size: page.length } }
    },
    page: {
      cursor: input.cursor,
      next: long && start + page.length < bytes.length ? String(start + page.length) : null,
      unit: 'bytes',
      kept: page.length,
      cut: null
    },
    observedAt: READ_AT
  };
}

/**
 * `redisInspector.read`: the key's sized facts and a page of its value. Go to
 * key of `broken:key` answers the server's error and of `blob:huge` a value too large to read;
 * Load more of `session:43` meets a key that became a string; `greeting`, `blob:bin` and
 * `str:long` are strings.
 */
export function redisInspectorReadFrom(input: {
  key: string;
  cursor: string;
  expect?: string;
  path?: string;
}): RedisInspectorRead {
  let text = '';
  try {
    text = atob(input.key);
  } catch {}
  if (text === 'broken:key') {
    return {
      state: 'error',
      fact: { key: input.key, state: 'ok', type: 'hash', pttl: '-1' },
      error: 'ERR the value of this key does not parse',
      observedAt: READ_AT
    };
  }
  if (STRINGS[text]) return stringPage(input, text);
  if (text === 'blob:huge') {
    return {
      state: 'too-large',
      fact: {
        key: input.key,
        state: 'ok',
        type: 'string',
        pttl: '-1',
        encoding: 'raw',
        size: { command: 'STRLEN', count: '734003200' },
        memory: '734003256'
      },
      observedAt: READ_AT
    };
  }
  const [fact] = redisKeyFactsFrom({ keys: [input.key], sizes: true }).facts as [RedisKeyFact];
  if (fact.state === 'gone') return { state: 'gone', fact, observedAt: READ_AT };
  if (fact.state === 'denied') {
    return {
      state: 'denied',
      fact,
      error:
        "NOPERM User monghoul_scoped has no permissions to access the 'rate:login:10.0.0.7' key",
      observedAt: READ_AT
    };
  }
  if (input.expect !== undefined && text === 'session:43') {
    return {
      state: 'changed',
      was: input.expect,
      fact: {
        ...fact,
        type: 'string',
        encoding: 'embstr',
        size: { command: 'STRLEN', count: '24' },
        memory: '72'
      },
      observedAt: READ_AT
    };
  }
  const table = tablePage(text, fact, input.cursor);
  if (table) return table;
  const other = valuePage(text, input, fact);
  if (other) return other;
  return {
    state: 'ok',
    fact,
    value: { shape: 'none', infoCommand: null },
    page: { cursor: input.cursor, next: null, unit: 'items', kept: 0, cut: null },
    observedAt: READ_AT
  };
}
