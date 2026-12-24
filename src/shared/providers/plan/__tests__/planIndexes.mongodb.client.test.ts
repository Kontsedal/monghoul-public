/**
 * The index a MongoDB plan's findings offer: the ESR builder, over the Explain view's
 * `generateIndexSuggestions` cases. Each case reads the index off the plan model's findings, so
 * the reader, the builder and the rules are under test together.
 */

import { collatedIndexName } from '@shared/providers/mongodb/collatedIndexName';
import {
  explainFixture,
  findExplain,
  firstKeys,
  indexActionsOf,
  mongodbModel
} from '@tests/helpers/client/mongodbFixtures';
import { describe, expect, it } from 'vitest';

/** `find({region: …}).sort({createdAt: 1})` over a `region_1` scan with these bounds. */
const sortOverIndexScan = (indexBounds: Record<string, unknown>) =>
  findExplain(
    {
      stage: 'SORT',
      sortPattern: { createdAt: 1 },
      inputStage: {
        stage: 'FETCH',
        inputStage: { stage: 'IXSCAN', indexName: 'region_1', indexBounds }
      }
    },
    'testdb.sales'
  );

/** An aggregate of a COLLSCAN `$cursor` over `orders` and the stages after it. */
const aggregate = (stages: Array<Record<string, unknown>>) => ({
  explainVersion: '1',
  stages: [
    {
      $cursor: {
        queryPlanner: {
          namespace: 'testdb.orders',
          winningPlan: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } },
          rejectedPlans: []
        },
        executionStats: {
          nReturned: 500,
          totalDocsExamined: 10000,
          totalKeysExamined: 0,
          executionTimeMillis: 40,
          executionStages: { stage: 'COLLSCAN', filter: { status: { $eq: 'active' } } }
        }
      }
    },
    ...stages
  ]
});

describe('the index a collection scan or a blocking sort offers', () => {
  it('offers an index on the equality a real collection scan filters by', () => {
    const [action] = indexActionsOf(mongodbModel('find-collscan-exec.7'));
    expect(action).toEqual({
      kind: 'ddl',
      label: 'Copy index',
      sql: `db.collection('sales').createIndex({"note":1})`,
      // The query's collation is the simple one, which the server knows.
      createIndex: { collection: 'sales', keys: { note: 1 }, effectiveCollation: { known: true } }
    });
  });

  it('puts the sort after the equality, as the real in-memory sort reads', () => {
    const keys = indexActionsOf(mongodbModel('find-sort-exec.7'))[0]?.createIndex?.keys;
    expect(Object.keys(keys ?? {})).toEqual(['note', 'createdAt']);
    expect(keys?.['createdAt']).toBe(-1);
  });

  it('offers nothing for a plan that reads an index and sorts nothing', () => {
    expect(indexActionsOf(mongodbModel('find-ixscan-limit-exec.7'))).toEqual([]);
    expect(indexActionsOf(mongodbModel('find-ixscan-exec.8'))).toEqual([]);
  });

  it('keeps the predicates the chosen index absorbed into its bounds, by category', () => {
    expect(firstKeys(sortOverIndexScan({ region: ['["eu", "eu"]'] }))).toEqual({
      region: 1,
      createdAt: 1
    });
    // A range bound goes after the sort: Equality, Sort, Range.
    expect(Object.keys(firstKeys(sortOverIndexScan({ region: ['["a", "z")'] })) ?? {})).toEqual([
      'createdAt',
      'region'
    ]);
    // A full key is no predicate; a one-sided range is one.
    expect(firstKeys(sortOverIndexScan({ region: ['[MinKey, MaxKey]'] }))).toEqual({
      createdAt: 1
    });
    expect(firstKeys(sortOverIndexScan({ region: ['[MinKey, 10]'] }))).toEqual({
      createdAt: 1,
      region: 1
    });
    // An `$in` of many intervals is neither.
    expect(firstKeys(sortOverIndexScan({ region: ['["eu", "eu"]', '["us", "us"]'] }))).toEqual({
      createdAt: 1
    });
  });

  it('rebuilds the full ESR order from a compound index that absorbed both predicates', () => {
    const keys = firstKeys(
      findExplain(
        {
          stage: 'SORT',
          sortPattern: { createdAt: 1 },
          inputStage: {
            stage: 'FETCH',
            inputStage: {
              stage: 'IXSCAN',
              indexName: 'region_1_amount_1',
              indexBounds: { region: ['["eu", "eu"]'], amount: ['(10, inf.0]'] }
            }
          }
        },
        'testdb.sales'
      )
    );
    // The key order is the index's order in the command, so it is checked as a sequence.
    expect(Object.keys(keys ?? {})).toEqual(['region', 'createdAt', 'amount']);
  });

  it('ignores index bounds when the plan has more than one scan', () => {
    const keys = firstKeys(
      findExplain({
        stage: 'SORT',
        sortPattern: { createdAt: 1 },
        inputStage: {
          stage: 'OR',
          inputStages: [
            { stage: 'IXSCAN', indexName: 'region_1', indexBounds: { region: ['["eu", "eu"]'] } },
            { stage: 'IXSCAN', indexName: 'flag_1', indexBounds: { flag: ['[true, true]'] } }
          ]
        }
      })
    );
    expect(keys).toEqual({ createdAt: 1 });
  });

  it('offers no bare {_id: 1}, and keeps an _id sort after the filter', () => {
    const idSort = (filter?: Record<string, unknown>) =>
      findExplain({
        stage: 'SORT',
        sortPattern: { _id: 1 },
        inputStage: { stage: 'COLLSCAN', ...(filter ? { filter } : {}) }
      });
    expect(indexActionsOf(mongodbModel(idSort()))).toEqual([]);
    expect(Object.keys(firstKeys(idSort({ status: { $eq: 'active' } })) ?? {})).toEqual([
      'status',
      '_id'
    ]);
  });

  it('keeps an explicit _id tie-break of a compound sort: the server adds none', () => {
    // MongoDB 8.0: find({note: 'x'}).sort({createdAt: -1, _id: 1}).
    const keys = firstKeys(explainFixture('find-sort-id-exec.8'));
    expect(Object.keys(keys ?? {})).toEqual(['note', 'createdAt', '_id']);
    expect(keys).toEqual({ note: 1, createdAt: -1, _id: 1 });
  });

  it('carries the typed collation into the command and compares the expanded one', () => {
    // MongoDB 8.0: find({note: 'X'}).collation({locale: 'en', strength: 2}). The explain's
    // queryPlanner.collation holds every field the server filled in.
    const [action] = indexActionsOf(mongodbModel('find-collation-exec.8'));
    const proposal = action?.createIndex;
    // The command's own collation, so its name is the one Create index derives from the same
    // typed collation: one collation, one name.
    expect(proposal?.collation).toEqual({ locale: 'en', strength: 2 });
    expect(proposal?.name).toBe(collatedIndexName({ note: 1 }, { locale: 'en', strength: 2 }));
    expect(action?.sql).toBe(
      `db.collection('sales').createIndex({"note":1}, ${JSON.stringify({ name: proposal?.name, collation: proposal?.collation })})`
    );
    // The coverage check reads the server's expansion.
    expect(proposal?.effectiveCollation?.known).toBe(true);
    expect(proposal?.effectiveCollation?.value).toMatchObject({
      locale: 'en',
      strength: 2,
      caseFirst: 'off',
      maxVariable: 'punct',
      normalization: false
    });
  });

  it('names two collations that differ in one field apart', () => {
    const en2 = { locale: 'en', strength: 2, numericOrdering: false };
    const numeric = { ...en2, numericOrdering: true };
    expect(collatedIndexName({ status: 1 }, en2)).not.toBe(
      collatedIndexName({ status: 1 }, numeric)
    );
    expect(collatedIndexName({ status: 1 }, en2)).toBe(
      collatedIndexName({ status: 1 }, { ...en2 })
    );
    expect(collatedIndexName({ status: 1 }, { locale: 'simple' })).toBe('status_1_simple');
  });

  it('keeps an explicit simple collation on a collection with a French default', () => {
    // MongoDB 8.0: frOrders was made with {locale: 'fr'}; the query asks for {locale: 'simple'}.
    const [action] = indexActionsOf(mongodbModel('find-simple-on-fr-exec.8'));
    expect(action?.createIndex).toMatchObject({
      collection: 'frOrders',
      keys: { status: 1 },
      collation: { locale: 'simple' },
      name: 'status_1_simple',
      effectiveCollation: { known: true }
    });
    expect(action?.createIndex?.effectiveCollation?.value).toBeUndefined();
    expect(action?.sql).toContain('"collation":{"locale":"simple"}');
  });

  it("reads a sharded find's collation from its shards' entries", () => {
    // MongoDB 8.0.15, two shards: sales defaults to {locale: 'en', strength: 2} and has a
    // simple {note: 1}. Each shard's entry under winningPlan.shards carries the collation.
    const doc = explainFixture('find-sharded-collation-exec.8');
    const [action] = indexActionsOf(mongodbModel(doc));
    expect(action?.createIndex?.effectiveCollation).toMatchObject({
      known: true,
      value: { locale: 'en', strength: 2, maxVariable: 'punct' }
    });
    // Two shards that disagree: the collation is unknown, and no index counts as covering.
    const shards = (
      doc['queryPlanner'] as { winningPlan: { shards: Array<Record<string, unknown>> } }
    ).winningPlan.shards;
    const one = shards[1] as Record<string, unknown>;
    const { collation: _gone, ...rest } = one;
    const torn = {
      ...doc,
      queryPlanner: {
        ...(doc['queryPlanner'] as object),
        winningPlan: {
          ...(doc['queryPlanner'] as { winningPlan: object }).winningPlan,
          shards: [shards[0], rest]
        }
      }
    };
    const [unknown] = indexActionsOf(mongodbModel(torn));
    expect(unknown?.createIndex?.effectiveCollation).toEqual({ known: false });
  });

  it("gives every offer on another collection the operation's collation, simple too", () => {
    // MongoDB 8.0.15, each foreign collection with {name: 1} under its own default. The foreign
    // reads scanned in every case: the operation's collation, not the default, applies.
    const onCustomers = (name: string, into: string) =>
      indexActionsOf(mongodbModel(name)).find((each) => each.createIndex?.collection === into)
        ?.createIndex;
    // A simple aggregate into a French collection: simple, with no need of the target's list.
    expect(onCustomers('agg-lookup-simple-into-fr-exec.8', 'frCustomers')).toMatchObject({
      collation: { locale: 'simple' },
      name: 'name_1_simple'
    });
    expect(onCustomers('agg-unionwith-simple-into-fr-exec.8', 'frCustomers')).toMatchObject({
      collation: { locale: 'simple' },
      name: 'name_1_simple'
    });
    // A French aggregate's $unionWith into a simple collection: French.
    expect(
      onCustomers('agg-unionwith-fr-into-simple-exec.8', 'customers')?.collation
    ).toMatchObject({ locale: 'fr', strength: 3 });
  });

  it("gives a $lookup's foreign offer the aggregate's collation", () => {
    // MongoDB 8.0: an aggregate on frOrders (French default) looks up customers (simple default,
    // with {name: 1}). The server scanned customers 40 times: name_1 has the simple collation.
    const action = indexActionsOf(mongodbModel('agg-lookup-fr-into-simple-exec.8')).find(
      (each) => each.createIndex?.collection === 'customers'
    );
    expect(action?.createIndex?.collation).toMatchObject({ locale: 'fr', strength: 3 });
    expect(action?.createIndex?.name).toMatch(/^name_1_fr_3_[0-9a-z]{4}$/);
  });

  it('offers no compound index of two fields the plan says hold arrays', () => {
    const arrays = (multiKeyPaths: Record<string, string[]>) =>
      findExplain({
        stage: 'SORT',
        sortPattern: { sizes: 1 },
        inputStage: {
          stage: 'FETCH',
          inputStage: {
            stage: 'IXSCAN',
            indexName: 'tags_1',
            keyPattern: { tags: 1 },
            isMultiKey: true,
            multiKeyPaths,
            indexBounds: { tags: ['["t1", "t1"]'] }
          }
        }
      });
    // tags holds arrays, and sizes too: the server refuses {tags: 1, sizes: 1}.
    const both = arrays({ tags: ['tags'] });
    const known = findExplain({
      stage: 'SORT',
      sortPattern: { sizes: 1 },
      inputStage: {
        stage: 'AND_SORTED',
        inputStages: [
          { stage: 'IXSCAN', keyPattern: { tags: 1 }, multiKeyPaths: { tags: ['tags'] } },
          { stage: 'IXSCAN', keyPattern: { sizes: 1 }, multiKeyPaths: { sizes: ['sizes'] } }
        ]
      },
      filter: { tags: { $eq: 't1' } }
    });
    expect(indexActionsOf(mongodbModel(known))).toEqual([]);
    // Only tags is known: the candidate says what it cannot check.
    const [action] = indexActionsOf(mongodbModel(both));
    expect(action?.createIndex?.keys).toEqual({ tags: 1, sizes: 1 });
    expect(action?.note).toBe(
      'MongoDB cannot build this index when two of its fields hold arrays in the same document.'
    );
    // A field the plan says holds no array leaves no doubt.
    const single = arrays({ tags: [] });
    expect(indexActionsOf(mongodbModel(single))[0]?.note).toBeUndefined();
    // `_id` never holds an array, so an `_id` sort key leaves no doubt (old S3).
    const idSort = findExplain({
      stage: 'SORT',
      sortPattern: { _id: 1 },
      inputStage: { stage: 'COLLSCAN', filter: { a: { $eq: 1 } } }
    });
    expect(indexActionsOf(mongodbModel(idSort))[0]?.createIndex?.keys).toEqual({ a: 1, _id: 1 });
    expect(indexActionsOf(mongodbModel(idSort))[0]?.note).toBeUndefined();
  });

  it('reads $and, a dotted path, a bare value, and $in, $regex and $exists as ranges', () => {
    const filtered = (filter: Record<string, unknown>) =>
      firstKeys(findExplain({ stage: 'COLLSCAN', filter }));
    expect(
      Object.keys(filtered({ $and: [{ status: { $eq: 'active' } }, { age: { $gt: 18 } }] }) ?? {})
    ).toEqual(['status', 'age']);
    expect(filtered({ 'address.city': { $eq: 'NYC' } })).toEqual({ 'address.city': 1 });
    expect(filtered({ name: 'Alice' })).toEqual({ name: 1 });
    expect(
      Object.keys(
        filtered({
          tags: { $in: ['a', 'b'] },
          name: { $regex: '^Al' },
          deleted: { $exists: false }
        }) ?? {}
      )
    ).toEqual(['tags', 'name', 'deleted']);
  });
});

describe('the index of an aggregate', () => {
  it('offers no base-collection index for a $sort after $unionWith', () => {
    expect(
      firstKeys(
        aggregate([
          { $unionWith: 'archive', nReturned: 900, executionTimeMillisEstimate: 45 },
          { $sort: { sortKey: { amount: -1 } }, nReturned: 900, executionTimeMillisEstimate: 47 }
        ])
      )
    ).toEqual({ status: 1 });
  });

  it('ignores a $sort after $group or $project, and keeps one before any transform', () => {
    expect(
      firstKeys(
        aggregate([
          { $group: { _id: '$status' }, nReturned: 20, executionTimeMillisEstimate: 50 },
          { $sort: { sortKey: { _id: 1 } }, nReturned: 20, executionTimeMillisEstimate: 51 }
        ])
      )
    ).toEqual({ status: 1 });
    expect(
      firstKeys(
        aggregate([
          { $project: { score: 1 }, nReturned: 500, executionTimeMillisEstimate: 45 },
          { $sort: { sortKey: { score: -1 } }, nReturned: 500, executionTimeMillisEstimate: 47 }
        ])
      )
    ).toEqual({ status: 1 });
    expect(
      firstKeys(
        aggregate([
          {
            $sort: { sortKey: { createdAt: -1 } },
            nReturned: 500,
            executionTimeMillisEstimate: 50
          },
          { $group: { _id: '$status' }, nReturned: 20, executionTimeMillisEstimate: 55 }
        ])
      )
    ).toEqual({ status: 1, createdAt: -1 });
  });

  it('offers no index for a SORT of groups that the slot-based engine ran', () => {
    // MongoDB 8.0 runs `$group` then `$sort` in the plan: the SORT sorts the groups' fields.
    const keys = indexActionsOf(mongodbModel('agg-group-sort-limit-exec.8')).map(
      (action) => action.createIndex?.keys
    );
    expect(keys).toEqual([]);
  });

  it("offers the $lookup's foreign field, on the collection it reads", () => {
    const [action] = indexActionsOf(mongodbModel('agg-lookup-exec.7'));
    expect(action?.createIndex).toMatchObject({ collection: 'orders', keys: { saleId: 1 } });
    // MongoDB 8.0 runs the join in the plan as EQ_LOOKUP.
    const [joined] = indexActionsOf(mongodbModel('agg-lookup-exec.8'));
    expect(joined?.createIndex).toMatchObject({ collection: 'orders', keys: { saleId: 1 } });
  });
});
