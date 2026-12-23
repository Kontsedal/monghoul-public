/**
 * Loses the reply of every write through it. Development only: no build ships it.
 *
 * PostgreSQL: it starts the commit-drop proxy on 127.0.0.1:54098 in front of the PostgreSQL demo
 * server (54099). A connection profile on port 54098, with TLS Disable, then shows what an unknown
 * commit looks like: the server commits, the app hears nothing, the result says "Write outcome
 * unknown", and the write's receipt keeps that outcome after a restart.
 *
 * ClickHouse (`--clickhouse`): it starts the proxy on 127.0.0.1:58098 in front of the ClickHouse
 * demo server (58099). Every write through it runs on the server, and its answer is lost, so a
 * query, a grid apply, a tree action and an import each end as "unknown".
 *
 * Usage: bun run demo:commit-drop   or   bun run demo:commit-drop -- --clickhouse
 * (after `bun run demo:up`)
 */
import { clickhouseWriteWatcher, startCommitDropProxy } from '../lib/fixtures/commitDropProxy';

const clickhouse = process.argv.includes('--clickhouse');
const DEMO = { host: '127.0.0.1', port: clickhouse ? 58099 : 54099 };
const LISTEN_PORT = clickhouse ? 58098 : 54098;

const proxy = await startCommitDropProxy(
  DEMO,
  LISTEN_PORT,
  () => true,
  clickhouse ? clickhouseWriteWatcher : undefined
).catch((error: unknown) => {
  console.log(`❌ The proxy could not listen on 127.0.0.1:${LISTEN_PORT}: ${String(error)}`);
  process.exit(1);
});

console.log(`The commit-drop proxy listens on 127.0.0.1:${proxy.port}, in front of the demo.`);
if (clickhouse) {
  console.log(
    `Connect a ClickHouse profile to 127.0.0.1:${proxy.port}, no TLS, as demo_writer / monghoul-demo-writer.`
  );
  console.log('Every write runs on the server and its answer is lost, so each ends as "unknown".');
} else {
  console.log(
    `Connect to 127.0.0.1:${proxy.port}, database shop, TLS Disable, as demo_writer / monghoul-demo-writer.`
  );
  console.log('Every COMMIT reply through it is lost, so each write ends as "unknown".');
}
console.log('Press Ctrl+C to stop it.');

const stop = async () => {
  await proxy.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
