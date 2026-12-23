import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, emptyDatasets, filterTexts, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

/**
 * The provider renders what the resolver decided: no gate adds a family or hides one.
 *
 * The provider's four gates must render `familiesFor(resolved)` faithfully. A gate that
 * filtered, re-ordered into a different family set, or added a list of its own would make the
 * provider and the resolver disagree, and this is the test that catches it. Operator names only:
 * field paths, collection names, string values and snippet ranges come from elsewhere and are
 * not the claim.
 *
 * This file keeps no list of accepted differences: such a list would start to mean "do not look
 * at this cursor" and hide a real regression. Deliberate cases are pinned in
 * `completionRouting.client.test.ts`.
 */

type Provider = (
  model: unknown,
  position: unknown
) => { suggestions: { filterText?: string; label: unknown }[] };

let provider: Provider;
let resolve: typeof import('@renderer/editor/mongodb/completion/resolvePosition');
let families: typeof import('@renderer/editor/mongodb/completion/positionFamilies');
let lists: typeof import('@renderer/editor/mongodb/mongoSnippets');
let analyze: typeof import('@renderer/editor/mongodb/parse');
let everyOperator: Set<string>;

beforeAll(async () => {
  const { buildQueryCompletionProvider } = await import(
    '@renderer/editor/mongodb/completion/queryCompletions'
  );
  provider = buildQueryCompletionProvider(emptyDatasets as never) as unknown as Provider;
  resolve = await import('@renderer/editor/mongodb/completion/resolvePosition');
  families = await import('@renderer/editor/mongodb/completion/positionFamilies');
  lists = await import('@renderer/editor/mongodb/mongoSnippets');
  analyze = await import('@renderer/editor/mongodb/parse');
  everyOperator = new Set(
    [
      ...lists.AGGREGATION_STAGES,
      ...lists.QUERY_OPERATORS,
      ...lists.EXPRESSIONS,
      ...lists.ACCUMULATORS,
      ...lists.WINDOW_OPERATORS,
      ...lists.UPDATE_OPERATORS,
      ...lists.ACCUMULATOR_FORM_EXPRESSIONS,
      ...lists.GEO_SHAPES
    ].map((s) => s.operator)
  );
});

/** What the PROVIDER actually returns at this cursor. */
const fromProvider = (code: string): string[] => {
  const { model, position } = at(code);
  return [...filterTexts(provider(model, position).suggestions)]
    .filter((n) => everyOperator.has(n))
    .sort();
};

/** What the resolver says belongs there. */
const fromResolver = (code: string): string[] => {
  const offset = code.indexOf('|');
  const text = code.slice(0, offset);
  const analysis = analyze.analyzeQuery(text, text.length, []);
  const resolved = resolve.resolvePosition(text, {
    kind: 'query-document',
    ctx: analysis.context
  });
  const names = new Set<string>();
  for (const family of families.familiesFor(resolved)) {
    for (const s of family.snippets) names.add(s.operator);
  }
  return [...names].filter((n) => everyOperator.has(n)).sort();
};

const AGG = "db.collection('o').aggregate([";

/** The corpus: one entry per position shape the routing has been wrong about. */
const CORPUS: string[] = [
  "db.collection('o').find({ $| })",
  "db.collection('o').find({ a: { $| } })",
  "db.collection('o').find({ $expr: { $| } })",
  "db.collection('o').find({ $expr: { $gt: [ { $| } ] } })",
  "db.collection('o').find({ $and: [ { $| } ] })",
  "db.collection('o').find({ $or: [ { a: { $| } } ] })",
  "db.collection('o').find({ a: { $elemMatch: { $| } } })",
  "db.collection('o').find({ loc: { $geoWithin: { $| } } })",
  "db.collection('o').find({ loc: { $near: { $| } } })",
  "db.collection('o').find({ $jsonSchema: { $| } })",
  "db.collection('o').find({}, { $| })",
  "db.collection('o').find({}, { projection: { $| } })",
  "db.collection('o').find({}, { projection: { total: { $| } } })",
  "db.collection('o').find({}, { sort: { t: | } })",
  "db.collection('o').find({ a: 1 }).sort({ $| })",
  "db.collection('o').updateOne({}, { $| })",
  "db.collection('o').updateOne({ $| }, {})",
  "db.collection('o').updateOne({}, { $set: { a: { $| } } })",
  "db.collection('o').updateOne({}, [ { $| } ])",
  "db.collection('o').updateOne({}, [ { $set: { t: { $| } } } ])",
  "db.collection('o').updateMany({}, { $push: { tags: { $each: [ { $| } ] } } })",
  "db.collection('o').replaceOne({}, { $| })",
  "db.collection('o').findOneAndUpdate({}, [ { $| } ])",
  "db.collection('o').insertOne({ $| })",
  "db.collection('o').insertMany([ { $| } ])",
  "db.collection('o').findAndModify({ query: { $| } })",
  "db.collection('o').findAndModify({ update: { $| } })",
  "db.collection('o').findAndModify({ update: [ { $| } ] })",
  "db.collection('o').findAndModify({ let: { t: { $| } } })",
  "db.collection('o').findAndModify({ update: {}, arrayFilters: [ { 'i.x': { $| } } ] })",
  "db.collection('o').bulkWrite([ { updateOne: { filter: { $| }, update: {} } } ])",
  "db.collection('o').bulkWrite([ { updateOne: { filter: {}, update: { $| } } } ])",
  "db.collection('o').bulkWrite([ { updateOne: { filter: {}, update: [ { $| } ] } } ])",
  "db.createCollection('v', { viewOn: 'c', pipeline: [ { $| } ] })",
  "db.createCollection('v', { validator: { $| } })",
  "db.createCollection('v', { validator: { pipeline: [ { $| } ] } })",
  "db.collection('o').watch([ { $| } ])",
  `${AGG}{ $| }])`,
  `${AGG}{ $match: { $| } }])`,
  `${AGG}{ $match: { a: { $| } } }])`,
  `${AGG}{ $match: { $expr: { $| } } }])`,
  `${AGG}{ $match: { loc: { $geoWithin: { $| } } } }])`,
  `${AGG}{ $project: { x: { $| } } }])`,
  `${AGG}{ $addFields: { x: { $| } } }])`,
  `${AGG}{ $set: { x: { $| } } }])`,
  `${AGG}{ $group: { _id: null, n: { $| } } }])`,
  `${AGG}{ $group: { _id: { $| } } }])`,
  `${AGG}{ $bucket: { groupBy: { $| } } }])`,
  `${AGG}{ $bucket: { output: { n: { $| } } } }])`,
  `${AGG}{ $bucketAuto: { groupBy: { $| } } }])`,
  // An accumulator's ARGUMENT is an ordinary expression, and must stay one.
  `${AGG}{ $group: { _id: null, n: { $sum: { $| } } } }])`,
  `${AGG}{ $group: { _id: null, n: { $push: { a: { $| } } } } }])`,
  `${AGG}{ $group: { _id: null, n: { $sum: { $add: [ { $| } ] } } } }])`,
  `${AGG}{ $setWindowFields: { output: { r: { $sum: { $| } } } } }])`,
  `${AGG}{ $bucket: { output: { n: { $avg: { $| } } } } }])`,
  `${AGG}{ $setWindowFields: { partitionBy: { $| } } }])`,
  `${AGG}{ $setWindowFields: { output: { r: { $| } } } }])`,
  `${AGG}{ $setWindowFields: { sortBy: { t: { $| } } } }])`,
  `${AGG}{ $sort: { score: { $| } } }])`,
  `${AGG}{ $sort: { $| } }])`,
  `${AGG}{ $geoNear: { query: { $| } } }])`,
  `${AGG}{ $geoNear: { near: { $| } } }])`,
  `${AGG}{ $graphLookup: { restrictSearchWithMatch: { $| } } }])`,
  `${AGG}{ $lookup: { pipeline: [ { $| } ] } }])`,
  `${AGG}{ $lookup: { let: { v: { $| } } } }])`,
  `${AGG}{ $unionWith: { pipeline: [ { $| } ] } }])`,
  `${AGG}{ $facet: { a: [ { $| } ] } }])`,
  `${AGG}{ $merge: { whenMatched: [ { $| } ] } }])`,
  `${AGG}{ $redact: { $| } }])`,
  `${AGG}{ $replaceRoot: { newRoot: { $| } } }])`,
  `${AGG}{ $replaceWith: { $| } }])`,
  `${AGG}{ $densify: { field: 'a', range: { $| } } }])`,
  `${AGG}{ $fill: { output: { a: { $| } } } }])`,
  `${AGG}{ $switch: { branches: [ { case: { $| } } ] } }])`,
  `${AGG}{ $addFields: { x: { $switch: { branches: [ { $| } ] } } } }])`,
  `${AGG}{ $addFields: { x: { $map: { input: '$a', in: { $| } } } } }])`,
  `${AGG}{ $addFields: { x: { $filter: { input: '$a', cond: { $| } } } } }])`,
  `${AGG}{ $unwind: { $| } }])`,
  `${AGG}{ $sample: { $| } }])`,
  `${AGG}{ $limit: { $| } }])`,
  `${AGG}{ $count: { $| } }])`,
  `${AGG}{ $rankFusion: { input: { pipelines: { a: [ { $| } ] } } } }])`,
  `${AGG}{ $documents: [ { $| } ] }])`,
  'db.aggregate([{ $| }])',
  'db.aggregate([{ $documents: [] }, { $| }])',
  `${AGG}{ $match: {} }, { $| }])`,
  // Shapes that must not corrupt the scan.
  "db.collection('o').find({ a: /it's/, b: { $| } })",
  "db.collection('o').find({ note: `one`, b: { $| } })",
  `${AGG}{ $addFields: { x: { $function: { body: function(v) { return /\\{/.test(v) }, args: [], lang: 'js' } } } }, { $| }])`,
  // Nothing classified it: a method no table knows, where the user could be writing anything.
  "db.collection('o').someHelperNobodyClassified({ $| })"
];

describe('the provider renders exactly what the resolver decided', () => {
  it('adds no family and hides none, at every cursor in the corpus', () => {
    const disagreements: string[] = [];
    for (const code of CORPUS) {
      const old = fromProvider(code);
      const nu = fromResolver(code);
      if (old.join() === nu.join()) continue;
      const onlyOld = old.filter((x) => !nu.includes(x));
      const onlyNew = nu.filter((x) => !old.includes(x));
      disagreements.push(
        `${code}\n      only in CHAIN (${onlyOld.length}): ${onlyOld.slice(0, 8).join(', ')}` +
          `\n      only in RESOLVER (${onlyNew.length}): ${onlyNew.slice(0, 8).join(', ')}`
      );
    }
    expect(disagreements).toEqual([]);
  });

  it('covers every position kind, so the corpus cannot silently stop exercising one', () => {
    const kinds = new Set<string>();
    for (const code of CORPUS) {
      const offset = code.indexOf('|');
      const text = code.slice(0, offset);
      const analysis = analyze.analyzeQuery(text, text.length, []);
      kinds.add(
        resolve.resolvePosition(text, { kind: 'query-document', ctx: analysis.context }).kind
      );
    }
    for (const kind of [
      'pipeline-stage',
      'query-predicate',
      'expression',
      'accumulator-slot',
      'update-document',
      'sort-direction',
      'projection',
      'no-operators',
      'unknown'
    ]) {
      expect(kinds.has(kind), `corpus exercises no ${kind} position`).toBe(true);
    }
  });
});
