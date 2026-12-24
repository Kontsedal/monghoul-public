import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, emptyDatasets, filterTexts, missingFrom, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

type Provider = (
  model: unknown,
  position: unknown
) => { suggestions: { filterText?: string; label: unknown; detail?: string }[] };

let provider: Provider;
let lists: typeof import('@renderer/editor/mongodb/mongoSnippets');
let schemas: typeof import('@renderer/editor/mongodb/operatorSchemas');

beforeAll(async () => {
  const { buildQueryCompletionProvider } = await import(
    '@renderer/editor/mongodb/completion/queryCompletions'
  );
  provider = buildQueryCompletionProvider(emptyDatasets as never) as unknown as Provider;
  lists = await import('@renderer/editor/mongodb/mongoSnippets');
  schemas = await import('@renderer/editor/mongodb/operatorSchemas');
});

/** Runs the provider at the `|` marker and returns what Monaco would filter on. */
const offeredAt = (code: string): Set<string> => {
  const { model, position } = at(code);
  return filterTexts(provider(model, position).suggestions);
};

const operatorsOf = (snippets: { operator: string }[]): string[] => snippets.map((s) => s.operator);

describe('every operator is actually OFFERED, not merely listed', () => {
  /**
   * A collection pipeline hides the database-only stages (`$documents`, `$currentOp`,
   * `$listLocalSessions` and others): they need no collection and reject one. `$listSessions` is
   * deliberately not excepted: the manual has it run against `config.system.sessions`, so it is
   * collection-level.
   */
  it('offers every collection-level aggregation stage at a pipeline root', () => {
    const offered = offeredAt("db.collection('orders').aggregate([\n  { $| }\n])");
    const databaseOnly = new Set([
      '$currentOp',
      '$documents',
      '$listClusterCatalog',
      '$listLocalSessions',
      '$listSampledQueries',
      '$querySettings',
      // "You cannot run `$queryStats` on a specific collection" — its own Syntax section.
      '$queryStats',
      '$shardedDataDistribution'
    ]);
    const onACollection = operatorsOf(lists.AGGREGATION_STAGES).filter((o) => !databaseOnly.has(o));
    expect(missingFrom(onACollection, offered)).toEqual([]);
    // ...and none of the database-only ones appear where they would be rejected.
    for (const stage of databaseOnly) expect(offered.has(stage)).toBe(false);
    // The database side offers them, and only at the first element (`completionRouting.client.test.ts`
    // covers the ordering half).
    const onADatabase = offeredAt('db.aggregate([\n  { $| }\n])');
    expect(onADatabase.has('$documents')).toBe(true);
    expect(onADatabase.has('$currentOp')).toBe(true);
  });

  it('offers every query operator in a find filter', () => {
    const offered = offeredAt("db.collection('orders').find({ $| })");
    expect(missingFrom(operatorsOf(lists.QUERY_OPERATORS), offered)).toEqual([]);
  });

  it('offers every query operator inside $match', () => {
    const offered = offeredAt("db.collection('orders').aggregate([\n  { $match: { $| } }\n])");
    expect(missingFrom(operatorsOf(lists.QUERY_OPERATORS), offered)).toEqual([]);
  });

  it('offers every update operator in an update document', () => {
    const offered = offeredAt("db.collection('orders').updateOne({}, { $| })");
    expect(missingFrom(operatorsOf(lists.UPDATE_OPERATORS), offered)).toEqual([]);
  });

  it('offers every aggregation expression in a $project value', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $project: { total: { $| } } }\n])"
    );
    expect(missingFrom(operatorsOf(lists.EXPRESSIONS), offered)).toEqual([]);
  });

  it('offers every accumulator in $group', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $group: { _id: null, n: { $| } } }\n])"
    );
    expect(missingFrom(operatorsOf(lists.ACCUMULATORS), offered)).toEqual([]);
  });

  // These stages take exactly the set of accumulators that $group does.
  it.each(['$bucket', '$bucketAuto', '$setWindowFields'])(
    'offers every accumulator in %s too',
    (stage) => {
      const offered = offeredAt(
        `db.collection('orders').aggregate([\n  { ${stage}: { output: { n: { $| } } } }\n])`
      );
      expect(missingFrom(operatorsOf(lists.ACCUMULATORS), offered)).toEqual([]);
    }
  );

  it('offers every window operator inside $setWindowFields', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $setWindowFields: { output: { r: { $| } } } }\n])"
    );
    expect(missingFrom(operatorsOf(lists.WINDOW_OPERATORS), offered)).toEqual([]);
  });

  it('does NOT offer window operators outside a window', () => {
    // They are only valid in $setWindowFields.output; offering $rank in $group would be a
    // suggestion that always fails.
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $group: { _id: null, r: { $| } } }\n])"
    );
    expect(offered.has('$rank')).toBe(false);
    expect(offered.has('$denseRank')).toBe(false);
  });

  it('offers every geospatial shape specifier inside $geoWithin', () => {
    const offered = offeredAt("db.collection('places').find({ loc: { $geoWithin: { $| } } })");
    expect(missingFrom(operatorsOf(lists.GEO_SHAPES), offered)).toEqual([]);
  });

  it('does NOT offer geo shape specifiers in an ordinary filter', () => {
    const offered = offeredAt("db.collection('orders').find({ total: { $| } })");
    expect(offered.has('$centerSphere')).toBe(false);
    expect(offered.has('$box')).toBe(false);
  });

  it('offers every cursor method after `).`', () => {
    const offered = offeredAt("db.collection('orders').find({}).|");
    expect(missingFrom(operatorsOf(lists.CURSOR_METHODS), offered)).toEqual([]);
  });

  it('offers every system variable after $$ inside a string', () => {
    const offered = offeredAt(
      'db.collection(\'orders\').aggregate([\n  { $project: { x: "$$|" } }\n])'
    );
    const names = lists.SYSTEM_VARIABLES.map((v) => v.name);
    expect(missingFrom(names, offered)).toEqual([]);
  });

  it('offers every BSON type alias as a $type value', () => {
    const offered = offeredAt('db.collection(\'orders\').find({ v: { $type: "|" } })');
    const values = lists.BSON_TYPES.map((t) => t.value);
    expect(missingFrom(values, offered)).toEqual([]);
  });

  it('offers the shell constructors once enough of the name is typed', () => {
    const offered = offeredAt("db.collection('orders').find({ _id: Ob| })");
    expect(offered.has('ObjectId')).toBe(true);
  });
});

describe('the INNER autocomplete — the keys of an operator body', () => {
  /** Every operator with a body schema, probed inside a pipeline. */
  const probeFor = (operator: string): string =>
    `db.collection('orders').aggregate([\n  { ${operator}: {\n    |\n  } }\n])`;

  it('offers a body key for every operator that has one', () => {
    const failures: string[] = [];
    for (const [operator, fields] of Object.entries(schemas.OPERATOR_SCHEMAS)) {
      const offered = offeredAt(probeFor(operator));
      const missing = missingFrom(
        // A WILDCARD field is a way to descend to the keys under a name the user chooses — `$bit`
        // is `{ <field>: { and | or | xor } }` — so it is deliberately never offered.
        fields.map((f) => f.name).filter((name) => name !== schemas.WILDCARD_KEY),
        offered
      );
      if (missing.length > 0) failures.push(`${operator}: ${missing.join(', ')}`);
    }
    expect(failures).toEqual([]);
  });

  it('offers $lookup its own options and nothing from another stage', () => {
    const offered = offeredAt(probeFor('$lookup'));
    for (const key of ['from', 'localField', 'foreignField', 'let', 'pipeline', 'as']) {
      expect(offered.has(key)).toBe(true);
    }
    // `startWith` belongs to $graphLookup.
    expect(offered.has('startWith')).toBe(false);
  });

  it('offers $dateAdd its options, which no type in the repo describes', () => {
    // The case that motivated the table: expression positions are `any`, so the TypeScript
    // worker has nothing to complete here.
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $project: { due: { $dateAdd: {\n    |\n  } } } }\n])"
    );
    for (const key of ['startDate', 'unit', 'amount', 'timezone']) {
      expect(offered.has(key)).toBe(true);
    }
  });

  it('resolves the INNERMOST operator when bodies are nested', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $project: { x: { $filter: { input: '$a', cond: { $dateDiff: {\n    |\n  } } } } } }\n])"
    );
    expect(offered.has('startDate')).toBe(true);
    expect(offered.has('endDate')).toBe(true);
    // `cond` is $filter's, one level out.
    expect(offered.has('cond')).toBe(false);
  });

  it('marks required keys and sorts them first', () => {
    const { model, position } = at(probeFor('$vectorSearch'));
    const items = provider(model, position).suggestions.filter((s) =>
      ['index', 'path', 'queryVector', 'limit', 'numCandidates'].includes(String(s.filterText))
    );
    const required = items.filter((s) => s.detail?.includes('required')).map((s) => s.filterText);
    expect(required.sort()).toEqual(['index', 'limit', 'path', 'queryVector']);
  });

  it('offers keys after a comma, not only at the start of the body', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $lookup: { from: 'users', |\n  } }\n])"
    );
    expect(offered.has('localField')).toBe(true);
  });

  it('offers nothing in a VALUE position', () => {
    // Directly after `from:` the user is writing a value; offering `localField` there would be
    // the completion list getting in the way rather than helping.
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $lookup: { from: |\n  } }\n])"
    );
    expect(offered.has('localField')).toBe(false);
  });

  it('offers nothing for an operator that takes no keyed body', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $project: { x: { $toUpper: {\n    |\n  } } } }\n])"
    );
    expect(offered.has('input')).toBe(false);
  });
});
