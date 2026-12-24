/**
 * The Redis demo server.
 *
 * The container (`redis-demo` in `docker/docker-compose.demo.yml`) starts empty on a tmpfs, so this module
 * seeds it, over the app's own `RedisConnection`: a small shop in database 0 (a key of every type,
 * 200 users, 60 products, 40 sessions with TTLs, two leaderboards, an orders stream with two
 * groups, a JSON key, a vector set and a hash with a field TTL) and a page cache in database 1. Each
 * value is a function of its row number, so two seeds give the same keys; only the TTLs follow the
 * clock. The seed flushes databases 0 and 1 and no other, and the login is its only guard: the
 * `default` user is off, so another server on the port refuses the demo's password.
 *
 * `checkRedisDemo` reads the marker, one key of each type, the leaderboard and the stream, a live
 * session and `INFO keyspace`. A database the seed did not fill is reported, not flushed.
 */
import type { RedisEndpoint } from '../../../src/sidecar/providers/redis/client/redisConnection';
import { RedisConnection } from '../../../src/sidecar/providers/redis/client/redisConnection';
import type {
  RedisArgument,
  RedisReply
} from '../../../src/sidecar/providers/redis/client/redisReplies';
import { replyText } from '../../../src/sidecar/providers/redis/client/redisReplies';

export const REDIS_DEMO_PORT = 56399;

/** The admin of the demo server: the seed and the check log in as it. */
export const REDIS_DEMO_ENDPOINT: RedisEndpoint = {
  dialHost: '127.0.0.1',
  port: REDIS_DEMO_PORT,
  serverName: '127.0.0.1',
  tls: null,
  username: 'monghoul_demo',
  password: 'monghoul-demo'
};

/** The value of `demo:info`'s `seed_version` that this checkout's seed writes. */
export const REDIS_DEMO_SEED_VERSION = '2';

/** The keys of each database while the sessions live. */
export const REDIS_DEMO_KEYS = { 0: 327, 1: 1200 } as const;

/** One command of the seed, in the database it runs in. */
export interface RedisDemoCommand {
  database: 0 | 1;
  args: RedisArgument[];
}

/** The first 16 bytes of a PNG file: a value that is not UTF-8. */
const LOGO = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

const PLANS = ['free', 'pro', 'team'];
const COUNTRIES = ['DE', 'FR', 'IT', 'ES', 'PL', 'NL'];
/**
 * People's names for the user hashes, and product names for the products. Seed version 2: version
 * 1 wrote "User 7" and "user7@example.com", which the site's Redis video showed (2026-11-09).
 */
const FIRST_NAMES = [
  'Lena',
  'Jide',
  'Ana',
  'Marco',
  'Priya',
  'Tom',
  'Sofia',
  'Kenji',
  'Amara',
  'Lukas',
  'Chloe',
  'Omar'
];
const LAST_NAMES = [
  'Hartmann',
  'Okafor',
  'Silva',
  'Rossi',
  'Shah',
  'Becker',
  'Novak',
  'Tanaka',
  'Mensah',
  'Weber',
  'Martin',
  'Haddad',
  'Kowalski'
];
const PRODUCT_NAMES = [
  'Desk Lamp',
  'Notebook',
  'Kettle',
  'Backpack',
  'Headphones',
  'Mug',
  'Chair',
  'Monitor Arm',
  'Keyboard',
  'Plant Pot',
  'USB-C Hub',
  'Water Bottle'
];
const personName = (i: number) =>
  `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[i % LAST_NAMES.length]}`;
const emailOf = (i: number) => `${personName(i).toLowerCase().replace(' ', '.')}${i}@example.com`;
const SESSION_TTLS = [7_200, 86_400, 604_800, 2_592_000];
const CACHE_TTL = 7_776_000;
const STREAM_START = 1_761_955_200_000;

/** A session's token: `i` times an odd constant, mod 2^32, so the 40 tokens never repeat. */
export const sessionToken = (i: number) =>
  ((i * 2_654_435_761) >>> 0).toString(16).padStart(8, '0');

/** A stream entry's ID, `n` from 1. */
export const orderId = (n: number) => `${STREAM_START + (n - 1) * 60_000}-0`;

/** The global leaderboard's score of `player:i`: no two tie. */
export const globalScore = (i: number) => 100_000 - 977 * i + (i % 5);

const range = (count: number) => Array.from({ length: count }, (_, at) => at + 1);

/** Every command of the seed, in order, with no clock and no random number. */
export function redisDemoCommands(): RedisDemoCommand[] {
  const db0: RedisArgument[][] = [];
  const db1: RedisArgument[][] = [];

  db0.push(
    ['SET', 'config:app:name', 'Monghoul Shop'],
    ['SET', 'config:app:version', '2.0.0'],
    ['SET', 'counter:visits', '1284503'],
    ['SET', 'counter:signups', '4211'],
    ['SET', 'str:greeting', 'hello'],
    ['SET', 'str:unicode', 'Grüße 😀'],
    ['SET', 'blob:logo', LOGO],
    ['SET', 'flag:maintenance', '0']
  );
  for (const i of range(200)) {
    db0.push([
      'HSET',
      `user:${i}`,
      'name',
      personName(i),
      'email',
      emailOf(i),
      'plan',
      PLANS[i % 3] as string,
      'visits',
      String((i * 13) % 500),
      'country',
      COUNTRIES[i % 6] as string
    ]);
  }
  for (const i of range(60)) {
    db0.push([
      'HSET',
      `product:${i}`,
      'name',
      `${PRODUCT_NAMES[i % PRODUCT_NAMES.length]} ${String.fromCharCode(65 + Math.floor(i / PRODUCT_NAMES.length))}`,
      'price_cents',
      String(990 + i * 50),
      'stock',
      String((i * 7) % 90)
    ]);
  }
  for (const i of range(40)) {
    const key = `session:${sessionToken(i)}`;
    db0.push(
      [
        'HSET',
        key,
        'user_id',
        String((i % 200) + 1),
        'ip',
        `10.0.0.${i}`,
        'agent',
        i % 2 === 0 ? 'Firefox 132' : 'Chrome 130',
        'created_at',
        '2026-11-01T08:00:00Z',
        'cart_items',
        String(i % 5)
      ],
      ['EXPIRE', key, String(SESSION_TTLS[i % 4])]
    );
  }
  db0.push([
    'RPUSH',
    'queue:emails',
    ...range(30).map((i) => `{"to":"user${i}@example.com","template":"welcome"}`)
  ]);
  db0.push([
    'RPUSH',
    'queue:retry',
    ...range(5).map((i) => `{"to":"user${i * 7}@example.com","template":"receipt","tries":${i}}`)
  ]);
  for (const i of range(5)) {
    db0.push(['SADD', `tags:post:${i}`, 'redis', `topic-${i}`, i % 2 === 0 ? 'guide' : 'news']);
  }
  db0.push(['SADD', 'online:users', ...range(20).map((i) => `user:${i}`)]);
  db0.push([
    'ZADD',
    'leaderboard:global',
    ...range(100).flatMap((i) => [String(globalScore(i)), `player:${i}`])
  ]);
  db0.push([
    'ZADD',
    'leaderboard:weekly',
    ...range(30).flatMap((i) => [String(5_000 - 61 * i), `player:${i}`])
  ]);
  for (const n of range(40)) {
    db0.push([
      'XADD',
      'stream:orders',
      orderId(n),
      'order_id',
      String(1_000 + n),
      'customer',
      `user:${n}`,
      'total_cents',
      String(1_990 + n * 125),
      'status',
      n % 3 === 0 ? 'paid' : 'created'
    ]);
  }
  // billing: 15 read by two workers, 3 acked: 12 pending, 25 not read yet.
  db0.push(
    ['XGROUP', 'CREATE', 'stream:orders', 'billing', '0'],
    ['XREADGROUP', 'GROUP', 'billing', 'worker-1', 'COUNT', '10', 'STREAMS', 'stream:orders', '>'],
    ['XREADGROUP', 'GROUP', 'billing', 'worker-2', 'COUNT', '5', 'STREAMS', 'stream:orders', '>'],
    ['XACK', 'stream:orders', 'billing', orderId(1), orderId(2), orderId(3)],
    // shipping: every entry read and acked.
    ['XGROUP', 'CREATE', 'stream:orders', 'shipping', '0'],
    [
      'XREADGROUP',
      'GROUP',
      'shipping',
      'courier-1',
      'COUNT',
      '100',
      'STREAMS',
      'stream:orders',
      '>'
    ],
    ['XACK', 'stream:orders', 'shipping', ...range(40).map(orderId)]
  );
  db0.push(['PFADD', 'hll:visitors:2026-11-01', ...range(1_000).map((i) => `v${i}`)]);
  db0.push([
    'GEOADD',
    'geo:stores',
    '13.361389',
    '38.115556',
    'Palermo',
    '15.087269',
    '37.502669',
    'Catania',
    '12.496366',
    '41.902783',
    'Rome',
    '9.189982',
    '45.464204',
    'Milan',
    '14.268124',
    '40.851775',
    'Naples'
  ]);
  for (const bit of [0, 2, 4, 6, 9]) db0.push(['SETBIT', 'bits:flags', String(bit), '1']);
  db0.push(
    [
      'JSON.SET',
      'json:product:1',
      '$',
      '{"name":"Product 1","price_cents":1040,"tags":["new","sale"]}'
    ],
    [
      'JSON.SET',
      'json:settings',
      '$',
      '{"theme":"dark","max_upload":9007199254740993,"features":{"beta":true}}'
    ],
    ['VADD', 'vset:products', 'VALUES', '3', '0.1', '0.2', '0.3', 'product:1'],
    ['HSET', 'hashttl:features', 'beta', 'on', 'dark_mode', 'on'],
    ['HEXPIRE', 'hashttl:features', '604800', 'FIELDS', '1', 'dark_mode'],
    // The marker last: it says the whole seed ran.
    [
      'HSET',
      'demo:info',
      'seed_version',
      REDIS_DEMO_SEED_VERSION,
      'keys_db0',
      String(REDIS_DEMO_KEYS[0]),
      'keys_db1',
      String(REDIS_DEMO_KEYS[1])
    ]
  );

  for (const i of range(1_200)) {
    const body = `<html><body>page ${i}</body></html>`.padEnd(200, ' ');
    db1.push(['SET', `cache:page:${i}`, body, 'EX', String(CACHE_TTL)]);
  }

  return [
    ...db0.map((args) => ({ database: 0 as const, args })),
    ...db1.map((args) => ({ database: 1 as const, args }))
  ];
}

const nameOf = (args: readonly RedisArgument[]) => String(args[0]);

/** Throws on an error reply, with the command's name and the server's words, never its arguments. */
function expectOk(args: readonly RedisArgument[], reply: RedisReply | undefined): void {
  if (reply?.kind === 'error') {
    throw new Error(`The Redis demo seed failed at ${nameOf(args)}: ${replyText(reply)}`);
  }
}

/**
 * Flushes databases 0 and 1 and writes the seed, in pipelines of 500 commands. Never FLUSHALL, and
 * no other database.
 */
export async function seedRedisDemo(endpoint: RedisEndpoint = REDIS_DEMO_ENDPOINT): Promise<void> {
  const connection = await RedisConnection.open(endpoint, {
    connectTimeoutMs: 5_000,
    clientName: 'monghoul-demo-seed'
  });
  try {
    const commands = redisDemoCommands();
    for (const database of [0, 1] as const) {
      const own = commands.filter((command) => command.database === database).map((c) => c.args);
      // One connection: the SELECT holds for every page after it.
      const all: RedisArgument[][] = [['SELECT', String(database)], ['FLUSHDB'], ...own];
      for (let start = 0; start < all.length; start += 500) {
        const page = all.slice(start, start + 500);
        const replies = await connection.pipeline(page);
        for (const [at, args] of page.entries()) expectOk(args, replies[at]);
      }
    }
  } finally {
    connection.close();
  }
}

/** The connection lines a person types into the connection form. */
export function printRedisDemoLogins(): void {
  console.log(`Redis: 127.0.0.1:${REDIS_DEMO_PORT} (no TLS), databases 0 and 1`);
  console.log('  admin:  monghoul_demo / monghoul-demo');
  console.log('  reader: demo_reader / monghoul-demo-reader (reads only)');
}

/** One read of the check: the reply of `args` in `database`. */
export type RedisDemoSend = (database: number, args: RedisArgument[]) => Promise<RedisReply>;

/** The keys the check reads the type of, none with a TTL. */
const TYPE_FACTS: readonly [string, string][] = [
  ['str:greeting', 'string'],
  ['user:1', 'hash'],
  ['queue:emails', 'list'],
  ['online:users', 'set'],
  ['leaderboard:global', 'zset'],
  ['stream:orders', 'stream'],
  ['json:product:1', 'ReJSON-RL'],
  ['vset:products', 'vectorset']
];

const intOf = (reply: RedisReply) =>
  reply.kind === 'error' ? Number.NaN : Number(replyText(reply));

/**
 * Checks the demo server and prints what is wrong. Answers false when the server does not answer or
 * refuses the login, holds another seed or not all of it, or holds a database the seed did not
 * fill. A failure at any read is an answer, not a throw.
 */
export async function checkRedisDemo(
  endpoint: RedisEndpoint = REDIS_DEMO_ENDPOINT
): Promise<boolean> {
  const where = `${endpoint.dialHost}:${endpoint.port}`;
  let connection: RedisConnection | undefined;
  try {
    connection = await RedisConnection.open(endpoint, {
      connectTimeoutMs: 3_000,
      clientName: 'monghoul-demo-check'
    });
    const open = connection;
    return await checkRedisDemoWith(async (database, args) => {
      const [, reply] = await open.pipeline([['SELECT', String(database)], args]);
      return reply as RedisReply;
    }, where);
  } catch (error) {
    console.log(
      `❌ The Redis demo server on ${where} does not answer as the seed made it: ${messageOf(error)}`
    );
    console.log(
      '    `bun run demo:up` starts it, and `bun run demo:down && bun run demo:up` resets it.'
    );
    return false;
  } finally {
    connection?.close();
  }
}

/** The check over one `send`, so a test scripts the replies. */
export async function checkRedisDemoWith(
  send: RedisDemoSend,
  where = `127.0.0.1:${REDIS_DEMO_PORT}`
): Promise<boolean> {
  const marker = await send(0, ['HGET', 'demo:info', 'seed_version']);
  const version = marker.kind === 'bulk' ? replyText(marker) : null;
  if (version !== REDIS_DEMO_SEED_VERSION) {
    console.log(
      `❌ The Redis demo server holds seed version ${version ?? 'none'}, not ${REDIS_DEMO_SEED_VERSION}.`
    );
    console.log('    `bun run demo:down && bun run demo:up` starts it from this seed.');
    return false;
  }
  const lacks: string[] = [];
  for (const [key, type] of TYPE_FACTS) {
    const reply = await send(0, ['TYPE', key]);
    if (reply.kind === 'error' || replyText(reply) !== type) lacks.push(`${key} (${type})`);
  }
  if (intOf(await send(0, ['ZCARD', 'leaderboard:global'])) !== 100) {
    lacks.push('leaderboard:global (100 members)');
  }
  if (intOf(await send(0, ['XLEN', 'stream:orders'])) !== 40)
    lacks.push('stream:orders (40 entries)');
  const groups = await send(0, ['XINFO', 'GROUPS', 'stream:orders']);
  if (groups.kind !== 'array' || groups.items.length !== 2) lacks.push('stream:orders (2 groups)');
  if (intOf(await send(1, ['DBSIZE'])) !== REDIS_DEMO_KEYS[1]) {
    lacks.push(`db1 (${REDIS_DEMO_KEYS[1]} keys)`);
  }
  const sessions = await send(0, ['SCAN', '0', 'MATCH', 'session:*', 'COUNT', '1000']);
  const session =
    sessions.kind === 'array' && sessions.items[1]?.kind === 'array'
      ? sessions.items[1].items[0]
      : undefined;
  if (!session || intOf(await send(0, ['TTL', replyText(session)])) <= 0) {
    lacks.push('session:* (a key with a time to live)');
  }
  if (lacks.length > 0) {
    console.log(`❌ The Redis demo server on ${where} lacks: ${lacks.join(', ')}.`);
    console.log('    `bun run demo:seed` writes the seed again.');
    return false;
  }
  const keyspace = replyText(await send(0, ['INFO', 'keyspace']));
  const stray = [...keyspace.matchAll(/^db(\d+):/gm)]
    .map((match) => Number(match[1]))
    .filter((database) => database !== 0 && database !== 1);
  if (stray.length > 0) {
    console.log(`⚠️  ${stray.length} Redis database(s) were not filled by the seed:`);
    for (const database of stray) console.log(`    db${database}`);
    console.log('    `bun run demo:down && bun run demo:up` starts the server from the seed.');
    return false;
  }
  console.log('✅ The Redis demo server holds the seed (db0, db1).');
  return true;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
