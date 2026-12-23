/**
 * MongoDB explain documents for the Explain scenes, in the shape real servers answer (measured on
 * 7.0's classic engine and 8.0's slot-based engine), scaled to the `shop` world. The plan model's
 * tests read the full captures (`tests/fixtures/mongodbExplains/`); these keep
 * only the fields the view reads. A stage's `executionTimeMillisEstimate` includes the stages under
 * it, so the times grow up the plan.
 */
import type { MockDocument } from './documents';

const run = (works: number, advanced: number) => ({
  works,
  advanced,
  needTime: Math.max(0, works - advanced - 1),
  needYield: 0,
  saveState: 5,
  restoreState: 5,
  isEOF: 1
});

const PLACED_AT_SCAN = {
  stage: 'IXSCAN',
  keyPattern: { placedAt: -1 },
  indexName: 'placedAt_-1',
  isMultiKey: false,
  direction: 'forward',
  indexBounds: { placedAt: ['[MaxKey, MinKey]'] }
};

const STATUS_SCAN = (bounds: string[]) => ({
  stage: 'IXSCAN',
  keyPattern: { status: 1 },
  indexName: 'status_1',
  isMultiKey: false,
  direction: 'forward',
  indexBounds: { status: bounds }
});

/** `find({status: {$ne: 'cancelled'}}).sort({placedAt: -1})` over `placedAt_-1`, one rejected. */
export const INDEXED_EXPLAIN: MockDocument = {
  explainVersion: '1',
  queryPlanner: {
    namespace: 'shop.orders',
    parsedQuery: { status: { $not: { $eq: 'cancelled' } } },
    winningPlan: {
      stage: 'FETCH',
      filter: { status: { $not: { $eq: 'cancelled' } } },
      inputStage: PLACED_AT_SCAN
    },
    rejectedPlans: [
      {
        stage: 'SORT',
        sortPattern: { placedAt: -1 },
        memLimit: 104_857_600,
        type: 'simple',
        inputStage: {
          stage: 'FETCH',
          inputStage: STATUS_SCAN(['[MinKey, "cancelled")', '("cancelled", MaxKey]'])
        }
      }
    ]
  },
  executionStats: {
    executionSuccess: true,
    nReturned: 4812,
    executionTimeMillis: 14,
    totalKeysExamined: 5120,
    totalDocsExamined: 5120,
    executionStages: {
      stage: 'FETCH',
      filter: { status: { $not: { $eq: 'cancelled' } } },
      nReturned: 4812,
      executionTimeMillisEstimate: 12,
      ...run(5121, 4812),
      docsExamined: 5120,
      inputStage: {
        ...PLACED_AT_SCAN,
        nReturned: 5120,
        executionTimeMillisEstimate: 4,
        ...run(5121, 5120),
        keysExamined: 5120,
        seeks: 1
      }
    }
  }
};

/**
 * `find({_id: {$gte: …}}).limit(100)` over `_id_`: LIMIT over FETCH over
 * IXSCAN, every stage at 0 ms, and the run under one millisecond.
 */
const ID_SCAN = {
  stage: 'IXSCAN',
  keyPattern: { _id: 1 },
  indexName: '_id_',
  isMultiKey: false,
  direction: 'forward',
  indexBounds: { _id: ["[ObjectId('665f00000000000000000000'), MaxKey]"] }
};
export const ID_LIMIT_EXPLAIN: MockDocument = {
  explainVersion: '1',
  queryPlanner: {
    namespace: 'shop.orders',
    parsedQuery: { _id: { $gte: '665f00000000000000000000' } },
    winningPlan: {
      stage: 'LIMIT',
      limitAmount: 100,
      inputStage: { stage: 'FETCH', inputStage: ID_SCAN }
    },
    rejectedPlans: []
  },
  executionStats: {
    executionSuccess: true,
    nReturned: 100,
    executionTimeMillis: 0,
    totalKeysExamined: 100,
    totalDocsExamined: 100,
    executionStages: {
      stage: 'LIMIT',
      nReturned: 100,
      executionTimeMillisEstimate: 0,
      ...run(101, 100),
      limitAmount: 100,
      inputStage: {
        stage: 'FETCH',
        nReturned: 100,
        executionTimeMillisEstimate: 0,
        ...run(100, 100),
        docsExamined: 100,
        inputStage: {
          ...ID_SCAN,
          nReturned: 100,
          executionTimeMillisEstimate: 0,
          ...run(100, 100),
          keysExamined: 100,
          seeks: 1
        }
      }
    }
  }
};

/** `find({status: 'refunded'})` with no index on `status`: 1.8 million read to return 40. */
export const COLLSCAN_EXPLAIN: MockDocument = {
  explainVersion: '1',
  queryPlanner: {
    namespace: 'shop.orders',
    parsedQuery: { status: { $eq: 'refunded' } },
    winningPlan: {
      stage: 'COLLSCAN',
      filter: { status: { $eq: 'refunded' } },
      direction: 'forward'
    },
    rejectedPlans: []
  },
  executionStats: {
    executionSuccess: true,
    nReturned: 40,
    executionTimeMillis: 2418,
    totalKeysExamined: 0,
    totalDocsExamined: 1_842_006,
    executionStages: {
      stage: 'COLLSCAN',
      filter: { status: { $eq: 'refunded' } },
      nReturned: 40,
      executionTimeMillisEstimate: 2390,
      ...run(1_842_008, 40),
      direction: 'forward',
      docsExamined: 1_842_006
    }
  }
};

/** `find({status: 'shipped'}).sort({total: -1})`: the index finds the orders, a SORT orders them. */
export const IN_MEMORY_SORT_EXPLAIN: MockDocument = {
  explainVersion: '1',
  queryPlanner: {
    namespace: 'shop.orders',
    parsedQuery: { status: { $eq: 'shipped' } },
    winningPlan: {
      stage: 'SORT',
      sortPattern: { total: -1 },
      memLimit: 104_857_600,
      type: 'simple',
      inputStage: { stage: 'FETCH', inputStage: STATUS_SCAN(['["shipped", "shipped"]']) }
    },
    rejectedPlans: []
  },
  executionStats: {
    executionSuccess: true,
    nReturned: 96_310,
    executionTimeMillis: 412,
    totalKeysExamined: 96_310,
    totalDocsExamined: 96_310,
    executionStages: {
      stage: 'SORT',
      nReturned: 96_310,
      executionTimeMillisEstimate: 398,
      ...run(192_622, 96_310),
      sortPattern: { total: -1 },
      memLimit: 104_857_600,
      type: 'simple',
      totalDataSizeSorted: 38_402_113,
      usedDisk: false,
      spills: 0,
      inputStage: {
        stage: 'FETCH',
        nReturned: 96_310,
        executionTimeMillisEstimate: 171,
        ...run(96_311, 96_310),
        docsExamined: 96_310,
        inputStage: {
          ...STATUS_SCAN(['["shipped", "shipped"]']),
          nReturned: 96_310,
          executionTimeMillisEstimate: 38,
          ...run(96_311, 96_310),
          keysExamined: 96_310,
          seeks: 1
        }
      }
    }
  }
};

const SHIPPED_SINCE = {
  $and: [{ status: { $eq: 'shipped' } }, { placedAt: { $gte: '2026-10-01' } }]
};

/** The two candidates of `find({status: 'shipped', placedAt: {$gte: …}})`, each as a trial ran it. */
const shippedByDate = (returned: number, examined: number, ms: number) => ({
  stage: 'FETCH',
  filter: { status: { $eq: 'shipped' } },
  nReturned: returned,
  executionTimeMillisEstimate: ms,
  ...run(examined + 1, returned),
  docsExamined: examined,
  inputStage: {
    ...PLACED_AT_SCAN,
    indexBounds: { placedAt: ['[new Date(9223372036854775807), new Date(1759276800000)]'] },
    nReturned: examined,
    executionTimeMillisEstimate: Math.max(0, ms - 2),
    ...run(examined + 1, examined),
    keysExamined: examined
  }
});
const shippedByStatus = (returned: number, examined: number, ms: number) => ({
  stage: 'FETCH',
  filter: { placedAt: { $gte: '2026-10-01' } },
  nReturned: returned,
  executionTimeMillisEstimate: ms,
  ...run(examined + 1, returned),
  docsExamined: examined,
  inputStage: {
    ...STATUS_SCAN(['["shipped", "shipped"]']),
    nReturned: examined,
    executionTimeMillisEstimate: Math.max(0, ms - 3),
    ...run(examined + 1, examined),
    keysExamined: examined
  }
});

/** `allPlansExecution`: the winner by date, and the trial of the plan by status it beat. */
export const REJECTED_PLANS_EXPLAIN: MockDocument = {
  explainVersion: '1',
  queryPlanner: {
    namespace: 'shop.orders',
    parsedQuery: SHIPPED_SINCE,
    winningPlan: {
      stage: 'FETCH',
      filter: { status: { $eq: 'shipped' } },
      inputStage: PLACED_AT_SCAN
    },
    rejectedPlans: [
      {
        stage: 'FETCH',
        filter: { placedAt: { $gte: '2026-10-01' } },
        inputStage: STATUS_SCAN(['["shipped", "shipped"]'])
      }
    ]
  },
  executionStats: {
    executionSuccess: true,
    nReturned: 2204,
    executionTimeMillis: 9,
    totalKeysExamined: 2611,
    totalDocsExamined: 2611,
    executionStages: shippedByDate(2204, 2611, 8),
    allPlansExecution: [
      {
        nReturned: 101,
        executionTimeMillisEstimate: 0,
        totalKeysExamined: 119,
        totalDocsExamined: 119,
        score: 1.8489,
        executionStages: shippedByDate(101, 119, 0)
      },
      {
        nReturned: 3,
        executionTimeMillisEstimate: 1,
        totalKeysExamined: 119,
        totalDocsExamined: 119,
        score: 1.0254,
        executionStages: shippedByStatus(3, 119, 1)
      }
    ]
  }
};

/** The same query with `queryPlanner`: the planner's choice, and nothing ran. */
export const QUERY_PLANNER_EXPLAIN: MockDocument = {
  explainVersion: '1',
  queryPlanner: REJECTED_PLANS_EXPLAIN['queryPlanner']
};

/**
 * An aggregate on the classic engine: the `$cursor`'s plan by `placedAt_-1`, a `$lookup` that
 * reads `customers` by `_id`, a `$group` that makes 12,400 orders into 240 regions, and a `$sort`
 * that holds its `$limit`.
 */
export const AGGREGATION_EXPLAIN: MockDocument = {
  explainVersion: '1',
  stages: [
    {
      $cursor: {
        queryPlanner: {
          namespace: 'shop.orders',
          parsedQuery: { placedAt: { $gte: '2026-01-01' } },
          winningPlan: {
            stage: 'PROJECTION_SIMPLE',
            transformBy: { customerId: 1, total: 1, _id: 0 },
            inputStage: { stage: 'FETCH', inputStage: PLACED_AT_SCAN }
          },
          rejectedPlans: []
        },
        executionStats: {
          executionSuccess: true,
          nReturned: 12_400,
          // The executor's elapsed time holds the stages that pull from it.
          executionTimeMillis: 712,
          totalKeysExamined: 12_400,
          totalDocsExamined: 12_400,
          executionStages: {
            stage: 'PROJECTION_SIMPLE',
            nReturned: 12_400,
            executionTimeMillisEstimate: 70,
            ...run(12_401, 12_400),
            transformBy: { customerId: 1, total: 1, _id: 0 },
            inputStage: {
              stage: 'FETCH',
              nReturned: 12_400,
              executionTimeMillisEstimate: 61,
              ...run(12_401, 12_400),
              docsExamined: 12_400,
              inputStage: {
                ...PLACED_AT_SCAN,
                indexBounds: {
                  placedAt: ['[new Date(9223372036854775807), new Date(1767225600000)]']
                },
                nReturned: 12_400,
                executionTimeMillisEstimate: 22,
                ...run(12_401, 12_400),
                keysExamined: 12_400
              }
            }
          }
        }
      },
      nReturned: 12_400,
      executionTimeMillisEstimate: 84
    },
    {
      $lookup: { from: 'customers', as: 'customer', localField: 'customerId', foreignField: '_id' },
      totalDocsExamined: 12_400,
      totalKeysExamined: 12_400,
      collectionScans: 0,
      indexesUsed: ['_id_'],
      nReturned: 12_400,
      executionTimeMillisEstimate: 486
    },
    {
      $group: {
        _id: '$customer.region',
        revenue: { $sum: '$total' },
        orders: { $sum: { $const: 1 } }
      },
      maxAccumulatorMemoryUsageBytes: { revenue: 17_280, orders: 17_280 },
      totalOutputDataSizeBytes: 61_440,
      usedDisk: false,
      spills: 0,
      nReturned: 240,
      executionTimeMillisEstimate: 604
    },
    {
      $sort: { sortKey: { revenue: -1 }, limit: 10 },
      totalDataSizeSortedBytesEstimate: 2_560,
      usedDisk: false,
      spills: 0,
      nReturned: 10,
      executionTimeMillisEstimate: 705
    }
  ]
};

/**
 * A `$lookup` with no index on the field it reads: the classic engine reports a collection scan of
 * `orders` for each customer, and `$group` then counts them.
 */
export const LOOKUP_SCAN_EXPLAIN: MockDocument = {
  explainVersion: '1',
  stages: [
    {
      $cursor: {
        queryPlanner: {
          namespace: 'shop.customers',
          parsedQuery: { tier: { $eq: 'gold' } },
          winningPlan: {
            stage: 'COLLSCAN',
            filter: { tier: { $eq: 'gold' } },
            direction: 'forward'
          },
          rejectedPlans: []
        },
        executionStats: {
          executionSuccess: true,
          nReturned: 420,
          // The executor's elapsed time holds the $lookup that pulls from it.
          executionTimeMillis: 96_452,
          totalKeysExamined: 0,
          totalDocsExamined: 3100,
          executionStages: {
            stage: 'COLLSCAN',
            filter: { tier: { $eq: 'gold' } },
            nReturned: 420,
            executionTimeMillisEstimate: 5,
            ...run(3102, 420),
            direction: 'forward',
            docsExamined: 3100
          }
        }
      },
      nReturned: 420,
      executionTimeMillisEstimate: 6
    },
    {
      $lookup: { from: 'orders', as: 'orders', localField: '_id', foreignField: 'customerId' },
      totalDocsExamined: 773_640_000,
      totalKeysExamined: 0,
      collectionScans: 420,
      indexesUsed: [],
      nReturned: 420,
      executionTimeMillisEstimate: 96_412
    },
    {
      $project: { name: true, orderCount: { $size: ['$orders'] } },
      nReturned: 420,
      executionTimeMillisEstimate: 96_440
    }
  ]
};

/** A sharded find on two shards, the shape MongoDB documents for `SHARD_MERGE`. */
export const SHARDED_EXPLAIN: MockDocument = {
  queryPlanner: {
    mongosPlannerVersion: 1,
    winningPlan: {
      stage: 'SHARD_MERGE',
      shards: ['shard01', 'shard02'].map((shardName, i) => ({
        shardName,
        connectionString: `${shardName}/db${i + 1}.shop.internal:27018`,
        namespace: 'shop.orders',
        explainVersion: '1',
        parsedQuery: { status: { $eq: 'refunded' } },
        winningPlan: {
          stage: 'SHARDING_FILTER',
          inputStage: {
            stage: 'COLLSCAN',
            filter: { status: { $eq: 'refunded' } },
            direction: 'forward'
          }
        },
        rejectedPlans: []
      }))
    }
  },
  executionStats: {
    nReturned: 40,
    executionTimeMillis: 610,
    totalKeysExamined: 0,
    totalDocsExamined: 1_842_006,
    executionStages: {
      stage: 'SHARD_MERGE',
      nReturned: 40,
      executionTimeMillis: 610,
      totalKeysExamined: 0,
      totalDocsExamined: 1_842_006,
      shards: [
        ['shard01', 22, 604, 590, 580],
        ['shard02', 18, 576, 560, 551]
      ].map(([shardName, returned, shardMs, filterMs, scanMs]) => ({
        shardName,
        executionSuccess: true,
        nReturned: returned,
        executionTimeMillis: shardMs,
        totalKeysExamined: 0,
        totalDocsExamined: 921_003,
        executionStages: {
          stage: 'SHARDING_FILTER',
          nReturned: returned,
          executionTimeMillisEstimate: filterMs,
          ...run(921_005, returned as number),
          chunkSkips: 0,
          inputStage: {
            stage: 'COLLSCAN',
            filter: { status: { $eq: 'refunded' } },
            nReturned: returned,
            executionTimeMillisEstimate: scanMs,
            ...run(921_005, returned as number),
            direction: 'forward',
            docsExamined: 921_003
          }
        }
      }))
    }
  },
  ok: 1
};

/** One shard's part of a sharded `$group`: the `$cursor` by `placedAt_-1`, then the group. */
const shardGroupPart = (host: string, read: number, groups: number, ms: [number, number]) => ({
  host,
  stages: [
    {
      $cursor: {
        queryPlanner: {
          namespace: 'shop.orders',
          winningPlan: {
            stage: 'PROJECTION_SIMPLE',
            transformBy: { status: 1, total: 1 },
            inputStage: {
              stage: 'SHARDING_FILTER',
              inputStage: { stage: 'FETCH', inputStage: PLACED_AT_SCAN }
            }
          },
          rejectedPlans: []
        },
        executionStats: {
          executionSuccess: true,
          nReturned: read,
          // The shard's elapsed time holds its $group.
          executionTimeMillis: ms[1] + 3,
          totalKeysExamined: read,
          totalDocsExamined: read,
          executionStages: {
            stage: 'PROJECTION_SIMPLE',
            nReturned: read,
            executionTimeMillisEstimate: ms[0],
            inputStage: {
              stage: 'SHARDING_FILTER',
              nReturned: read,
              executionTimeMillisEstimate: ms[0] - 4,
              chunkSkips: 0,
              inputStage: {
                stage: 'FETCH',
                nReturned: read,
                executionTimeMillisEstimate: ms[0] - 9,
                docsExamined: read,
                inputStage: {
                  ...PLACED_AT_SCAN,
                  nReturned: read,
                  executionTimeMillisEstimate: ms[0] - 30,
                  keysExamined: read
                }
              }
            }
          }
        }
      },
      nReturned: read,
      executionTimeMillisEstimate: ms[0]
    },
    {
      $group: { _id: '$status', revenue: { $sum: '$total' } },
      usedDisk: false,
      spills: 0,
      nReturned: groups,
      executionTimeMillisEstimate: ms[1]
    }
  ]
});

/**
 * A sharded `$group`, the shape a 7.0 cluster of two shards answered: the merger
 * part runs on mongos after the shards, and each shard runs its own `$cursor` and `$group`.
 */
export const SHARDED_AGGREGATE_EXPLAIN: MockDocument = {
  mergeType: 'mongos',
  splitPipeline: {
    shardsPart: [{ $group: { _id: '$status', revenue: { $sum: '$total' } } }],
    mergerPart: [
      { $mergeCursors: { nss: 'shop.orders', allowPartialResults: false } },
      { $group: { _id: '$$ROOT._id', revenue: { $sum: '$$ROOT.revenue' }, $doingMerge: true } },
      { $sort: { sortKey: { revenue: -1 } } }
    ]
  },
  shards: {
    shard01: shardGroupPart('db1.shop.internal:27018', 621_400, 5, [212, 268]),
    shard02: shardGroupPart('db2.shop.internal:27018', 598_100, 5, [205, 251])
  },
  ok: 1
};

/**
 * `find({status: 'Refunded'}).collation({locale: 'en', strength: 2})`: the collection scan of a
 * query with a collation, in the shape `find-collation-exec.8` captured. The command carries the
 * collation, so the index offer and Create index carry it too.
 */
export const COLLATED_EXPLAIN: MockDocument = {
  ...COLLSCAN_EXPLAIN,
  command: {
    find: 'orders',
    filter: { status: 'Refunded' },
    collation: { locale: 'en', strength: 2 },
    $db: 'shop'
  }
};
