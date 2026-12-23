/**
 * The cluster monitor, against a real replica set, with real traffic moving through it.
 *
 * ## Why the replica set, and why the load
 *
 * The demo instance is a replica set of one member. It has no secondaries and no lag to report,
 * so filming it would show panels with nothing to say.
 *
 * So this scene uses the `mongodb-replica` service from `docker/docker-compose.test.yml`, and it runs a
 * light write loop of its own for the length of the take. Neither is a prop: the loop is an
 * ordinary client doing ordinary inserts and reads, which is exactly what the monitor is for
 * reading. A monitor filmed against an idle server, or opened before the first sample has landed,
 * shows a screen of zeros and proves nothing.
 *
 * ## Why it drops the sample interval to one second
 *
 * The monitor defaults to five, which is right for leaving open all afternoon and wrong for
 * thirty seconds of video: the sparklines gain a point every five seconds and nothing appears to
 * be happening. Clicking `1s` is a real control doing what it is for, and it is what makes the
 * graphs visibly move.
 *
 * FEATURES.md §12.
 */
import { MongoClient } from 'mongodb';
import { connectTo, listDatabases, REPLICA_URI } from '../arrange';
import { defineScene, encodeTreeId, menuItem, test } from '../scene';

/** How long the load generator keeps going. Comfortably longer than the take. */
const LOAD_MS = 120_000;

export default defineScene({
  id: 'cluster-monitor',
  description: 'Watch a live replica set — operations, connections and replication',
  server: 'replica',
  posterAtSec: 14,

  async arrange({ trpc }) {
    const connectionId = await connectTo(trpc, {
      name: 'Replica Set',
      uri: REPLICA_URI
    });
    // Started before the browser, so the first sample the monitor takes already has traffic in it.
    // Started before the database list too: the replica set holds only the system databases until
    // the load writes its own, and the sidebar then reads "All 3 databases are hidden by the filter".
    const load = await startLoad();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await listDatabases(trpc, connectionId);
    await trpc.uiState.updateExpandedTreeItems.mutate({
      items: [encodeTreeId('connection', connectionId)]
    });
    return { connectionId, load };
  },

  async act({ a, state }) {
    a.beat('open the connection menu');
    await a.click(test(`tree-node-${encodeTreeId('connection', state.connectionId)}`), {
      button: 'right'
    });
    await a.waitFor(test('context-menu'), { settle: 600 });

    a.beat('cluster monitor');
    await a.click(menuItem('cluster-monitor'));
    await a.waitFor(test('monitor-lifetime-totals'), { timeoutMs: 60_000, settle: 1600 });

    // The segment's LABEL, not its test id: a `SegmentedGroup` puts the id on a 1px `sr-only`
    // radio, so a click aimed at it lands beside the switch and the take can stay on 5s while
    // the caption says every second. `showcase/explore.ts` clicks it the same way.
    a.beat('sample every second');
    await a.click(`${test('monitor-interval-1s')} + label`);
    // The 1m trend window: at one sample a second, the default 5m window drew every line in the
    // last tenth of its chart for the whole take (site audit, 2026-11-09). The same label rule.
    await a.click('input[aria-label="1m"] + label');
    await a.read(6500);

    a.beat('operations, connections, cache — all live');
    await a.read(5000);

    a.beat('and the replica set itself');
    await a.scroll(test('monitor-lifetime-totals'), 620);
    await a.read(5000);

    // Ends back on the metrics rather than on the Operations tab, which was tried and cut: this
    // load is a stream of sub-millisecond inserts, so "currently running" is two rows with no
    // collection and no plan — an honest picture of a fast server and a poor last shot. The
    // feature deserves a video of its own with a deliberately slow query in it.
    a.beat('all of it, still moving');
    await a.scroll(test('monitor-lifetime-totals'), -620);
    await a.read(5000);
  },

  async cleanup(state) {
    await state.load.stop();
  }
});

/**
 * Ordinary traffic against the replica set, so the monitor has something to report.
 *
 * Deliberately gentle: a handful of operations a second. The aim is a graph that moves, not a
 * benchmark; saturating the server would fill the monitor with numbers that say more about this
 * loop than about the feature.
 *
 * The connection is awaited before returning, and a failure to connect THROWS. Writes fail during
 * an election, and a container that has just been started is always mid-election, so a loop that
 * swallowed its errors would film a take full of zeros with no reason given.
 */
async function startLoad(): Promise<{ stop(): Promise<void> }> {
  const client = new MongoClient(REPLICA_URI);
  await client.connect();
  const collection = client.db('monghoul_demo_load').collection('events');

  let running = true;
  const finished = (async () => {
    const startedAt = Date.now();
    let n = 0;
    while (running && Date.now() - startedAt < LOAD_MS) {
      n += 1;
      await collection
        .insertOne({ at: new Date(), kind: n % 3 === 0 ? 'click' : 'pageview', value: n % 97 })
        .catch(() => {});
      // A find with no index behind it, on purpose: it is what puts a number on "Docs scanned /
      // sec" and "Scan-to-return", which is the panel that tells a person something they did not
      // already know.
      await collection
        .find({ value: { $gt: 50 } })
        .limit(20)
        .toArray()
        .catch(() => []);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  })();

  return {
    stop: async () => {
      running = false;
      await finished.catch(() => {});
      await client
        .db('monghoul_demo_load')
        .dropDatabase()
        .catch(() => {});
      await client.close().catch(() => {});
    }
  };
}
