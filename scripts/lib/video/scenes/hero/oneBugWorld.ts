/**
 * The world of the `hero-film-one-bug` take: one outage, told by four demo servers.
 *
 * An hour before the take, the worker that marks orders as paid could not log in to MongoDB for 16
 * minutes. So for 38 orders PostgreSQL holds a captured payment, Redis holds a `mark-order-paid`
 * job that failed, ClickHouse holds that job's failure, and MongoDB still says `pending`. SH-24805
 * is the last one. The 12 orders after it went through.
 *
 * The public seeds hold none of this. `plantOneBug` adds it before a take and `clearOneBug` takes
 * it away: a schema, a database and keys of its own, and the changed orders as they were. The orders
 * are saved to a file first, so a take that was killed is put right by the next one.
 * `bun run demo:up` also brings everything back.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EJSON } from 'bson';
import { type Document, MongoClient } from 'mongodb';
import pg from 'pg';
import { RedisConnection } from '../../../../../src/sidecar/providers/redis/client/redisConnection';
import type { RedisArgument } from '../../../../../src/sidecar/providers/redis/client/redisReplies';
import { DEMO_TARGET } from '../../../demoSeeds/clickhouseDemo';
import { POSTGRESQL_DEMO_URL } from '../../../demoSeeds/postgresqlDemo';
import { REDIS_DEMO_ENDPOINT } from '../../../demoSeeds/redisDemo';
import { DEMO_URI } from '../../arrange';

/** The order in the support message, and the last one of the outage. */
export const ORDER = 'SH-24805';
export const STUCK = 38;
const FIRST = 24805 - STUCK + 1;
/** The orders after the outage, up to the newest one of the seed. */
const LATER = 12;
/** The number of the first order the outage hit. */
export const FIRST_ORDER = `SH-${FIRST}`;
/** Outside the checkout: every checkout on a machine shares one set of demo servers. */
const SAVED = join(tmpdir(), 'monghoul-one-bug-orders.json');

const MINUTE = 60_000;
const OUTAGE = 16 * MINUTE;
const JOB_ERROR = 'MongoServerError: Authentication failed.';

const pad = (n: number) => `SH-${n}`;
const iso = (ms: number) => new Date(ms).toISOString();
const sql = (ms: number) => iso(ms).slice(0, 19).replace('T', ' ');

type FilmOrder = { orderNumber: string; amount: number; method: string; createdMs: number };

/**
 * When an order was made. Orders come faster in the middle of the outage, so its chart is a hill
 * and not a block. `last` is the time of the last order the outage hit.
 */
function createdAt(index: number, last: number): number {
  if (index >= STUCK) return last + (index - STUCK + 1) * 4.6 * MINUTE;
  const t = index / (STUCK - 1);
  const eased = t + 0.13 * Math.sin(2 * Math.PI * t);
  return Math.round((last - OUTAGE * (1 - eased)) / 1000) * 1000;
}

async function withOrders<T>(work: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(DEMO_URI);
  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.close().catch(() => {});
  }
}

async function plantOrders(last: number): Promise<FilmOrder[]> {
  await restoreOrders();
  return withOrders(async (client) => {
    const orders = client.db('shop').collection('orders');
    const numbers = Array.from({ length: STUCK + LATER }, (_, i) => pad(FIRST + i));
    const found = await orders
      .find({ orderNumber: { $in: numbers } })
      .sort({ orderNumber: 1 })
      .toArray();
    if (found.length !== numbers.length) {
      throw new Error(
        `shop.orders holds ${found.length} of ${numbers.length} orders. \`bun run demo:seed\``
      );
    }
    const saved: SavedOrder[] = found.map((order, index) => ({
      order,
      plantedAt: new Date(createdAt(index, last))
    }));
    // Renamed into place, so a take killed here cannot leave half a file.
    writeFileSync(`${SAVED}.part`, EJSON.stringify(saved, { relaxed: false }), 'utf8');
    renameSync(`${SAVED}.part`, SAVED);

    const planted: FilmOrder[] = [];
    for (const [index, order] of found.entries()) {
      const createdMs = createdAt(index, last);
      const at = new Date(createdMs);
      await orders.updateOne(
        { _id: order._id },
        {
          $set: { status: index < STUCK ? 'pending' : 'confirmed', createdAt: at, updatedAt: at },
          // PostgreSQL holds when it was paid, so the order has no second answer to that.
          $unset: { 'payment.paidAt': '' }
        }
      );
      planted.push({
        orderNumber: String(order['orderNumber']),
        amount: Number(order['total']),
        method: String((order['payment'] as Document)['method']),
        createdMs
      });
    }
    return planted;
  });
}

/** An order as it was, and the time the take gave it. */
type SavedOrder = { order: Document; plantedAt: Date };

/** Only an order that still has the take's time: a seed since then has put its own back. */
async function restoreOrders(): Promise<void> {
  if (!existsSync(SAVED)) return;
  const saved = EJSON.parse(readFileSync(SAVED, 'utf8')) as SavedOrder[];
  await withOrders(async (client) => {
    const orders = client.db('shop').collection('orders');
    for (const { order, plantedAt } of saved) {
      await orders.replaceOne({ _id: order['_id'], createdAt: plantedAt }, order);
    }
  });
  rmSync(SAVED, { force: true });
}

async function onPostgresql(work: (client: pg.Client) => Promise<unknown>): Promise<void> {
  const client = new pg.Client({ connectionString: POSTGRESQL_DEMO_URL });
  try {
    await client.connect();
    await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

const DROP_PAYMENTS = 'DROP SCHEMA IF EXISTS billing CASCADE';

async function plantPayments(planted: FilmOrder[]): Promise<void> {
  await onPostgresql(async (client) => {
    await client.query(DROP_PAYMENTS);
    await client.query('CREATE SCHEMA billing');
    await client.query(`CREATE TABLE billing.payments (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      order_number text NOT NULL UNIQUE,
      amount numeric(12, 2) NOT NULL,
      method text NOT NULL,
      status text NOT NULL,
      captured_at timestamptz
    )`);
    for (const order of planted) {
      await client.query(
        `INSERT INTO billing.payments (order_number, amount, method, status, captured_at)
         VALUES ($1, $2, $3, 'captured', $4)`,
        [order.orderNumber, order.amount, order.method, iso(order.createdMs + 21_000)]
      );
    }
  });
}

async function onRedis(commands: RedisArgument[][]): Promise<void> {
  const connection = await RedisConnection.open(REDIS_DEMO_ENDPOINT, {
    connectTimeoutMs: 5_000,
    clientName: 'monghoul-film'
  });
  try {
    for (const reply of await connection.pipeline(commands)) {
      if (reply.kind === 'error') throw new Error('a Redis command of the film failed');
    }
  } finally {
    connection.close();
  }
}

const jobKey = (orderNumber: string) => `job:mark-order-paid:${orderNumber}`;

function plantJobs(stuck: FilmOrder[]): Promise<void> {
  return onRedis(
    stuck.map((order) => [
      ...['HSET', jobKey(order.orderNumber), 'order', order.orderNumber],
      ...['state', 'failed', 'attempts', '5', 'last_error', JOB_ERROR],
      ...['failed_at', iso(order.createdMs + 52_000)]
    ])
  );
}

async function onClickhouse(statement: string): Promise<void> {
  const response = await fetch(`${DEMO_TARGET.url}/`, {
    method: 'POST',
    body: statement,
    headers: {
      'X-ClickHouse-User': DEMO_TARGET.user,
      'X-ClickHouse-Key': DEMO_TARGET.password
    },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error((await response.text()).trim().split('\n')[0]);
}

async function plantEvents(planted: FilmOrder[], last: number): Promise<void> {
  await onClickhouse('DROP DATABASE IF EXISTS ops');
  await onClickhouse('CREATE DATABASE ops');
  await onClickhouse(`CREATE TABLE ops.job_events (
    ts DateTime('UTC'),
    job LowCardinality(String),
    order_number String,
    result LowCardinality(String),
    error String
  ) ENGINE = MergeTree ORDER BY (job, ts)`);
  // The day before the outage, when the same job worked.
  await onClickhouse(`INSERT INTO ops.job_events
    SELECT toDateTime('${sql(last - OUTAGE - 2 * MINUTE)}', 'UTC') - number * 97, 'mark-order-paid',
      concat('SH-', toString(${FIRST - 1} - number)), 'ok', '' FROM numbers(1200)`);
  const rows = planted.map((order, index) => {
    const end = index < STUCK ? `'failed', '${JOB_ERROR}'` : `'ok', ''`;
    return `('${sql(order.createdMs + 52_000)}', 'mark-order-paid', '${order.orderNumber}', ${end})`;
  });
  await onClickhouse(`INSERT INTO ops.job_events VALUES ${rows.join(', ')}`);
}

/** Plants everything, or leaves the servers as they were. */
export async function plantOneBug(): Promise<void> {
  // The app shows how long ago a date was, so the outage is placed by the clock of the take.
  const last = Math.floor(Date.now() / 1000) * 1000 - 62 * MINUTE;
  try {
    const planted = await plantOrders(last);
    await Promise.all([
      plantPayments(planted),
      plantJobs(planted.slice(0, STUCK)),
      plantEvents(planted, last)
    ]);
  } catch (error) {
    await clearOneBug().catch(() => {});
    throw error;
  }
}

export async function clearOneBug(): Promise<void> {
  const keys = Array.from({ length: STUCK }, (_, i) => jobKey(pad(FIRST + i)));
  await Promise.all([
    restoreOrders(),
    onPostgresql((client) => client.query(DROP_PAYMENTS)),
    onRedis([['DEL', ...keys]]),
    onClickhouse('DROP DATABASE IF EXISTS ops')
  ]);
}
