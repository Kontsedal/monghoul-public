/**
 * The load both showcase segments run, so the cluster monitor they cut on shows the same traffic.
 *
 * Segment 1 ends on a full-width monitor and segment 2 opens on it. If only segment 2 ran this,
 * segment 1 would end on a monitor reading 0 queries a second and segment 2 would open on 20: the
 * cut would show a jump in every number.
 */
import { MongoClient } from 'mongodb';
import { DEMO_URI } from '../../arrange';

/** Comfortably longer than either take, so the graphs are still moving at the last frame. */
const LOAD_MS = 260_000;

export type Load = { stop(): Promise<void> };

/**
 * Ordinary traffic against the demo cluster, so the monitor has something to report.
 *
 * Deliberately gentle — a handful of operations a second. The aim is a graph that moves, not a
 * benchmark: saturating the server would fill the monitor with numbers that say more about this
 * loop than about the feature.
 *
 * The connection is awaited before returning and a failure to connect THROWS. A replica set
 * mid-election refuses writes, and a container that has just started is always mid-election, so a
 * fire-and-forget loop produces a take full of zeros with no indication why.
 */
export async function startLoad(): Promise<Load> {
  const client = new MongoClient(DEMO_URI);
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
      // A varying gap rather than a fixed one, so the sparklines have a shape instead of a
      // straight line. A flat graph reads as a still image of a graph.
      const gap = 90 + Math.round(90 * Math.sin(n / 6));
      await new Promise((resolve) => setTimeout(resolve, gap));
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
