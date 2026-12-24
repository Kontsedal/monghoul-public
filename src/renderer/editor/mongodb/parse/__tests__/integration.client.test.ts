/**
 * Integration tests for real-world MongoDB query completion scenarios.
 * Tests the full flow: code text → AST parse → prior stage extraction →
 * field accumulation → autocomplete context.
 */

import { analyzeQuery } from '@renderer/editor/mongodb/parse/analyzeQuery';
import {
  computeFieldPathsPerStage,
  extractPriorStagesFromCode,
  extractStageOutputFields
} from '@renderer/editor/mongodb/parse/stageFields';
import type { DbSchema } from '@renderer/editor/mongodb/parse/types';
import { extractUserVariables } from '@renderer/editor/mongodb/parse/variableExtractor';
import { describe, expect, it } from 'vitest';

const SCHEMAS: DbSchema[] = [
  {
    collectionName: 'orders',
    schema: {
      fields: [
        { name: '_id', types: ['ObjectId'], count: 1000 },
        { name: 'customerId', types: ['ObjectId'], count: 1000 },
        {
          name: 'status',
          types: ['string'],
          count: 1000,
          enumValues: ['pending', 'shipped', 'delivered']
        },
        { name: 'total', types: ['number'], count: 1000 },
        { name: 'date', types: ['Date'], count: 1000 },
        {
          name: 'items',
          types: ['array'],
          count: 1000,
          nested: [
            { name: 'sku', types: ['string'], count: 5000 },
            { name: 'qty', types: ['number'], count: 5000 },
            { name: 'price', types: ['number'], count: 5000 }
          ]
        }
      ],
      sampleSize: 1000,
      analyzedAt: '2024-01-01'
    }
  },
  {
    collectionName: 'customers',
    schema: {
      fields: [
        { name: '_id', types: ['ObjectId'], count: 500 },
        { name: 'name', types: ['string'], count: 500 },
        { name: 'email', types: ['string'], count: 500 },
        {
          name: 'address',
          types: ['object'],
          count: 500,
          nested: [
            { name: 'street', types: ['string'], count: 500 },
            { name: 'city', types: ['string'], count: 500 },
            { name: 'zip', types: ['string'], count: 500 }
          ]
        },
        { name: 'tier', types: ['string'], count: 500, enumValues: ['bronze', 'silver', 'gold'] }
      ],
      sampleSize: 500,
      analyzedAt: '2024-01-01'
    }
  },
  {
    collectionName: 'products',
    schema: {
      fields: [
        { name: '_id', types: ['ObjectId'], count: 200 },
        { name: 'name', types: ['string'], count: 200 },
        { name: 'price', types: ['number'], count: 200 },
        {
          name: 'category',
          types: ['string'],
          count: 200,
          enumValues: ['electronics', 'clothing', 'food']
        },
        { name: 'tags', types: ['array'], count: 200 }
      ],
      sampleSize: 200,
      analyzedAt: '2024-01-01'
    }
  },
  {
    collectionName: 'employees',
    schema: {
      fields: [
        { name: '_id', types: ['ObjectId'], count: 100 },
        { name: 'name', types: ['string'], count: 100 },
        { name: 'managerId', types: ['ObjectId'], count: 100 },
        { name: 'department', types: ['string'], count: 100 }
      ],
      sampleSize: 100,
      analyzedAt: '2024-01-01'
    }
  }
];

const baseOrderFields = [
  '_id',
  'customerId',
  'status',
  'total',
  'date',
  'items',
  'items.sku',
  'items.qty',
  'items.price'
];

// Computes the fields available after all given stages have run.
function fieldsAfterStages(
  stages: { operator: string; body: string }[],
  baseFields: string[],
  schemas?: DbSchema[]
): string[] {
  const enabled = stages.map((s) => ({ ...s, enabled: true }));
  // A pass-through stage at the end: its input is the output of the real stages.
  enabled.push({ operator: '$match', body: '{}', enabled: true });
  const perStage = computeFieldPathsPerStage(enabled, baseFields, schemas);
  return perStage[perStage.length - 1] ?? [];
}

describe('Simple query context detection', () => {
  it('find with filter — query context', () => {
    const text = 'db.collection("orders").find({ status: ';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('query');
    expect(r.context.method).toBe('find');
    expect(r.context.collectionName).toBe('orders');
    expect(r.context.inObject).toBe(true);
  });

  it('find second argument — options context, with the projection one key in', () => {
    const text = 'db.collection("orders").find({ status: "active" }, { ';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('options');
    expect(r.context.argIndex).toBe(1);
  });

  it('updateOne — first arg is query, second is update', () => {
    const text = 'db.collection("orders").updateOne({ _id: id }, { $set: { status: ';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('update');
    expect(r.context.argIndex).toBe(1);
  });

  it('insertOne — insert context', () => {
    const text = 'db.collection("orders").insertOne({ ';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('insert');
  });

  it('deleteMany — query context', () => {
    const text = 'db.collection("orders").deleteMany({ status: ';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('query');
  });

  it('distinct — first arg is fieldName', () => {
    const text = 'db.collection("orders").distinct("';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('fieldName');
  });

  it('getCollection works like collection', () => {
    const text = 'db.getCollection("orders").find({ ';
    const r = analyzeQuery(text, text.length);
    expect(r.context.type).toBe('query');
    expect(r.context.collectionName).toBe('orders');
  });
});

describe('Prior stage extraction from pipeline code', () => {
  it('extracts $match → $group → $sort pipeline', () => {
    const code = `db.collection("orders").aggregate([
  { $match: { status: "active" } },
  { $group: { _id: "$category", total: { $sum: "$amount" } } },
  { $sort: { total: -1 } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages).not.toBeNull();
    expect(stages!.map((s) => s.operator)).toEqual(['$match', '$group', '$sort']);
  });

  it('extracts $lookup with correct body text', () => {
    const code = `db.collection("orders").aggregate([
  { $lookup: { from: "customers", localField: "customerId", foreignField: "_id", as: "customer" } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages).not.toBeNull();
    const lookup = stages!.find((s) => s.operator === '$lookup');
    expect(lookup).toBeDefined();
    expect(lookup!.body).toContain('"customers"');
    expect(lookup!.body).toContain('"customer"');
  });

  it('excludes current incomplete stage', () => {
    const code = `db.collection("orders").aggregate([
  { $match: { status: "active" } },
  { $group: { _id: "$dept", count: { $sum: 1 }`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages).not.toBeNull();
    expect(stages!.some((s) => s.operator === '$match')).toBe(true);
    expect(stages!.some((s) => s.operator === '$group')).toBe(false);
  });

  it('handles empty pipeline', () => {
    const code = 'db.collection("orders").aggregate([ { $';
    const stages = extractPriorStagesFromCode(code);
    expect(stages).not.toBeNull();
    expect(stages!.length).toBe(0);
  });

  it('returns null for non-aggregate calls', () => {
    expect(extractPriorStagesFromCode('db.collection("x").find({ })')).toBeNull();
  });

  it('handles multiline stages with varied formatting', () => {
    const code = `db.collection("orders").aggregate([
  {
    $match: {
      status: "active",
      total: { $gt: 100 }
    }
  },
  {
    $group: {
      _id: "$customerId",
      orderCount: { $sum: 1 },
      totalSpent: { $sum: "$total" }
    }
  },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(2);
    expect(stages![0]!.operator).toBe('$match');
    expect(stages![1]!.operator).toBe('$group');
  });

  it('handles stages with inline comments', () => {
    const code = `db.collection("orders").aggregate([
  { $match: { status: "active" } }, // filter active
  { $group: { _id: "$dept", count: { $sum: 1 } } }, // count per dept
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(2);
  });

  it('handles single-quoted string values in stages', () => {
    const code = `db.collection('orders').aggregate([
  { $match: { status: 'active' } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(1);
    expect(stages![0]!.operator).toBe('$match');
  });

  it('handles quoted stage keys', () => {
    const code = `db.collection("orders").aggregate([
  { "$match": { status: "active" } },
  { "$group": { "_id": "$dept", "count": { "$sum": 1 } } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.map((s) => s.operator)).toEqual(['$match', '$group']);
  });
});

describe('$lookup → $unwind → $project field accumulation', () => {
  it('$lookup adds as field + nested schema fields', () => {
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "customers", localField: "customerId", foreignField: "_id", as: "customer" }',
      SCHEMAS
    );
    expect(result.fields).toContain('customer');
    expect(result.fields).toContain('customer.name');
    expect(result.fields).toContain('customer.email');
    expect(result.fields).toContain('customer.address');
    expect(result.fields).toContain('customer.address.street');
    expect(result.fields).toContain('customer.address.city');
    expect(result.fields).toContain('customer.tier');
    expect(result.reshapes).toBe(false);
  });

  it('$unwind is pass-through — preserves $lookup fields', () => {
    const stages = [
      {
        operator: '$lookup',
        body: '{ from: "customers", localField: "customerId", foreignField: "_id", as: "customer" }'
      },
      { operator: '$unwind', body: '"$customer"' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields, SCHEMAS);
    expect(fields).toContain('customer');
    expect(fields).toContain('customer.name');
    expect(fields).toContain('customer.address.street');
    expect(fields).toContain('_id');
    expect(fields).toContain('status');
    expect(fields).toContain('total');
  });

  it('$project inclusion after $lookup/$unwind sees resolved fields', () => {
    // Fields BEFORE $project (after $lookup + $unwind)
    const beforeProject = [
      {
        operator: '$lookup',
        body: '{ from: "customers", localField: "customerId", foreignField: "_id", as: "customer" }'
      },
      { operator: '$unwind', body: '"$customer"' }
    ];
    const fieldsBeforeProject = fieldsAfterStages(beforeProject, baseOrderFields, SCHEMAS);
    expect(fieldsBeforeProject).toContain('customer.name');
    expect(fieldsBeforeProject).toContain('customer.address.city');

    // Fields AFTER $project — only projected fields remain
    const allStages = [
      ...beforeProject,
      { operator: '$project', body: '{ name: "$customer.name", city: "$customer.address.city" }' }
    ];
    const fieldsAfterProject = fieldsAfterStages(allStages, baseOrderFields, SCHEMAS);
    expect(fieldsAfterProject).toContain('_id');
    expect(fieldsAfterProject).toContain('name');
    expect(fieldsAfterProject).toContain('city');
    expect(fieldsAfterProject).not.toContain('customer');
    expect(fieldsAfterProject).not.toContain('status');
  });

  it('multiple $lookups accumulate fields', () => {
    const stages = [
      {
        operator: '$lookup',
        body: '{ from: "customers", localField: "customerId", foreignField: "_id", as: "customer" }'
      },
      {
        operator: '$lookup',
        body: '{ from: "products", localField: "productId", foreignField: "_id", as: "product" }'
      }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields, SCHEMAS);
    expect(fields).toContain('customer');
    expect(fields).toContain('customer.name');
    expect(fields).toContain('product');
    expect(fields).toContain('product.name');
    expect(fields).toContain('product.price');
    expect(fields).toContain('_id');
  });

  it('$unwind with includeArrayIndex adds index field', () => {
    const stages = [
      { operator: '$unwind', body: '{ path: "$items", includeArrayIndex: "itemIdx" }' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('itemIdx');
    expect(fields).toContain('_id');
    expect(fields).toContain('items');
  });
});

describe('$group field reshaping', () => {
  it('simple $group replaces all fields', () => {
    const stages = [
      {
        operator: '$group',
        body: '{ _id: "$category", total: { $sum: "$amount" }, count: { $sum: 1 } }'
      }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('total');
    expect(fields).toContain('count');
    expect(fields).not.toContain('status');
    expect(fields).not.toContain('customerId');
    expect(fields).not.toContain('date');
    expect(fields).not.toContain('items');
  });

  it('$group with object _id exposes sub-key paths', () => {
    const stages = [
      {
        operator: '$group',
        body: '{ _id: { year: { $year: "$date" }, month: { $month: "$date" } }, total: { $sum: "$amount" } }'
      }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('_id.year');
    expect(fields).toContain('_id.month');
    expect(fields).toContain('total');
    expect(fields).not.toContain('date');
    expect(fields).not.toContain('amount');
  });

  it('$group with null _id', () => {
    const stages = [
      {
        operator: '$group',
        body: '{ _id: null, avgPrice: { $avg: "$price" }, maxPrice: { $max: "$price" } }'
      }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('avgPrice');
    expect(fields).toContain('maxPrice');
    expect(fields).not.toContain('price');
  });

  it('$match → $group → $sort chain: sort sees group output', () => {
    const stages = [
      { operator: '$match', body: '{ status: "active" }' },
      { operator: '$group', body: '{ _id: "$dept", headcount: { $sum: 1 } }' },
      { operator: '$sort', body: '{ headcount: -1 }' }
    ];
    // At $sort (index 2), fields are from $group output
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('headcount');
    expect(fields).not.toContain('status');
    expect(fields).not.toContain('dept');
  });

  it('$group → $addFields adds to group output', () => {
    const stages = [
      { operator: '$group', body: '{ _id: "$category", total: { $sum: 1 } }' },
      { operator: '$addFields', body: '{ rank: 1 }' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('total');
    expect(fields).toContain('rank');
  });
});

describe('$project field behavior', () => {
  it('inclusion mode replaces fields (adds _id by default)', () => {
    const stages = [{ operator: '$project', body: '{ name: 1, email: 1 }' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('name');
    expect(fields).toContain('email');
    expect(fields).not.toContain('status');
    expect(fields).not.toContain('total');
  });

  it('exclusion mode removes listed fields', () => {
    const stages = [{ operator: '$project', body: '{ items: 0, customerId: 0 }' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('_id');
    expect(fields).toContain('status');
    expect(fields).toContain('total');
    expect(fields).not.toContain('items');
    expect(fields).not.toContain('customerId');
    // Nested fields of excluded parents also removed
    expect(fields).not.toContain('items.sku');
    expect(fields).not.toContain('items.qty');
  });

  it('$project with _id: 0 exclusion', () => {
    const stages = [{ operator: '$project', body: '{ _id: 0, name: 1, status: 1 }' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).not.toContain('_id');
    expect(fields).toContain('name');
    expect(fields).toContain('status');
  });
});

describe('$unset, $set, $addFields', () => {
  it('$unset removes single field', () => {
    const stages = [{ operator: '$unset', body: '"customerId"' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).not.toContain('customerId');
    expect(fields).toContain('_id');
    expect(fields).toContain('status');
  });

  it('$unset removes array of fields', () => {
    const stages = [{ operator: '$unset', body: '["customerId", "items"]' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).not.toContain('customerId');
    expect(fields).not.toContain('items');
    expect(fields).not.toContain('items.sku');
    expect(fields).toContain('_id');
  });

  it('$addFields / $set add to existing', () => {
    const stages = [{ operator: '$addFields', body: '{ fullName: 1, score: 1 }' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('fullName');
    expect(fields).toContain('score');
    expect(fields).toContain('_id');
    expect(fields).toContain('status');
  });
});

describe('Reshaping stages', () => {
  it('$facet replaces document with facet branch keys', () => {
    const stages = [
      { operator: '$facet', body: '{ byStatus: [{ $match: {} }], byDate: [{ $match: {} }] }' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('byStatus');
    expect(fields).toContain('byDate');
    expect(fields).not.toContain('_id');
    expect(fields).not.toContain('status');
  });

  it('$facet tracks sub-pipeline fields per branch', () => {
    const stages = [
      {
        operator: '$facet',
        body: '{ byCategory: [{ $group: { _id: "$status", count: { $sum: 1 } } }], recent: [{ $sort: { date: -1 } }, { $limit: 5 }] }'
      }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('byCategory');
    expect(fields).toContain('recent');
    // $group branch output nested under branch name
    expect(fields).toContain('byCategory._id');
    expect(fields).toContain('byCategory.count');
    // $sort + $limit is pass-through: original fields nested under branch
    expect(fields).toContain('recent._id');
    expect(fields).toContain('recent.status');
  });

  it('$replaceRoot with field reference resolves nested paths', () => {
    // "items" has nested fields: items.sku, items.qty, items.price
    const stages = [{ operator: '$replaceRoot', body: '{ newRoot: "$items" }' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('sku');
    expect(fields).toContain('qty');
    expect(fields).toContain('price');
    expect(fields).not.toContain('_id');
    expect(fields).not.toContain('items');
  });

  it('$replaceRoot with object literal extracts keys', () => {
    const stages = [
      { operator: '$replaceRoot', body: '{ newRoot: { fullName: "$name", active: "$status" } }' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('fullName');
    expect(fields).toContain('active');
    expect(fields).not.toContain('_id');
  });

  it('$replaceRoot with dynamic expression falls back to empty', () => {
    const stages = [
      { operator: '$replaceRoot', body: '{ newRoot: { $mergeObjects: ["$$ROOT", "$extra"] } }' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    // $mergeObjects is dynamic, so it cannot be resolved statically
    expect(fields).toEqual([]);
  });

  it('$replaceWith string field reference resolves nested paths', () => {
    const stages = [{ operator: '$replaceWith', body: '"$items"' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('sku');
    expect(fields).toContain('qty');
    expect(fields).toContain('price');
  });

  it('$replaceWith object literal extracts keys', () => {
    const stages = [{ operator: '$replaceWith', body: '{ x: "$a", y: "$b" }' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toContain('x');
    expect(fields).toContain('y');
  });

  it('$replaceRoot after $lookup resolves looked-up field', () => {
    const stages = [
      {
        operator: '$lookup',
        body: '{ from: "customers", localField: "customerId", foreignField: "_id", as: "customer" }'
      },
      { operator: '$unwind', body: '"$customer"' },
      { operator: '$replaceRoot', body: '{ newRoot: "$customer" }' }
    ];
    const fields = fieldsAfterStages(stages, baseOrderFields, SCHEMAS);
    expect(fields).toContain('name');
    expect(fields).toContain('email');
    expect(fields).toContain('address');
    expect(fields).toContain('address.street');
    expect(fields).not.toContain('customer');
    expect(fields).not.toContain('status');
  });

  it('$count produces single field', () => {
    const stages = [{ operator: '$count', body: '"totalDocs"' }];
    const fields = fieldsAfterStages(stages, baseOrderFields);
    expect(fields).toEqual(['totalDocs']);
  });

  /**
   * `$bucket` with an explicit output document has no `count` field. The option table says: "If you
   * do not specify an output document, the operation returns a count field." With one, `count`
   * exists only if the user declared it.
   */
  it('$bucket produces _id + the output fields, and count only without an output', () => {
    const withOutput = fieldsAfterStages(
      [
        {
          operator: '$bucket',
          body: '{ groupBy: "$price", boundaries: [0, 50, 100], output: { avgPrice: { $avg: "$price" } } }'
        }
      ],
      baseOrderFields
    );
    expect(withOutput).toContain('_id');
    expect(withOutput).toContain('avgPrice');
    expect(withOutput).not.toContain('count');

    const withoutOutput = fieldsAfterStages(
      [{ operator: '$bucket', body: '{ groupBy: "$price", boundaries: [0, 50, 100] }' }],
      baseOrderFields
    );
    expect(withoutOutput).toContain('_id');
    expect(withoutOutput).toContain('count');
  });
});

describe('Disabled stages', () => {
  it('disabled $group is skipped — original fields pass through', () => {
    const stages = [
      { operator: '$group', body: '{ _id: "$x" }', enabled: false },
      { operator: '$match', body: '{}', enabled: true }
    ];
    const perStage = computeFieldPathsPerStage(
      stages.map((s) => ({ ...s })),
      baseOrderFields
    );
    expect(perStage[1]).toEqual(baseOrderFields);
  });

  it('disabled $unset does not remove fields', () => {
    const stages = [{ operator: '$unset', body: '"status"', enabled: false }];
    const perStage = computeFieldPathsPerStage(
      stages.map((s) => ({ ...s })),
      baseOrderFields
    );
    expect(perStage[0]).toContain('status');
  });
});

describe('$graphLookup schema resolution', () => {
  it('resolves from collection schema + depthField', () => {
    const result = extractStageOutputFields(
      '$graphLookup',
      '{ from: "employees", startWith: "$managerId", connectFromField: "managerId", connectToField: "_id", as: "chain", depthField: "depth" }',
      SCHEMAS
    );
    expect(result.fields).toContain('chain');
    expect(result.fields).toContain('chain.name');
    expect(result.fields).toContain('chain.department');
    // The option table adds `depthField` "to each traversed document", and those live in the `as`
    // array, so the path is `chain.depth`, not a root `depth`.
    expect(result.fields).toContain('chain.depth');
    expect(result.fields).not.toContain('depth');
  });
});

describe('User-defined $$ variables in real pipelines', () => {
  it('$let with nested object values (the fixed regex bug)', () => {
    const vars = extractUserVariables(`{
      $project: {
        result: {
          $let: {
            vars: {
              config: { threshold: 100, multiplier: 1.5 },
              total: "$amount"
            },
            in: { $multiply: ["$$total", "$$config.multiplier"] }
          }
        }
      }
    }`);
    expect(vars.some((v) => v.name === '$$config')).toBe(true);
    expect(vars.some((v) => v.name === '$$total')).toBe(true);
  });

  it('$lookup with let + sub-pipeline variables', () => {
    const vars = extractUserVariables(`{
      $lookup: {
        from: "orders",
        let: { custId: "$_id", minDate: "$createdAt" },
        pipeline: [
          { $match: { $expr: { $and: [
            { $eq: ["$customerId", "$$custId"] },
            { $gte: ["$date", "$$minDate"] }
          ]}}}
        ],
        as: "recentOrders"
      }
    }`);
    expect(vars.some((v) => v.name === '$$custId')).toBe(true);
    expect(vars.some((v) => v.name === '$$minDate')).toBe(true);
  });

  it('$map and $filter in same expression', () => {
    const vars = extractUserVariables(`{
      $project: {
        discountedPrices: {
          $map: {
            input: {
              $filter: {
                input: "$items",
                as: "item",
                cond: { $gt: ["$$item.price", 10] }
              }
            },
            as: "filtered",
            in: { $multiply: ["$$filtered.price", 0.9] }
          }
        }
      }
    }`);
    expect(vars.some((v) => v.name === '$$item')).toBe(true);
    expect(vars.some((v) => v.name === '$$filtered')).toBe(true);
  });

  it('$reduce with implicit $$this and $$value', () => {
    const vars = extractUserVariables(`{
      $project: {
        total: {
          $reduce: {
            input: "$items",
            initialValue: 0,
            in: { $add: ["$$value", { $multiply: ["$$this.price", "$$this.qty"] }] }
          }
        }
      }
    }`);
    expect(vars.some((v) => v.name === '$$this')).toBe(true);
    expect(vars.some((v) => v.name === '$$value')).toBe(true);
  });
});

describe('analyzeQuery end-to-end pipeline scenarios', () => {
  it('typing field ref after $lookup → $unwind', () => {
    const code = `db.collection("orders").aggregate([
  { $lookup: { from: "customers", localField: "customerId", foreignField: "_id", as: "customer" } },
  { $unwind: "$customer" },
  { $project: { name: "$customer.`;
    const r = analyzeQuery(code, code.length);
    expect(r.context.type).toBe('aggregation');
    expect(r.context.currentStageType).toBe('$project');
    expect(r.priorStages).not.toBeNull();
    expect(r.priorStages!.some((s) => s.operator === '$lookup')).toBe(true);
    expect(r.priorStages!.some((s) => s.operator === '$unwind')).toBe(true);
    // $project should NOT be in prior stages (it's the current incomplete stage)
    expect(r.priorStages!.some((s) => s.operator === '$project')).toBe(false);
  });

  it('typing after $group — sees group output fields', () => {
    const code = `db.collection("orders").aggregate([
  { $group: { _id: { year: { $year: "$date" }, month: { $month: "$date" } }, total: { $sum: "$amount" } } },
  { $sort: { "`;
    const r = analyzeQuery(code, code.length);
    expect(r.context.type).toBe('aggregation');
    expect(r.context.currentStageType).toBe('$sort');
    expect(r.priorStages!.length).toBe(1);
    expect(r.priorStages![0]!.operator).toBe('$group');
  });

  it('typing $match filter at start of pipeline', () => {
    const code = `db.collection("orders").aggregate([
  { $match: { status: `;
    const r = analyzeQuery(code, code.length);
    expect(r.context.type).toBe('aggregation');
    expect(r.context.currentStageType).toBe('$match');
    expect(r.context.inPipeline).toBe(true);
    expect(r.context.collectionName).toBe('orders');
  });

  it('typing new stage after multiple completed stages', () => {
    const code = `db.collection("orders").aggregate([
  { $match: { status: "active" } },
  { $addFields: { discounted: { $multiply: ["$total", 0.9] } } },
  { $sort: { total: -1 } },
  { $limit: 10 },
  { $`;
    const r = analyzeQuery(code, code.length);
    expect(r.priorStages!.length).toBe(4);
    expect(r.priorStages!.map((s) => s.operator)).toEqual([
      '$match',
      '$addFields',
      '$sort',
      '$limit'
    ]);
  });

  it('library call inside pipeline callback is detected', () => {
    const code = `db.collection("orders").aggregate([
  { $match: { date: { $gte: dayjs().subtract(30, "day").toDate(`;
    const r = analyzeQuery(code, code.length);
    expect(r.insideLibraryCall).toBe(true);
  });

  it('variables from $let in $project are available', () => {
    const code = `db.collection("orders").aggregate([
  { $project: {
    result: { $let: { vars: { tax: 0.1, price: "$amount" }, in: "$$`;
    const r = analyzeQuery(code, code.length);
    expect(r.userVariables.some((v) => v.name === '$$tax')).toBe(true);
    expect(r.userVariables.some((v) => v.name === '$$price')).toBe(true);
  });
});

describe('Edge cases', () => {
  it('empty aggregate call', () => {
    const code = 'db.collection("x").aggregate([])';
    const r = analyzeQuery(code, code.length - 2); // cursor before ])
    expect(r.context.type).toBe('aggregation');
  });

  it('very long pipeline with many stages', () => {
    const stages = Array.from(
      { length: 20 },
      (_, i) => `  { $addFields: { field${i}: ${i} } }`
    ).join(',\n');
    const code = `db.collection("x").aggregate([\n${stages},\n  { $`;
    const r = analyzeQuery(code, code.length);
    expect(r.priorStages!.length).toBe(20);
  });

  it('stage with template literal value', () => {
    const code = 'db.collection("x").aggregate([{ $match: { name: `test` } }, { $';
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.some((s) => s.operator === '$match')).toBe(true);
  });

  it('pipeline with block comment between stages', () => {
    const code = `db.collection("x").aggregate([
  { $match: { active: true } },
  /* add grouping */
  { $group: { _id: "$dept", count: { $sum: 1 } } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(2);
  });

  it('handles regex in $match stage body', () => {
    const code = `db.collection("x").aggregate([
  { $match: { name: { $regex: "^test", $options: "i" } } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(1);
    expect(stages![0]!.operator).toBe('$match');
  });

  it('handles nested $cond expressions', () => {
    const code = `db.collection("x").aggregate([
  { $addFields: { grade: { $cond: [{ $gte: ["$score", 90] }, "A", { $cond: [{ $gte: ["$score", 80] }, "B", "C"] }] } } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(1);
    expect(stages![0]!.operator).toBe('$addFields');
  });

  it('handles ObjectId and ISODate in stages', () => {
    const code = `db.collection("x").aggregate([
  { $match: { _id: ObjectId("507f1f77bcf86cd799439011"), date: { $gte: ISODate("2024-01-01") } } },
  { $`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages!.length).toBe(1);
  });
});
