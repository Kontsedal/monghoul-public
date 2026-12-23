import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, emptyDatasets, filterTexts, missingFrom, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

/**
 * The stage editor's completions.
 *
 * It is the surface with the least behind it: `language="javascript"` with semantic validation
 * off, editing a bare `{ … }` with no `aggregate()` call for TypeScript to contextually type. So
 * every suggestion here, including a stage's own options, comes from this repo's own lists.
 */

const URI = 'inmemory://stage/1';

type Provided = { suggestions: { filterText?: string; label: unknown; detail?: string }[] };
let provide: (model: unknown, position: unknown, context: unknown) => Provided;
let contextMap: Map<string, unknown>;
let lists: typeof import('@renderer/editor/mongodb/mongoSnippets');
let queryProvider: (model: unknown, position: unknown) => Provided;
let schemas: typeof import('@renderer/editor/mongodb/operatorSchemas');

beforeAll(async () => {
  const mod = await import('@renderer/editor/mongodb/completion/stageCompletions');
  // The stage provider is not exported: it only exists as the object handed to Monaco, so the
  // registration is where a test can reach it.
  mod.ensureGlobalProvider();
  const calls = monacoStub.languages.registerCompletionItemProvider.mock.calls as unknown[][];
  const registered = calls.at(-1);
  if (!registered) throw new Error('ensureGlobalProvider registered nothing');
  provide = (registered[1] as { provideCompletionItems: typeof provide }).provideCompletionItems;
  contextMap = mod.editorContextMap as unknown as Map<string, unknown>;
  lists = await import('@renderer/editor/mongodb/mongoSnippets');
  const { buildQueryCompletionProvider } = await import(
    '@renderer/editor/mongodb/completion/queryCompletions'
  );
  queryProvider = buildQueryCompletionProvider(emptyDatasets as never) as never;
  schemas = await import('@renderer/editor/mongodb/operatorSchemas');
});

/** Runs the stage provider at the `|` marker, for an editor opened on `stageOperator`. */
const offeredIn = (stageOperator: string, code: string): Set<string> => {
  contextMap.set(URI, { stageOperator, fieldPaths: [], enumValues: new Map() });
  const { model, position } = at(code, URI);
  // Invoke rather than a trigger character, so the boundary guard does not suppress the call.
  const result = provide(model, position, { triggerKind: 0 });
  return filterTexts(result?.suggestions ?? []);
};

const operatorsOf = (snippets: { operator: string }[]): string[] => snippets.map((s) => s.operator);

describe('stage editor completions', () => {
  it('offers a stage its own option keys — which nothing offered before', () => {
    // The editor is open on $lookup and the body is the stage's own.
    const offered = offeredIn('$lookup', '{\n  |\n}');
    for (const key of ['from', 'localField', 'foreignField', 'let', 'pipeline', 'as']) {
      expect(offered.has(key)).toBe(true);
    }
  });

  it('offers the keys of a nested operator, not the stage it sits in', () => {
    const offered = offeredIn('$project', '{\n  due: { $dateAdd: {\n    |\n  } }\n}');
    for (const key of ['startDate', 'unit', 'amount', 'timezone']) {
      expect(offered.has(key)).toBe(true);
    }
  });

  it('offers every accumulator in a $group stage editor', () => {
    const offered = offeredIn('$group', '{\n  _id: null,\n  n: { $| }\n}');
    expect(missingFrom(operatorsOf(lists.ACCUMULATORS), offered)).toEqual([]);
  });

  it('offers every accumulator in a $bucket stage editor too', () => {
    const offered = offeredIn('$bucket', '{\n  groupBy: "$x",\n  output: { n: { $| } }\n}');
    expect(missingFrom(operatorsOf(lists.ACCUMULATORS), offered)).toEqual([]);
  });

  it('offers every window operator in a $setWindowFields stage editor', () => {
    const offered = offeredIn('$setWindowFields', '{\n  output: { r: { $| } }\n}');
    expect(missingFrom(operatorsOf(lists.WINDOW_OPERATORS), offered)).toEqual([]);
  });

  it('offers every query operator in a $match stage editor', () => {
    const offered = offeredIn('$match', '{\n  $|\n}');
    expect(missingFrom(operatorsOf(lists.QUERY_OPERATORS), offered)).toEqual([]);
  });

  it('offers every expression in a $project stage editor', () => {
    const offered = offeredIn('$project', '{\n  total: { $| }\n}');
    expect(missingFrom(operatorsOf(lists.EXPRESSIONS), offered)).toEqual([]);
  });
});

/**
 * The stage editor must apply four of the query editor's routing fixes.
 *
 * The tests above only ask whether a family is offered. Each case here is a family that should
 * not be offered, or a nested resolution that must not answer with the keys three levels up.
 * Each is paired with the equivalent query-editor assertion in `completionRouting.client.test.ts`,
 * because "the two editors agree" is the actual claim.
 */
describe('stage editor parity with the query editor', () => {
  it('does NOT offer aggregation expressions in a plain $match predicate', () => {
    // A `$match` takes a query predicate; an expression is legal in one only inside `$expr`.
    const offered = offeredIn('$match', '{\n  status: { $| }\n}');
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    expect(offered.has('$dateAdd')).toBe(false);
  });

  it('still offers $sampleRate in a $match, which lives in the EXPRESSION list', () => {
    // The one expression MongoDB accepts directly in a predicate. Cutting `$match` down to the
    // query operators would take it out of the only place it is valid.
    const offered = offeredIn('$match', '{\n  $|\n}');
    expect(offered.has('$sampleRate')).toBe(true);
    expect(offered.has('$expr')).toBe(true);
  });

  it('offers the whole expression family INSIDE a $match $expr', () => {
    const offered = offeredIn('$match', '{\n  $expr: { $| }\n}');
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$max')).toBe(true); // the expression form of an accumulator name
    expect(offered.has('$regex')).toBe(false);
  });

  it('does NOT offer query operators in a $project value', () => {
    const offered = offeredIn('$project', '{\n  total: { $| }\n}');
    expect(offered.has('$elemMatch')).toBe(false);
    expect(offered.has('$regex')).toBe(false);
    // `$slice` and `$meta`, the two projection operators that are valid here, are expressions, so
    // nothing is lost with them.
    expect(offered.has('$slice')).toBe(true);
    expect(offered.has('$meta')).toBe(true);
  });

  it.each([
    ['$bucket', '{ groupBy: { $| }, boundaries: [0, 10] }'],
    ['$bucketAuto', '{ groupBy: { $| }, buckets: 4 }'],
    ['$setWindowFields', '{ partitionBy: { $| } }'],
    ['$group', '{ _id: { $| } }']
  ])('does NOT offer accumulators in %s’s expression-only slot', (op, code) => {
    const offered = offeredIn(op, code);
    expect(offered.has('$push')).toBe(false);
    expect(offered.has('$addToSet')).toBe(false);
    expect(offered.has('$rank')).toBe(false);
    // ...and the expressions that ARE valid there are still offered.
    expect(offered.has('$toUpper')).toBe(true);
  });

  /**
   * `$setWindowFields`'s `sortBy` is not an expression slot: `sortBy: { <field>: 1 }` is a map of
   * field names, so the cursor after its brace is a key position and no operator belongs there.
   * Both editors answer the same way, which is the claim this file exists to make.
   */
  it('offers nothing at a $setWindowFields sortBy KEY, and a direction one level in', () => {
    expect(offeredIn('$setWindowFields', '{ sortBy: { $| } }').size).toBe(0);
    const direction = offeredIn('$setWindowFields', '{ sortBy: { price: | } }');
    expect([...direction].sort()).toEqual(['-1', '1']);
  });

  it('does NOT offer accumulators after `: {` in an expression-only slot either', () => {
    // The second path into the same list, which needs its own slot check.
    expect(offeredIn('$bucket', '{ groupBy: { | }, boundaries: [] }').has('$push')).toBe(false);
    expect(offeredIn('$setWindowFields', '{ partitionBy: { | } }').has('$rank')).toBe(false);
    // The accumulator slots still get them.
    expect(offeredIn('$group', '{ _id: null, n: { | } }').has('$push')).toBe(true);
    expect(offeredIn('$setWindowFields', '{ output: { r: { | } } }').has('$rank')).toBe(true);
  });

  it('still offers accumulators for a USER field that shares an option name', () => {
    // `$group`'s field names are the user's: a document grouped into `sortBy` is ordinary, and
    // `$group` does not declare that key, so the slot rule must not fire.
    const offered = offeredIn('$group', '{ _id: null, sortBy: { $| } }');
    expect(offered.has('$push')).toBe(true);
    expect(offered.has('$sum')).toBe(true);
  });

  it('resolves a nested key path instead of falling back to the stage’s own keys', () => {
    // The nested path wins over the stage's own keys: `$fill.output.<field>` must not answer with
    // `partitionBy`, `sortBy` and `output`, the keys three levels up.
    const offered = offeredIn('$fill', '{ output: { sales: { | } } }');
    expect(offered.has('method')).toBe(true);
    expect(offered.has('value')).toBe(true);
    expect(offered.has('partitionBy')).toBe(false);
    expect(offered.has('sortBy')).toBe(false);
    expect(offered.has('output')).toBe(false);
  });

  it('still answers with the stage’s own keys at the stage’s own level', () => {
    const offered = offeredIn('$fill', '{ | }');
    expect(offered.has('partitionBy')).toBe(true);
    expect(offered.has('output')).toBe(true);
    expect(offered.has('method')).toBe(false);
  });

  it.each([
    ['a multi-line template literal', '$project', '{ note: `one\n$| }'],
    ['a line comment', '$project', '{\n  // $|\n}'],
    ['a block comment', '$project', '{\n  /* $|\n}'],
    ['a plain string', '$project', "{ note: 'x$| }"]
  ])('offers nothing inside %s', (_name, op, code) => {
    expect(offeredIn(op, code).size).toBe(0);
  });

  /*
   * `$addFields` and `$replaceRoot` stand for "a stage the named branches do not cover": the key
   * really is the user's, and its value really is an expression. `$sample` and `$unionWith` take
   * a scalar or a documented set of keys and answer with nothing (`NO_OPERATOR_BODY_STAGES`).
   */
  it.each([
    ['$lookup', '{ let: { v: { $| } } }'],
    ['$densify', '{ x: { $| } }'],
    ['$fill', '{ output: { s: { value: { $| } } } }'],
    ['$addFields', '{ x: { $| } }'],
    ['$replaceRoot', '{ newRoot: { $| } }']
  ])('offers expressions and nothing else in a %s value', (op, body) => {
    // The catch-all branch must not add the query operators and the accumulators on top: the
    // server rejects those 26 entries in every stage the named branches do not cover.
    const offered = offeredIn(op, body);
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$max')).toBe(true); // the expression form
    expect(offered.has('$regex')).toBe(false);
    expect(offered.has('$push')).toBe(false);
  });

  it('offers only $meta in a $sort value', () => {
    const offered = offeredIn('$sort', '{ score: { $| } }');
    expect(offered.has('$meta')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
    expect(offered.has('$regex')).toBe(false);
  });

  it.each([
    ['$geoNear', '{ query: { s: { $| } } }'],
    ['$graphLookup', '{ restrictSearchWithMatch: { s: { $| } } }']
  ])('treats %s’s predicate slot as a query document', (op, body) => {
    const offered = offeredIn(op, body);
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$exists')).toBe(true);
    expect(offered.has('$toUpper')).toBe(false);
  });

  it('leaves $geoNear’s other slots expression positions', () => {
    const offered = offeredIn('$geoNear', '{ distanceMultiplier: { $| } }');
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });

  /*
   * `near` takes a GeoJSON point written directly or a legacy coordinate pair, so it borrows
   * `$geometry`'s keys and offers no operator family. The answer is the same as the query
   * editor's, which is the point of this file.
   */
  it('offers $geoNear.near the GeoJSON keys in the stage editor too', () => {
    expect(offeredIn('$geoNear', '{ near: { $| } }').has('$toUpper')).toBe(false);
    const keys = offeredIn('$geoNear', '{ near: { | } }');
    expect(keys.has('type')).toBe(true);
    expect(keys.has('coordinates')).toBe(true);
  });

  it('offers query operators at a $match body’s key position once a $ is typed', () => {
    // `$` is how the operators are reached at a `$match` body's key position, in either editor. The
    // bare key position answers with the field names, wherever the body's brace sits.
    const typed = offeredIn('$match', '{\n  $|\n}');
    expect(typed.has('$or')).toBe(true);
    expect(typed.has('$expr')).toBe(true);
    expect(typed.has('$and')).toBe(true);
    expect(offeredIn('$match', '{\n  |\n}').has('$or')).toBe(false);
  });

  it('reads a regex apostrophe as a regex, not as an opening quote', () => {
    // A line-local string scan would return an empty list for the whole rest of the body.
    const offered = offeredIn('$match', "{ a: /it's/, b: { $| } }");
    expect(offered.has('$regex')).toBe(true);
    expect(offered.has('$gt')).toBe(true);
  });

  it('offers the geospatial shapes inside $geoWithin', () => {
    const offered = offeredIn('$match', '{\n  loc: { $geoWithin: { $| } }\n}');
    expect(missingFrom(operatorsOf(lists.GEO_SHAPES), offered)).toEqual([]);
  });

  it('offers a body key for every operator that has a schema', () => {
    const failures: string[] = [];
    for (const [operator, fields] of Object.entries(schemas.OPERATOR_SCHEMAS)) {
      const offered = offeredIn('$project', `{\n  x: { ${operator}: {\n    |\n  } }\n}`);
      const missing = missingFrom(
        // A wildcard field is a way to descend to the keys under a name the user chooses
        // (`$bit` is `{ <field>: { and | or | xor } }`), so it is deliberately never offered.
        // Asserting it would be asserting the bug it exists to avoid.
        fields.map((f) => f.name).filter((name) => name !== schemas.WILDCARD_KEY),
        offered
      );
      if (missing.length > 0) failures.push(`${operator}: ${missing.join(', ')}`);
    }
    expect(failures).toEqual([]);
  });

  it('marks required keys so an incomplete stage is visible while typing', () => {
    contextMap.set(URI, { stageOperator: '$lookup', fieldPaths: [], enumValues: new Map() });
    const { model, position } = at('{\n  |\n}', URI);
    const items = provide(model, position, { triggerKind: 0 }).suggestions;
    const required = items
      .filter((s) => s.detail?.includes('required'))
      .map((s) => String(s.filterText))
      .sort();
    // `as` only. `from` is conditional: a sub-pipeline that starts with `$documents` supplies its
    // own input and `from` must then be omitted, which is the same reason `$unionWith.coll` is not
    // marked either.
    expect(required).toEqual(['as']);
  });
});

/**
 * The two editors must offer the same operator families at the same cursor.
 *
 * This is a sweep rather than a set of cases because the stage editor is a second decision tree
 * over the same MongoDB surface, and cases kept missing the places where the query editor's tree
 * had been narrowed and the other kept the old answer. Only operator names are compared. Field
 * paths and collection names come from different datasets in the two providers and are not the
 * claim.
 */
describe('the stage editor and the query editor agree', () => {
  it('offers the same operators at every stage body and $-trigger', () => {
    const everyOperator = new Set(
      [
        ...lists.AGGREGATION_STAGES,
        ...lists.QUERY_OPERATORS,
        ...lists.EXPRESSIONS,
        ...lists.ACCUMULATORS,
        ...lists.WINDOW_OPERATORS,
        ...lists.UPDATE_OPERATORS
      ].map((s) => s.operator)
    );
    const operatorsOnly = (names: Set<string>): string[] =>
      [...names].filter((n) => everyOperator.has(n)).sort();

    const disagreements: string[] = [];
    for (const stage of lists.AGGREGATION_STAGES) {
      const op = stage.operator;
      for (const [body, wrapped] of [
        ['{ | }', `db.c.aggregate([{ ${op}: { | } }])`],
        ['{ x: { $| } }', `db.c.aggregate([{ ${op}: { x: { $| } } }])`]
      ]) {
        const inStage = operatorsOnly(offeredIn(op, body!));
        const { model, position } = at(wrapped!);
        const inQuery = operatorsOnly(filterTexts(queryProvider(model, position).suggestions));
        if (inStage.join() !== inQuery.join()) {
          const onlyStage = inStage.filter((x) => !inQuery.includes(x));
          const onlyQuery = inQuery.filter((x) => !inStage.includes(x));
          disagreements.push(
            `${op} at ${body} — only in stage: [${onlyStage}] · only in query: [${onlyQuery}]`
          );
        }
      }
    }
    expect(disagreements).toEqual([]);
  });
});

/**
 * Sort-direction slots.
 *
 * A `$sort` body and a `$setWindowFields` `sortBy` both take `1` or `-1` and nothing else, so
 * the stage editor offers them the directions and not the expressions.
 */
describe('a sort-direction slot takes 1 and -1', () => {
  const labelsIn = (op: string, body: string): string[] => {
    contextMap.set(URI, { stageOperator: op, fieldPaths: [], enumValues: new Map() });
    const { model, position } = at(body, URI);
    return (provide(model, position, { triggerKind: 1 })?.suggestions ?? []).map((s) =>
      String(s.label)
    );
  };

  it('offers 1, -1 and $meta in a $sort value, and no expressions', () => {
    const labels = labelsIn('$sort', '{ score: | }');
    expect(labels).toContain('1');
    expect(labels).toContain('-1');
    expect(labels.some((l) => l.includes('$meta'))).toBe(true);
    expect(labels).not.toContain('$add');
    expect(labels).not.toContain('$toUpper');
  });

  it('offers 1 and -1 in a $setWindowFields sortBy, which had neither', () => {
    const labels = labelsIn('$setWindowFields', '{ sortBy: { t: | } }');
    expect(labels).toContain('1');
    expect(labels).toContain('-1');
    expect(labels).not.toContain('$toUpper');
    // ...and $meta is a `$sort` thing only.
    expect(labels.some((l) => l.includes('$meta'))).toBe(false);
  });

  it.each([
    ['$project', '{ x: | }'],
    ['$addFields', '{ x: | }']
  ])('leaves %s a value position with expressions', (op, body) => {
    expect(labelsIn(op, body)).toContain('$toUpper');
  });

  /**
   * `$group` and `$setWindowFields` offer accumulators at a bare value position, not expressions:
   * MongoDB rejects a plain expression there, so the same rule that governs their `$`-triggered
   * position governs this one. The parity sweep above drives `$`-triggered positions only, so
   * this case covers the bare `:`.
   */
  it.each([
    ['$group', '{ n: | }', ['$sum', '$push']],
    ['$setWindowFields', '{ output: { r: | } }', ['$sum', '$rank']]
  ])('offers %s a value position its ACCUMULATORS, not expressions', (op, body, expected) => {
    const labels = labelsIn(op, body);
    for (const name of expected) expect(labels.some((l) => l.includes(name))).toBe(true);
    expect(labels).not.toContain('$toUpper');
  });
});

describe('$expr wins over a predicate SLOT in the stage editor too', () => {
  it('offers expressions inside $geoNear.query.$expr', () => {
    contextMap.set(URI, { stageOperator: '$geoNear', fieldPaths: [], enumValues: new Map() });
    const { model, position } = at('{ query: { $expr: { $| } } }', URI);
    const offered = filterTexts(provide(model, position, { triggerKind: 1 })?.suggestions ?? []);
    expect(offered.has('$toUpper')).toBe(true);
    expect(offered.has('$regex')).toBe(false);
  });
});

/**
 * Closed string sets that the schema table documents. Each key is declared in
 * `operatorSchemas/` with its legal values written into the documentation string.
 * `spanToReturn` is reachable from `$search` only through the `sameAs` pointer into the span
 * clauses, which is why the owner-parity test follows one.
 */
describe('the Atlas Search and fusion string values', () => {
  const valuesIn = (op: string, body: string): Set<string> => {
    contextMap.set(URI, { stageOperator: op, fieldPaths: [], enumValues: new Map() });
    const { model, position } = at(body, URI);
    return filterTexts(provide(model, position, { triggerKind: 1 })?.suggestions ?? []);
  };

  it.each([
    ['$scoreFusion', "{ combination: { method: '|' } }", ['avg', 'expression']],
    ['$search', "{ text: { path: 'a', matchCriteria: '|' } }", ['any', 'all']],
    ['$search', "{ autocomplete: { tokenOrder: '|' } }", ['any', 'sequential']],
    [
      '$search',
      "{ geoShape: { relation: '|' } }",
      ['within', 'intersects', 'contains', 'disjoint']
    ],
    ['$search', "{ span: { contains: { spanToReturn: '|' } } }", ['inner', 'outer']]
  ])('offers %s its closed value set at %s', (op, body, expected) => {
    expect(missingFrom(expected, valuesIn(op, body))).toEqual([]);
  });
});

/**
 * The stage editor's `{` path must offer what its `$` path offers.
 *
 * `{ status: { | } }` in a `$match` editor and `{ total: { | } }` in a `$project` editor must
 * offer the same family as typing `$` at the same cursor. Widening the brace gate needs the
 * value form specifically: a bare `{` in a stage body is a key position, and firing there would
 * put 167 expressions into ten stage editors at once.
 */
describe('reaching a family by `{` offers what reaching it by `$` offers', () => {
  const bothWays = (op: string, code: string): { braced: string[]; triggered: string[] } => ({
    braced: [...offeredIn(op, code.replace('CARET', '|'))].sort(),
    triggered: [...offeredIn(op, code.replace('CARET', '$|'))].sort()
  });

  it.each([
    ['$match', '{ status: { CARET } }'],
    ['$project', '{ total: { CARET } }'],
    ['$group', '{ _id: null, n: { CARET } }']
  ])('%s at %s', (op, code) => {
    const { braced, triggered } = bothWays(op, code);
    expect(braced).toEqual(triggered);
    expect(braced.length).toBeGreaterThan(0);
  });

  it.each([
    ['$project', '{ CARET }', ['$add', '$toUpper']],
    ['$match', '{ CARET }', ['$add']],
    ['$lookup', '{ CARET }', ['$add', '$toUpper']]
  ])('a BARE brace in a %s body stays a key position', (op, code, forbidden) => {
    const braced = offeredIn(op, code.replace('CARET', '|'));
    for (const name of forbidden) expect(braced.has(name)).toBe(false);
  });

  it('still offers a $lookup and a $group their keys at the bare brace', () => {
    expect(offeredIn('$lookup', '{ | }').has('from')).toBe(true);
    expect(offeredIn('$group', '{ | }').has('_id')).toBe(true);
    // `$match` has no key schema: its keys are the user's field names, so the bare brace there is
    // answered by the field branch, and the operators by the `$` beside it.
    expect(offeredIn('$match', '{ $| }').has('$eq')).toBe(true);
  });
});

/**
 * The two editors must agree inside a sub-pipeline, which the sweep above does not cover.
 *
 * The sweep compares stage bodies and `$`-triggers. A sub-pipeline element is neither, and
 * having no `MongoContext` is not a property of the position: a `$lookup` whose `from` names a
 * collection has one. So the stage editor must hide `$documents`, `$currentOp` and
 * `$queryStats` there, as the query editor does.
 */
describe('the two editors agree inside a sub-pipeline', () => {
  /** The stage editor's answer at the `|`, sorted. */
  const inStage = (op: string, body: string): string[] => [...offeredIn(op, body)].sort();

  /** The query editor's answer for the same sub-pipeline, written out in full. */
  const inQuery = (wrapped: string): string[] => {
    const { model, position } = at(wrapped);
    return [...filterTexts(queryProvider(model, position).suggestions)].sort();
  };

  it.each([
    [
      '$lookup with a from',
      '$lookup',
      "{\n  from: 'users',\n  pipeline: [\n    { $| }\n  ]\n}",
      "db.c.aggregate([{ $lookup: { from: 'users', pipeline: [ { $| } ] } }])"
    ],
    [
      '$lookup with no from',
      '$lookup',
      '{\n  pipeline: [\n    { $| }\n  ]\n}',
      'db.c.aggregate([{ $lookup: { pipeline: [ { $| } ] } }])'
    ],
    [
      '$unionWith with a coll',
      '$unionWith',
      "{\n  coll: 'other',\n  pipeline: [\n    { $| }\n  ]\n}",
      "db.c.aggregate([{ $unionWith: { coll: 'other', pipeline: [ { $| } ] } }])"
    ],
    [
      '$unionWith with no coll',
      '$unionWith',
      '{\n  pipeline: [\n    { $| }\n  ]\n}',
      'db.c.aggregate([{ $unionWith: { pipeline: [ { $| } ] } }])'
    ]
  ])('%s', (_name, op, stageBody, queryText) => {
    expect(inStage(op, stageBody)).toEqual(inQuery(queryText));
  });

  it('and what they agree on is the namespace the source implies', () => {
    // A sourced sub-pipeline runs on a collection, so the collectionless stages are gone...
    const sourced = inStage('$lookup', "{\n  from: 'users',\n  pipeline: [\n    { $| }\n  ]\n}");
    for (const gone of ['$documents', '$currentOp', '$queryStats']) {
      expect(sourced).not.toContain(gone);
    }
    expect(sourced).toContain('$match');
    // ...while one with no source may still synthesise its own input.
    expect(inStage('$lookup', '{\n  pipeline: [\n    { $| }\n  ]\n}')).toContain('$documents');
    // A source-less `$unionWith` must START with `$documents`, so that is its whole list.
    expect(inStage('$unionWith', '{\n  pipeline: [\n    { $| }\n  ]\n}')).toEqual(['$documents']);
  });
});

/**
 * A string slot's answer, and the form it takes.
 *
 * The form depends on the position, not on whether the user has already typed a `$`: `$unwind`'s
 * `path` is documented as `"$items"`, so offering `items` would produce a stage that does
 * nothing. And a slot with its own answer must report that it answered, so `$lookup`'s `from`
 * offers the collections and not every field in the schema underneath them.
 */
describe('stage editor string slots', () => {
  /** The stage provider inside a STRING needs a trigger character; Invoke suppresses it. */
  const inString = (op: string, code: string): string[] => {
    contextMap.set(URI, {
      stageOperator: op,
      fieldPaths: ['status', 'total', 'items'],
      enumValues: new Map(),
      collectionNames: ['users', 'orders']
    });
    const { model, position } = at(code, URI);
    return [...filterTexts(provide(model, position, { triggerKind: 1 })?.suggestions ?? [])].sort();
  };

  it('offers a collection slot the collections and nothing else', () => {
    expect(inString('$lookup', '{ from: "|" }')).toEqual(['orders', 'users']);
  });

  it.each([
    ['$unwind', '{ path: "|" }', true],
    ['$project', '{ x: "|" }', true],
    // A key string, not a value: a `$match` value holds application data, and field names offered
    // inside one would produce `{ status: "orderNumber" }` on accepting.
    ['$match', '{ "|" }', false],
    ['$lookup', '{ from: "u", localField: "|" }', false],
    ['$graphLookup', '{ from: "c", connectToField: "|" }', false]
  ])('%s at %s uses the documented FORM', (op, code, wantsRef) => {
    const offered = inString(op, code);
    expect(offered).toContain(wantsRef ? '$items' : 'items');
    expect(offered).not.toContain(wantsRef ? 'items' : '$items');
  });
});
