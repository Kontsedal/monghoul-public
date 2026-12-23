/**
 * What `query:executed` reports a query DID.
 *
 * The second describe below drives the REAL proxy through three spellings that a substring scan of
 * the source text (`code.includes('.aggregate(')`) gets wrong. A test that only feeds `queryShape`
 * a hand-written array would pass whatever the proxy does.
 */
import { describe, expect, it } from 'bun:test';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import { queryShape } from '@sidecar/telemetry';

describe('queryShape', () => {
  it('reports the first method as the operation', () => {
    expect(queryShape(['find'])).toEqual({ operation: 'find', operation_count: 1 });
  });

  /**
   * A query tab almost always holds one statement, so the first method is the query. When it does
   * not, `operation_count` lets an analysis drop the rows where one name is a summary.
   */
  it('counts the others rather than hiding them', () => {
    expect(queryShape(['find', 'updateMany'])).toEqual({
      operation: 'find',
      operation_count: 2
    });
  });

  /**
   * A script that threw on connect, or only computed a value, touched no collection. `none` is
   * distinguishable from any real method name, while an `undefined` would be a silently missing
   * column in the payload.
   */
  it('says none when the query reached no collection', () => {
    expect(queryShape([])).toEqual({ operation: 'none', operation_count: 0 });
  });
});

/**
 * The three spellings a source-text scan gets wrong, run through the proxy.
 *
 * Each case states the source a user would type, performs the call that source makes, and
 * asserts what would be SENT. The verdict of the substring scan is written beside each one.
 */
describe('the spellings a source-text scan got wrong', () => {
  const fakeCursor = () => ({
    async toArray() {
      return [];
    }
  });

  const fakeDb = () =>
    ({
      collection() {
        return {
          find(_filter?: unknown, _options?: unknown) {
            return fakeCursor();
          },
          aggregate(_pipeline?: unknown) {
            return fakeCursor();
          },
          async insertOne(doc: unknown) {
            return doc;
          }
        };
      }
    }) as any;

  const sent = (run: (db: any) => void) => {
    const { proxy, getObservations } = createDbProxy(fakeDb());
    run(proxy);
    return queryShape(getObservations().operations);
  };

  /** Source: `// db.orders.aggregate([...])` then `db.orders.find({})`. Scan verdict: true. */
  it('does not count an aggregate that only appears in a comment', () => {
    const shape = sent((db) => db.collection('orders').find({}));
    expect(shape).toEqual({ operation: 'find', operation_count: 1 });
  });

  /** Source: `db.logs.insertOne({ note: 'run .aggregate( later' })`. Scan verdict: true. */
  it('does not count an aggregate inside a string literal', () => {
    const shape = sent((db) => db.collection('logs').insertOne({ note: 'run .aggregate( later' }));
    expect(shape).toEqual({ operation: 'insertOne', operation_count: 1 });
  });

  /**
   * Source: `const m = 'aggregate'; db.orders[m]([...])`.
   *
   * Scan verdict: FALSE. The source carries no `.aggregate(` anywhere, so the scan reports a plain
   * query for an aggregation. This direction loses data, and a text scan cannot fix it.
   */
  it('counts a method reached through a variable', () => {
    const method = 'aggregate';
    const shape = sent((db) => db.collection('orders')[method]([{ $match: {} }]));
    expect(shape).toEqual({ operation: 'aggregate', operation_count: 1 });
  });

  /** Two different methods in one script is what `operation_count` exists to disclose. */
  it('discloses a script that ran more than one operation', () => {
    const shape = sent((db) => {
      db.collection('orders').find({});
      db.collection('logs').insertOne({ a: 1 });
    });
    expect(shape).toEqual({ operation: 'find', operation_count: 2 });
  });

  /** The same method twice is one operation, not two. The array is deduped. */
  it('does not double-count the same method', () => {
    const shape = sent((db) => {
      db.collection('orders').find({});
      db.collection('events').find({});
    });
    expect(shape).toEqual({ operation: 'find', operation_count: 1 });
  });
});
