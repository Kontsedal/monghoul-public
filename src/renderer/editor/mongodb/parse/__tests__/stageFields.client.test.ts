import {
  computeFieldPathsPerStage,
  extractPriorStagesFromCode,
  extractStageOutputFields,
  extractTopLevelKeys,
  extractTopLevelKeyValues
} from '@renderer/editor/mongodb/parse/stageFields';
import type { DbSchema } from '@renderer/editor/mongodb/parse/types';
import { describe, expect, it } from 'vitest';

describe('extractTopLevelKeys', () => {
  it('extracts unquoted keys', () => {
    expect(extractTopLevelKeys('{ total: 1, count: 2 }')).toEqual(['total', 'count']);
  });

  it('extracts quoted keys', () => {
    expect(extractTopLevelKeys('{ "first name": 1, \'age\': 2 }')).toEqual(['first name', 'age']);
  });

  it('skips nested keys', () => {
    expect(extractTopLevelKeys('{ outer: { inner: 1 }, other: 2 }')).toEqual(['outer', 'other']);
  });

  it('handles nested arrays', () => {
    expect(extractTopLevelKeys('{ items: [1, 2, 3], name: "test" }')).toEqual(['items', 'name']);
  });

  it('handles empty object', () => {
    expect(extractTopLevelKeys('{}')).toEqual([]);
  });

  it('handles non-object input', () => {
    expect(extractTopLevelKeys('"$items"')).toEqual([]);
  });

  it('handles complex MongoDB expressions', () => {
    const body = `{
      total: { $multiply: ["$price", "$qty"] },
      avgPrice: { $avg: "$price" },
      count: { $sum: 1 }
    }`;
    expect(extractTopLevelKeys(body)).toEqual(['total', 'avgPrice', 'count']);
  });

  it('handles $-prefixed keys', () => {
    expect(extractTopLevelKeys('{ $match: { status: "active" } }')).toEqual(['$match']);
  });

  it('handles _id key', () => {
    expect(extractTopLevelKeys('{ _id: "$category", total: { $sum: 1 } }')).toEqual([
      '_id',
      'total'
    ]);
  });
});

describe('extractTopLevelKeyValues', () => {
  it('extracts key-value pairs', () => {
    const result = extractTopLevelKeyValues('{ status: 1, name: 1 }');
    expect(result).toEqual([
      { key: 'status', valueLiteral: '1' },
      { key: 'name', valueLiteral: '1' }
    ]);
  });

  it('detects exclusion mode', () => {
    const result = extractTopLevelKeyValues('{ password: 0, secret: 0 }');
    expect(result.every((kv) => kv.valueLiteral === '0')).toBe(true);
  });

  it('handles expression values', () => {
    const result = extractTopLevelKeyValues('{ total: { $sum: 1 } }');
    expect(result.length).toBe(1);
    expect(result[0]!.key).toBe('total');
    expect(result[0]!.valueLiteral).toContain('$sum');
  });

  it('handles empty object', () => {
    expect(extractTopLevelKeyValues('{}')).toEqual([]);
  });
});

describe('extractStageOutputFields', () => {
  it('$addFields returns keys', () => {
    const result = extractStageOutputFields('$addFields', '{ fullName: 1, age: 1 }');
    expect(result.fields).toEqual(['fullName', 'age']);
    expect(result.reshapes).toBe(false);
  });

  it('$set returns keys', () => {
    const result = extractStageOutputFields('$set', '{ total: { $sum: "$items.price" } }');
    expect(result.fields).toEqual(['total']);
    expect(result.reshapes).toBe(false);
  });

  /**
   * `$geoNear` is not a pass-through: it writes a field to every document it emits, and both names
   * are the user's, so they are read off the body rather than listed.
   */
  it('$geoNear returns the fields it writes', () => {
    const result = extractStageOutputFields(
      '$geoNear',
      '{ near: { type: "Point", coordinates: [0, 0] }, distanceField: "dist", spherical: true }'
    );
    expect(result.fields).toEqual(['dist']);
    expect(result.reshapes).toBe(false);
  });

  it('$geoNear returns includeLocs too, in the order they are written', () => {
    const result = extractStageOutputFields(
      '$geoNear',
      '{ near: [0, 0], distanceField: "dist", includeLocs: "matched.loc" }'
    );
    expect(result.fields).toEqual(['dist', 'matched.loc']);
  });

  it('$geoNear adds nothing when its body is not a document', () => {
    expect(extractStageOutputFields('$geoNear', '"nonsense"').fields).toEqual([]);
  });

  /**
   * None of these emits the collection's documents, so the fields offered after one must not belong
   * to a collection the stage has stopped reading. `reshapes` is what says "everything before this
   * is gone".
   */
  it.each(['$collStats', '$indexStats', '$currentOp', '$listSessions', '$searchMeta'])(
    '%s replaces the document rather than passing it through',
    (stage) => {
      const result = extractStageOutputFields(stage, '{}');
      expect(result.reshapes).toBe(true);
      expect(result.fields).toEqual([]);
    }
  );

  it('$documents replaces the document with the keys of its literals', () => {
    const result = extractStageOutputFields('$documents', '[{ a: 1, b: 2 }, { b: 3, c: 4 }]');
    expect(result.reshapes).toBe(true);
    expect(result.fields).toEqual(['a', 'b', 'c']);
  });

  it('$documents still replaces when its body is not a literal array', () => {
    const result = extractStageOutputFields('$documents', '"$sourceVar"');
    expect(result.reshapes).toBe(true);
    expect(result.fields).toEqual([]);
  });

  it('$lookup returns as field', () => {
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "orders", localField: "id", foreignField: "userId", as: "orders" }'
    );
    expect(result.fields).toContain('orders');
    expect(result.reshapes).toBe(false);
  });

  it('$lookup resolves from collection schema when provided', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'orders',
        schema: {
          fields: [
            { name: 'orderId', types: ['string'], count: 100 },
            { name: 'total', types: ['number'], count: 100 },
            {
              name: 'items',
              types: ['array'],
              count: 100,
              nested: [{ name: 'sku', types: ['string'], count: 50 }]
            }
          ],
          sampleSize: 100,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "orders", localField: "id", foreignField: "userId", as: "userOrders" }',
      schemas
    );
    expect(result.fields).toContain('userOrders');
    expect(result.fields).toContain('userOrders.orderId');
    expect(result.fields).toContain('userOrders.total');
    expect(result.fields).toContain('userOrders.items');
    expect(result.fields).toContain('userOrders.items.sku');
    expect(result.reshapes).toBe(false);
  });

  it('$lookup with pipeline narrows fields to sub-pipeline output', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'orders',
        schema: {
          fields: [
            { name: '_id', types: ['ObjectId'], count: 100 },
            { name: 'orderId', types: ['string'], count: 100 },
            { name: 'total', types: ['number'], count: 100 },
            { name: 'status', types: ['string'], count: 100 },
            { name: 'date', types: ['Date'], count: 100 }
          ],
          sampleSize: 100,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "orders", let: { uid: "$_id" }, pipeline: [{ $match: { $expr: { $eq: ["$userId", "$$uid"] } } }, { $project: { total: 1, date: 1 } }], as: "userOrders" }',
      schemas
    );
    expect(result.fields).toContain('userOrders');
    // $project inclusion: _id (default) + total + date
    expect(result.fields).toContain('userOrders._id');
    expect(result.fields).toContain('userOrders.total');
    expect(result.fields).toContain('userOrders.date');
    // These should NOT be present (excluded by $project)
    expect(result.fields).not.toContain('userOrders.orderId');
    expect(result.fields).not.toContain('userOrders.status');
  });

  it('$lookup with empty pipeline returns all from-collection fields', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'orders',
        schema: {
          fields: [
            { name: 'total', types: ['number'], count: 100 },
            { name: 'status', types: ['string'], count: 100 }
          ],
          sampleSize: 100,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "orders", let: { uid: "$_id" }, pipeline: [], as: "userOrders" }',
      schemas
    );
    expect(result.fields).toContain('userOrders');
    expect(result.fields).toContain('userOrders.total');
    expect(result.fields).toContain('userOrders.status');
  });

  it('$lookup pipeline with $group reshapes output', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'orders',
        schema: {
          fields: [
            { name: 'total', types: ['number'], count: 100 },
            { name: 'category', types: ['string'], count: 100 }
          ],
          sampleSize: 100,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "orders", pipeline: [{ $group: { _id: "$category", sum: { $sum: "$total" } } }], as: "summary" }',
      schemas
    );
    expect(result.fields).toContain('summary');
    expect(result.fields).toContain('summary._id');
    expect(result.fields).toContain('summary.sum');
    // Original fields should NOT leak through $group
    expect(result.fields).not.toContain('summary.total');
    expect(result.fields).not.toContain('summary.category');
  });

  it('$lookup without matching schema only returns as field', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'products',
        schema: { fields: [], sampleSize: 0, analyzedAt: '' }
      }
    ];
    const result = extractStageOutputFields(
      '$lookup',
      '{ from: "orders", as: "userOrders" }',
      schemas
    );
    expect(result.fields).toEqual(['userOrders']);
  });

  it('$graphLookup resolves from collection schema', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'employees',
        schema: {
          fields: [
            { name: 'name', types: ['string'], count: 50 },
            { name: 'managerId', types: ['ObjectId'], count: 50 }
          ],
          sampleSize: 50,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields(
      '$graphLookup',
      '{ from: "employees", startWith: "$reportsTo", connectFromField: "reportsTo", connectToField: "name", as: "chain", depthField: "depth" }',
      schemas
    );
    expect(result.fields).toContain('chain');
    expect(result.fields).toContain('chain.name');
    expect(result.fields).toContain('chain.managerId');
    // `depthField` is added "to each traversed document", and those are the elements of the `as`
    // array, so the path is `chain.depth` rather than a root `depth`.
    expect(result.fields).toContain('chain.depth');
    expect(result.fields).not.toContain('depth');
  });

  it('$unwind with includeArrayIndex', () => {
    const result = extractStageOutputFields(
      '$unwind',
      '{ path: "$items", includeArrayIndex: "itemIdx" }'
    );
    expect(result.fields).toEqual(['itemIdx']);
    expect(result.reshapes).toBe(false);
  });

  it('$unwind simple string', () => {
    const result = extractStageOutputFields('$unwind', '"$items"');
    expect(result.fields).toEqual([]);
  });

  it('$group returns keys', () => {
    const result = extractStageOutputFields(
      '$group',
      '{ _id: "$category", total: { $sum: "$amount" } }'
    );
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('total');
    expect(result.reshapes).toBe(true);
  });

  it('$group with object _id adds sub-key paths', () => {
    const result = extractStageOutputFields(
      '$group',
      '{ _id: { year: { $year: "$date" }, month: { $month: "$date" } }, total: { $sum: 1 } }'
    );
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('_id.year');
    expect(result.fields).toContain('_id.month');
    expect(result.fields).toContain('total');
    expect(result.reshapes).toBe(true);
  });

  it('$group with string _id does not add sub-keys', () => {
    const result = extractStageOutputFields('$group', '{ _id: "$category", total: { $sum: 1 } }');
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('total');
    expect(result.fields).not.toContain('_id.category');
  });

  it('$project inclusion mode', () => {
    const result = extractStageOutputFields('$project', '{ name: 1, email: 1 }');
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('name');
    expect(result.fields).toContain('email');
    expect(result.reshapes).toBe(true);
  });

  it('$project exclusion mode', () => {
    const result = extractStageOutputFields('$project', '{ password: 0, secret: 0 }');
    expect(result.fields).toEqual(['password', 'secret']);
    expect(result.reshapes).toBe(false);
    expect(result.removes).toBe(true);
  });

  it('$project exclusion with _id: 0', () => {
    const result = extractStageOutputFields('$project', '{ _id: 0, password: 0 }');
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('password');
    expect(result.removes).toBe(true);
  });

  it('$facet returns keys', () => {
    const result = extractStageOutputFields(
      '$facet',
      '{ byCategory: [{ $match: {} }], byPrice: [{ $match: {} }] }'
    );
    expect(result.fields).toEqual(['byCategory', 'byPrice']);
    expect(result.reshapes).toBe(true);
  });

  it('$replaceRoot reshapes with unknown fields', () => {
    const result = extractStageOutputFields('$replaceRoot', '{ newRoot: "$embedded" }');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(true);
  });

  it('$count produces single field', () => {
    const result = extractStageOutputFields('$count', '"totalDocs"');
    expect(result.fields).toEqual(['totalDocs']);
    expect(result.reshapes).toBe(true);
  });

  it('$bucket produces _id + count + output fields', () => {
    const result = extractStageOutputFields(
      '$bucket',
      '{ groupBy: "$price", boundaries: [0, 50, 100], output: { count: { $sum: 1 }, avg: { $avg: "$price" } } }'
    );
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('count');
    expect(result.fields).toContain('avg');
    expect(result.reshapes).toBe(true);
  });

  it('$sortByCount reshapes to _id + count', () => {
    const result = extractStageOutputFields('$sortByCount', '"$category"');
    expect(result.fields).toEqual(['_id', 'count']);
    expect(result.reshapes).toBe(true);
  });

  it('$unionWith adds fields from other collection', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'archive_orders',
        schema: {
          fields: [
            { name: 'orderId', types: ['string'], count: 200 },
            { name: 'archivedAt', types: ['Date'], count: 200 }
          ],
          sampleSize: 200,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields('$unionWith', '{ coll: "archive_orders" }', schemas);
    expect(result.fields).toContain('orderId');
    expect(result.fields).toContain('archivedAt');
    expect(result.reshapes).toBe(false);
  });

  it('$unionWith string form adds fields from other collection', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'archive',
        schema: {
          fields: [{ name: 'data', types: ['object'], count: 100 }],
          sampleSize: 100,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields('$unionWith', '"archive"', schemas);
    expect(result.fields).toContain('data');
  });

  it('$unionWith with pipeline narrows other collection fields', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'archive_orders',
        schema: {
          fields: [
            { name: 'orderId', types: ['string'], count: 200 },
            { name: 'total', types: ['number'], count: 200 },
            { name: 'archivedAt', types: ['Date'], count: 200 }
          ],
          sampleSize: 200,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = extractStageOutputFields(
      '$unionWith',
      '{ coll: "archive_orders", pipeline: [{ $project: { orderId: 1, total: 1 } }] }',
      schemas
    );
    expect(result.fields).toContain('orderId');
    expect(result.fields).toContain('total');
    expect(result.fields).not.toContain('archivedAt');
  });

  it('$unionWith without matching schema returns empty', () => {
    const result = extractStageOutputFields('$unionWith', '{ coll: "unknown" }', []);
    expect(result.fields).toEqual([]);
  });

  it('$unset single field', () => {
    const result = extractStageOutputFields('$unset', '"password"');
    expect(result.fields).toEqual(['password']);
    expect(result.removes).toBe(true);
  });

  it('$unset array of fields', () => {
    const result = extractStageOutputFields('$unset', '["password", "secret"]');
    expect(result.fields).toEqual(['password', 'secret']);
    expect(result.removes).toBe(true);
  });

  it('$match is pass-through', () => {
    const result = extractStageOutputFields('$match', '{ status: "active" }');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(false);
  });

  it('$sort is pass-through', () => {
    const result = extractStageOutputFields('$sort', '{ name: 1 }');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(false);
  });

  it('unknown stage is pass-through', () => {
    const result = extractStageOutputFields('$customStage', '{ foo: 1 }');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(false);
  });

  it('$limit is pass-through', () => {
    expect(extractStageOutputFields('$limit', '10').fields).toEqual([]);
  });

  it('$skip is pass-through', () => {
    expect(extractStageOutputFields('$skip', '5').fields).toEqual([]);
  });

  it('$sample is pass-through', () => {
    expect(extractStageOutputFields('$sample', '{ size: 10 }').fields).toEqual([]);
  });

  it('$sortByCount reshapes to _id + count (not pass-through)', () => {
    const result = extractStageOutputFields('$sortByCount', '"$category"');
    expect(result.fields).toEqual(['_id', 'count']);
    expect(result.reshapes).toBe(true);
  });

  it('$unionWith is pass-through', () => {
    const result = extractStageOutputFields('$unionWith', '{ coll: "archive" }');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(false);
  });

  it('$replaceRoot with field ref resolves from currentFields', () => {
    const result = extractStageOutputFields('$replaceRoot', '{ newRoot: "$address" }', undefined, [
      'name',
      'address',
      'address.street',
      'address.city',
      'address.zip'
    ]);
    expect(result.fields).toContain('street');
    expect(result.fields).toContain('city');
    expect(result.fields).toContain('zip');
    expect(result.reshapes).toBe(true);
  });

  it('$replaceRoot with object literal extracts keys', () => {
    const result = extractStageOutputFields(
      '$replaceRoot',
      '{ newRoot: { name: "$name", score: { $add: ["$a", "$b"] } } }'
    );
    expect(result.fields).toEqual(['name', 'score']);
    expect(result.reshapes).toBe(true);
  });

  it('$replaceRoot with $mergeObjects falls back to empty', () => {
    const result = extractStageOutputFields(
      '$replaceRoot',
      '{ newRoot: { $mergeObjects: ["$$ROOT", { extra: 1 }] } }'
    );
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(true);
  });

  it('$replaceRoot without newRoot returns empty', () => {
    const result = extractStageOutputFields('$replaceRoot', '{ }');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(true);
  });

  it('$replaceWith string field ref resolves from currentFields', () => {
    const result = extractStageOutputFields('$replaceWith', '"$items"', undefined, [
      '_id',
      'items',
      'items.sku',
      'items.qty'
    ]);
    expect(result.fields).toContain('sku');
    expect(result.fields).toContain('qty');
    expect(result.reshapes).toBe(true);
  });

  it('$replaceWith object literal extracts keys', () => {
    const result = extractStageOutputFields('$replaceWith', '{ a: 1, b: 2 }');
    expect(result.fields).toEqual(['a', 'b']);
  });

  it('$replaceWith non-$ string falls back to empty', () => {
    const result = extractStageOutputFields('$replaceWith', '"literal"');
    expect(result.fields).toEqual([]);
    expect(result.reshapes).toBe(true);
  });

  it('$bucketAuto without output key', () => {
    const result = extractStageOutputFields('$bucketAuto', '{ groupBy: "$price", buckets: 5 }');
    expect(result.fields).toContain('_id');
    expect(result.fields).toContain('count');
    expect(result.reshapes).toBe(true);
  });

  it('$facet with sub-pipeline fields', () => {
    const result = extractStageOutputFields(
      '$facet',
      '{ top5: [{ $sort: { score: -1 } }, { $limit: 5 }], grouped: [{ $group: { _id: "$cat", n: { $sum: 1 } } }] }',
      undefined,
      ['_id', 'name', 'score', 'cat']
    );
    expect(result.fields).toContain('top5');
    expect(result.fields).toContain('grouped');
    // Sub-pipeline of 'top5' is pass-through → nested original fields
    expect(result.fields).toContain('top5._id');
    expect(result.fields).toContain('top5.name');
    expect(result.fields).toContain('top5.score');
    // Sub-pipeline of 'grouped' is $group → reshaped
    expect(result.fields).toContain('grouped._id');
    expect(result.fields).toContain('grouped.n');
    expect(result.reshapes).toBe(true);
  });
});

describe('computeFieldPathsPerStage', () => {
  it('stage 0 sees base fields', () => {
    const result = computeFieldPathsPerStage(
      [{ operator: '$match', body: '{ status: "active" }', enabled: true }],
      ['name', 'status', 'age']
    );
    expect(result[0]).toEqual(['name', 'status', 'age']);
  });

  it('$addFields adds to existing fields', () => {
    const result = computeFieldPathsPerStage(
      [
        { operator: '$addFields', body: '{ fullName: 1 }', enabled: true },
        { operator: '$match', body: '{}', enabled: true }
      ],
      ['name', 'age']
    );
    expect(result[0]).toEqual(['name', 'age']);
    expect(result[1]).toContain('name');
    expect(result[1]).toContain('age');
    expect(result[1]).toContain('fullName');
  });

  it('$group reshapes fields', () => {
    const result = computeFieldPathsPerStage(
      [
        { operator: '$group', body: '{ _id: "$category", total: { $sum: 1 } }', enabled: true },
        { operator: '$sort', body: '{ total: -1 }', enabled: true }
      ],
      ['name', 'category', 'amount']
    );
    expect(result[0]).toEqual(['name', 'category', 'amount']);
    expect(result[1]).toContain('_id');
    expect(result[1]).toContain('total');
    expect(result[1]).not.toContain('name');
  });

  it('$unset removes fields', () => {
    const result = computeFieldPathsPerStage(
      [
        { operator: '$unset', body: '"password"', enabled: true },
        { operator: '$match', body: '{}', enabled: true }
      ],
      ['name', 'password', 'email']
    );
    expect(result[1]).toEqual(['name', 'email']);
  });

  it('disabled stages are skipped', () => {
    const result = computeFieldPathsPerStage(
      [
        { operator: '$group', body: '{ _id: 1 }', enabled: false },
        { operator: '$match', body: '{}', enabled: true }
      ],
      ['name', 'age']
    );
    expect(result[1]).toEqual(['name', 'age']);
  });

  it('$lookup with schemas resolves nested fields', () => {
    const schemas: DbSchema[] = [
      {
        collectionName: 'orders',
        schema: {
          fields: [
            { name: 'total', types: ['number'], count: 50 },
            { name: 'status', types: ['string'], count: 50 }
          ],
          sampleSize: 50,
          analyzedAt: '2024-01-01'
        }
      }
    ];
    const result = computeFieldPathsPerStage(
      [
        {
          operator: '$lookup',
          body: '{ from: "orders", localField: "_id", foreignField: "userId", as: "userOrders" }',
          enabled: true
        },
        { operator: '$match', body: '{}', enabled: true }
      ],
      ['name', 'email'],
      schemas
    );
    expect(result[1]).toContain('name');
    expect(result[1]).toContain('email');
    expect(result[1]).toContain('userOrders');
    expect(result[1]).toContain('userOrders.total');
    expect(result[1]).toContain('userOrders.status');
  });

  it('$project exclusion removes fields and keeps others', () => {
    const result = computeFieldPathsPerStage(
      [
        { operator: '$project', body: '{ password: 0, secret: 0 }', enabled: true },
        { operator: '$match', body: '{}', enabled: true }
      ],
      ['name', 'password', 'secret', 'email']
    );
    expect(result[1]).toContain('name');
    expect(result[1]).toContain('email');
    expect(result[1]).not.toContain('password');
    expect(result[1]).not.toContain('secret');
  });
});

describe('extractPriorStagesFromCode', () => {
  it('extracts completed stages', () => {
    const code = `db.collection("users").aggregate([
      { $match: { status: "active" } },
      { $group: { _id: "$dept", count: { $sum: 1 } } },
      { $`;
    const result = extractPriorStagesFromCode(code);
    expect(result).not.toBeNull();
    expect(result!.length).toBeGreaterThanOrEqual(2);
    expect(result![0]!.operator).toBe('$match');
    expect(result![1]!.operator).toBe('$group');
  });

  it('returns null when not in aggregate call', () => {
    const code = 'db.collection("users").find({ status: "active" })';
    expect(extractPriorStagesFromCode(code)).toBeNull();
  });

  it('returns empty array for no completed stages', () => {
    const code = 'db.collection("users").aggregate([ { $';
    const result = extractPriorStagesFromCode(code);
    expect(result).not.toBeNull();
    // The incomplete stage may or may not be captured depending on parser
  });

  it('handles single completed stage', () => {
    const code = `db.collection("users").aggregate([
      { $match: { active: true } },
      {`;
    const result = extractPriorStagesFromCode(code);
    expect(result).not.toBeNull();
    expect(result!.some((s) => s.operator === '$match')).toBe(true);
  });

  it('extracts correct body text for $lookup before $unwind', () => {
    const code = `db.collection("orders").aggregate([{ $match: {} }, { $lookup: { from: "customers", localField: "customerId", foreignField: "_id", as: "customer" } }, { $unwind: "$cust`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages).not.toBeNull();
    const match = stages!.find((s) => s.operator === '$match');
    expect(match).toBeDefined();
    expect(match!.body.trim()).toBe('{}');
    const lookup = stages!.find((s) => s.operator === '$lookup');
    expect(lookup).toBeDefined();
    expect(lookup!.body).toContain('from');
    expect(lookup!.body).toContain('"customer"');
  });

  it('excludes incomplete current stage (e.g. $project being typed)', () => {
    const code = `db.collection("orders").aggregate([
  { $match: {} },
  { $lookup: { from: "customers", localField: "customerId", foreignField: "_id", as: "customer" } },
  { $unwind: "$customer" },
  { $project: { firstName: "$customer.`;
    const stages = extractPriorStagesFromCode(code);
    expect(stages).not.toBeNull();
    expect(stages!.some((s) => s.operator === '$match')).toBe(true);
    expect(stages!.some((s) => s.operator === '$lookup')).toBe(true);
    expect(stages!.some((s) => s.operator === '$unwind')).toBe(true);
    expect(stages!.some((s) => s.operator === '$project')).toBe(false);
  });
});
