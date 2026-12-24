import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, emptyDatasets, filterTexts, missingFrom, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

/**
 * Routing cases. Each is a position where the editor could offer the wrong family, or nothing,
 * and a test that only asserts that something WAS offered would not notice. The negatives are
 * the point: a completion list is as wrong when it is full of the wrong thing as when it is
 * empty.
 */

type Provider = (
  model: unknown,
  position: unknown
) => {
  suggestions: { filterText?: string; label: unknown; documentation?: unknown; detail?: string }[];
};

let provider: Provider;
/** The same provider with collection names in its datasets, for the `collection('…')` cases. */
let providerWithCollections: Provider;
/** ...and with a schema, for the cases about what a prior STAGE leaves in scope. */
let providerWithFields: Provider;
let lists: typeof import('@renderer/editor/mongodb/mongoSnippets');

beforeAll(async () => {
  const { buildQueryCompletionProvider } = await import(
    '@renderer/editor/mongodb/completion/queryCompletions'
  );
  provider = buildQueryCompletionProvider(emptyDatasets as never) as unknown as Provider;
  providerWithCollections = buildQueryCompletionProvider({
    ...emptyDatasets,
    allCollectionNames: ['users', 'usage', 'orders']
  } as never) as unknown as Provider;
  providerWithFields = buildQueryCompletionProvider({
    ...emptyDatasets,
    allCollectionNames: ['c'],
    allFieldPaths: ['profile.name', 'profile.age', 'amount'],
    fieldPathsByCollection: new Map([['c', ['profile.name', 'profile.age', 'amount']]])
  } as never) as unknown as Provider;
  lists = await import('@renderer/editor/mongodb/mongoSnippets');
});

const offeredWithFields = (code: string): Set<string> => {
  const { model, position } = at(code);
  return filterTexts(providerWithFields(model, position).suggestions);
};

const offeredAt = (code: string): Set<string> => {
  const { model, position } = at(code);
  return filterTexts(provider(model, position).suggestions);
};

const offeredWithCollections = (code: string): Set<string> => {
  const { model, position } = at(code);
  return filterTexts(providerWithCollections(model, position).suggestions);
};

const AGG = "db.collection('o').aggregate([";

/**
 * The stages a COLLECTION pipeline does not offer, because they are database-level.
 *
 * `$listSessions` is deliberately absent: the manual runs it against `config.system.sessions`, so
 * it is collection-level despite reading instance state. `$queryStats` is present: its Syntax
 * section says "You cannot run `$queryStats` on a specific collection", and the Requirements
 * section adds that the pipeline must run on the `admin` database.
 */
const DATABASE_ONLY = new Set([
  '$currentOp',
  '$documents',
  '$listClusterCatalog',
  '$listLocalSessions',
  '$listSampledQueries',
  '$querySettings',
  '$queryStats',
  '$shardedDataDistribution'
]);

describe('stages are offered at stage positions and nowhere else', () => {
  it('does NOT offer stages inside a $group accumulator body', () => {
    // `ctx.inPipeline` is true anywhere inside the pipeline ARRAY, which is a different question
    // from being at a stage position. Gating on it would offer every stage at the moment the user
    // asks for an accumulator.
    const offered = offeredAt(`${AGG}\n  { $group: { _id: null, n: { $| } } }\n])`);
    for (const stage of ['$lookup', '$unwind', '$out', '$merge', '$vectorSearch']) {
      expect(offered.has(stage)).toBe(false);
    }
    expect(offered.has('$sum')).toBe(true);
  });

  it('does NOT offer stages inside a $match within a $lookup sub-pipeline', () => {
    const offered = offeredAt(
      `${AGG}\n  { $lookup: { from: 'u', pipeline: [ { $match: { $| } } ], as: 'x' } }\n])`
    );
    expect(offered.has('$group')).toBe(false);
    expect(offered.has('$regex')).toBe(true);
  });

  it('still offers every COLLECTION-level stage AT a pipeline element position', () => {
    // Every stage except the seven that are database-level: each synthesises its own input or
    // reads instance state, so the server accepts it only on `db.aggregate()`. The split holds in
    // both directions.
    const offered = offeredAt(`${AGG}\n  { $| }\n])`);
    const all = lists.AGGREGATION_STAGES.map((s) => s.operator).filter(
      (o) => !DATABASE_ONLY.has(o)
    );
    expect(missingFrom(all, offered)).toEqual([]);
    for (const stage of DATABASE_ONLY) expect(offered.has(stage)).toBe(false);
    // ...and on the database they ARE offered.
    expect(offeredAt('db.aggregate([\n  { $| }\n])').has('$documents')).toBe(true);
  });

  it('offers stages at a SUB-pipeline element position', () => {
    const offered = offeredAt(
      `${AGG}\n  { $lookup: { from: 'u', pipeline: [ { $| } ], as: 'x' } }\n])`
    );
    expect(offered.has('$match')).toBe(true);
    expect(offered.has('$group')).toBe(true);
  });
});

describe('$expr scope', () => {
  it('drops the $expr context once the block has closed', () => {
    // An $expr that has already closed must not keep suppressing QUERY OPERATORS for the rest of
    // the query, so `$regex` on a plain field is offered.
    const offered = offeredAt("db.collection('o').find({ $expr: { $gt: ['$a', 1] }, s: { $| } })");
    expect(offered.has('$regex')).toBe(true);
  });

  it('suppresses query operators INSIDE an $expr, where they are not valid', () => {
    const offered = offeredAt("db.collection('o').find({ $expr: { $| } })");
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });
});

describe('a $match takes a query predicate, not an expression', () => {
  // The `find()` filter and the aggregation `$match` give the same answer: query operators only,
  // so `$toUpper` is not offered beside `$regex` on a plain field.
  it.each([
    ['a nested predicate', `${AGG}\n  { $match: { status: { $| } } }\n])`],
    ['the top level', `${AGG}\n  { $match: { $| } }\n])`],
    ['a find() filter', "db.collection('o').find({ status: { $| } })"]
  ])('offers query operators and no expressions in %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$gt')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    expect(offered.has('$dateAdd')).toBe(false);
  });

  it('keeps $sampleRate, the one expression a $match accepts directly', () => {
    // It is filed with the expressions and its own snippet calls it "a $match convenience", so
    // narrowing `$match` to the query operators must keep it, the only place it is valid.
    expect(offeredAt(`${AGG}\n  { $match: { $| } }\n])`).has('$sampleRate')).toBe(true);
    // ...and it is NOT offered in a find() filter, where MongoDB does not accept it.
    expect(offeredAt("db.collection('o').find({ $| })").has('$sampleRate')).toBe(false);
  });

  it('gives the whole expression family back inside $expr', () => {
    const offered = offeredAt(`${AGG}\n  { $match: { $expr: { $| } } }\n])`);
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$max')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });

  // `$match` is not the only predicate position. Two stages that are otherwise expression-shaped
  // have a single slot that takes a query document. It must offer `$regex`, `$in` and `$exists`
  // there, not the 167-entry expression list.
  it.each([
    ['$geoNear.query', `${AGG}\n  { $geoNear: { near: [0,0], query: { s: { $| } } } }\n])`],
    [
      'a $or inside $geoNear.query',
      `${AGG}\n  { $geoNear: { query: { $or: [ { s: { $| } } ] } } }\n])`
    ],
    [
      '$graphLookup.restrictSearchWithMatch',
      `${AGG}\n  { $graphLookup: { from: 'u', restrictSearchWithMatch: { s: { $| } } } }\n])`
    ]
  ])('treats %s as a query predicate', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$exists')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it.each([
    ['$geoNear.distanceMultiplier', `${AGG}\n  { $geoNear: { distanceMultiplier: { $| } } }\n])`],
    ['$graphLookup.startWith', `${AGG}\n  { $graphLookup: { startWith: { $| } } }\n])`],
    ['$expr inside $geoNear.query', `${AGG}\n  { $geoNear: { query: { $expr: { $| } } } }\n])`]
  ])('leaves %s an expression position', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });

  /*
   * `$geoNear.near` is not in the list above: offering the 167 expressions there is wrong. The
   * docs state its accepted forms as a closed list ("you can specify the point as either a GeoJSON
   * point or legacy coordinate pair") plus a `let` variable such as `'$$pt'`. It takes the GeoJSON
   * document WRITTEN DIRECTLY, so it borrows `$geometry`'s keys without `$geometry` itself being
   * valid there.
   */
  it('offers $geoNear.near the GeoJSON keys, not the expression family', () => {
    const typed = offeredAt(`${AGG}\n  { $geoNear: { near: { $| } } }\n])`);
    expect(typed.has('$toUpper')).toBe(false);
    expect(typed.has('$geometry')).toBe(false);
    const keys = offeredAt(`${AGG}\n  { $geoNear: { near: { | } } }\n])`);
    expect(keys.has('type')).toBe(true);
    expect(keys.has('coordinates')).toBe(true);
  });
});

describe('which slot of a stage the cursor is in', () => {
  // Answered from the TOP-LEVEL key of the stage's body. Reading the key beside the innermost
  // brace is wrong in both directions at once.
  it.each([
    ['$bucket.groupBy', `${AGG}\n  { $bucket: { groupBy: { $| }, boundaries: [0,10] } }\n])`],
    // ...reached through an ARRAY, where the innermost key is nothing at all.
    ['$bucket.groupBy through an array', `${AGG}\n  { $bucket: { groupBy: [ { $| } ] } }\n])`],
    // ...and through another operator, where an argument takes an expression.
    [
      '$bucket.groupBy through $add',
      `${AGG}\n  { $bucket: { groupBy: { $add: [ { $| } ] } } }\n])`
    ],
    ['$group._id', `${AGG}\n  { $group: { _id: { $| } } }\n])`],
    ['$group._id sub-field', `${AGG}\n  { $group: { _id: { a: { $| } } } }\n])`]
  ])('offers no accumulator in %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$push')).toBe(false);
    expect(offered.has('$addToSet')).toBe(false);
    expect(offered.has('$rank')).toBe(false);
    // The expressions that ARE valid there are untouched.
    expect(offered.has('$toUpper')).toBe(true);
  });

  /**
   * A `sortBy` value is a DIRECTION, `1` or `-1`, exactly as a `$sort` body's is, so no expression
   * belongs there. The stage editor and the resolver must agree: both treat every `sortBy` path as
   * a direction slot.
   */
  it.each(['$setWindowFields', '$fill'])('treats a %s sortBy value as a direction', (stage) => {
    const offered = offeredAt(`${AGG}\n  { ${stage}: { sortBy: { x: { $| } } } }\n])`);
    expect(offered.has('$push')).toBe(false);
    expect(offered.has('$rank')).toBe(false);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it.each([
    ['a $group field', `${AGG}\n  { $group: { _id: null, n: { $| } } }\n])`],
    // A `$bucket.output` field the user named `default` is not the stage's own `default`, which is
    // one level up. Reading the innermost key alone would lose every accumulator here.
    [
      'a $bucket.output field named default',
      `${AGG}\n  { $bucket: { output: { default: { $| } } } }\n])`
    ],
    [
      'a $bucket.output field named sortBy',
      `${AGG}\n  { $bucket: { output: { sortBy: { $| } } } }\n])`
    ],
    // ...and `$group` does not DECLARE `default` at all, so its own field of that name is fine.
    ['a $group field named default', `${AGG}\n  { $group: { _id: null, default: { $| } } }\n])`],
    ['a $group field named groupBy', `${AGG}\n  { $group: { _id: null, groupBy: { $| } } }\n])`],
    [
      'a $bucketAuto.output field',
      `${AGG}\n  { $bucketAuto: { groupBy: "$x", output: { n: { $| } } } }\n])`
    ]
  ])('still offers every accumulator in %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(
      missingFrom(
        lists.ACCUMULATORS.map((a) => a.operator),
        offered
      )
    ).toEqual([]);
  });

  it.each([
    ['the $ trigger', `${AGG}\n  { $bucket: { groupBy: { $| }, boundaries: [] } }\n])`],
    ['a bare brace', `${AGG}\n  { $bucket: { groupBy: { | }, boundaries: [] } }\n])`]
  ])('applies the slot rule on the %s path too', (_name, code) => {
    // Two paths reach the accumulator list, and both need the slot check.
    expect(offeredAt(code).has('$push')).toBe(false);
  });

  it('still offers accumulators at a bare brace in a real accumulator slot', () => {
    expect(offeredAt(`${AGG}\n  { $group: { _id: null, n: { | } } }\n])`).has('$push')).toBe(true);
  });
});

describe('a nested $match is still a $match', () => {
  // The stage-type walk must not take the nearest `$`-prefixed key: `$or`, `$and`, `$nor`, `$not`
  // and `$elemMatch` are all keys of an object inside a `$match`. Reporting the stage as `$or`
  // would lose every query operator and gain the expression list instead.
  it.each([
    ['plain', `${AGG}\n  { $match: { s: { $| } } }\n])`],
    ['inside $or', `${AGG}\n  { $match: { $or: [ { s: { $| } } ] } }\n])`],
    ['inside $and > $or', `${AGG}\n  { $match: { $and: [ { $or: [ { s: { $| } } ] } ] } }\n])`],
    ['inside $nor', `${AGG}\n  { $match: { $nor: [ { s: { $| } } ] } }\n])`],
    ['inside $not', `${AGG}\n  { $match: { s: { $not: { $| } } } }\n])`],
    ['inside $elemMatch', `${AGG}\n  { $match: { items: { $elemMatch: { s: { $| } } } } }\n])`],
    [
      'inside a $lookup sub-pipeline',
      `${AGG}\n  { $lookup: { pipeline: [ { $match: { $or: [ { s: { $| } } ] } } ] } }\n])`
    ]
  ])('offers query operators and no expressions %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$gt')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('treats a nested $match string as a literal, not a field reference', async () => {
    // The same misreading on a different consumer: a `$match` string value is a literal, and
    // reporting the stage as `$or` would turn it into a `$field` reference position. Needs a schema
    // to have field references to offer at all, so it builds its own provider.
    const { buildQueryCompletionProvider } = await import(
      '@renderer/editor/mongodb/completion/queryCompletions'
    );
    const withFields = buildQueryCompletionProvider({
      ...emptyDatasets,
      allFieldPaths: ['status'],
      fieldPathsByCollection: new Map([['o', ['status']]])
    } as never) as unknown as Provider;
    const offered = (code: string): Set<string> => {
      const { model, position } = at(code);
      return filterTexts(withFields(model, position).suggestions);
    };

    expect(offered(`${AGG}\n  { $match: { $or: [ { status: '|' } ] } }\n])`).has('$status')).toBe(
      false
    );
    // ...where a $project value really is a field-reference position.
    expect(offered(`${AGG}\n  { $project: { x: '|' } }\n])`).has('$status')).toBe(true);
  });

  it('finds the stage past a HALF-TYPED operator name', () => {
    // `$` alone is skipped, so `$su` must be too. Otherwise a half-typed accumulator reports itself
    // as the stage and the accumulators go silent at the moment they are asked for.
    expect(offeredAt(`${AGG}\n  { $group: { _id: null, n: { $su| } } }\n])`).has('$sum')).toBe(
      true
    );
  });
});

describe('a $sort value is 1, -1 or $meta', () => {
  it('offers only $meta in a $sort value', () => {
    const offered = offeredAt(`${AGG}\n  { $sort: { score: { $| } } }\n])`);
    expect(offered.has('$meta')).toBe(true);
    for (const no of ['$toUpper', '$sum', '$add', '$regex', '$push']) {
      expect(offered.has(no)).toBe(false);
    }
  });

  it('applies inside a sub-pipeline too', () => {
    const offered = offeredAt(
      `${AGG}\n  { $lookup: { pipeline: [ { $sort: { s: { $| } } } ] } }\n])`
    );
    expect(offered.has('$meta')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('does not touch the $sort STAGE suggestion itself', () => {
    expect(offeredAt(`${AGG}\n  { $so| }\n])`).has('$sort')).toBe(true);
  });
});

describe('window operators belong to a window OUTPUT slot', () => {
  it('does NOT offer them in partitionBy or sortBy', () => {
    // `partitionBy` takes a plain EXPRESSION: `$rank` must not be offered there, and the
    // expressions must survive the narrowing.
    const partition = offeredAt(`${AGG}\n  { $setWindowFields: { partitionBy: { $| } } }\n])`);
    expect(partition.has('$rank')).toBe(false);
    expect(partition.has('$denseRank')).toBe(false);
    expect(partition.has('$push')).toBe(false);
    expect(partition.has('$toUpper')).toBe(true);

    // `sortBy` is not an expression slot at all: `sortBy: { <field>: 1 }` is a map of field NAMES,
    // so the cursor after its brace is a KEY position and no operator belongs there, the same
    // answer `{ $sort: { | } }` gives. `operatorFieldsAt` returns `[]` at a user-named level, which
    // must not read as "nothing is known here". The DIRECTION one level in is still `1` / `-1`.
    const sortBy = offeredAt(`${AGG}\n  { $setWindowFields: { sortBy: { $| } } }\n])`);
    expect(sortBy.size).toBe(0);
    const direction = offeredAt(`${AGG}\n  { $setWindowFields: { sortBy: { price: | } } }\n])`);
    expect([...direction].sort()).toEqual(['-1', '1']);
  });

  it('still offers every one of them in an output slot', () => {
    const offered = offeredAt(`${AGG}\n  { $setWindowFields: { output: { r: { $| } } } }\n])`);
    expect(
      missingFrom(
        lists.WINDOW_OPERATORS.map((w) => w.operator),
        offered
      )
    ).toEqual([]);
    expect(offered.has('$sum')).toBe(true);
  });
});

describe('the expression form of accumulator names', () => {
  it('is offered in a $project value', () => {
    // `{ $max: ["$a", "$b"] }` is ordinary in a projection, so these operators are offered there as
    // well as in the accumulator list.
    const offered = offeredAt(`${AGG}\n  { $project: { x: { $| } } }\n])`);
    for (const op of ['$max', '$min', '$avg', '$sum', '$stdDevPop', '$median', '$percentile']) {
      expect(offered.has(op)).toBe(true);
    }
  });

  it('is not offered twice inside $group, where the accumulator form already is', () => {
    const { model, position } = at(`${AGG}\n  { $group: { _id: null, n: { $| } } }\n])`);
    const maxes = provider(model, position).suggestions.filter((s) => s.filterText === '$max');
    expect(maxes).toHaveLength(1);
  });
});

describe('aggregation-style updates', () => {
  it('treats an array update argument as a PIPELINE', () => {
    // `updateOne(filter, [ … ])` takes stages, not `$inc` and `$push`.
    const offered = offeredAt("db.collection('o').updateOne({}, [\n  { $| }\n])");
    expect(offered.has('$addFields')).toBe(true);
    expect(offered.has('$replaceWith')).toBe(true);
    expect(offered.has('$inc')).toBe(false);
  });

  it('still offers update operators for a plain update document', () => {
    const offered = offeredAt("db.collection('o').updateOne({}, { $| })");
    expect(offered.has('$inc')).toBe(true);
    expect(offered.has('$addFields')).toBe(false);
  });

  // The pipeline check reads the ARGUMENT. Asking whether there is an array ancestor anywhere
  // after the call started is true of any update document containing an array, and would offer
  // pipeline stages inside `$each`.
  it('does not mistake an $each array for a pipeline', () => {
    const offered = offeredAt(
      "db.collection('o').updateOne({}, { $push: { tags: { $each: [ { $| } ] } } })"
    );
    expect(offered.has('$addFields')).toBe(false);
    expect(offered.has('$match')).toBe(false);
  });

  it('does not mistake an array in the FILTER for a pipeline', () => {
    const offered = offeredAt("db.collection('o').updateOne({ tags: { $in: ['a'] } }, { $| })");
    expect(offered.has('$inc')).toBe(true);
    expect(offered.has('$addFields')).toBe(false);
  });

  it('does not mistake arrayFilters for a pipeline', () => {
    const offered = offeredAt(
      "db.collection('o').updateOne({}, { $| }, { arrayFilters: [ { 'e.x': 1 } ] })"
    );
    expect(offered.has('$inc')).toBe(true);
    expect(offered.has('$addFields')).toBe(false);
  });

  it.each(['updateMany', 'findOneAndUpdate'])('accepts a pipeline for %s too', (method) => {
    expect(offeredAt(`db.collection('o').${method}({}, [\n  { $| }\n])`).has('$addFields')).toBe(
      true
    );
  });

  it.each([
    ['the $ trigger', "db.collection('o').updateOne({}, [\n  { $| }\n])"],
    ['a bare brace', "db.collection('o').updateOne({}, [\n  { | }\n])"]
  ])('offers only the six update-pipeline stages, reached by %s', (_name, code) => {
    // Two separate paths reach the stage list, and both must apply the filter. Typing `{` rather
    // than `$` must not hand back all 49, including the three the filter exists to remove.
    const offered = offeredAt(code);
    for (const ok of ['$addFields', '$set', '$project', '$unset', '$replaceRoot', '$replaceWith']) {
      expect(offered.has(ok)).toBe(true);
    }
    for (const no of ['$match', '$out', '$merge', '$group', '$lookup']) {
      expect(offered.has(no)).toBe(false);
    }
  });

  it('still offers every collection-level stage at an ordinary bare brace', () => {
    const offered = offeredAt(`${AGG}\n  { | }\n])`);
    expect(
      missingFrom(
        lists.AGGREGATION_STAGES.map((s) => s.operator).filter((o) => !DATABASE_ONLY.has(o)),
        offered
      )
    ).toEqual([]);
  });

  it('does NOT treat replaceOne as taking a pipeline', () => {
    // `replaceOne` takes a replacement document. MongoDB rejects a pipeline there, so offering
    // stages would confirm the mistake rather than report it.
    const offered = offeredAt("db.collection('o').replaceOne({}, [\n  { $| }\n])");
    expect(offered.has('$addFields')).toBe(false);
  });
});

describe('an array of objects is not automatically a pipeline', () => {
  // Checking only that the enclosing bracket is an array is not enough. Inside an aggregation
  // that is true of `$or`, `$switch.branches`, `$documents` and a nested `$concatArrays`, none of
  // which takes a stage.
  it.each([
    ['$or inside $match', `${AGG}\n  { $match: { $or: [ { $| } ] } }\n])`],
    [
      '$switch.branches',
      `${AGG}\n  { $project: { x: { $switch: { branches: [ { $| } ] } } } }\n])`
    ],
    [
      'a nested $concatArrays',
      `${AGG}\n  { $project: { x: { $concatArrays: [ [ { $| } ] ] } } }\n])`
    ],
    ['$documents literal array', `${AGG}\n  { $documents: [ { $| } ] }\n])`]
  ])('offers no stages in %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$match')).toBe(false);
    expect(offered.has('$lookup')).toBe(false);
  });

  it.each([
    ['$or', "db.collection('o').find({ $or: [ { $| } ] })"],
    ['$in', "db.collection('o').find({ t: { $in: [ { $| } ] } })"]
  ])('offers no stages in %s in a find either', (_name, code) => {
    expect(offeredAt(code).has('$match')).toBe(false);
  });
});

describe('findings from the second external review', () => {
  it('does not treat a field merely NAMED pipeline as a sub-pipeline', () => {
    const offered = offeredAt(`${AGG}\n  { $project: { pipeline: [ { $| } ] } }\n])`);
    expect(offered.has('$match')).toBe(false);
    expect(offered.has('$lookup')).toBe(false);
  });

  it('closes the operator chain across a regex literal containing a brace', () => {
    // `/\{/` must not leave a phantom open brace, or a CLOSED $expr stays in the chain and
    // suppresses query operators for the rest of the query. The $expr is closed on purpose here.
    const offered = offeredAt(
      "db.collection('o').find({ $expr: { $eq: ['$a', /\\{/ ] }, b: { $| } })"
    );
    expect(offered.has('$regex')).toBe(true);
  });

  it('offers projection operators and computed expressions in the projection argument', () => {
    // A projected field may be computed from an aggregation expression (MongoDB 4.4+), so the
    // argument gets projection operators and expressions, not the catch-all and not just three
    // operators.
    //
    // Written as `{ projection: … }`: the bare second argument is mongosh's spelling, which the
    // sandbox refuses and the injected `.d.ts` reports as an excess property.
    const offered = offeredAt("db.collection('o').find({}, { projection: { $| } })");
    expect(offered.has('$slice')).toBe(true);
    expect(offered.has('$group')).toBe(false);
    expect(offered.has('$inc')).toBe(false);
  });

  it('offers aggregation expressions for a COMPUTED projected field', () => {
    const offered = offeredAt("db.collection('o').find({}, { projection: { total: { $| } } })");
    expect(offered.has('$add')).toBe(true);
    expect(offered.has('$toUpper')).toBe(true);
    // ...and still not the families that are never legal in a projection.
    expect(offered.has('$group')).toBe(false);
    expect(offered.has('$inc')).toBe(false);
  });

  it('offers only query operators in a plain filter predicate', () => {
    // An aggregation expression is legal in a filter only inside $expr, so `$toUpper` beside
    // `$regex` would be ~150 entries the server rejects.
    const offered = offeredAt("db.collection('o').find({ status: { $| } })");
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('offers an update pipeline only the stages MongoDB allows there', () => {
    const offered = offeredAt("db.collection('o').updateOne({}, [\n  { $| }\n])");
    for (const legal of ['$addFields', '$set', '$project', '$unset', '$replaceWith']) {
      expect(offered.has(legal)).toBe(true);
    }
    for (const illegal of ['$match', '$group', '$out', '$lookup']) {
      expect(offered.has(illegal)).toBe(false);
    }
  });

  it('does not offer accumulators in a slot that takes a plain expression', () => {
    for (const code of [
      `${AGG}\n  { $bucket: { groupBy: { $| } } }\n])`,
      `${AGG}\n  { $setWindowFields: { partitionBy: { $| } } }\n])`,
      `${AGG}\n  { $group: { _id: { $| } } }\n])`
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('$push')).toBe(false);
      expect(offered.has('$addToSet')).toBe(false);
    }
  });

  it('still offers accumulators in the slots that take them', () => {
    expect(offeredAt(`${AGG}\n  { $group: { _id: null, n: { $| } } }\n])`).has('$push')).toBe(true);
  });

  // The key name alone is not enough. `$group`'s field names belong to the user, so a document
  // grouped into a field called `sortBy` or `default` must keep `$push` and `$addToSet`. The name
  // only means the option when the stage declares it.
  it.each(['sortBy', 'default', 'buckets', 'boundaries', 'groupBy'])(
    'still offers accumulators for a $group field the user named %s',
    (userField) => {
      const offered = offeredAt(`${AGG}\n  { $group: { _id: null, ${userField}: { $| } } }\n])`);
      expect(offered.has('$push')).toBe(true);
      expect(offered.has('$addToSet')).toBe(true);
    }
  );

  it('scopes granularity to the operator that owns it', () => {
    const ts = offeredAt(`${AGG}\n  { $out: { coll: "c", timeseries: { granularity: "|" } } }\n])`);
    expect(ts.has('seconds')).toBe(true);
    expect(ts.has('POWERSOF2')).toBe(false);

    const bucket = offeredAt(
      `${AGG}\n  { $bucketAuto: { groupBy: "$x", buckets: 4, granularity: "|" } }\n])`
    );
    expect(bucket.has('POWERSOF2')).toBe(true);
  });

  it('offers approximate for the percentile method', () => {
    const offered = offeredAt(
      `${AGG}\n  { $group: { _id: null, m: { $median: { input: "$a", method: "|" } } } }\n])`
    );
    expect(offered.has('approximate')).toBe(true);
  });
});

describe('bodies nested inside a body', () => {
  it('offers $switch branch keys inside a branch', () => {
    // The cursor is two brackets in from `$switch`, so a flat lookup finds nothing, and the branch
    // (whose two keys are BOTH required) must still offer them.
    const offered = offeredAt(
      `${AGG}\n  { $project: { x: { $switch: { branches: [ { | } ] } } } }\n])`
    );
    expect(offered.has('case')).toBe(true);
    expect(offered.has('then')).toBe(true);
  });

  it('offers $fill output keys under a user-named field', () => {
    const offered = offeredAt(`${AGG}\n  { $fill: { output: { sales: { | } } } }\n])`);
    expect(offered.has('method')).toBe(true);
    expect(offered.has('value')).toBe(true);
  });

  it('still offers the top-level keys at the operator’s own level', () => {
    const offered = offeredAt(`${AGG}\n  { $fill: {\n    |\n  } }\n])`);
    expect(offered.has('output')).toBe(true);
    expect(offered.has('sortBy')).toBe(true);
    // ...and not the keys that live one level down.
    expect(offered.has('method')).toBe(false);
  });
});

describe('what the cursor is lexically inside', () => {
  /**
   * Every case here is asked of the PROVIDER, not of a helper. A helper can be right in a suite
   * and wrong in the editor as long as the suite never asks the question the editor asks, for
   * example an empty list for `{ a: /it's/, b: { $ } }` from a line-local string check that
   * ignores regexes.
   */
  const suppressed: Array<[string, string]> = [
    ['a multi-line template literal', "const q = `line one\ndb.collection('o').find({ $| })"],
    ['a template opened after a regex holding an apostrophe', "const r = /it's/; const q = `a\n$|"],
    ['a template opened after a regex holding a backtick', 'const r = /`/; const q = `a\n$|'],
    ['a plain single-quoted string', "db.c.find({ a: 'x$| })"],
    ['a plain double-quoted string', 'db.c.find({ a: "x$| })'],
    ['a single-line template literal', 'db.c.find({ a: `x$| })'],
    ['a line comment', 'db.c.find({})\n// $|'],
    ['a line comment trailing real code', 'db.c.find({ a: 1 }) // $|'],
    ['a block comment', 'db.c.find({})\n/* $| */']
  ];

  it.each(suppressed)('offers nothing inside %s', (_name, code) => {
    expect(offeredAt(code).size).toBe(0);
  });

  const completes: Array<[string, string]> = [
    // A regex is not a string, and its apostrophe is not an opening quote.
    ['after a regex containing an apostrophe', "db.c.find({ a: /it's/, b: { $| } })"],
    // ...nor is its backtick a template opener, one line later.
    ['a line after a regex containing a backtick', 'const r = /`/;\ndb.c.find({ $| })'],
    // The template closes EARLIER ON THIS LINE. A line-local scan reads the closing backtick as an
    // opening one.
    [
      'after a template that closed earlier on this line',
      'const q = `one\ntwo`; db.c.find({ $| })'
    ],
    ['on a line after a closed template', "const q = `a\nb`;\ndb.collection('o').find({ $| })"],
    ['after a regex containing a slash class', 'db.c.find({ a: /[/]/, b: { $| } })'],
    ['after a string containing a URL', "db.c.find({ u: 'http://x/y', b: { $| } })"],
    ['after a line comment containing a slash', 'db.c.find({ // a/b\n  b: { $| } })']
  ];

  it.each(completes)('still offers query operators %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$regex')).toBe(true);
    // ...and only query operators. A scan that recovers the wrong context is no better.
    expect(offered.has('$toUpper')).toBe(false);
    expect(offered.has('$group')).toBe(false);
  });

  it('keeps the stage list after a $function body whose regex holds a brace', () => {
    // `REGEX_MAY_START_HERE` must allow a keyword, so the `/` after `return` is a regex. Otherwise
    // the `{` inside it goes onto the bracket stack and never comes off, and every later stage
    // position stops being one.
    const body = 'function(x) { return /\\{/.test(x) }';
    const offered = offeredAt(
      `${AGG}\n  { $addFields: { x: { $function: { body: ${body}, args: [], lang: 'js' } } } },\n  { $| }\n])`
    );
    expect(offered.has('$lookup')).toBe(true);
    expect(offered.has('$group')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });
});

describe('a string value set belongs to whatever OWNS the key', () => {
  // A key means the option only inside the thing that HAS that option. A rule keyed on the
  // property name alone would give an ordinary field of the same name the option's values.
  it.each([
    'unit',
    'level',
    'locale',
    'timezone',
    'type',
    'bsonType',
    'whenMatched',
    'whenNotMatched',
    'granularity',
    'normalization',
    'method',
    'format',
    'startOfWeek',
    'to'
  ])('offers nothing for an ordinary field named %s', (key) => {
    expect(offeredAt(`db.collection('o').find({ ${key}: '|' })`).size).toBe(0);
  });

  it.each([
    ['$convert.to', `${AGG}{ $project: { x: { $convert: { to: '|' } } } }])`, 'int'],
    ['$type', "db.collection('o').find({ a: { $type: '|' } })", 'string'],
    ['$dateAdd.unit', `${AGG}{ $addFields: { d: { $dateAdd: { unit: '|' } } } }])`, 'day'],
    ['$densify.range.unit', `${AGG}{ $densify: { range: { unit: '|' } } }])`, 'day'],
    [
      'a window range unit',
      `${AGG}{ $setWindowFields: { output: { r: { window: { unit: '|' } } } } }])`,
      'day'
    ],
    [
      '$dateDiff.startOfWeek',
      `${AGG}{ $project: { d: { $dateDiff: { startOfWeek: '|' } } } }])`,
      'monday'
    ],
    [
      '$jsonSchema.bsonType',
      "db.collection('o').find({ $jsonSchema: { bsonType: '|' } })",
      'object'
    ],
    [
      'a nested $jsonSchema.bsonType',
      "db.collection('o').find({ $jsonSchema: { properties: { a: { bsonType: '|' } } } })",
      'string'
    ],
    [
      '$geometry.type',
      "db.collection('o').find({ l: { $geoWithin: { $geometry: { type: '|' } } } })",
      'Point'
    ],
    ['$merge.whenMatched', `${AGG}{ $merge: { whenMatched: '|' } }])`, 'merge'],
    ['$merge.whenNotMatched', `${AGG}{ $merge: { whenNotMatched: '|' } }])`, 'insert'],
    ['$score.normalization', `${AGG}{ $score: { normalization: '|' } }])`, 'sigmoid'],
    [
      '$dateToString.format',
      `${AGG}{ $project: { d: { $dateToString: { format: '|' } } } }])`,
      '%Y'
    ],
    [
      '$dateFromString.format',
      `${AGG}{ $project: { d: { $dateFromString: { format: '|' } } } }])`,
      '%Y'
    ],
    [
      'a readConcern option',
      "db.collection('o').aggregate([], { readConcern: { level: '|' } })",
      'majority'
    ],
    // ...and the CURSOR-METHOD spelling of the same thing, which has no key above the cursor.
    [
      'a .readConcern() call',
      "db.collection('o').find({}).readConcern({ level: '|' })",
      'majority'
    ],
    [
      'a collation option',
      "db.collection('o').aggregate([], { collation: { locale: '|' } })",
      'en'
    ],
    ['a .collation() call', "db.collection('o').find({}).collation({ locale: '|' })", 'en']
  ])('still offers the set inside %s', (_name, code, expected) => {
    expect(offeredAt(code).has(expected)).toBe(true);
  });

  it.each([
    '$dateToString',
    '$dateFromString',
    '$dateToParts',
    '$dateAdd',
    '$dateTrunc',
    '$hour',
    '$year',
    '$month',
    '$dayOfWeek',
    '$isoWeek',
    '$millisecond'
  ])('offers timezones inside %s', (op) => {
    // The thirteen date-PARTS operators have no schema entry, so scoping `timezone` to the
    // operators that declare it would empty every one of them.
    expect(
      offeredAt(`${AGG}{ $project: { x: { ${op}: { date: '$d', timezone: '|' } } } }])`).has('UTC')
    ).toBe(true);
  });

  it('answers with the NEAREST owner when two claim the same key', () => {
    // `method` means two things, so asking "is this owner anywhere above me" would give a `$median`
    // nested inside a `$fill` BOTH sets at once.
    const nested = offeredAt(
      `${AGG}{ $fill: { output: { a: { value: { $median: { method: '|' } } } } } }])`
    );
    expect(nested.has('approximate')).toBe(true);
    expect(nested.has('linear')).toBe(false);
    expect(nested.has('locf')).toBe(false);
    // ...and the $fill's own `method` still answers with the fill methods.
    expect(offeredAt(`${AGG}{ $fill: { output: { a: { method: '|' } } } }])`).has('linear')).toBe(
      true
    );
  });

  it('tells the two granularities apart', () => {
    const bucket = offeredAt(`${AGG}{ $bucketAuto: { granularity: '|' } }])`);
    expect(bucket.has('R5')).toBe(true);
    expect(bucket.has('hours')).toBe(false);
    const series = offeredAt(`${AGG}{ $out: { coll: 'c', timeseries: { granularity: '|' } } }])`);
    expect(series.has('hours')).toBe(true);
    expect(series.has('R5')).toBe(false);
  });
});

describe('required flags match the MongoDB version matrix', () => {
  it.each([
    ['$unionWith', 'coll'],
    ['$geoNear', 'distanceField'],
    // `$lookup.from` must be OMITTED when the sub-pipeline starts with `$documents`, the same rule
    // `$unionWith.coll` carries.
    ['$lookup', 'from']
  ])('does not mark %s.%s required', async (operator, key) => {
    // Both are conditional: `coll` must be OMITTED when the pipeline starts with $documents, and
    // `distanceField` is optional off time-series collections since MongoDB 8.1. Marking them
    // required would flag a legal omission as an error.
    const { operatorFields } = await import('@renderer/editor/mongodb/operatorSchemas');
    expect(operatorFields(operator).find((f) => f.name === key)?.required).toBeUndefined();
  });
});

describe('positions whose list came from the wrong family', () => {
  it('offers the JSON Schema vocabulary inside a $jsonSchema, at any depth', () => {
    // A JSON Schema nests inside itself, so its vocabulary is offered at any depth, not the
    // query-operator branch's `$gt` and `$in`.
    for (const code of [
      "db.collection('o').find({ $jsonSchema: { | } })",
      "db.collection('o').find({ $jsonSchema: { properties: { addr: { | } } } })",
      "db.collection('o').find({ $jsonSchema: { properties: { a: { properties: { b: { | } } } } } })",
      "db.collection('o').find({ $jsonSchema: { items: { | } } })"
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('bsonType')).toBe(true);
      expect(offered.has('minLength')).toBe(true);
      expect(offered.has('$gt')).toBe(false);
      expect(offered.has('$in')).toBe(false);
    }
  });

  it('offers nothing at the `properties` level itself, where the user names a field', () => {
    const offered = offeredAt("db.collection('o').find({ $jsonSchema: { properties: { | } } })");
    expect(offered.has('bsonType')).toBe(false);
  });

  it('treats an arrayFilters element as a query predicate', () => {
    // It is written in the OPTIONS argument, which `analyzeQuery` classifies as `update` along with
    // everything that is not argument 0. `$inc` and `$push` are wrong here.
    const offered = offeredAt(
      "db.collection('o').updateOne({}, { $set: {} }, { arrayFilters: [ { 'e.x': { $| } } ] })"
    );
    expect(offered.has('$gt')).toBe(true);
    expect(offered.has('$exists')).toBe(true);
    expect(offered.has('$inc')).toBe(false);
    expect(offered.has('$push')).toBe(false);
  });

  it('still offers update operators in the update document itself', () => {
    const offered = offeredAt("db.collection('o').updateOne({}, { $| }, { arrayFilters: [] })");
    expect(offered.has('$inc')).toBe(true);
    expect(offered.has('$gt')).toBe(false);
  });

  it('offers the metadata names $meta accepts', () => {
    const offered = offeredAt(
      "db.collection('o').find({}, { projection: { score: { $meta: '|' } } })"
    );
    expect(offered.has('textScore')).toBe(true);
    expect(offered.has('vectorSearchScore')).toBe(true);
  });
});

describe('nested option documents have their keys', () => {
  it.each([
    [
      '$out.timeseries',
      `${AGG}{ $out: { coll: 'c', timeseries: { | } } }])`,
      ['timeField', 'metaField', 'granularity']
    ],
    ['$merge.into', `${AGG}{ $merge: { into: { | } } }])`, ['db', 'coll']],
    [
      '$densify.range',
      `${AGG}{ $densify: { field: 'x', range: { | } } }])`,
      ['step', 'unit', 'bounds']
    ]
  ])('offers the keys of %s', (_name, code, keys) => {
    // All three are documents with a fixed shape, so the cursor inside one is offered its keys.
    const offered = offeredAt(code);
    for (const key of keys) expect(offered.has(key)).toBe(true);
  });

  it('still offers the parent keys at the parent level', () => {
    const out = offeredAt(`${AGG}{ $out: { | } }])`);
    expect(out.has('coll')).toBe(true);
    expect(out.has('timeseries')).toBe(true);
    expect(out.has('timeField')).toBe(false);
  });
});

describe('the regex skip does not swallow a division', () => {
  it.each([
    ['after a closing paren', 'db.c.find({ $expr: { a: (b+c)/2, d: { '],
    ['after a digit', 'db.c.find({ $expr: { a: 6/2, d: { '],
    ['after an identifier', 'db.c.find({ $expr: { a: x/y, d: { ']
  ])('keeps the chain intact %s', async (_name, text) => {
    // A `/` after a VALUE is division. Treating it as a regex would swallow the rest of the
    // document looking for a closing slash.
    const { enclosingOperatorChain } = await import(
      '@renderer/editor/mongodb/completion/completionHelpers'
    );
    expect(enclosingOperatorChain(text)).toContain('$expr');
  });
});

describe('multi-line string detection', () => {
  it.each([
    ['an apostrophe in a line comment', "// don't do this\ndb.c.find({ $", false],
    ['a backtick inside a double-quoted string', 'db.c.find({ a: "x ` y" , b: { $', false],
    ['a quote inside a regex literal', "db.c.find({ a: /it's/ , b: { $", false],
    ['a genuine multi-line template literal', 'const q = `one\ntwo $', true],
    ['a CLOSED template literal', 'const q = `one\ntwo`;\ndb.c.find({ $', false],
    // A backtick inside a REGEX is not a template opener. Read as one, it would swallow the rest of
    // the document and every later completion would come back empty.
    ['a backtick inside a regex literal', 'const r = /`/;\ndb.c.find({ $', false],
    // ...and the mirror: an apostrophe regex must not close over the template that follows it,
    // which would report "no string" and open the whole list INSIDE one.
    ['an apostrophe regex before a real template', "const r = /it's/; const q = `a\n$", true],
    // The template closes on the CURSOR'S line — the shape a line-local scan gets backwards.
    ['a template closed earlier on this line', 'const q = `one\ntwo`; db.c.find({ $', false]
  ] as Array<[string, string, boolean]>)('answers correctly for %s', async (_n, text, expected) => {
    const { isInsideMultilineString } = await import(
      '@renderer/editor/mongodb/completion/completionHelpers'
    );
    expect(isInsideMultilineString(text)).toBe(expected);
  });
});

describe('the bracket scan survives awkward text', () => {
  it.each([
    ['a regex containing a brace', 'db.c.find({ $expr: { a: /\\{/ , b: { '],
    ['a string containing a brace', 'db.c.find({ $expr: { a: "{" , b: { '],
    ['an escaped quote', 'db.c.find({ $expr: { a: "he said \\" { " , b: { '],
    ['a line comment containing a brace', 'db.c.find({ $expr: { // }\n  b: { '],
    ['a block comment between key and brace', 'db.c.find({ $expr: /* } */ { b: { ']
  ])('still resolves the chain through %s', async (_name, text) => {
    const { enclosingOperatorChain } = await import(
      '@renderer/editor/mongodb/completion/completionHelpers'
    );
    expect(enclosingOperatorChain(text)).toContain('$expr');
  });

  // A `$function` body is a whole JavaScript function, so a regex inside one follows a KEYWORD
  // rather than punctuation. A punctuation-only rule would not see it, the `{` inside the regex
  // would go onto the bracket stack and never come off, and the NEXT element of the pipeline
  // would stop being a stage position.
  const withBody = (body: string) =>
    `db.c.aggregate([{ $addFields: { x: { $function: { body: ${body}, args: [], lang: 'js' } } } }, { `;

  it.each([
    ['return', withBody('function(v) { return /\\{/.test(v) }')],
    ['typeof', withBody('function(v) { const t = typeof /\\{/; return t }')],
    ['case', withBody('function(v) { switch (v) { case /\\{/.source: break } }')],
    ['in', withBody('function(v) { return "a" in /\\{/ }')]
  ])('still sees a stage position after a regex following `%s`', async (_name, text) => {
    const { isAtPipelineStageLevel } = await import(
      '@renderer/editor/mongodb/completion/completionHelpers'
    );
    expect(isAtPipelineStageLevel(text)).toBe(true);
  });

  it.each([
    ['after a closing paren', 'db.c.find({ $expr: { a: (b+c)/2, d: { '],
    ['after a bare identifier', 'db.c.find({ $expr: { a: x/y, d: { '],
    [
      'after an identifier that merely ENDS in a keyword',
      'db.c.find({ $expr: { a: myreturn/2, d: { '
    ]
  ])('does not read a division as a regex %s', async (_name, text) => {
    // The keyword rule matches whole words only. `myreturn/2` is a division, and opening a regex
    // there would swallow the rest of the document hunting for a closing slash.
    const { enclosingOperatorChain } = await import(
      '@renderer/editor/mongodb/completion/completionHelpers'
    );
    expect(enclosingOperatorChain(text)).toContain('$expr');
  });
});

describe('sub-pipelines are still pipelines', () => {
  it.each([
    ['$facet', `${AGG}\n  { $facet: { a: [ { $| } ] } }\n])`],
    ['$facet, quoted branch name', `${AGG}\n  { $facet: { "a": [ { $| } ] } }\n])`],
    ['$unionWith', `${AGG}\n  { $unionWith: { coll: 'x', pipeline: [ { $| } ] } }\n])`],
    ['$lookup', `${AGG}\n  { $lookup: { from: 'u', pipeline: [ { $| } ], as: 'x' } }\n])`],
    ['$lookup, quoted key', `${AGG}\n  { $lookup: { "pipeline": [ { $| } ], as: 'x' } }\n])`],
    [
      'a $lookup nested in a $lookup',
      `${AGG}\n  { $lookup: { pipeline: [ { $lookup: { pipeline: [ { $| } ] } } ] } }\n])`
    ],
    ['$merge.whenMatched', `${AGG}\n  { $merge: { into: 't', whenMatched: [ { $| } ] } }\n])`]
  ])('offers stages at an element position inside a %s sub-pipeline', (_name, code) => {
    expect(offeredAt(code).has('$addFields')).toBe(true);
  });

  /**
   * The fusion stages' sub-pipelines do not offer `$addFields`. Each input pipeline of
   * `$rankFusion` / `$scoreFusion` must be a SELECTION pipeline, which "retrieves a set of
   * documents from a collection without performing any modifications after retrieval": only
   * `$match`, `$search`, `$vectorSearch`, `$sample`, `$sort`, `$skip` and `$limit` are legal, and
   * the manual says to do any modification after the fusion stage instead.
   *
   * The position rule is a key PATH: their pipelines sit two levels down, at
   * `input.pipelines.<name>`, which is what the row below checks.
   */
  it.each([
    ['$rankFusion', `${AGG}\n  { $rankFusion: { input: { pipelines: { v: [ { $| } ] } } } }\n])`],
    ['$scoreFusion', `${AGG}\n  { $scoreFusion: { input: { pipelines: { v: [ { $| } ] } } } }\n])`]
  ])('offers only the SELECTION stages inside a %s sub-pipeline', (_name, code) => {
    const offered = offeredAt(code);
    for (const ok of [
      '$match',
      '$geoNear',
      '$search',
      '$vectorSearch',
      '$sort',
      '$skip',
      '$limit'
    ]) {
      expect(offered.has(ok)).toBe(true);
    }
    // The modifying stages are rejected there, `$addFields` included.
    for (const no of ['$addFields', '$set', '$project', '$group', '$unwind', '$out', '$merge']) {
      expect(offered.has(no)).toBe(false);
    }
  });

  /**
   * The two fusion sets are NOT one set. The manual pages describe the same definition of a
   * selection pipeline, but the remaining difference is real: a RANKED pipeline may `$sample`, and
   * a SCORED one needs `$score` where its opener does not produce a score of its own. A union would
   * offer `$score` under `$rankFusion` and `$sample` under `$scoreFusion`. A set assembled from
   * prose needs the per-owner difference checked as carefully as the membership.
   */
  it('gives each fusion stage the one selection stage the other refuses', () => {
    const rank = offeredAt(
      `${AGG}\n  { $rankFusion: { input: { pipelines: { v: [ { $| } ] } } } }\n])`
    );
    expect(rank.has('$sample')).toBe(true);
    expect(rank.has('$score')).toBe(false);
    const score = offeredAt(
      `${AGG}\n  { $scoreFusion: { input: { pipelines: { v: [ { $| } ] } } } }\n])`
    );
    expect(score.has('$score')).toBe(true);
    expect(score.has('$sample')).toBe(false);
  });

  it('offers stages when the stage brace is not yet closed', () => {
    // The state the cursor is actually in while typing, and the one a bracket scan is most
    // likely to get wrong.
    expect(offeredAt(`${AGG}\n  { $|\n]);`).has('$match')).toBe(true);
  });

  it.each([
    ['$lookup', `${AGG}\n  { $lookup: { from: 'u', pipeline: [ { $| } ], as: 'x' } }\n])`],
    ['$unionWith', `${AGG}\n  { $unionWith: { coll: 'x', pipeline: [ { $| } ] } }\n])`],
    ['$facet', `${AGG}\n  { $facet: { a: [ { $| } ] } }\n])`],
    ['$rankFusion', `${AGG}\n  { $rankFusion: { input: { pipelines: { v: [ { $| } ] } } } }\n])`]
  ])('does NOT offer $out or $merge inside a %s sub-pipeline', (_name, code) => {
    // Both write the pipeline's result to a collection, so both are legal only as the last stage
    // of the OUTERMOST pipeline. MongoDB rejects them here.
    const offered = offeredAt(code);
    expect(offered.has('$out')).toBe(false);
    expect(offered.has('$merge')).toBe(false);
  });

  it('still offers $out and $merge at the TOP level, where they are valid', () => {
    const offered = offeredAt(`${AGG}\n  { $| }\n])`);
    expect(offered.has('$out')).toBe(true);
    expect(offered.has('$merge')).toBe(true);
  });

  it('offers only the six transformation stages in a $merge.whenMatched pipeline', () => {
    // The manual states this one as an allowlist — "can only consist of" — and it is the same
    // six an aggregation-style update takes.
    const offered = offeredAt(`${AGG}\n  { $merge: { into: 't', whenMatched: [ { $| } ] } }\n])`);
    for (const ok of ['$addFields', '$set', '$project', '$unset', '$replaceRoot', '$replaceWith']) {
      expect(offered.has(ok)).toBe(true);
    }
    for (const no of ['$match', '$group', '$sort', '$lookup', '$out', '$merge']) {
      expect(offered.has(no)).toBe(false);
    }
  });

  it('refuses the five extra stages $facet forbids', () => {
    const offered = offeredAt(`${AGG}\n  { $facet: { a: [ { $| } ] } }\n])`);
    for (const no of ['$collStats', '$facet', '$geoNear', '$indexStats', '$planCacheStats']) {
      expect(offered.has(no)).toBe(false);
    }
    // ...and nothing beyond them: a $facet branch is otherwise an ordinary pipeline.
    for (const ok of ['$match', '$group', '$sort', '$lookup', '$unwind']) {
      expect(offered.has(ok)).toBe(true);
    }
  });
});

describe('an array is a pipeline because of WHERE it is, not what precedes it', () => {
  it('does not read a user field named `pipeline` as one', () => {
    // The owner check must not accept ANY ancestor: a projected document with a `pipeline` field
    // written inside a $lookup's OWN sub-pipeline would otherwise collect all 49 stages.
    const code = `${AGG}\n  { $lookup: { from: 'u', pipeline: [ { $project: { pipeline: [ { $| } ] } } ], as: 'x' } }\n])`;
    const offered = offeredAt(code);
    expect(offered.has('$match')).toBe(false);
    expect(offered.has('$group')).toBe(false);
    // ...and the expression list, which IS valid in a projected value, is intact.
    expect(offered.has('$toUpper')).toBe(true);
  });

  it('does not read a user array nested inside a $facet branch as one', () => {
    const code = `${AGG}\n  { $facet: { a: [ { $project: { p: [ { $| } ] } } ] } }\n])`;
    expect(offeredAt(code).has('$match')).toBe(false);
  });

  it('does not read the second array of a $concatArrays as a call argument', () => {
    // "a `(` or `,` sits before the `[`" is true of `[[], [ … ]]` too.
    const code = `${AGG}\n  { $project: { x: { $concatArrays: [[], [ { $| } ]] } } }\n])`;
    expect(offeredAt(code).has('$match')).toBe(false);
  });

  it.each([
    ['an ordinary function call', `${AGG}\n  { $match: { x: foo([ { | } ]) } }\n])`],
    ['insertMany, whose array holds documents', "db.collection('o').insertMany([ { | } ])"],
    ['bulkWrite, whose array holds write operations', "db.collection('o').bulkWrite([ { | } ])"]
  ])('does not read %s as a pipeline', (_name, code) => {
    // Being an element of an ARGUMENT LIST is not enough: the call has to be one whose array
    // argument is a pipeline.
    expect(offeredAt(code).has('$match')).toBe(false);
  });
});

describe('closed string-value sets', () => {
  const cases: Array<[string, string, string]> = [
    [
      '$merge.whenMatched',
      `${AGG}\n  { $merge: { into: "t", whenMatched: "|" } }\n])`,
      'keepExisting'
    ],
    [
      '$merge.whenNotMatched',
      `${AGG}\n  { $merge: { into: "t", whenNotMatched: "|" } }\n])`,
      'discard'
    ],
    [
      '$bucketAuto.granularity',
      `${AGG}\n  { $bucketAuto: { groupBy: "$x", buckets: 4, granularity: "|" } }\n])`,
      'POWERSOF2'
    ],
    [
      '$score.normalization',
      `${AGG}\n  { $score: { score: 1, normalization: "|" } }\n])`,
      'sigmoid'
    ],
    ['$fill method', `${AGG}\n  { $fill: { output: { a: { method: "|" } } } }\n])`, 'locf'],
    [
      '$dateToString.format',
      `${AGG}\n  { $project: { d: { $dateToString: { date: "$a", format: "|" } } } }\n])`,
      '%Y-%m-%d'
    ],
    [
      'timezone',
      `${AGG}\n  { $project: { d: { $dateToString: { date: "$a", timezone: "|" } } } }\n])`,
      'UTC'
    ],
    [
      '$dateTrunc.startOfWeek',
      `${AGG}\n  { $project: { d: { $dateTrunc: { date: "$a", unit: "week", startOfWeek: "|" } } } }\n])`,
      'monday'
    ]
  ];

  it.each(cases)('offers values for %s', (_name, code, expected) => {
    expect(offeredAt(code).has(expected)).toBe(true);
  });

  it('scopes $convert.to by the enclosing operator rather than the whole document', () => {
    // A `$convert` that has already closed must not scope later `to:` keys. Matching it by regex
    // over the whole document would offer BSON type names for every later `to:` in the query.
    const offered = offeredAt(
      `${AGG}\n  { $project: { a: { $convert: { input: "$x", to: "int" } }, b: { $lookup: { to: "|" } } } }\n])`
    );
    expect(offered.has('objectId')).toBe(false);
  });

  it('still offers them inside the operator that owns them', () => {
    const offered = offeredAt(
      `${AGG}\n  { $project: { a: { $convert: { input: "$x", to: "|" } } } }\n])`
    );
    expect(offered.has('objectId')).toBe(true);
  });
});

describe('a pipeline element is a stage document and nothing else', () => {
  it.each([
    ['the top level', `${AGG}\n  { $| }\n])`],
    ['a bare brace', `${AGG}\n  { | }\n])`],
    ['a sub-pipeline', `${AGG}\n  { $lookup: { pipeline: [ { $| } ] } }\n])`]
  ])('offers no expressions at %s', (_name, code) => {
    // A stage position offers the stages only. Adding the expression list on top would put
    // `$toUpper` and `$dateAdd` beside `$match` in `aggregate([{ $ }])`.
    const offered = offeredAt(code);
    expect(offered.has('$match')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    expect(offered.has('$dateAdd')).toBe(false);
    expect(offered.has('$max')).toBe(false);
  });

  it.each([
    ['a $project value', `${AGG}\n  { $project: { x: { $| } } }\n])`],
    ['a $documents element', `${AGG}\n  { $documents: [ { $| } ] }\n])`]
  ])('still offers expressions at %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$match')).toBe(false);
  });

  /**
   * A `$switch` BRANCH does not offer `$toUpper`. A branch is `{ case: <expression>, then:
   * <expression> }` and the manual states both keys and no others, so the cursor after `{` is a
   * KEY position with a closed set of two: no `$`-prefixed word may stand there. The resolver must
   * not answer `expression` for a key position it cannot otherwise classify.
   *
   * The two keys are still offered by typing `{`, and the branch's VALUES are still expressions.
   * Those are the directions that would be worse to get wrong, and the case below asserts both.
   */
  it('names the operator above a nested body in the docs title', () => {
    const { model, position } = at(
      `${AGG}\n  { $project: { x: { $switch: { branches: [ { | } ] } } } }\n])`
    );
    const offered = provider(model, position).suggestions.find((item) => item.label === 'case');
    expect(offered?.documentation).toMatchObject({
      value: expect.stringMatching(/^\*\*\$switch\.case\*\*/)
    });
  });

  it('offers a $switch branch its two keys, and expressions in their VALUES', () => {
    const key = offeredAt(
      `${AGG}\n  { $project: { x: { $switch: { branches: [ { $| } ] } } } }\n])`
    );
    expect(key.has('$toUpper')).toBe(false);
    expect(key.has('$match')).toBe(false);
    const braced = offeredAt(
      `${AGG}\n  { $project: { x: { $switch: { branches: [ { | } ] } } } }\n])`
    );
    expect(braced.has('case')).toBe(true);
    expect(braced.has('then')).toBe(true);
    const value = offeredAt(
      `${AGG}\n  { $project: { x: { $switch: { branches: [ { case: { $| } } ] } } } }\n])`
    );
    expect(value.has('$toUpper')).toBe(true);
  });

  /**
   * A `$group` value offers accumulators, not `$toUpper`. MongoDB requires an ACCUMULATOR in that
   * slot and rejects anything else with "The field 'n' must be an accumulator object", so the 149
   * ordinary expressions offered beside the accumulators would all be invalid. The resolver
   * refuses them by construction; the ledger entry is in `resolverShadow.client.test.ts`.
   *
   * The accumulator's ARGUMENT is a different position and is still an expression: narrowing it
   * would hide all 149 where they belong.
   */
  it('offers accumulators and NOT ordinary expressions at a $group value', () => {
    const slot = offeredAt(`${AGG}\n  { $group: { _id: 1, n: { $| } } }\n])`);
    expect(slot.has('$sum')).toBe(true);
    expect(slot.has('$push')).toBe(true);
    expect(slot.has('$toUpper')).toBe(false);
    expect(slot.has('$add')).toBe(false);
    expect(slot.has('$match')).toBe(false);
    // ...and inside the accumulator, expressions are back.
    const argument = offeredAt(`${AGG}\n  { $group: { _id: 1, n: { $sum: { $| } } } }\n])`);
    expect(argument.has('$toUpper')).toBe(true);
    expect(argument.has('$add')).toBe(true);
    expect(argument.has('$push')).toBe(false);
  });
});

describe('a $facet branch refuses the search stages too', () => {
  it('does not offer $search, $searchMeta or $vectorSearch', () => {
    // All three must be the FIRST stage of a pipeline, which a `$facet` branch is not.
    const offered = offeredAt(`${AGG}\n  { $facet: { r: [ { $| } ] } }\n])`);
    for (const no of ['$search', '$searchMeta', '$vectorSearch']) {
      expect(offered.has(no)).toBe(false);
    }
    expect(offered.has('$match')).toBe(true);
  });
});

/*
 * `$unionWith` accepts `$vectorSearch`. The `$vectorSearch` page states a CLOSED prohibition
 * list (view definitions, a `$lookup` sub-pipeline, a `$facet` stage) and `$unionWith` is not on
 * it; the `$unionWith` page's Restrictions section forbids exactly `$out` and `$merge`, so its
 * silence about `$vectorSearch` is an absence rather than a whitelist.
 */
describe('a $unionWith sub-pipeline may open with $vectorSearch', () => {
  const first = (stage: string) =>
    offeredAt(`${AGG}
  { $unionWith: { coll: 'x', pipeline: [ { ${stage} } ] } }
])`);

  it('offers all three search stages at the sub-pipeline first position', () => {
    const offered = first('$|');
    for (const ok of ['$search', '$searchMeta', '$vectorSearch']) {
      expect(offered.has(ok)).toBe(true);
    }
  });

  it('still refuses $vectorSearch in a $lookup sub-pipeline, which the page names', () => {
    const lookup = offeredAt(`${AGG}
  { $lookup: { from: 'u', pipeline: [ { $| } ], as: 'x' } }
])`);
    expect(lookup.has('$vectorSearch')).toBe(false);
  });

  it('keeps it to the FIRST position, since it must open its pipeline', () => {
    const later = first('$match: { a: 1 } }, { $|');
    expect(later.has('$vectorSearch')).toBe(false);
    expect(later.has('$sort')).toBe(true);
  });
});

describe('a template interpolation is code, not string content', () => {
  it('completes inside a `${ … }` hole', () => {
    // The scanner must not read a template as one string end to end: a query written in a hole is
    // not "inside a string".
    expect(offeredAt('const s = `x ${db.c.find({ $| })}`').size).toBeGreaterThan(0);
  });

  it.each([
    ['an escaped dollar-brace', 'const s = `a \\${notahole} b`;\ndb.c.find({ $| })'],
    ['nested holes', 'const s = `a ${`b ${1} c`} d`;\ndb.c.find({ $| })'],
    ['a brace inside a hole', 'const s = `${ {x:1} }`;\ndb.c.find({ $| })'],
    ['a string inside a hole', 'const s = `${ "}" }`;\ndb.c.find({ $| })'],
    ['an interpolated collection name', 'db.collection(`${e}_o`).find({ $| })']
  ])('keeps the query after %s working', (_name, code) => {
    expect(offeredAt(code).has('$regex')).toBe(true);
  });

  it.each([
    ['plain template text', 'const s = `x $|`'],
    ['line two of a template', 'const s = `x\ny $|']
  ])('still suppresses in %s', (_name, code) => {
    expect(offeredAt(code).size).toBe(0);
  });
});

describe('the fourth review’s smaller findings', () => {
  it('completes an operator name containing a digit', () => {
    // The partial-operator pattern must allow digits, so `$log1` matches `$log10`.
    expect(offeredAt(`${AGG}\n  { $project: { m: { $log1| } } }\n])`).has('$log10')).toBe(true);
  });

  it('finds the callee through a comment before its paren', () => {
    expect(offeredAt('db.c.aggregate /* explain */ ([ { $| } ])').has('$match')).toBe(true);
  });

  it('treats $vectorSearch.filter as a query predicate', () => {
    const offered = offeredAt(`${AGG}\n  { $vectorSearch: { filter: { s: { $| } } } }\n])`);
    expect(offered.has('$nin')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('offers the accumulator expression forms inside a find() $expr', () => {
    // The aggregation `$expr` branch and the `find()` one offer the same forms.
    const offered = offeredAt("db.collection('o').find({ $expr: { $| } })");
    expect(offered.has('$max')).toBe(true);
    expect(offered.has('$map')).toBe(true);
  });

  it.each([
    ['$densify.range.bounds', `${AGG}{ $densify: { range: { bounds: "|" } } }])`, 'full'],
    [
      '$changeStream.fullDocument',
      `${AGG}{ $changeStream: { fullDocument: "|" } }])`,
      'updateLookup'
    ],
    [
      '$changeStream.fullDocumentBeforeChange',
      `${AGG}{ $changeStream: { fullDocumentBeforeChange: "|" } }])`,
      'off'
    ],
    ['$convert.format', `${AGG}{ $project: { d: { $convert: { format: "|" } } } }])`, 'base64']
  ])('offers the closed value set for %s', (_name, code, expected) => {
    expect(offeredAt(code).has(expected)).toBe(true);
  });

  it('keeps the two `format` sets apart', () => {
    // `$convert`'s is a binData spelling; `$dateToString`'s is a date pattern.
    const convert = offeredAt(`${AGG}{ $project: { d: { $convert: { format: "|" } } } }])`);
    const dateToString = offeredAt(
      `${AGG}{ $project: { d: { $dateToString: { format: "|" } } } }])`
    );
    expect(convert.has('%Y')).toBe(false);
    expect(dateToString.has('base64')).toBe(false);
  });

  it('offers the window bounds as ARRAY elements', () => {
    const inWindow = (body: string): Set<string> =>
      offeredAt(`${AGG}{ $setWindowFields: { output: { r: { window: ${body} } } } }])`);
    expect(inWindow('{ documents: ["|"] }').has('unbounded')).toBe(true);
    expect(inWindow('{ documents: ["unbounded", "|"] }').has('current')).toBe(true);
    expect(inWindow('{ range: ["|"] }').has('unbounded')).toBe(true);
    // ...and an ordinary field of either name gets nothing.
    expect(offeredAt(`db.collection('o').find({ documents: ["|"] })`).size).toBe(0);
  });

  it('offers the $setWindowFields window keys', () => {
    const offered = offeredAt(
      `${AGG}{ $setWindowFields: { output: { t: { $sum: 1, window: { | } } } } }])`
    );
    for (const key of ['documents', 'range', 'unit']) expect(offered.has(key)).toBe(true);
  });

  it('keeps $jsonSchema recursive at any depth', () => {
    const deep = `db.collection('o').find({ $jsonSchema: { properties: { a: { properties: { b: { properties: { c: { properties: { d: { properties: { e: { | } } } } } } } } } } } })`;
    expect(offeredAt(deep).has('bsonType')).toBe(true);
  });

  it('does NOT read an ordinary field named range or window as an option owner', () => {
    // Both are ordinary English words: `find({ range: { unit: "|" } })` on an application document
    // must not get date units.
    expect(offeredAt(`db.collection('o').find({ range: { unit: "|" } })`).size).toBe(0);
    expect(offeredAt(`db.collection('o').find({ window: { unit: "|" } })`).size).toBe(0);
    // ...while the real one still resolves, through its OPERATOR.
    expect(offeredAt(`${AGG}{ $densify: { range: { unit: "|" } } }])`).has('day')).toBe(true);
  });
});

describe('the options-document calls', () => {
  // `findAndModify`, `bulkWrite`, `createCollection` and `watch` take options documents. There is
  // no single family for an options document: the answer depends on the key.
  it.each([
    ['findAndModify query', 'db.c.findAndModify({ query: { s: { $| } } })'],
    ['bulkWrite filter', 'db.c.bulkWrite([{ updateOne: { filter: { s: { $| } } } }])'],
    ['createCollection validator', "db.createCollection('v', { validator: { s: { $| } } })"]
  ])('offers query operators under %s', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$inc')).toBe(false);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it.each([
    ['findAndModify', 'db.c.findAndModify({ update: { $| } })'],
    ['bulkWrite', 'db.c.bulkWrite([{ updateOne: { filter: {}, update: { $| } } }])']
  ])('offers update operators under %s update DOCUMENT', (_name, code) => {
    const offered = offeredAt(code);
    expect(offered.has('$inc')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });

  it.each([
    ['findAndModify', 'db.c.findAndModify({ update: [{ $| }] })'],
    ['bulkWrite', 'db.c.bulkWrite([{ updateOne: { filter: {}, update: [{ $| }] } }])']
  ])('offers the six update-pipeline stages under %s update ARRAY', (_name, code) => {
    // Only the bracket shape says whether an `update:` is a document or a pipeline.
    const offered = offeredAt(code);
    for (const ok of ['$addFields', '$set', '$project', '$unset', '$replaceRoot', '$replaceWith']) {
      expect(offered.has(ok)).toBe(true);
    }
    expect(offered.has('$match')).toBe(false);
    expect(offered.has('$inc')).toBe(false);
  });

  it('offers nothing but field paths in an inserted document', () => {
    // A top-level `$` key is illegal in a MongoDB document.
    expect(offeredAt('db.c.insertMany([{ $| }])').size).toBe(0);
    expect(offeredAt('db.c.insertOne({ $| })').size).toBe(0);
  });

  it('treats a createCollection view pipeline as a pipeline, minus the writes', () => {
    const offered = offeredAt("db.createCollection('v', { viewOn: 'c', pipeline: [{ $| }] })");
    expect(offered.has('$match')).toBe(true);
    expect(offered.has('$group')).toBe(true);
    // A view is read-only.
    expect(offered.has('$out')).toBe(false);
    expect(offered.has('$merge')).toBe(false);
  });

  it('gives watch() the eight change-stream stages', () => {
    const offered = offeredAt('db.c.watch([{ $| }])');
    for (const ok of ['$match', '$project', '$addFields', '$replaceRoot', '$redact', '$unset']) {
      expect(offered.has(ok)).toBe(true);
    }
    // A change stream runs over EVENTS, so it can neither write nor group.
    for (const no of ['$out', '$merge', '$group', '$lookup', '$sort']) {
      expect(offered.has(no)).toBe(false);
    }
  });
});

describe('sixteen stages must come first', () => {
  const FIRST_ONLY = ['$geoNear', '$collStats', '$changeStream', '$search', '$indexStats'];

  it('offers them at the first element', () => {
    const offered = offeredAt(`${AGG}\n  { $| }\n])`);
    for (const s of FIRST_ONLY) expect(offered.has(s)).toBe(true);
  });

  it.each([
    ['the second element', `${AGG}\n  { $match: {} },\n  { $| }\n])`],
    ['the third element', `${AGG}\n  { $match: {} },\n  { $sort: {} },\n  { $| }\n])`],
    ['a bare brace after one stage', `${AGG}\n  { $match: {} },\n  { | }\n])`],
    ['after a trailing comma', `${AGG}{ $match: {} },{ $| },])`]
  ])('withholds them at %s', (_name, code) => {
    const offered = offeredAt(code);
    for (const s of FIRST_ONLY) expect(offered.has(s)).toBe(false);
    // ...and the ordinary stages are untouched.
    expect(offered.has('$group')).toBe(true);
    expect(offered.has('$lookup')).toBe(true);
  });

  it('counts elements by comma DEPTH, so a comma inside a stage is not a separator', () => {
    // Answered from the scan's own comma count rather than from `priorStages`, which also sees
    // stages written AFTER the cursor — and a wrong answer here HIDES a stage.
    const offered = offeredAt(`${AGG}{ $match: { a: 1, b: 2, c: 3 } }, { $| }])`);
    expect(offered.has('$geoNear')).toBe(false);
    expect(
      offeredAt(`${AGG}{ $match: { a: 1, b: 2 } }])`.replace('$match', '$| ')).size
    ).toBeGreaterThan(0);
  });

  it('lets a SUB-pipeline judge first-ness for itself', () => {
    const first = offeredAt(`${AGG}{ $match: {} }, { $lookup: { pipeline: [{ $| }] } }])`);
    expect(first.has('$geoNear')).toBe(true);
    const second = offeredAt(`${AGG}{ $lookup: { pipeline: [{ $match: {} }, { $| }] } }])`);
    expect(second.has('$geoNear')).toBe(false);
  });

  it('offers $documents only on the DATABASE', () => {
    // It synthesises its own input, so the server rejects it on a collection.
    expect(offeredAt(`${AGG}{ $| }])`).has('$documents')).toBe(false);
    expect(offeredAt('db.aggregate([{ $| }])').has('$documents')).toBe(true);
  });
});

describe('Atlas Search clause bodies', () => {
  const inSearch = (body: string): Set<string> => offeredAt(`${AGG}{ $search: ${body} }])`);

  it.each([
    ['text', '{ text: { | } }', ['query', 'path', 'fuzzy', 'matchCriteria']],
    ['phrase', '{ phrase: { | } }', ['query', 'path', 'slop']],
    ['autocomplete', '{ autocomplete: { | } }', ['query', 'path', 'tokenOrder']],
    ['equals', '{ equals: { | } }', ['path', 'value']],
    ['range', '{ range: { | } }', ['path', 'gt', 'lte']],
    ['regex', '{ regex: { | } }', ['query', 'allowAnalyzedField']],
    ['queryString', '{ queryString: { | } }', ['defaultPath', 'query']],
    ['geoWithin', '{ geoWithin: { | } }', ['box', 'circle', 'geometry']],
    ['near', '{ near: { | } }', ['origin', 'pivot']],
    ['compound', '{ compound: { | } }', ['must', 'should', 'mustNot', 'filter']]
  ])('gives %s its own keys', (_name, body, keys) => {
    // Each clause has its own keys, not only its name.
    const offered = inSearch(body);
    for (const key of keys) expect(offered.has(key)).toBe(true);
  });

  it('nests compound without limit', () => {
    expect(inSearch('{ compound: { must: [{ | }] } }').has('text')).toBe(true);
    expect(inSearch('{ compound: { must: [{ text: { | } }] } }').has('query')).toBe(true);
    const deep =
      '{ compound: { must: [{ compound: { must: [{ compound: { should: [{ range: { | } }] } }] } }] } }';
    expect(inSearch(deep).has('gt')).toBe(true);
  });

  it('gives $searchMeta its facet clause', () => {
    expect(offeredAt(`${AGG}{ $searchMeta: { | } }])`).has('facet')).toBe(true);
    expect(offeredAt(`${AGG}{ $searchMeta: { facet: { | } } }])`).has('operator')).toBe(true);
    expect(offeredAt(`${AGG}{ $searchMeta: { facet: { operator: { | } } } }])`).has('text')).toBe(
      true
    );
  });

  it('never suggests the $searchClause pointer target itself', () => {
    // It is a pseudo-operator that exists only as the target of `sameAs`.
    expect(offeredAt(`${AGG}{ $| }])`).has('$searchClause')).toBe(false);
    expect(offeredAt(`${AGG}{ $project: { x: { $| } } }])`).has('$searchClause')).toBe(false);
  });
});

/**
 * The `'options'` context, added for `findAndModify`/`bulkWrite`/`createCollection`, routes by
 * the enclosing KEY, and a key is a coarse signal: it must respect `$expr`, match only at the
 * right depth, and know `arrayFilters` and `let`.
 */
describe('the options context, corrected', () => {
  it('lets $expr open the expression family, as it does everywhere else', () => {
    const offered = offeredAt("db.createCollection('c', { validator: { $expr: { $| } } })");
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });

  it('offers query operators under arrayFilters', () => {
    const offered = offeredAt(
      'db.c.findAndModify({ update: {}, arrayFilters: [ { "i.x": { $| } } ] })'
    );
    expect(offered.has('$gte')).toBe(true);
    expect(offered.has('$exists')).toBe(true);
  });

  it('offers expressions under let, which is not an update', () => {
    const offered = offeredAt('db.c.findAndModify({ let: { t: { $| } } })');
    expect(offered.has('$add')).toBe(true);
    expect(offered.has('$literal')).toBe(true);
    expect(offered.has('$inc')).toBe(false);
  });

  it('matches a call pipeline key by PATH, not by appearing anywhere', () => {
    // `pipeline` inside a validator is an application field, not the view's defining pipeline.
    const nested = offeredAt("db.createCollection('c', { validator: { pipeline: [ { $| } ] } })");
    expect(nested.has('$match')).toBe(false);
    // ...while the real one still resolves.
    const real = offeredAt("db.createCollection('v', { viewOn: 'c', pipeline: [ { $| } ] })");
    expect(real.has('$match')).toBe(true);
    // ...and so does a bulkWrite update, which sits one user-named level below the call.
    const bulk = offeredAt('db.c.bulkWrite([ { updateOne: { filter: {}, update: [ { $| } ] } } ])');
    expect(bulk.has('$set')).toBe(true);
  });
});

/**
 * The schema tables and the lexical helpers. Each case has its negative: several fixes NARROWED
 * a list, and a narrowing that goes too far is the failure this suite exists to catch.
 */
describe('round five: the schema tables answer where they were silent', () => {
  it('offers the Atlas Search span clause, and its span-only body', () => {
    const clauses = offeredAt(`${AGG}{ $search: { | } }])`);
    expect(clauses.has('span')).toBe(true);
    // The span family is NOT offered beside the ordinary clauses — it lives one level in.
    expect(clauses.has('subtract')).toBe(false);
    const inSpan = offeredAt(`${AGG}{ $search: { span: { | } } }])`);
    expect(missingFrom(['term', 'contains', 'first', 'near', 'or', 'subtract'], inSpan)).toEqual(
      []
    );
    // A span holds spans, not text clauses: the two pointer targets are deliberately disjoint.
    expect(inSpan.has('text')).toBe(false);
    expect(inSpan.has('compound')).toBe(false);
  });

  it('offers the score and fuzzy modifier keys, which were declared as leaves', () => {
    const withText = (mod: string): string =>
      `${AGG}{ $search: { text: { path: 'a', query: 'b', ${mod}: { | } } } }])`;
    const score = offeredAt(withText('score'));
    expect(missingFrom(['boost', 'constant', 'function'], score)).toEqual([]);
    const fuzzy = offeredAt(withText('fuzzy'));
    expect(missingFrom(['maxEdits', 'prefixLength', 'maxExpansions'], fuzzy)).toEqual([]);
    // Neither is a clause position, and neither is the text operator's own body.
    expect(score.has('text')).toBe(false);
    expect(fuzzy.has('path')).toBe(false);
    // ...and the three modifiers have bodies of their OWN: giving `score` its keys and leaving
    // `boost` a leaf would just move the empty list down a level.
    expect(missingFrom(['value', 'path'], offeredAt(withText('score: { boost')))).toEqual([]);
    expect(offeredAt(withText('score: { constant')).has('value')).toBe(true);
    expect(
      missingFrom(['score', 'log', 'multiply', 'gauss'], offeredAt(withText('score: { function')))
    ).toEqual([]);
  });

  it('offers $queryStats its own body keys', () => {
    // It is a first-stage operator, so it needs its own entry in the schema table.
    expect(offeredAt('db.aggregate([{ $queryStats: { | } }])').has('transformIdentifiers')).toBe(
      true
    );
    expect(
      missingFrom(
        ['algorithm', 'hmacKey'],
        offeredAt('db.aggregate([{ $queryStats: { transformIdentifiers: { | } } }])')
      )
    ).toEqual([]);
  });

  it('offers the fusion stages their input and combination keys', () => {
    const rankInput = offeredAt(`${AGG}{ $rankFusion: { input: { | } } }])`);
    expect(rankInput.has('pipelines')).toBe(true);
    const scoreInput = offeredAt(`${AGG}{ $scoreFusion: { input: { | } } }])`);
    expect(missingFrom(['pipelines', 'normalization'], scoreInput)).toEqual([]);
    // `normalization` is a $scoreFusion key. $rankFusion ranks, so there is nothing to rescale.
    expect(rankInput.has('normalization')).toBe(false);
    const combination = offeredAt(`${AGG}{ $scoreFusion: { combination: { | } } }])`);
    expect(missingFrom(['weights', 'method', 'expression'], combination)).toEqual([]);
  });

  it('recurses $jsonSchema through the composition keywords, not only properties', () => {
    for (const code of [
      'db.c.find({ $jsonSchema: { allOf: [ { | } ] } })',
      'db.c.find({ $jsonSchema: { anyOf: [ { | } ] } })',
      'db.c.find({ $jsonSchema: { oneOf: [ { | } ] } })',
      'db.c.find({ $jsonSchema: { not: { | } } })',
      'db.c.find({ $jsonSchema: { patternProperties: { "^a": { | } } } })',
      'db.c.find({ $jsonSchema: { additionalItems: { | } } })'
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('bsonType')).toBe(true);
      expect(offered.has('minLength')).toBe(true);
      // A schema document is not a predicate.
      expect(offered.has('$gt')).toBe(false);
    }
    // They are offered at the top level too.
    const top = offeredAt('db.c.find({ $jsonSchema: { | } })');
    expect(
      missingFrom(
        ['allOf', 'anyOf', 'oneOf', 'not', 'patternProperties', 'dependencies', 'multipleOf'],
        top
      )
    ).toEqual([]);
    // `encrypt` is a $jsonSchema keyword only in an encryption rule map, never in a validator.
    expect(top.has('encrypt')).toBe(false);
  });

  it('gives $jsonSchema.type the JSON types and bsonType the BSON aliases', () => {
    const jsonTypes = offeredAt('db.c.find({ $jsonSchema: { type: "|" } })');
    expect(
      missingFrom(['object', 'array', 'number', 'boolean', 'string', 'null'], jsonTypes)
    ).toEqual([]);
    // `type` takes the SHORTER set: these are legal only under `bsonType`.
    expect(jsonTypes.has('objectId')).toBe(false);
    expect(jsonTypes.has('int')).toBe(false);
    expect(jsonTypes.has('long')).toBe(false);
    expect(
      missingFrom(
        ['objectId', 'int', 'long', 'double'],
        offeredAt('db.c.find({ $jsonSchema: { bsonType: "|" } })')
      )
    ).toEqual([]);
    // ...and a `type` inside $geometry still means GeoJSON, because the NEAREST owner wins.
    const geo = offeredAt(
      `${AGG}{ $match: { loc: { $geoWithin: { $geometry: { type: "|" } } } } }])`
    );
    expect(geo.has('Polygon')).toBe(true);
    expect(geo.has('object')).toBe(false);
  });

  it('hides $querySettings after a preceding stage, and offers it at the first', () => {
    expect(offeredAt('db.aggregate([{ $documents: [] }, { $| }])').has('$querySettings')).toBe(
      false
    );
    expect(offeredAt('db.aggregate([{ $| }])').has('$querySettings')).toBe(true);
  });
});

describe('round five: the lexical helpers', () => {
  /** A `$function` body carrying `code`, with the cursor at a second pipeline element after it. */
  const afterFunctionBody = (code: string): Set<string> =>
    offeredAt(
      [
        'db.c.aggregate([',
        '  { $addFields: { x: { $function: {',
        `    body: function(v) { ${code} },`,
        "    args: ['$x'], lang: 'js'",
        '  } } } },',
        '  { $| }',
        '])'
      ].join('\n')
    );

  it('reads a regex after a control-statement ) as a regex, not a divisor', () => {
    // The `{` inside `/\{/` must not join the bracket stack, or every stage after it loses its
    // routing: the second element would be offered 167 expressions and not one of the 32 legal
    // stages.
    const offered = afterFunctionBody('if (v) /\\{/.test(v)');
    expect(offered.has('$match')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    expect(afterFunctionBody('while (v) /\\{/.test(v)').has('$match')).toBe(true);
  });

  it('still reads a / after a value-yielding ) as division', () => {
    // The direction that must not regress: `(a + b) / 2` is arithmetic, and reading it as a regex
    // would swallow the rest of the body instead.
    expect(afterFunctionBody('return (v + 1)/2').has('$match')).toBe(true);
    expect(afterFunctionBody('return f(v)/2').has('$match')).toBe(true);
  });

  /**
   * The SEPARATE-ARGUMENT form of `aggregate()` offers no stages, because this app is not mongosh.
   * The manual line "if you do not specify the pipeline as an array, you cannot specify the options
   * parameter" documents the SHELL method. What runs here is the Node driver, whose signature is
   * `aggregate(pipeline?: Document[], options?)` on both `Collection` and `Db`, and the sandbox's
   * proxy forwards the arguments untouched. A non-array pipeline throws, so completing this form
   * would offer to help write code that cannot run.
   */
  it('offers NO stages in the separate-argument form, which the driver rejects', () => {
    expect(offeredAt('db.aggregate({ $currentOp: {} }, { $| })').size).toBe(0);
    expect(offeredAt('db.c.aggregate({ $match: {} }, { $| })').size).toBe(0);
    // The array form is untouched, at the element and inside a stage body alike.
    expect(offeredAt('db.aggregate([{ $| }])').has('$currentOp')).toBe(true);
    expect(
      offeredAt('db.c.aggregate([{ $match: {} }, { $project: { n: { $| } } }])').has('$toUpper')
    ).toBe(true);
  });

  it('does NOT offer stages in the options document of the array form', () => {
    // The manual makes the two spellings exclusive: with an array pipeline, argument 2 is OPTIONS.
    // Getting this backwards would put 49 stages in a document that takes `allowDiskUse`.
    const options = offeredAt('db.aggregate([{ $currentOp: {} }], { $| })');
    expect(options.has('$match')).toBe(false);
    expect(options.has('$project')).toBe(false);
    // ...and an update's FILTER is argument 0, so "the first argument is not an array" must not
    // reach it.
    const filter = offeredAt('db.c.updateOne({ $| }, {})');
    expect(filter.has('$match')).toBe(false);
    expect(filter.has('$gt')).toBe(true);
  });

  it('resolves a property key across a line boundary', () => {
    const offered = offeredAt(
      [
        'db.c.find({',
        '  a: {',
        '    $type: [',
        "      'string',",
        "      '|'",
        '    ]',
        '  }',
        '})'
      ].join('\n')
    );
    expect(missingFrom(['objectId', 'double', 'int'], offered)).toEqual([]);
    // ...without leaking the key of an array that has already CLOSED.
    expect(offeredAt("db.c.find({ a: { $type: ['string'] }, b: '|' })").has('objectId')).toBe(
      false
    );
  });

  it('keeps completing a collection name after a prefix is typed', () => {
    const typed = offeredWithCollections("db.collection('us|').find({})");
    expect(typed.has('users')).toBe(true);
    expect(typed.has('usage')).toBe(true);
    // ...filtered by what was typed...
    expect(typed.has('orders')).toBe(false);
    // ...and not offered in an ordinary string value that merely looks similar.
    expect(offeredWithCollections("db.collection('c').find({ name: 'us|' })").has('users')).toBe(
      false
    );
  });
});

/**
 * A pipeline OWNED by an options document is an aggregation region. These positions need the
 * shared resolver: a key-based router cannot answer them.
 */
describe('round five: a pipeline OWNED by an options document is an aggregation region', () => {
  it('routes a stage BODY inside findAndModify update:[…] to expressions', () => {
    // The key router cannot answer this: `under('update')` is true here, but the cursor is inside
    // `$set`'s body in a PIPELINE, and only the bracket kind says so. It must offer the 167
    // expressions, as the identical position reached through the array-argument spelling does.
    const offered = offeredAt('db.c.findAndModify({ update: [{ $set: { t: { $| } } }] })');
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$add')).toBe(true);
    expect(offered.has('$inc')).toBe(false);
    expect(offered.has('$push')).toBe(false);
    // ...identical to the array-argument spelling of the same thing.
    const viaArrayArgument = offeredAt('db.c.updateOne({}, [{ $set: { t: { $| } } }])');
    expect([...offered].sort()).toEqual([...viaArrayArgument].sort());
    // ...and bulkWrite, one user-named level further down.
    const bulk = offeredAt(
      'db.c.bulkWrite([{ updateOne: { filter: {}, update: [{ $set: { t: { $| } } }] } }])'
    );
    expect(bulk.has('$toUpper')).toBe(true);
    expect(bulk.has('$inc')).toBe(false);
  });

  it('does NOT treat an application field named pipeline or update as one', () => {
    // Two conditions have to hold: the bracket must be a `[`, AND the key must sit at a path the
    // call declares a pipeline at. `validator: { pipeline: [ … ] }` is an application field inside
    // a JSON Schema, and routing it to the aggregation rules would offer 167 expressions where the
    // validator's predicate belongs.
    const predicateOperators = offeredAt("db.createCollection('v', { validator: { a: { $| } } })");
    for (const code of [
      "db.createCollection('v', { validator: { pipeline: [ { $| } ] } })",
      "db.createCollection('v', { validator: { update: [ { $| } ] } })",
      'db.c.findAndModify({ query: { pipeline: [ { $| } ] } })'
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('$regex')).toBe(true);
      expect(offered.has('$exists')).toBe(true);
      expect(offered.has('$toUpper')).toBe(false);
      expect(offered.has('$match')).toBe(false);
      // ...and it is exactly what an ordinary predicate in the same document gets.
      expect([...offered].sort()).toEqual([...predicateOperators].sort());
    }
  });

  it('still routes a real update DOCUMENT to update operators', () => {
    // `update: { … }` is a document, not a pipeline.
    const offered = offeredAt('db.c.findAndModify({ update: { $| } })');
    expect(offered.has('$inc')).toBe(true);
    expect(offered.has('$set')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('routes a $match inside a createCollection view pipeline to query operators', () => {
    // Stage-type detection must not run only when the context is already `aggregation`: a view
    // pipeline stays `options`, and this position would offer NOTHING AT ALL.
    const offered = offeredAt(
      "db.createCollection('v', { viewOn: 'c', pipeline: [{ $match: { a: { $| } } }] })"
    );
    expect(offered.has('$gt')).toBe(true);
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$in')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    // ...and a $project in the same pipeline is still an expression position. Asserted with
    // `$regex`, which is query-ONLY: `$gt` is both a query operator and an aggregation expression,
    // so its presence says nothing about which family answered.
    const project = offeredAt(
      "db.createCollection('v', { viewOn: 'c', pipeline: [{ $project: { x: { $| } } }] })"
    );
    expect(project.has('$toUpper')).toBe(true);
    expect(project.has('$regex')).toBe(false);
  });
});

describe('round five: the database / collection split, in both directions', () => {
  it('offers only source-producing stages at the FIRST element of db.aggregate()', () => {
    const first = offeredAt('db.aggregate([{ $| }])');
    expect(first.has('$currentOp')).toBe(true);
    expect(first.has('$documents')).toBe(true);
    expect(first.has('$listLocalSessions')).toBe(true);
    // A database pipeline has no underlying collection, so these cannot stand first.
    expect(first.has('$match')).toBe(false);
    expect(first.has('$group')).toBe(false);
    expect(first.has('$indexStats')).toBe(false);
  });

  it('offers ordinary stages AFTER a source-producing first stage', () => {
    // The manual's own example is `db.aggregate([{ $currentOp: … }, { $match: … }])`, so the rule
    // is about the first POSITION and not about the pipeline.
    const later = offeredAt('db.aggregate([{ $currentOp: {} }, { $| }])');
    expect(later.has('$match')).toBe(true);
    expect(later.has('$group')).toBe(true);
  });

  it('hides database-only stages from a collection pipeline, in BOTH spellings', () => {
    for (const code of [
      "db.collection('c').aggregate([{ $| }])",
      // The shell shorthand, whose collection name comes back null. The split must not be read off
      // the name.
      'db.orders.aggregate([{ $| }])'
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('$currentOp')).toBe(false);
      expect(offered.has('$documents')).toBe(false);
      expect(offered.has('$listLocalSessions')).toBe(false);
      // ...while the ordinary stages are all still there.
      expect(offered.has('$match')).toBe(true);
      expect(offered.has('$group')).toBe(true);
      expect(offered.has('$indexStats')).toBe(true);
    }
  });
});

describe('round six', () => {
  it('keeps $sampleRate to $match, and out of every other predicate slot', () => {
    // The two editors must agree: the stage editor never offers it in a slot. `$sampleRate` is a
    // `$match` extension; a `$geoNear.query` is an ordinary query document.
    for (const code of [
      'db.c.aggregate([{ $geoNear: { query: { $| } } }])',
      'db.c.aggregate([{ $graphLookup: { restrictSearchWithMatch: { $| } } }])'
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('$sampleRate')).toBe(false);
      expect(offered.has('$gt')).toBe(true);
    }
    expect(offeredAt('db.c.aggregate([{ $match: { $| } }])').has('$sampleRate')).toBe(true);
  });

  it('hides $documents from a sub-pipeline that already names a source', () => {
    // `$documents` synthesises its own input, so it is legal in a `$lookup` only when `from` is
    // omitted. The schema table says so in its own description.
    const withFrom = offeredAt(
      "db.c.aggregate([{ $lookup: { from: 'users', pipeline: [{ $| }], as: 'u' } }])"
    );
    expect(withFrom.has('$documents')).toBe(false);
    expect(withFrom.has('$match')).toBe(true);
    expect(
      offeredAt("db.c.aggregate([{ $unionWith: { coll: 'x', pipeline: [{ $| }] } }])").has(
        '$documents'
      )
    ).toBe(false);
    // ...and it stays where the sub-pipeline has no source of its own.
    expect(
      offeredAt("db.c.aggregate([{ $lookup: { pipeline: [{ $| }], as: 'u' } }])").has('$documents')
    ).toBe(true);
  });

  it('offers update operators only at the TOP level of an update document', () => {
    // `{ $set: { profile: { | } } }` sets `profile` to a literal object. `$inc` there is a FIELD
    // called `$inc`, which MongoDB rejects.
    expect(offeredAt('db.c.updateOne({}, { $set: { profile: { $| } } })').size).toBe(0);
    expect(offeredAt('db.c.findAndModify({ update: { $set: { p: { $| } } } })').size).toBe(0);
    // ...while the top level still gets them, and arrayFilters is still a predicate.
    expect(offeredAt('db.c.updateOne({}, { $| })').has('$inc')).toBe(true);
    expect(
      offeredAt("db.c.updateOne({}, { $set: {} }, { arrayFilters: [{ 'i.x': { $| } }] })").has(
        '$gte'
      )
    ).toBe(true);
  });

  it('offers no operator family inside a $jsonSchema', () => {
    // Its whole vocabulary is plain keys. Typing `$` in one must not open the query operators, even
    // though the position is a filter.
    expect(offeredAt('db.c.find({ $jsonSchema: { $| } })').size).toBe(0);
    expect(offeredAt('db.c.find({ $jsonSchema: { properties: { a: { $| } } } })').size).toBe(0);
    // ...but the `$jsonSchema` KEY itself is still a query operator.
    expect(offeredAt('db.c.find({ $js| })').has('$jsonSchema')).toBe(true);
  });

  it('requires the fusion stages to OPEN the pipeline', () => {
    // Each carries its own input pipelines, which read the collection independently, so there is
    // nothing for a preceding stage to feed them.
    const later = offeredAt('db.c.aggregate([{ $match: {} }, { $| }])');
    expect(later.has('$rankFusion')).toBe(false);
    expect(later.has('$scoreFusion')).toBe(false);
    const first = offeredAt('db.c.aggregate([{ $| }])');
    expect(first.has('$rankFusion')).toBe(true);
    expect(first.has('$scoreFusion')).toBe(true);
  });

  it('offers $geoNear in a fusion selection pipeline', () => {
    // `$geoNear` belongs in both fusion sets; `$score` belongs only in `$scoreFusion`, which is
    // pinned separately above.
    const offered = offeredAt(
      'db.c.aggregate([{ $rankFusion: { input: { pipelines: { a: [{ $| }] } } } }])'
    );
    for (const ok of ['$match', '$geoNear', '$search', '$vectorSearch', '$sort']) {
      expect(offered.has(ok)).toBe(true);
    }
    // ...and the modifying stages are still refused.
    for (const no of ['$project', '$addFields', '$group', '$unwind', '$out']) {
      expect(offered.has(no)).toBe(false);
    }
  });

  it('does not treat a stage key VALUE as a stage position', () => {
    // `aggregate([{ $limit: $| }])` is inside `$limit`. The element's own brace is still the
    // innermost one, but the pipeline-element test must say no, or it offers
    // `{ $limit: { $match: … } }`.
    const offered = offeredAt('db.c.aggregate([{ $limit: $| }])');
    expect(offered.has('$match')).toBe(false);
    expect(offered.has('$group')).toBe(false);
    // ...while a real element position is unaffected.
    expect(offeredAt('db.c.aggregate([{ $| }])').has('$match')).toBe(true);
  });

  it('offers the LITERAL values in the query editor, not only in the stage editor', () => {
    // The stage editor and the query editor must answer the same: both offer `1` / `-1` / `0`. Read
    // from `label`: a literal is a value, not a snippet, and carries no filterText.
    const labelsAt = (code: string): string[] => {
      const { model, position } = at(code);
      return provider(model, position).suggestions.map((s) => String(s.label));
    };
    for (const code of [
      'db.c.aggregate([{ $sort: { createdAt: | } }])',
      'db.c.find({}).sort({ createdAt: | })',
      // `sortBy` is a direction slot too, in both stages that carry one.
      'db.c.aggregate([{ $setWindowFields: { sortBy: { t: | } } }])',
      'db.c.aggregate([{ $fill: { sortBy: { t: | } } }])'
    ]) {
      const labels = labelsAt(code);
      expect(labels).toContain('1');
      expect(labels).toContain('-1');
    }
    // A projection takes the inclusion flags AND a computed expression.
    for (const code of [
      'db.c.aggregate([{ $project: { name: | } }])',
      'db.c.find({}, { projection: { name: | } })'
    ]) {
      const labels = labelsAt(code);
      expect(labels).toContain('1');
      expect(labels).toContain('0');
    }
    expect(labelsAt('db.c.aggregate([{ $project: { name: | } }])')).toContain('$toUpper');
  });

  it('offers a $vectorSearch.filter only the MQL subset it accepts', () => {
    // A PRE-FILTER, not a general predicate: the manual states the restriction as a closed set. It
    // "doesn't support other query operators, aggregation pipeline operators, or MongoDB Search
    // operators", so suggesting `$regex` and `$elemMatch` would offer a slot that rejects both. The
    // documented answer is to use `$search` instead.
    const offered = offeredAt(
      "db.c.aggregate([{ $vectorSearch: { index: 'v', path: 'e', queryVector: [], limit: 10, filter: { name: { $| } } } }])"
    );
    for (const ok of ['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$exists']) {
      expect(offered.has(ok)).toBe(true);
    }
    for (const no of ['$regex', '$elemMatch', '$text', '$size', '$all', '$mod']) {
      expect(offered.has(no)).toBe(false);
    }
    // ...and an ordinary $match predicate keeps the whole family.
    expect(offeredAt('db.c.aggregate([{ $match: { name: { $| } } }])').has('$regex')).toBe(true);
  });

  it('keeps the geo shape specifiers after a nested document closes', () => {
    // A match that ends at the first `}` would lose the modifiers after `$geometry: { … },`: the
    // operator is still open and only a document inside it has closed.
    const offered = offeredAt(
      "db.c.find({ location: { $near: { $geometry: { type: 'Point', coordinates: [0, 0] }, $| } } })"
    );
    expect(offered.has('$maxDistance')).toBe(true);
    expect(offered.has('$minDistance')).toBe(true);
    // ...and an ordinary filter still has none of them.
    expect(offeredAt('db.c.find({ total: { $| } })').has('$maxDistance')).toBe(false);
  });

  it('reads a regex after an ARROW as a regex', () => {
    // `v => /\{/.test(v)` is as common a `$function` body as the `function` keyword, and the brace
    // inside the regex must not corrupt the bracket stack, as with `if (v)` and `return`.
    const offered = offeredAt(
      [
        'db.c.aggregate([',
        '  { $addFields: { x: { $function: {',
        '    body: v => /\\{/.test(v),',
        "    args: ['$x'], lang: 'js'",
        '  } } } },',
        '  { $| }',
        '])'
      ].join('\n')
    );
    expect(offered.has('$match')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('handles the three call shapes nothing classified', () => {
    // Each would fall to the 255-entry catch-all if no table named the method or the argument.
    // `db.createView(name, on, [ … ])` passes its pipeline POSITIONALLY, and a view is read-only.
    const view = offeredAt("db.createView('activeUsers', 'users', [{ $| }])");
    expect(view.has('$match')).toBe(true);
    expect(view.has('$group')).toBe(true);
    expect(view.has('$out')).toBe(false);
    expect(view.has('$merge')).toBe(false);

    // The legacy `update()` takes a pipeline, so it must be in the set that decides whether a
    // method is recognised at all.
    const legacyPipeline = offeredAt('db.c.update({}, [{ $| }])');
    expect(legacyPipeline.has('$set')).toBe(true);
    expect(legacyPipeline.has('$match')).toBe(false);
    expect(offeredAt('db.c.update({}, { $| })').has('$inc')).toBe(true);
    expect(offeredAt('db.c.update({ $| }, {})').has('$gt')).toBe(true);

    // `createIndex`'s second argument holds `partialFilterExpression`, a query predicate.
    const partial = offeredAt(
      'db.c.createIndex({ status: 1 }, { partialFilterExpression: { status: { $| } } })'
    );
    expect(partial.has('$gt')).toBe(true);
    expect(partial.has('$exists')).toBe(true);
    expect(partial.has('$inc')).toBe(false);
    expect(partial.has('$toUpper')).toBe(false);
    // ...while the index KEYS argument takes no operators at all.
    expect(offeredAt('db.c.createIndex({ $| }, {})').size).toBe(0);
  });

  it('offers no operators in an options ARGUMENT, whatever the method', () => {
    // Argument 2 of a write method is its options document, and so is argument 1 of EVERY query
    // method, `find` and `findOne` included. Classifying them as an update and a projection would
    // offer a `hint` `$inc` in one and the 167 expressions in the other.
    expect(offeredAt('db.c.updateOne({}, {}, { hint: { x: $| } })').size).toBe(0);
    expect(offeredAt('db.c.deleteMany({}, { hint: { x: $| } })').size).toBe(0);
    expect(offeredAt('db.c.updateOne({}, {}, { $| })').size).toBe(0);
    // ...and `find`'s second argument is an options document like the rest, so a key that is not
    // an option takes nothing either: the projection is reached through `projection:`.
    expect(offeredAt('db.c.find({}, { total: { $| } })').size).toBe(0);
    expect(offeredAt('db.c.find({}, { projection: { total: { $| } } })').has('$toUpper')).toBe(
      true
    );
    expect(
      offeredAt("db.c.updateOne({}, {}, { arrayFilters: [{ 'i.x': { $| } }] })").has('$gte')
    ).toBe(true);
    expect(offeredAt('db.c.updateOne({}, {}, { let: { v: { $| } } })').has('$toUpper')).toBe(true);
  });

  it('offers no operators in a bulkWrite inserted or replacement document', () => {
    // The catch-all would open all 255, the worst possible answer in a document whose whole key set
    // is known.
    expect(offeredAt('db.c.bulkWrite([{ insertOne: { document: { $| } } }])').size).toBe(0);
    expect(
      offeredAt('db.c.bulkWrite([{ replaceOne: { filter: {}, replacement: { $| } } }])').size
    ).toBe(0);
    // ...and a bulkWrite update PIPELINE still resolves to its six stages.
    expect(
      offeredAt('db.c.bulkWrite([{ updateOne: { filter: {}, update: [{ $| }] } }])').has('$set')
    ).toBe(true);
  });

  it('treats a cursor .sort() as a sort-direction position', () => {
    // `sort` must be known to a classifier. Otherwise it falls to "unknown context" and opens all
    // 255 in a document that accepts three things.
    const offered = offeredAt('db.c.find({}).sort({ score: $| })');
    expect(offered.has('$meta')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    expect(offered.has('$match')).toBe(false);
    // ...and an ordinary filter is untouched.
    expect(offeredAt('db.c.find({ $| })').has('$regex')).toBe(true);
  });

  it('offers an options-owned pipeline its expressions at a bare colon too', () => {
    // The colon gate must not be hard-gated on `ctx.type === 'aggregation'`: that would be a second
    // and weaker copy of the condition the resolver has already decided.
    const viaOptions = offeredAt('db.c.findAndModify({ update: [{ $set: { total: | } }] })');
    const viaArrayArgument = offeredAt('db.c.updateOne({}, [{ $set: { total: | } }])');
    expect(viaOptions.has('$toUpper')).toBe(true);
    expect([...viaOptions].sort()).toEqual([...viaArrayArgument].sort());
  });
});

describe('round seven', () => {
  it('offers an update operator ARGUMENT what that operator accepts', () => {
    // "Update operators live at the top level" is true of the operators and false of their
    // arguments, in exactly three cases.
    const pull = offeredAt('db.c.updateOne({}, { $pull: { scores: { $| } } })');
    expect(pull.has('$gte')).toBe(true);
    expect(pull.has('$in')).toBe(true);
    expect(pull.has('$each')).toBe(false);
    // The array-update operator table gives `$position`, `$slice` and `$sort` to `$push` ALONE;
    // `$addToSet` takes `$each` and nothing else. A rule true of the operator it was written for
    // can be one entry too wide for its neighbour.
    const push = offeredAt('db.c.updateOne({}, { $push: { scores: { $| } } })');
    for (const mod of ['$each', '$position', '$slice', '$sort']) {
      expect(push.has(mod)).toBe(true);
    }
    expect(push.has('$gte')).toBe(false);

    const addToSet = offeredAt('db.c.updateOne({}, { $addToSet: { scores: { $| } } })');
    expect(addToSet.has('$each')).toBe(true);
    for (const pushOnly of ['$position', '$slice', '$sort']) {
      expect(addToSet.has(pushOnly)).toBe(false);
    }
    expect(addToSet.has('$gte')).toBe(false);

    // ...and everything else nested really is a plain value.
    expect(offeredAt('db.c.updateOne({}, { $set: { profile: { $| } } })').size).toBe(0);
  });

  it('recognises the modern projection key, not only the legacy one', () => {
    // `fields` is findAndModify's spelling; `projection` is what every modern method calls it, so
    // recognising only the legacy name would drop the common one into the no-operators fallback.
    const labels = (code: string): string[] => {
      const { model, position } = at(code);
      return provider(model, position).suggestions.map((s) => String(s.label));
    };
    const modern = labels('db.c.findOneAndUpdate({}, { $set: {} }, { projection: { name: | } })');
    expect(modern).toContain('1');
    expect(modern).toContain('0');
    expect(modern).toContain('$toUpper');
  });

  it('offers a createIndex key specification its directions and index types', () => {
    // Argument 0 is the key SPEC, not an options document: classifying the whole call as options
    // would leave it with nothing.
    const labels = (code: string): string[] => {
      const { model, position } = at(code);
      return provider(model, position).suggestions.map((s) => String(s.label));
    };
    const keys = labels('db.c.createIndex({ createdAt: | })');
    expect(keys).toContain('1');
    expect(keys).toContain('-1');
    expect(keys).toContain('"text"');
    expect(keys).toContain('"2dsphere"');
    // ...and a `hint` is the same kind of key pattern.
    expect(labels('db.c.aggregate([], { hint: { createdAt: | } })')).toContain('1');
    // The options argument still takes no operators.
    expect(offeredAt('db.c.createIndex({ a: 1 }, { $| })').size).toBe(0);
  });

  it('reads an OPTION key from the call inwards, and stops at user data', () => {
    // Searching the whole chain with `indexOf` would match an option name at any depth, so a field
    // called `let` inside a bulkWrite inserted DOCUMENT would be routed as configuration.
    expect(offeredAt('db.c.bulkWrite([{ insertOne: { document: { let: { $| } } } }])').size).toBe(
      0
    );
    // ...and the outermost option still wins over a nested field of the same name: `update` here
    // is an application field inside a validator.
    const nested = offeredAt("db.createCollection('v', { validator: { update: [ { $| } ] } })");
    expect(nested.has('$regex')).toBe(true);
    expect(nested.has('$inc')).toBe(false);
  });

  it('resolves a key across a comment', () => {
    const offered = offeredAt('db.c.aggregate([{ $match: /* predicate */ $| }])');
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$group')).toBe(false);
  });

  it('switches to expressions inside $expr, even at a nested brace', () => {
    // `ctx.type` is still `query` inside an `$expr`, so a nested `{ value: { | } }` must not be
    // offered `$regex` where `$expr` has switched to expressions.
    const offered = offeredAt('db.c.find({ $expr: { $eq: [{ value: { | } }, 1] } })');
    expect(offered.has('$add')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
    // ...while an ordinary field brace in a filter is still a predicate, and a stage body's KEY
    // position still offers no expressions at all.
    expect(offeredAt('db.c.find({ name: { | } })').has('$regex')).toBe(true);
    expect(offeredAt('db.c.aggregate([{ $project: { | } }])').size).toBe(0);
  });

  it('narrows the three predicate slots the manual documents as narrower', () => {
    const partial = offeredAt(
      'db.c.createIndex({ s: 1 }, { partialFilterExpression: { s: { $| } } })'
    );
    for (const ok of ['$eq', '$gt', '$exists', '$type', '$in']) expect(partial.has(ok)).toBe(true);
    for (const no of ['$regex', '$ne', '$nin', '$text', '$where']) {
      expect(partial.has(no)).toBe(false);
    }
    const arrayFilters = offeredAt(
      'db.c.updateOne({}, { $set: {} }, { arrayFilters: [{ i: { $| } }] })'
    );
    expect(arrayFilters.has('$gte')).toBe(true);
    for (const no of ['$expr', '$text', '$where']) expect(arrayFilters.has(no)).toBe(false);
  });

  it('gives $currentDate its own two $type values', () => {
    // `$type` is also a query operator that is its own scope, so the unscoped rule would answer
    // first and offer all 22 BSON aliases where two are legal.
    const offered = offeredAt("db.c.updateOne({}, { $currentDate: { seenAt: { $type: '|' } } })");
    expect(offered.has('date')).toBe(true);
    expect(offered.has('timestamp')).toBe(true);
    expect(offered.has('objectId')).toBe(false);
    // ...and the query operator still gets the full alias list.
    expect(offeredAt("db.c.find({ v: { $type: '|' } })").has('objectId')).toBe(true);
  });

  it('hides $vectorSearch where it may not run', () => {
    // It must run against the collection itself, so a sub-pipeline and a view both refuse it.
    expect(
      offeredAt("db.c.aggregate([{ $lookup: { from: 'x', pipeline: [{ $| }], as: 'x' } }])").has(
        '$vectorSearch'
      )
    ).toBe(false);
    expect(offeredAt("db.createView('v', 'c', [{ $| }])").has('$vectorSearch')).toBe(false);
    // ...and it is still offered at an ordinary first stage.
    expect(offeredAt('db.c.aggregate([{ $| }])').has('$vectorSearch')).toBe(true);
  });

  it('gives a positional createView pipeline context inside its stage bodies too', () => {
    const offered = offeredAt("db.createView('v', 'c', [{ $project: { name: { $| } } }])");
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$match')).toBe(false);
  });

  it('does not let a nested field named `from` hide $documents', () => {
    const offered = offeredAt(
      "db.c.aggregate([{ $lookup: { let: { from: '$seed' }, pipeline: [{ $| }], as: 'r' } }])"
    );
    expect(offered.has('$documents')).toBe(true);
  });
});

describe('round five: the remaining routing findings', () => {
  it('offers no operators in a REPLACEMENT document', () => {
    // `replaceOne` and `findOneAndReplace` swap the whole document, so a top-level `$` key is
    // rejected. They are not updates and must not offer `$set` and `$inc`.
    expect(offeredAt('db.c.replaceOne({}, { $| })').size).toBe(0);
    expect(offeredAt('db.c.findOneAndReplace({}, { $| })').size).toBe(0);
    // ...while a real update still gets them.
    expect(offeredAt('db.c.updateOne({}, { $| })').has('$set')).toBe(true);
  });

  it('offers accumulators before the braces are typed', () => {
    // `values: $|` opens no bracket, so a path-based rule would answer as if the cursor were in
    // `$group`'s own body and hide the accumulator-only names at the one moment they are hardest to
    // guess.
    const offered = offeredAt('db.c.aggregate([{ $group: { _id: null, values: $| } }])');
    expect(offered.has('$push')).toBe(true);
    expect(offered.has('$addToSet')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    // ...and `_id` is a declared key, so it is NOT an accumulator slot.
    const id = offeredAt('db.c.aggregate([{ $group: { _id: $| } }])');
    expect(id.has('$toUpper')).toBe(true);
    expect(id.has('$push')).toBe(false);
  });

  it('completes a QUOTED operator key, in both editors', () => {
    // MongoDB accepts a quoted key and a formatter emits one for anything with a dot in it, but
    // the cursor is then inside a string, which every path suppressed.
    expect(offeredAt("db.c.aggregate([{ '$ma|' }])").has('$match')).toBe(true);
    const quoted = offeredAt("db.c.find({ a: { '$g|' } })");
    expect(quoted.has('$gt')).toBe(true);
    expect(quoted.has('$gte')).toBe(true);
    // An ordinary string value is still suppressed: this fires only for a `$`-prefixed KEY.
    expect(offeredAt("db.c.find({ a: 'some text $| ' })").size).toBe(0);
  });

  it('does NOT treat a quoted FIELD REFERENCE as an operator key', () => {
    // `'$` inside a VALUE is a field path, as in `{ $project: { x: '$total' } }`, the commonest use
    // of a `$` inside a string. Accepting any quote as the predecessor of an operator key would
    // offer 167 aggregation expressions in place of the field paths that belong. A quoted key is
    // one written where a KEY goes: after `{` or `,`.
    for (const code of [
      "db.c.aggregate([{ $project: { x: '$|' } }])",
      "db.c.aggregate([{ $group: { _id: '$|' } }])",
      "db.c.aggregate([{ $addFields: { y: { $toUpper: '$|' } } }])"
    ]) {
      const offered = offeredAt(code);
      expect(offered.has('$toUpper')).toBe(false);
      expect(offered.has('$match')).toBe(false);
      expect(offered.has('$sum')).toBe(false);
    }
  });

  it('keeps a plain-key string owner out of a query predicate', () => {
    // Inside a FILTER every key is an application field, even `collation` and `readConcern`: this
    // is a query against documents that happen to have those fields, so it must not offer the 14
    // collation locales.
    expect(offeredAt("db.c.find({ collation: { locale: '|' } })").size).toBe(0);
    expect(offeredAt("db.c.find({ readConcern: { level: '|' } })").size).toBe(0);
    // ...while the real options positions still answer.
    expect(offeredAt("db.c.find({}).collation({ locale: '|' })").has('en')).toBe(true);
    expect(offeredAt("db.c.find({}).readConcern({ level: '|' })").has('majority')).toBe(true);
    // ...and an OPERATOR owner needs no such guard, since no field is called `$jsonSchema`.
    expect(offeredAt("db.c.find({ $jsonSchema: { bsonType: '|' } })").has('objectId')).toBe(true);
  });
});

/**
 * The `{` path and the `$` path must offer the SAME family. They are two renderers over one
 * resolved position, so a narrowing written into `familiesFor` must apply to both. The check is
 * set EQUALITY rather than membership, because a failure here is extra entries on one of the two
 * paths, not a missing entry.
 */
describe('reaching a predicate by `{` offers what reaching it by `$` offers', () => {
  const bothWays = (code: string): { braced: string[]; triggered: string[] } => ({
    braced: [...offeredAt(code.replace('CARET', '|'))].sort(),
    triggered: [...offeredAt(code.replace('CARET', '$|'))].sort()
  });

  it.each([
    [
      'a partial-index filter',
      'db.c.createIndex(\n  { status: 1 },\n  { partialFilterExpression: { status: { CARET } } }\n)',
      12
    ],
    [
      'an arrayFilters element',
      'db.c.updateOne({}, { $set: {} }, { arrayFilters: [{ i: { CARET } }] })',
      30
    ],
    [
      'a $vectorSearch pre-filter',
      `${AGG}\n  { $vectorSearch: { index: "v", path: "e", filter: { status: { CARET } } } }\n])`,
      13
    ],
    ['an ordinary find filter', 'db.c.find({ status: { CARET } })', 33]
  ])('%s', (_name, code, expected) => {
    const { braced, triggered } = bothWays(code);
    expect(braced).toEqual(triggered);
    expect(braced.length).toBe(expected);
  });
});

/**
 * A key of an operator's own options document is a KEY position, and no `$` word may stand there.
 * `{ $dateAdd: { $| } }` must not offer the 167 expressions beside the four keys. The
 * discriminator is the SCHEMA: an operator that declares fields at this path takes keys, and one
 * that declares none takes a value.
 */
describe('an operator that declares its keys offers no operators in their place', () => {
  it.each([
    [
      '$dateAdd',
      `${AGG}\n  { $project: { x: { $dateAdd: { CARET } } } }\n])`,
      ['startDate', 'unit']
    ],
    ['$lookup', `${AGG}\n  { $lookup: { CARET } }\n])`, ['from', 'as']],
    ['$filter', `${AGG}\n  { $project: { x: { $filter: { CARET } } } }\n])`, ['input', 'cond']]
  ])('%s', (_name, code, keys) => {
    const triggered = offeredAt(code.replace('CARET', '$|'));
    expect(triggered.size).toBe(0);
    const braced = offeredAt(code.replace('CARET', '|'));
    for (const key of keys) expect(braced.has(key)).toBe(true);
  });

  it('leaves a VALUE inside that document an expression, and a schemaless body alone', () => {
    // One segment deeper resolves no fields, so the value keeps the whole expression family.
    expect(
      offeredAt(`${AGG}\n  { $project: { x: { $dateAdd: { startDate: { $| } } } } }\n])`).has(
        '$toUpper'
      )
    ).toBe(true);
    // `$match` and `$project` declare nothing — their keys are the user's own field names.
    expect(offeredAt(`${AGG}\n  { $match: { $| } }\n])`).has('$and')).toBe(true);
    // ...and an accumulator slot takes an accumulator AND `window`, so it is not a key-only place.
    expect(
      offeredAt(`${AGG}\n  { $setWindowFields: { output: { r: { $| } } } }\n])`).has('$sum')
    ).toBe(true);
  });
});

/**
 * Slots whose whole answer is a small closed set. The value-position gate must not be a second,
 * shorter copy of the families table: a slot answering `no-operators` with LITERALS attached
 * (correctly, since no operator is legal in it) must still offer them.
 */
describe('round eight', () => {
  it('offers $pop the two ends of the array and nothing else', () => {
    const offered = offeredAt('db.c.updateOne({}, { $pop: { scores: | } })');
    expect([...offered].sort()).toEqual(['-1', '1']);
  });

  it('offers $bit its three bitwise operations', () => {
    const offered = offeredAt('db.c.updateOne({}, { $bit: { flags: { | } } })');
    for (const key of ['and', 'or', 'xor']) expect(offered.has(key)).toBe(true);
    // The user's own field name sits above them, so that level offers no keys.
    expect(offeredAt('db.c.updateOne({}, { $bit: { | } })').size).toBe(0);
    // ...and the wildcard that makes the descent possible is never itself a suggestion.
    expect(offered.has('*')).toBe(false);
  });

  it('offers a wildcardProjection the include flags and no expressions', () => {
    const offered = offeredAt(
      'db.c.createIndex(\n  { "$**": 1 },\n  { wildcardProjection: { archived: | } }\n)'
    );
    expect([...offered].sort()).toEqual(['0', '1', 'false', 'true']);
  });

  it('offers a direction inside $push’s own $sort modifier', () => {
    const offered = offeredAt(
      'db.c.updateOne({}, {\n  $push: { scores: { $each: [], $sort: { value: | } } }\n})'
    );
    expect([...offered].sort()).toEqual(['-1', '1']);
  });

  it('offers a direction in $sortArray.sortBy, and expressions in its input', () => {
    const sortBy = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: "$items", sortBy: { price: | } } } } }\n])`
    );
    expect([...sortBy].sort()).toEqual(['-1', '1']);
    // The other half of the same operator is an ordinary expression slot, and narrowing BOTH is
    // the failure this shape invites.
    const input = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: { $| }, sortBy: { price: 1 } } } } }\n])`
    );
    expect(input.has('$concatArrays')).toBe(true);
  });

  it('no longer offers geoHaystack, removed in MongoDB 5.0', () => {
    const offered = offeredAt('db.c.createIndex({ location: | })');
    expect(offered.has('"geoHaystack"')).toBe(false);
    for (const kept of ['"2d"', '"2dsphere"', '"text"', '"hashed"', '1', '-1']) {
      expect(offered.has(kept)).toBe(true);
    }
  });

  it('gives $searchMeta the same count types as $search', () => {
    const meta = offeredAt(`${AGG}\n  { $searchMeta: { count: { type: "|" } } }\n])`);
    const search = offeredAt(`${AGG}\n  { $search: { count: { type: "|" } } }\n])`);
    expect([...meta].sort()).toEqual([...search].sort());
    expect(meta.has('lowerBound')).toBe(true);
  });
});

/**
 * Whether a sub-pipeline has a SOURCE is read from the code, not from the characters.
 *
 * `$documents` synthesises its own input, so it belongs in a `$lookup` sub-pipeline exactly when
 * the stage has no `from`. Searching the text for `from` is wrong in both directions at once: a
 * quoted `"from"` (what a document pasted from EJSON looks like) is missed, and a `from` written
 * in a COMMENT is found.
 */
describe('a sub-pipeline’s source is a key, not a mention of one', () => {
  const inLookup = (body: string): Set<string> =>
    offeredAt(
      `${AGG}\n  { $lookup: {\n    ${body}\n    pipeline: [{ $| }],\n    as: "u"\n  } }\n])`
    );

  it('hides $documents for a quoted `from`, exactly as for a bare one', () => {
    const quoted = inLookup('"from": "users",');
    const bare = inLookup('from: "users",');
    expect([...quoted].sort()).toEqual([...bare].sort());
    expect(quoted.has('$documents')).toBe(false);
    expect(quoted.has('$match')).toBe(true);
  });

  it('offers $documents when the only `from` is inside a comment', () => {
    expect(inLookup('/* from: */').has('$documents')).toBe(true);
    expect(inLookup('// from:\n').has('$documents')).toBe(true);
  });

  it('still offers $documents when the stage names no source at all', () => {
    expect(inLookup('').has('$documents')).toBe(true);
  });

  it('still hides it when a nested `let` is the only thing called from', () => {
    // A variable NAMED from is not a source.
    expect(inLookup('from: "users", let: { x: "$seed" },').has('$documents')).toBe(false);
    expect(inLookup('let: { from: "$seed" },').has('$documents')).toBe(true);
  });
});

/**
 * A key called `from` is a collection name in the four stages that mean it that way, and an
 * ordinary output field everywhere else. Keyed on the spelling alone, `{ $project: { from: "|" } }`
 * would be offered every collection in the database AND have its `$field` references suppressed,
 * because the collection branch reports that it answered.
 */
describe('a collection name needs an owning stage', () => {
  it('offers collections for $lookup.from and not for a $project field of the same name', () => {
    expect(
      offeredWithCollections(`${AGG}\n  { $lookup: { from: "|", as: "x" } }\n])`).has('users')
    ).toBe(true);
    expect(offeredWithCollections(`${AGG}\n  { $project: { from: "|" } }\n])`).has('users')).toBe(
      false
    );
  });

  it('offers them for $unionWith.coll and $merge.into, and not for their lookalikes', () => {
    expect(offeredWithCollections(`${AGG}\n  { $unionWith: { coll: "|" } }\n])`).has('users')).toBe(
      true
    );
    expect(offeredWithCollections(`${AGG}\n  { $merge: { into: "|" } }\n])`).has('users')).toBe(
      true
    );
    expect(offeredWithCollections(`${AGG}\n  { $project: { into: "|" } }\n])`).has('users')).toBe(
      false
    );
    expect(offeredWithCollections(`${AGG}\n  { $addFields: { coll: "|" } }\n])`).has('users')).toBe(
      false
    );
  });
});

/**
 * What a prior stage leaves in scope, for the two stages that RESHAPE and the one that adds.
 *
 * `extractStageOutputFields` takes the incoming fields as a fourth argument. Both
 * `$replaceRoot: { newRoot: "$profile" }` and the string form of `$replaceWith` resolve their
 * reference against it, and with nothing to resolve against they report "reshapes to nothing",
 * so the production caller must pass it.
 */
describe('a reshaping stage promotes the subdocument’s fields', () => {
  const AGGC = "db.collection('c').aggregate([";

  it.each([
    ['$replaceWith', `${AGGC}\n  { $replaceWith: "$profile" },\n  { $project: { x: "$|" } }\n])`],
    [
      '$replaceRoot',
      `${AGGC}\n  { $replaceRoot: { newRoot: "$profile" } },\n  { $project: { x: "$|" } }\n])`
    ]
  ])('%s', (_name, code) => {
    const offered = offeredWithFields(code);
    expect(offered.has('$name')).toBe(true);
    expect(offered.has('$age')).toBe(true);
    // The root's own fields are gone: that is what reshaping means.
    expect(offered.has('$amount')).toBe(false);
  });

  it('adds a $setWindowFields output field, as $addFields already did', () => {
    const windowed = offeredWithFields(
      `${AGGC}\n  { $setWindowFields: { output: { rolling: { $sum: "$amount" } } } },\n  { $project: { x: "$|" } }\n])`
    );
    const added = offeredWithFields(
      `${AGGC}\n  { $addFields: { rolling: 1 } },\n  { $project: { x: "$|" } }\n])`
    );
    expect([...windowed].sort()).toEqual([...added].sort());
    expect(windowed.has('$rolling')).toBe(true);
    // Additive, not reshaping: the incoming fields survive.
    expect(windowed.has('$amount')).toBe(true);
  });
});

/** `$collStats`'s two nested option documents are not leaves that offer all 167 expressions. */
describe('$collStats nested options', () => {
  it.each([
    ['latencyStats', 'histograms'],
    ['storageStats', 'scale']
  ])('%s offers %s', (outer, inner) => {
    const offered = offeredAt(`${AGG}\n  { $collStats: { ${outer}: { | } } }\n])`);
    expect(offered.has(inner)).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });
});

/**
 * Rules a cursor's own surroundings cannot express: what came BEFORE it in the pipeline.
 *
 * `$out` and `$merge` must be the last stage, and `$changeStreamSplitLargeEvent` "must be the last
 * stage" and may appear once. Every other stage rule is answered from the bracket stack, and none
 * of these can be, so the list after a write stage must be restricted explicitly.
 */
describe('nothing follows a stage that must be last', () => {
  it.each([
    ['$out', `${AGG}\n  { $out: "archive" },\n  { $| }\n])`],
    ['$merge', `${AGG}\n  { $merge: { into: "archive" } },\n  { $| }\n])`],
    [
      '$changeStreamSplitLargeEvent',
      'db.c.watch([\n  { $changeStreamSplitLargeEvent: {} },\n  { $| }\n])'
    ]
  ])('offers no stage after %s', (_name, code) => {
    expect(offeredAt(code).size).toBe(0);
  });

  it('does not fire without one, and reads CODE rather than characters', () => {
    const plain = offeredAt(`${AGG}\n  { $match: {} },\n  { $| }\n])`);
    expect(plain.has('$project')).toBe(true);
    expect(plain.has('$out')).toBe(true);
    // A `$out` inside a string or a comment is not a stage.
    expect(
      offeredAt(`${AGG}\n  { $addFields: { note: "{ $out: 1 }" } },\n  { $| }\n])`).has('$project')
    ).toBe(true);
    expect(
      offeredAt(`${AGG}\n  { $match: {} }, // { $out: 1 }\n  { $| }\n])`).has('$project')
    ).toBe(true);
    // A sub-pipeline is a different pipeline, and a half-typed element is not a stage yet.
    expect(
      offeredAt(
        `${AGG}\n  { $lookup: { from: "u", pipeline: [{ $match: {} }] } },\n  { $| }\n])`
      ).has('$project')
    ).toBe(true);
    expect(offeredAt(`${AGG}\n  { $match: {} },\n  { $ou| }\n])`).has('$out')).toBe(true);
    // ...and the write stage's own body still answers.
    expect(offeredAt(`${AGG}\n  { $out: { | } }\n])`).has('coll')).toBe(true);
  });
});

/** A `createView` pipeline reads a COLLECTION, and a view definition refuses the search stages. */
describe('a createView pipeline', () => {
  const view = (): Set<string> => offeredAt('db.createView("v", "c", [{ $| }])');

  it('hides the collectionless stages, because createView names its source', () => {
    for (const stage of ['$currentOp', '$documents', '$listClusterCatalog', '$querySettings']) {
      expect(view().has(stage)).toBe(false);
    }
  });

  it('hides the write stages and all three search stages', () => {
    // "$search cannot be used in: a view definition" — the stage's own Behavior section.
    for (const stage of ['$out', '$merge', '$search', '$searchMeta', '$vectorSearch']) {
      expect(view().has(stage)).toBe(false);
    }
  });

  it('still offers the ordinary stages', () => {
    for (const stage of ['$match', '$project', '$group', '$lookup', '$sort']) {
      expect(view().has(stage)).toBe(true);
    }
  });
});

/**
 * `$searchMeta`'s options are NOT `$search`'s. Narrowing needs a citation, and the obvious
 * inference is WRONG: `returnStoredSource` reads like an option about the documents a search
 * returns, but it is in `$searchMeta`'s table.
 */
describe('the two Search stages take different options', () => {
  const keysOf = (stage: string): Set<string> => offeredAt(`${AGG}\n  { ${stage}: { | } }\n])`);

  it('drops the five document-return options from $searchMeta', () => {
    const meta = keysOf('$searchMeta');
    for (const gone of ['highlight', 'searchAfter', 'searchBefore', 'sort', 'scoreDetails']) {
      expect(meta.has(gone)).toBe(false);
    }
    // ...and keeps the five its table does list, plus the facet collector.
    for (const kept of ['index', 'concurrent', 'count', 'returnScope', 'returnStoredSource']) {
      expect(meta.has(kept)).toBe(true);
    }
    expect(meta.has('facet')).toBe(true);
  });

  /*
   * `tracking` is on neither table, and absence from a table is not a statement that an option is
   * gone. MongoDB states it: the option was deprecated with "complete removal of support" in
   * February 2026, which is past.
   */
  it('offers tracking on neither stage', () => {
    expect(keysOf('$search').has('tracking')).toBe(false);
    expect(keysOf('$searchMeta').has('tracking')).toBe(false);
  });

  it('gives $search the two options its own table added, and facet as a collector', () => {
    const search = keysOf('$search');
    expect(search.has('returnScope')).toBe(true);
    expect(search.has('searchNodePreference')).toBe(true);
    // `<collector-name>` is a row in both tables, so `facet` is not $searchMeta-only.
    expect(search.has('facet')).toBe(true);
    // $searchMeta has no searchNodePreference row.
    expect(keysOf('$searchMeta').has('searchNodePreference')).toBe(false);
  });

  it('offers a facet DEFINITION its five keys and its three types', () => {
    const def = offeredAt(`${AGG}\n  { $searchMeta: { facet: { facets: { years: { | } } } } }\n])`);
    for (const key of ['type', 'path', 'numBuckets', 'boundaries', 'default']) {
      expect(def.has(key)).toBe(true);
    }
    expect(def.has('$toUpper')).toBe(false);
    // A facet's `type` is a nearer owner than the stage's count `type`.
    const types = offeredAt(
      `${AGG}\n  { $searchMeta: { facet: { facets: { years: { type: "|" } } } } }\n])`
    );
    expect([...types].sort()).toEqual(['date', 'number', 'string']);
    expect(
      offeredAt(`${AGG}\n  { $searchMeta: { count: { type: "|" } } }\n])`).has('lowerBound')
    ).toBe(true);
  });

  it('takes a direction, $meta or the structured form at $search.sort', () => {
    const value = offeredAt(`${AGG}\n  { $search: { sort: { released: | } } }\n])`);
    expect([...value].sort()).toEqual(['$meta', '-1', '1']);
    // ...and the structured form's own two keys.
    const structured = offeredAt(`${AGG}\n  { $search: { sort: { released: { | } } } }\n])`);
    expect(structured.has('order')).toBe(true);
    expect(structured.has('noData')).toBe(true);
    expect(structured.has('$toUpper')).toBe(false);
  });
});

/**
 * A sort value may be a SCALAR, and three rules must recognise more than the document form.
 *
 * `sortBy: 1` sorts an array of non-documents, and the three positions differ by whether a value
 * has been started: `sortBy: |` is a scalar direction, `sortBy: { |` is where a field NAME goes,
 * and `sortBy: { price: |` is a direction again. Reading only the key PATH makes the first two
 * indistinguishable, so the scalar form would keep the whole expression family.
 */
describe('round nine — scalar sort values', () => {
  it('offers directions for a scalar $sortArray.sortBy and a field name in its document', () => {
    const scalar = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: "$items", sortBy: | } } } }\n])`
    );
    expect([...scalar].sort()).toEqual(['-1', '1']);
    const inDocument = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: "$items", sortBy: { price: | } } } } }\n])`
    );
    expect([...inDocument].sort()).toEqual(['-1', '1']);
    // The key position inside the document is where a FIELD NAME goes, not a direction.
    const keyPosition = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: "$items", sortBy: { | } } } } }\n])`
    );
    expect(keyPosition.has('1')).toBe(false);
    expect(keyPosition.has('-1')).toBe(false);
  });

  it('offers directions for a scalar $push.$sort, without losing the modifiers', () => {
    const scalar = offeredAt('db.c.updateOne({}, { $push: { scores: { $each: [5], $sort: | } } })');
    expect([...scalar].sort()).toEqual(['-1', '1']);
    // The modifier list itself is still offered where the modifiers go.
    const modifiers = offeredAt('db.c.updateOne({}, { $push: { scores: { $| } } })');
    expect(modifiers.has('$each')).toBe(true);
    expect(modifiers.has('$sort')).toBe(true);
  });

  it('offers $meta by DEPTH in a $search sort, and not where `order` goes', () => {
    // The field's own value takes all three forms.
    const field = offeredAt(`${AGG}\n  { $search: { sort: { released: | } } }\n])`);
    expect([...field].sort()).toEqual(['$meta', '-1', '1']);
    // The structured form's `order` is stated as `1 | -1`, so `$meta` does not belong there.
    const order = offeredAt(`${AGG}\n  { $search: { sort: { released: { order: | } } } }\n])`);
    expect([...order].sort()).toEqual(['-1', '1']);
    // ...and `noData` beside it takes two strings, not a direction.
    const noData = offeredAt(`${AGG}\n  { $search: { sort: { released: { noData: "|" } } } }\n])`);
    expect([...noData].sort()).toEqual(['highest', 'lowest']);
  });
});

/**
 * A sub-pipeline's namespace. The stage editor and the query editor must answer the same.
 *
 * Whether a sub-pipeline has a source is not a property of having no `MongoContext`: a `$lookup`
 * whose `from` names a collection HAS one. So a stage editor open on `$lookup` must hide
 * `$documents`, `$currentOp` and `$queryStats`, as the query editor does through the shared
 * builder.
 */
describe('round nine — a sub-pipeline knows whether it has a source', () => {
  it('offers a source-less $unionWith first element only $documents', () => {
    // "If you omit the `coll` field, you must specify a `pipeline` field with a first stage of
    // `$documents`": the field table, stating a one-entry set.
    const first = offeredAt(`${AGG}\n  { $unionWith: { pipeline: [ { $| } ] } }\n])`);
    expect([...first]).toEqual(['$documents']);
    // With a `coll` it is an ordinary collection sub-pipeline again.
    const withColl = offeredAt(
      `${AGG}\n  { $unionWith: { coll: "other", pipeline: [ { $| } ] } }\n])`
    );
    expect(withColl.has('$match')).toBe(true);
    expect(withColl.has('$documents')).toBe(false);
    expect(withColl.has('$currentOp')).toBe(false);
  });
});

/**
 * A key may itself be `$`-prefixed, so gating the key branch on "no operator is being typed"
 * would hide exactly those: `$currentDate`'s `$type` must appear at the brace and still appear
 * when the user types the `$` to filter to it.
 */
describe('round nine — a $-prefixed KEY survives typing its $', () => {
  it('offers $currentDate its $type both ways, and its values after', () => {
    const braced = offeredAt('db.c.updateOne({}, { $currentDate: { lastSeen: { | } } })');
    expect(braced.has('$type')).toBe(true);
    const triggered = offeredAt('db.c.updateOne({}, { $currentDate: { lastSeen: { $| } } })');
    expect(triggered.has('$type')).toBe(true);
    const values = offeredAt('db.c.updateOne({}, { $currentDate: { lastSeen: { $type: "|" } } })');
    expect([...values].sort()).toEqual(['date', 'timestamp']);
  });

  it('does not let the widened gate leak ordinary keys into the operator list', () => {
    // `$lookup`'s keys do not start with `$`, so typing one offers none of them...
    expect(offeredAt(`${AGG}\n  { $lookup: { $| } }\n])`).size).toBe(0);
    // ...and `$dateAdd`, whose four keys are all plain, still answers nothing at its `$`.
    expect(offeredAt(`${AGG}\n  { $project: { x: { $dateAdd: { $| } } } }\n])`).size).toBe(0);
  });
});

/**
 * A document the table describes as EMPTY takes nothing. That is not the same as a document the
 * table says nothing about, which correctly falls through to the expression family.
 */
describe('round nine — an empty document is described, not unknown', () => {
  it.each([['count'], ['queryExecStats']])('$collStats.%s offers nothing', (option) => {
    expect(offeredAt(`${AGG}\n  { $collStats: { ${option}: { $| } } }\n])`).size).toBe(0);
  });

  it('still answers for the two that DO have options', () => {
    const latency = offeredAt(`${AGG}\n  { $collStats: { latencyStats: { | } } }\n])`);
    expect(latency.has('histograms')).toBe(true);
    const storage = offeredAt(`${AGG}\n  { $collStats: { storageStats: { | } } }\n])`);
    expect(storage.has('scale')).toBe(true);
  });
});

/** Both Search stages take the same clauses, so every clause value set belongs to both. */
describe('round nine — a Search clause is a clause in either stage', () => {
  it.each([
    ['matchCriteria', `{ text: { query: 'x', path: 'title', matchCriteria: '|' } }`, 'any'],
    ['tokenOrder', `{ autocomplete: { query: 'x', path: 'a', tokenOrder: '|' } }`, 'sequential'],
    ['relation', `{ geoShape: { relation: '|' } }`, 'within']
  ])('%s answers the same in $search and $searchMeta', (_key, body, expected) => {
    const search = offeredAt(`${AGG}\n  { $search: ${body} }\n])`);
    const meta = offeredAt(`${AGG}\n  { $searchMeta: ${body} }\n])`);
    expect([...search].sort()).toEqual([...meta].sort());
    expect(meta.has(expected)).toBe(true);
  });

  it('offers the object form of a Search path its three keys', () => {
    const offered = offeredAt(`${AGG}\n  { $search: { text: { query: 'x', path: { | } } } }\n])`);
    expect([...offered].sort()).toEqual(['multi', 'value', 'wildcard']);
  });
});

/**
 * Every operator that carries a `sortBy`. A rule written for one operator must not leave its
 * siblings silent, so the cases ask the same question of each.
 */
describe('round ten — every operator that carries a sortBy', () => {
  it.each([['$top'], ['$bottom'], ['$topN'], ['$bottomN']])(
    '%s.sortBy takes a direction, not an expression',
    (op) => {
      const offered = offeredAt(
        `${AGG}\n  { $group: { _id: null, t: { ${op}: { sortBy: { price: | }, output: "$x" } } } }\n])`
      );
      expect([...offered].sort()).toEqual(['-1', '1']);
    }
  );

  it('keeps the two that already worked, and their scalar difference', () => {
    const sortArray = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: "$i", sortBy: { price: | } } } } }\n])`
    );
    expect([...sortArray].sort()).toEqual(['-1', '1']);
    // `$sortArray` sorts an ARRAY, which may hold scalars, so a bare `1` is legal there...
    const scalar = offeredAt(
      `${AGG}\n  { $project: { s: { $sortArray: { input: "$i", sortBy: | } } } }\n])`
    );
    expect([...scalar].sort()).toEqual(['-1', '1']);
    // ...and NOT in the four accumulators, which sort documents and always need a field.
    const topScalar = offeredAt(
      `${AGG}\n  { $group: { _id: null, t: { $top: { sortBy: | } } } }\n])`
    );
    expect(topScalar.has('1')).toBe(false);
  });
});

/**
 * A map whose keys the USER names is a KEY position and must not answer with the expression
 * family. `operatorFieldsAt` returns `[]` at exactly that level on purpose (the child fields are
 * not in scope until something has been named), and an empty result must not read as "this table
 * knows nothing here". `{ $sort: { | } }` is the model answer.
 */
describe('round ten — a user-named map is a KEY position', () => {
  it.each([
    ['$lookup.let', `${AGG}\n  { $lookup: { from: "u", let: { | } } }\n])`],
    ['$let.vars', `${AGG}\n  { $project: { x: { $let: { vars: { | } } } } }\n])`],
    ['$bucket.output', `${AGG}\n  { $bucket: { groupBy: "$x", output: { | } } }\n])`],
    ['$setWindowFields.output', `${AGG}\n  { $setWindowFields: { output: { | } } }\n])`],
    ['$setWindowFields.sortBy', `${AGG}\n  { $setWindowFields: { sortBy: { | } } }\n])`],
    ['$fill.sortBy', `${AGG}\n  { $fill: { sortBy: { | } } }\n])`],
    ['$sortArray.sortBy', `${AGG}\n  { $project: { s: { $sortArray: { sortBy: { | } } } } }\n])`]
  ])('%s offers no operators where a NAME goes', (_name, code) => {
    expect(offeredAt(code).size).toBe(0);
  });

  it('leaves every VALUE one level in exactly as it was', () => {
    // A `let` variable's value is an expression...
    expect(
      offeredAt(`${AGG}\n  { $lookup: { from: "u", let: { v: { $| } } } }\n])`).has('$toUpper')
    ).toBe(true);
    // ...a `$bucket` output field's value is an accumulator...
    expect(
      offeredAt(`${AGG}\n  { $bucket: { groupBy: "$x", output: { n: { $| } } } }\n])`).has('$sum')
    ).toBe(true);
    // ...a window output slot still takes the window operators...
    expect(
      offeredAt(`${AGG}\n  { $setWindowFields: { output: { r: { $| } } } }\n])`).has('$denseRank')
    ).toBe(true);
    // ...and a sortBy field's value is a direction.
    expect(
      [...offeredAt(`${AGG}\n  { $setWindowFields: { sortBy: { price: | } } }\n])`)].sort()
    ).toEqual(['-1', '1']);
  });
});

/** `$convert`'s `to` may be an object, and its two keys had nowhere to come from. */
describe('round ten — $convert.to as an object', () => {
  it('offers type and subtype in the object form', () => {
    const offered = offeredAt(
      `${AGG}\n  { $project: { x: { $convert: { input: "$a", to: { | } } } } }\n])`
    );
    expect([...offered].sort()).toEqual(['subtype', 'type']);
  });

  it('still offers the BSON type names in the string form', () => {
    const offered = offeredAt(
      `${AGG}\n  { $project: { x: { $convert: { input: "$a", to: "|" } } } }\n])`
    );
    expect(offered.has('binData')).toBe(true);
    expect(offered.has('objectId')).toBe(true);
  });
});

/**
 * `$expr` does not turn option keys into values: a rule must hold at every one of the several
 * places that ask it, not at only one of them.
 */
describe('round ten — $expr does not turn option keys into values', () => {
  it.each([
    ['a find filter', 'db.c.find({ $expr: { $dateAdd: { $| } } })'],
    ['an aggregation $match', `${AGG}\n  { $match: { $expr: { $dateAdd: { $| } } } }\n])`],
    [
      'an options document',
      'db.c.findAndModify({ query: { $expr: { $dateAdd: { $| } } }, update: {} })'
    ]
  ])('%s', (_name, code) => {
    expect(offeredAt(code).size).toBe(0);
  });

  it('still gives $expr the expression family where a VALUE goes', () => {
    expect(offeredAt('db.c.find({ $expr: { $gt: [ { $| }, 1 ] } })').has('$toUpper')).toBe(true);
    expect(
      offeredAt('db.c.find({ $expr: { $dateAdd: { startDate: { $| } } } })').has('$toUpper')
    ).toBe(true);
  });
});

/**
 * The variadic `aggregate(stage, stage)` form is not offered, because this app cannot run it.
 * The deciding fact is not in the MongoDB manual, whose page documents the SHELL method, but in
 * the driver this app ships: `aggregate(pipeline?: Document[], options?)`, with the sandbox
 * forwarding the arguments untouched.
 */
describe('round ten — the variadic aggregate form', () => {
  it('offers nothing at a variadic argument, and everything in the array form', () => {
    expect(offeredAt('db.aggregate({ $currentOp: {} }, { $| })').size).toBe(0);
    expect(offeredAt(`${AGG.replace('([', '(')}{ $match: {} }, { $| })`).size).toBe(0);
    expect(offeredAt('db.aggregate([{ $| }])').has('$currentOp')).toBe(true);
    expect(offeredAt(`${AGG}\n  { $match: {} },\n  { $| }\n])`).has('$project')).toBe(true);
  });
});

/** `$collStats.count` is `{}`, and after `$out` the pipeline is over — neither takes a field. */
describe('round ten — a position that takes nothing takes no field either', () => {
  it.each([
    ['$collStats.count', `${AGG}\n  { $collStats: { count: { | } } }\n])`],
    ['after $out', `${AGG}\n  { $out: "archive" },\n  { | }\n])`],
    ['after $merge', `${AGG}\n  { $merge: { into: "a" } },\n  { | }\n])`]
  ])('%s offers no schema field', (_name, code) => {
    expect(offeredWithFields(code).size).toBe(0);
  });

  it('leaves the key positions that DO take a field name', () => {
    // The distinction the flag exists to draw: most `no-operators` positions are documents whose
    // keys are the user's own fields, and the schema is exactly what belongs there.
    expect(offeredWithFields(`${AGG}\n  { $sort: { | } }\n])`).size).toBeGreaterThan(0);
    expect(
      offeredWithFields(`${AGG}\n  { $setWindowFields: { sortBy: { | } } }\n])`).size
    ).toBeGreaterThan(0);
  });
});

/** What a stage leaves behind, for the four stages that described it wrongly. */
describe('round ten — stage output fields', () => {
  it('does not invent $bucket’s count when an output document is given', () => {
    const withOutput = offeredWithFields(
      `${AGG}\n  { $bucket: { groupBy: "$total", boundaries: [0,10], output: { sum: { $sum: 1 } } } },\n  { $project: { x: "$|" } }\n])`
    );
    expect(withOutput.has('$sum')).toBe(true);
    expect(withOutput.has('$count')).toBe(false);
    // Without one, the stage really does produce a count.
    const withoutOutput = offeredWithFields(
      `${AGG}\n  { $bucket: { groupBy: "$total", boundaries: [0,10] } },\n  { $project: { x: "$|" } }\n])`
    );
    expect(withoutOutput.has('$count')).toBe(true);
  });

  it('puts $graphLookup’s depthField inside the as array', () => {
    const code = (caret: string) =>
      `${AGG}\n  { $graphLookup: { from: "c", startWith: "$_id", connectFromField: "p", connectToField: "_id", as: "dest", depthField: "depth" } },\n  { $project: { x: "${caret}" } }\n])`;
    expect(offeredWithFields(code('$|')).has('$depth')).toBe(false);
    expect(offeredWithFields(code('$dest.|')).has('$dest.depth')).toBe(true);
  });

  it('reads a $replaceWith EXPRESSION rather than naming its operator', () => {
    const offered = offeredWithFields(
      `${AGG}\n  { $replaceWith: { $mergeObjects: ["$$ROOT", { active: true }] } },\n  { $project: { x: "$|" } }\n])`
    );
    expect(offered.has('$$mergeObjects')).toBe(false);
    expect(offered.has('$active')).toBe(true);
    // `$$ROOT` means the incoming shape survives.
    expect(offered.has('$amount')).toBe(true);
  });

  it('propagates earlier stages of an aggregation-style UPDATE pipeline', () => {
    const offered = offeredWithFields(
      'db.collection(\'c\').updateOne(\n  {},\n  [\n    { $set: { computed: 1 } },\n    { $set: { copy: "$|" } }\n  ]\n)'
    );
    expect(offered.has('$computed')).toBe(true);
  });
});

/** A GeoJSON object is the same object in MQL and in Atlas Search. */
describe('round ten — Search geometry', () => {
  it('offers the GeoJSON keys and types, not the stage’s count types', () => {
    const keys = offeredAt(
      `${AGG}\n  { $search: { geoShape: { path: "loc", relation: "within", geometry: { | } } } }\n])`
    );
    expect([...keys].sort()).toEqual(['coordinates', 'type']);

    const types = offeredAt(
      `${AGG}\n  { $search: { geoShape: { path: "loc", relation: "within", geometry: { type: "|" } } } }\n])`
    );
    expect(types.has('Point')).toBe(true);
    expect(types.has('Polygon')).toBe(true);
    expect(types.has('lowerBound')).toBe(false);

    // ...and the stage's own `count.type` is untouched, which is the rule this one sits in front of.
    const count = offeredAt(`${AGG}\n  { $search: { count: { type: "|" } } }\n])`);
    expect([...count].sort()).toEqual(['lowerBound', 'total']);
  });
});

/**
 * Each Search geo clause takes a NARROWER set of GeoJSON types than MQL's seven, and each page
 * states its own set positively, so this is an enumeration, not a narrowing by absence.
 */
describe('the Search geo clauses take the types their own pages name', () => {
  const inSearch = (clause: string): Set<string> =>
    offeredAt(`${AGG}\n  { $search: { ${clause} } }\n])`);

  it('gives geoShape four types and no more', () => {
    const t = inSearch('geoShape: { path: "loc", relation: "within", geometry: { type: "|" } }');
    expect([...t].sort()).toEqual(['LineString', 'MultiPolygon', 'Point', 'Polygon']);
  });

  it('gives geoWithin.geometry the two it can search within', () => {
    const t = inSearch('geoWithin: { path: "loc", geometry: { type: "|" } }');
    expect([...t].sort()).toEqual(['MultiPolygon', 'Polygon']);
  });

  it('gives near.origin Point alone', () => {
    const t = inSearch('near: { path: "loc", pivot: 1, origin: { type: "|" } }');
    expect([...t]).toEqual(['Point']);
  });

  it('leaves MQL $geometry all seven', () => {
    const t = offeredAt(
      `${AGG}\n  { $match: { l: { $geoWithin: { $geometry: { type: "|" } } } } }\n])`
    );
    expect(t.has('GeometryCollection')).toBe(true);
    expect(t.has('MultiPoint')).toBe(true);
    expect(t.size).toBe(7);
  });

  it('opens the geoWithin shapes that used to be leaves', () => {
    expect([...inSearch('geoWithin: { path: "loc", box: { | } }')].sort()).toEqual([
      'bottomLeft',
      'topRight'
    ]);
    expect([...inSearch('geoWithin: { path: "loc", circle: { | } }')].sort()).toEqual([
      'center',
      'radius'
    ]);
    expect([...inSearch('geoWithin: { path: "loc", circle: { center: { | } } }')].sort()).toEqual([
      'coordinates',
      'type'
    ]);
  });
});

/**
 * A stage whose body is a scalar, or a document of documented keys, takes no operator family, so
 * a `$` written in it answers with nothing rather than with all 167 expressions. Inserting one
 * would produce `{ $limit: "$toUpper": … }`, because an expression completion inserts a KEY:VALUE
 * pair meant for an already-open brace.
 */
describe('scalar-bodied stages take no operator family', () => {
  it.each(['$limit', '$skip', '$count', '$sample', '$out', '$merge', '$unwind', '$unionWith'])(
    'offers nothing at a %s value position',
    (stage) => {
      expect(offeredAt(`${AGG}\n  { ${stage}: $| }\n])`).size).toBe(0);
    }
  );

  it('still offers each of them its own documented keys', () => {
    expect([...offeredAt(`${AGG}\n  { $sample: { | } }\n])`)]).toEqual(['size']);
    expect(offeredAt(`${AGG}\n  { $unwind: { | } }\n])`).has('path')).toBe(true);
    expect(offeredAt(`${AGG}\n  { $out: { | } }\n])`).has('timeseries')).toBe(true);
    expect(offeredAt(`${AGG}\n  { $merge: { | } }\n])`).has('whenMatched')).toBe(true);
    expect([...offeredAt(`${AGG}\n  { $unionWith: { | } }\n])`)].sort()).toEqual([
      'coll',
      'pipeline'
    ]);
  });

  it('leaves their sub-pipelines alone', () => {
    const union = offeredAt(`${AGG}\n  { $unionWith: { coll: 'x', pipeline: [ { $| } ] } }\n])`);
    expect(union.has('$match')).toBe(true);
    const merge = offeredAt(`${AGG}\n  { $merge: { into: 't', whenMatched: [ { $| } ] } }\n])`);
    expect(merge.has('$set')).toBe(true);
  });

  it('leaves $sortByCount an expression position, because its body IS an expression', () => {
    expect(offeredAt(`${AGG}\n  { $sortByCount: $| }\n])`).has('$toLower')).toBe(true);
  });
});
