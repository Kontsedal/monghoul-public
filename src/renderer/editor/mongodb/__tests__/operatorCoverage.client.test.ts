import { MONGODB_TYPES_TEMPLATE } from '@renderer/editor/mongodb/mongodbTypesTemplate';
import {
  ACCUMULATORS,
  AGGREGATION_STAGES,
  BSON_TYPES,
  CURSOR_METHODS,
  EXPRESSIONS,
  GEO_SHAPES,
  type MongoSnippet,
  QUERY_OPERATORS,
  SYSTEM_VARIABLES,
  UPDATE_OPERATORS,
  WINDOW_OPERATORS
} from '@renderer/editor/mongodb/mongoSnippets';
import {
  DATABASE_LEVEL_STAGES,
  STAGE_DEFINITIONS
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions';
import { describe, expect, it } from 'vitest';

/**
 * The executable form of the operator-coverage audit.
 *
 * The editor describes the MongoDB surface in three hand-maintained places: the snippet lists
 * here, the injected `.d.ts`, and the visual builder's stage list. A missing operator is
 * invisible (no test fails, no type complains, the completion list is one item shorter), so
 * nothing else holds the three to each other or to MongoDB.
 *
 * The reference lists below are transcribed from the MongoDB 8.x manual's three operator
 * reference pages. A new server release enters this repo by adding the operator here first,
 * watching the assertion fail, and then satisfying it.
 */

/** Every aggregation pipeline stage, from the aggregation-pipeline reference page. */
const ALL_STAGES = [
  '$addFields',
  '$bucket',
  '$bucketAuto',
  '$changeStream',
  '$changeStreamSplitLargeEvent',
  '$collStats',
  '$count',
  '$currentOp',
  '$densify',
  '$documents',
  '$facet',
  '$fill',
  '$geoNear',
  '$graphLookup',
  '$group',
  '$indexStats',
  '$limit',
  '$listClusterCatalog',
  '$listLocalSessions',
  '$listSampledQueries',
  '$listSearchIndexes',
  '$listSessions',
  '$lookup',
  '$match',
  '$merge',
  '$out',
  '$planCacheStats',
  '$project',
  '$querySettings',
  '$queryStats',
  '$rankFusion',
  '$redact',
  '$replaceRoot',
  '$replaceWith',
  '$sample',
  '$score',
  '$scoreFusion',
  '$search',
  '$searchMeta',
  '$set',
  '$setWindowFields',
  '$shardedDataDistribution',
  '$skip',
  '$sort',
  '$sortByCount',
  '$unionWith',
  '$unset',
  '$unwind',
  '$vectorSearch'
];

/** Every aggregation expression operator, from the aggregation-operators reference page. */
const ALL_EXPRESSIONS = [
  '$abs',
  '$accumulator',
  '$acos',
  '$acosh',
  '$add',
  '$allElementsTrue',
  '$and',
  '$anyElementTrue',
  '$arrayElemAt',
  '$arrayToObject',
  '$asin',
  '$asinh',
  '$atan',
  '$atan2',
  '$atanh',
  '$binarySize',
  '$bitAnd',
  '$bitNot',
  '$bitOr',
  '$bitXor',
  '$bsonSize',
  '$ceil',
  '$cmp',
  '$concat',
  '$concatArrays',
  '$cond',
  '$convert',
  '$cos',
  '$cosh',
  '$createObjectId',
  '$dateAdd',
  '$dateDiff',
  '$dateFromParts',
  '$dateFromString',
  '$dateSubtract',
  '$dateToParts',
  '$dateToString',
  '$dateTrunc',
  '$dayOfMonth',
  '$dayOfWeek',
  '$dayOfYear',
  '$degreesToRadians',
  '$divide',
  '$encStrContains',
  '$encStrEndsWith',
  '$encStrNormalizedEq',
  '$encStrStartsWith',
  '$eq',
  '$exp',
  '$filter',
  '$first',
  '$firstN',
  '$floor',
  '$function',
  '$getField',
  '$gt',
  '$gte',
  '$hash',
  '$hexHash',
  '$hour',
  '$ifNull',
  '$in',
  '$indexOfArray',
  '$indexOfBytes',
  '$indexOfCP',
  '$isArray',
  '$isNumber',
  '$isoDayOfWeek',
  '$isoWeek',
  '$isoWeekYear',
  '$last',
  '$lastN',
  '$let',
  '$literal',
  '$ln',
  '$log',
  '$log10',
  '$lt',
  '$lte',
  '$ltrim',
  '$map',
  '$maxN',
  '$mergeObjects',
  '$meta',
  '$millisecond',
  '$minN',
  '$minute',
  '$mod',
  '$month',
  '$multiply',
  '$ne',
  '$not',
  '$objectToArray',
  '$or',
  '$pow',
  '$radiansToDegrees',
  '$rand',
  '$range',
  '$reduce',
  '$regexFind',
  '$regexFindAll',
  '$regexMatch',
  '$replaceAll',
  '$replaceOne',
  '$reverseArray',
  '$round',
  '$rtrim',
  '$sampleRate',
  '$second',
  '$setDifference',
  '$setEquals',
  '$setField',
  '$setIntersection',
  '$setIsSubset',
  '$setUnion',
  '$sigmoid',
  '$similarityCosine',
  '$similarityDotProduct',
  '$similarityEuclidean',
  '$sin',
  '$sinh',
  '$size',
  '$slice',
  '$sortArray',
  '$split',
  '$sqrt',
  '$strLenBytes',
  '$strLenCP',
  '$strcasecmp',
  '$substr',
  '$substrBytes',
  '$substrCP',
  '$subtract',
  '$switch',
  '$tan',
  '$tanh',
  '$toArray',
  '$toBool',
  '$toDate',
  '$toDecimal',
  '$toDouble',
  '$toHashedIndexKey',
  '$toInt',
  '$toLong',
  '$toLower',
  '$toObject',
  '$toObjectId',
  '$toString',
  '$toUUID',
  '$toUpper',
  '$trim',
  '$trunc',
  '$tsIncrement',
  '$tsSecond',
  '$type',
  '$unsetField',
  '$week',
  '$year',
  '$zip'
];

/** Every accumulator, valid in $group / $bucket / $bucketAuto / $setWindowFields. */
const ALL_ACCUMULATORS = [
  '$accumulator',
  '$addToSet',
  '$avg',
  '$bottom',
  '$bottomN',
  '$concatArrays',
  '$count',
  '$first',
  '$firstN',
  '$last',
  '$lastN',
  '$max',
  '$maxN',
  '$median',
  '$mergeObjects',
  '$min',
  '$minN',
  '$percentile',
  '$push',
  '$setUnion',
  '$stdDevPop',
  '$stdDevSamp',
  '$sum',
  '$top',
  '$topN'
];

/** Operators valid ONLY inside $setWindowFields.output. */
const ALL_WINDOW_OPERATORS = [
  '$covariancePop',
  '$covarianceSamp',
  '$denseRank',
  '$derivative',
  '$documentNumber',
  '$expMovingAvg',
  '$integral',
  '$linearFill',
  '$locf',
  '$minMaxScaler',
  '$rank',
  '$shift'
];

/** Every query operator valid in a filter document. */
const ALL_QUERY_OPERATORS = [
  '$all',
  '$and',
  '$bitsAllClear',
  '$bitsAllSet',
  '$bitsAnyClear',
  '$bitsAnySet',
  '$comment',
  '$elemMatch',
  '$eq',
  '$exists',
  '$expr',
  '$geoIntersects',
  '$geoWithin',
  '$gt',
  '$gte',
  '$in',
  '$jsonSchema',
  '$lt',
  '$lte',
  '$mod',
  '$ne',
  '$near',
  '$nearSphere',
  '$nin',
  '$nor',
  '$not',
  '$or',
  '$rand',
  '$regex',
  '$size',
  '$text',
  '$type',
  '$where'
];

/** The shape specifiers that go inside a geospatial operator. */
const ALL_GEO_SHAPES = [
  '$box',
  '$center',
  '$centerSphere',
  '$geometry',
  '$maxDistance',
  '$minDistance',
  '$polygon'
];

/** Every update operator, plus the array modifiers and the positional forms. */
const ALL_UPDATE_OPERATORS = [
  '$',
  '$[<identifier>]',
  '$[]',
  '$addToSet',
  '$bit',
  '$currentDate',
  '$each',
  '$inc',
  '$max',
  '$min',
  '$mul',
  '$pop',
  '$position',
  '$pull',
  '$pullAll',
  '$push',
  '$rename',
  '$set',
  '$setOnInsert',
  '$slice',
  '$sort',
  '$unset'
];

/** Every $$-prefixed system variable. */
const ALL_SYSTEM_VARIABLES = [
  '$$CLUSTER_TIME',
  '$$CURRENT',
  '$$DESCEND',
  '$$KEEP',
  '$$NOW',
  '$$PRUNE',
  '$$REMOVE',
  '$$ROOT',
  '$$SEARCH_META',
  '$$USER_ROLES'
];

const operatorsOf = (snippets: MongoSnippet[]): Set<string> =>
  new Set(snippets.map((s) => s.operator));

/** Reports what is MISSING rather than just that a count differs, so a failure names the work. */
const expectCovered = (expected: string[], snippets: MongoSnippet[]): void => {
  const covered = operatorsOf(snippets);
  expect(expected.filter((op) => !covered.has(op))).toEqual([]);
};

describe('operator coverage against the MongoDB 8.x manual', () => {
  it('offers every aggregation pipeline stage', () => {
    expectCovered(ALL_STAGES, AGGREGATION_STAGES);
  });

  it('offers every aggregation expression operator', () => {
    // The list with no safety net: expression positions are `any` in the injected .d.ts, so a
    // missing snippet is an operator the editor cannot offer at all.
    expectCovered(ALL_EXPRESSIONS, EXPRESSIONS);
  });

  it('offers every accumulator', () => {
    expectCovered(ALL_ACCUMULATORS, ACCUMULATORS);
  });

  it('offers every window operator', () => {
    expectCovered(ALL_WINDOW_OPERATORS, WINDOW_OPERATORS);
  });

  it('offers every query operator', () => {
    expectCovered(ALL_QUERY_OPERATORS, QUERY_OPERATORS);
  });

  it('offers every geospatial shape specifier', () => {
    expectCovered(ALL_GEO_SHAPES, GEO_SHAPES);
  });

  it('offers every update operator, modifier and positional form', () => {
    expectCovered(ALL_UPDATE_OPERATORS, UPDATE_OPERATORS);
  });

  it('offers every system variable', () => {
    const names = new Set(SYSTEM_VARIABLES.map((v) => v.name));
    expect(ALL_SYSTEM_VARIABLES.filter((v) => !names.has(v))).toEqual([]);
  });

  it('covers the hybrid-search stages MongoDB 8.x added', () => {
    // Called out on their own: hybrid search is the headline feature of the 8.x releases.
    const covered = operatorsOf(AGGREGATION_STAGES);
    for (const stage of ['$rankFusion', '$scoreFusion', '$score']) {
      expect(covered.has(stage)).toBe(true);
    }
  });
});

describe('the three descriptions of the surface agree', () => {
  it('declares every offered stage in PipelineStage', () => {
    const declared = new Set(
      [...MONGODB_TYPES_TEMPLATE.matchAll(/^\s{4}(\$\w+)\?:/gm)].map((m) => m[1])
    );
    const undeclared = [...operatorsOf(AGGREGATION_STAGES)].filter((op) => !declared.has(op));
    expect(undeclared).toEqual([]);
  });

  it('gives the visual builder every collection-level stage', () => {
    const built = new Set(STAGE_DEFINITIONS.map((s) => s.operator));
    const missing = [...operatorsOf(AGGREGATION_STAGES)].filter(
      (op) => !built.has(op) && !DATABASE_LEVEL_STAGES.has(op)
    );
    expect(missing).toEqual([]);
  });

  it('does not offer a database-level stage in the collection-pipeline builder', () => {
    // The exclusion has to hold in both directions, or the list stops meaning anything.
    const built = new Set(STAGE_DEFINITIONS.map((s) => s.operator));
    expect([...DATABASE_LEVEL_STAGES].filter((op) => built.has(op))).toEqual([]);
  });

  it('offers a snippet for every stage the builder can insert', () => {
    const covered = operatorsOf(AGGREGATION_STAGES);
    expect(STAGE_DEFINITIONS.map((s) => s.operator).filter((op) => !covered.has(op))).toEqual([]);
  });
});

describe('snippet invariants', () => {
  const families: Array<[string, MongoSnippet[]]> = [
    ['stages', AGGREGATION_STAGES],
    ['accumulators', ACCUMULATORS],
    ['window operators', WINDOW_OPERATORS],
    ['expressions', EXPRESSIONS],
    ['query operators', QUERY_OPERATORS],
    ['geo shapes', GEO_SHAPES],
    ['update operators', UPDATE_OPERATORS],
    ['cursor methods', CURSOR_METHODS]
  ];

  it.each(families)('%s have unique sortText values', (_name, snippets) => {
    // A duplicate does not break anything visibly — it just makes the list order arbitrary
    // between the two entries, which is the kind of bug nobody reports.
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const s of snippets) {
      const prev = seen.get(s.sortText);
      if (prev !== undefined) clashes.push(`${s.sortText}: ${prev} vs ${s.label}`);
      seen.set(s.sortText, s.label);
    }
    expect(clashes).toEqual([]);
  });

  it.each(families)('%s all carry detail and documentation', (_name, snippets) => {
    const bare = snippets.filter((s) => !s.detail?.trim() || !s.documentation?.trim());
    expect(bare.map((s) => s.label)).toEqual([]);
  });

  it.each(families)('%s all insert something', (_name, snippets) => {
    expect(snippets.filter((s) => !s.insertText?.trim()).map((s) => s.label)).toEqual([]);
  });

  it.each(families)('%s escape every literal dollar in their insert text', (_name, snippets) => {
    // Monaco reads a bare `$` as a placeholder. An operator name written without its backslash
    // inserts nothing and eats the rest of the snippet, so this is the one formatting mistake
    // that silently produces a broken completion.
    const offenders = snippets.filter((s) =>
      // A `$` is legal only when escaped (\$) or when opening a placeholder (${…} or $1).
      /(^|[^\\$])\$(?![{\d])/.test(s.insertText)
    );
    expect(offenders.map((s) => s.label)).toEqual([]);
  });

  it('filters every snippet by a name the user would type', () => {
    // `operator` is Monaco's filterText. A label like '$lookup (pipeline)' must still filter as
    // `$lookup`, so the operator has to be a prefix of the label rather than free text.
    const wrong = [...AGGREGATION_STAGES, ...EXPRESSIONS, ...QUERY_OPERATORS].filter(
      (s) => !s.label.startsWith(s.operator)
    );
    expect(wrong.map((s) => `${s.label} filters as ${s.operator}`)).toEqual([]);
  });

  it('names every BSON type alias $type accepts', () => {
    const aliases = new Set(BSON_TYPES.map((t) => t.value));
    for (const alias of ['undefined', 'dbPointer', 'symbol', 'javascriptWithScope']) {
      expect(aliases.has(alias)).toBe(true);
    }
  });
});
