import { createRequire } from 'node:module';
import { join } from 'node:path';
import { MONGODB_TYPES_TEMPLATE } from '@renderer/editor/mongodb/mongodbTypesTemplate';
import { extractStageOutputFields } from '@renderer/editor/mongodb/parse/stageFields';
import { getCachedSchemaTypes } from '@renderer/editor/mongodb/schemaTypes';
import { dbSchemas } from '@tests/helpers/client/everydayWorld';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Every case builds a TypeScript language service over the editor's lib files: 0.4 to 1 s alone.
// Under v8 coverage in a full parallel run, one to three cases passed the 5 s default, so every
// client coverage run failed. `vi.setConfig` applies to this file only.
vi.setConfig({ testTimeout: 30_000 });

/**
 * The injected `.d.ts` is a string, and nothing else compiles it.
 *
 * `mongodbTypesTemplate.ts` and `schemaTypes.ts` between them produce the types Monaco checks the
 * user's query against: which method exists, what a filter accepts, what a cursor yields. A
 * syntax error in that string does not fail a build; it silently turns every completion in every
 * tab back into `any`.
 *
 * So this compiles it with the same TypeScript the editor uses. `monaco-editor` bundles its own
 * compiler, which is not the one in this repo's tsconfig. The options mirror
 * `typescriptDefaults.ts`'s `setCompilerOptions` call, so a type that checks here checks in the
 * app.
 */

// An absolute path, not a bare specifier: `vitest.config.ts` aliases `monaco-editor` onto its
// `esm/vs` subtree for the renderer's own imports, and that alias would rewrite the path to
// these compiler files into `esm/vs/esm/vs/…`, which does not exist.
const require = createRequire(import.meta.url);
const TS_LIB_DIR = join(
  process.cwd(),
  'node_modules/monaco-editor/esm/vs/languages/features/typescript/lib'
);
type TsModule = any;
let ts: TsModule;
let libFileMap: Record<string, string>;
let injected: string;

const QUERY_FILE = 'file:///query.ts';
const LIB = 'lib.es2020.full.d.ts';

beforeAll(() => {
  ts = require(`${TS_LIB_DIR}/typescriptServices.js`).typescript;
  libFileMap = require(`${TS_LIB_DIR}/lib.js`).libFileMap;
  // The two libs the editor registers, in the order it registers them.
  injected = `${MONGODB_TYPES_TEMPLATE}\n${getCachedSchemaTypes(dbSchemas as never)}`;
});

const serviceFor = (script: string) => {
  const files: Record<string, string> = {
    'file:///mongodb.d.ts': injected,
    [QUERY_FILE]: script
  };
  const host = {
    getScriptFileNames: () => Object.keys(files),
    getScriptVersion: () => '1',
    getScriptSnapshot: (name: string) => {
      const text = files[name] ?? libFileMap[name];
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => '',
    getDefaultLibFileName: () => LIB,
    fileExists: (name: string) => name in files || name in libFileMap,
    readFile: (name: string) => files[name] ?? libFileMap[name],
    // Mirrors `configureTypeScriptCompiler` in `typescriptDefaults.ts`, minus the module-resolution
    // paths, which only matter for the library `.d.ts` files this test does not register.
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2020,
      allowNonTsExtensions: true,
      noEmit: true,
      strict: true,
      noImplicitAny: true,
      strictNullChecks: true
    })
  };
  return ts.createLanguageService(host);
};

/** Semantic errors in `script`, as `line: message`; empty when the script typechecks. */
const errorsIn = (script: string): string[] => {
  const service = serviceFor(script);
  return (
    [...service.getSemanticDiagnostics(QUERY_FILE), ...service.getSyntacticDiagnostics(QUERY_FILE)]
      // The same list `typescriptDefaults.ts` passes to `setDiagnosticsOptions`: query code runs
      // inside an async IIFE in its own sandbox, so top-level `await`, a bare `return` and
      // cross-tab redeclarations are all false positives in the editor and here.
      .filter((d: any) => ![1108, 80007, 1375, 1378, 2451, 2300].includes(d.code))
      .map(
        (d: any) =>
          `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}${
            d.start === undefined ? '' : ` @${script.slice(d.start, d.start + (d.length ?? 0))}`
          }`
      )
  );
};

/**
 * The completion entry names at the `|` marker.
 *
 * Monaco's TS worker is one of the two things that answer "what keys go here" in the query editor
 * (`operatorSchemas/` is the other), and a change to a signature can silence it without failing a
 * type assertion. `aggregate(pipeline?: P)` typechecks and drops `aggregate([{ | }])` from 49
 * stage names to 1020 global identifiers.
 */
const completionsAt = (marked: string): string[] => {
  const offset = marked.indexOf('|');
  if (offset < 0) throw new Error('a completion probe needs a | marker');
  const info = serviceFor(marked.replace('|', '')).getCompletionsAtPosition(QUERY_FILE, offset, {});
  return (info?.entries ?? []).map((e: any) => e.name);
};

/**
 * The type of `expr`, as TypeScript prints it, read out of a deliberate assignment error.
 *
 * `errorsIn` cannot tell "narrowed correctly" from "stayed `any`": both are silent on a field the
 * document happens to have, and `any` is silent on every field there is.
 */
const typeOf = (setup: string, expr: string): string => {
  const message = serviceFor(`${setup}\nconst __probe: 1 = ${expr};`)
    .getSemanticDiagnostics(QUERY_FILE)
    .map((d: any) => ts.flattenDiagnosticMessageText(d.messageText, ' '))
    .find((m: string) => m.includes("not assignable to type '1'"));
  return message?.replace(/^Type '/, '').replace(/' is not assignable to type '1'\.$/, '') ?? 'any';
};

describe('the injected .d.ts compiles at all', () => {
  it('has no syntax or semantic error of its own', () => {
    // An empty script, so every diagnostic reported belongs to the injected libs.
    expect(errorsIn('')).toEqual([]);
  });

  it('types an ordinary query without complaint', () => {
    expect(
      errorsIn(`
        const docs = await db.collection('orders').find({ status: 'paid' }).toArray();
        const one = await db.collection('users').findOne({ email: 'a@b.c' });
        await db.collection('orders').updateOne({ _id: 1 }, { $set: { status: 'shipped' } });
        await db.collection('orders').aggregate([{ $match: {} }, { $limit: 5 }]).toArray();
      `)
    ).toEqual([]);
  });

  it('types the collection’s own fields, and tolerates the ones the sample missed', () => {
    // The generated `Doc` carries `[key: string]: any` on purpose: a schema inferred from a sample
    // is not a closed set, and erroring on a field that exists in the collection but not in the
    // sample would be the worst kind of wrong. So an unknown field is `any`, not an error...
    expect(
      errorsIn(`
        const docs = await db.collection('orders').find({}).toArray();
        docs[0]!.aFieldTheSampleNeverSaw;
      `)
    ).toEqual([]);
    // ...while a field the schema DOES know carries its real type.
    const [error] = errorsIn(`
      const docs = await db.collection('orders').find({}).toArray();
      const wrong: string = docs[0]!.total;
    `);
    expect(error).toContain('number');
  });
});

/**
 * Where the query editor's dotted filter keys come from.
 *
 * `find({ ship| })` offers `"shipping.city"` beside `shipping`, and the completion provider does
 * not: it discloses one level at a time. TypeScript offers them, because the generated `Filter`
 * interface lists every dotted path as a quoted key. A pipeline's `$match` is `Filter<any>`, so
 * TypeScript offers nothing there, and the providers have to (`everydayCompletions.client.test.ts`).
 */
describe('a filter’s dotted keys come from the generated Filter interface', () => {
  it('a find filter offers every path under the word typed', () => {
    expect(completionsAt(`db.collection('orders').find({ ship| });`)).toEqual(
      expect.arrayContaining([
        'shipping',
        '"shipping.city"',
        '"shipping.country"',
        '"shipping.postcode"'
      ])
    );
  });

  it('a pipeline’s $match offers no field at all, so the providers must', () => {
    const offered = completionsAt(`db.collection('orders').aggregate([{ $match: { ship| } }]);`);
    expect(offered.filter((name) => name.includes('shipping'))).toEqual([]);
  });
});

describe('a projection narrows the result type', () => {
  it('keeps the projected fields and drops the rest', () => {
    expect(
      errorsIn(`
        const docs = await db.collection('orders')
          .find({}, { projection: { status: 1, total: 1 } })
          .toArray();
        docs[0]!.status;
        docs[0]!.total;
        docs[0]!._id;
      `)
    ).toEqual([]);

    // ...and `orderNumber` was projected away, so reading it is an error rather than a surprise at
    // run time. That is the point of the projection type.
    const [error] = errorsIn(`
      const docs = await db.collection('orders')
        .find({}, { projection: { status: 1 } })
        .toArray();
      docs[0]!.orderNumber;
    `);
    expect(error).toContain('orderNumber');
  });

  it('keeps _id unless it is explicitly excluded', () => {
    expect(
      errorsIn(`
        const docs = await db.collection('orders').find({}, { projection: { status: 1 } }).toArray();
        docs[0]!._id;
      `)
    ).toEqual([]);
    const [error] = errorsIn(`
      const docs = await db.collection('orders')
        .find({}, { projection: { status: 1, _id: 0 } })
        .toArray();
      docs[0]!._id;
    `);
    expect(error).toContain('_id');
  });

  it('an EXCLUSION projection keeps everything it did not name', () => {
    expect(
      errorsIn(`
        const docs = await db.collection('orders').find({}, { projection: { notes: 0 } }).toArray();
        docs[0]!.status;
        docs[0]!.total;
        docs[0]!._id;
      `)
    ).toEqual([]);
    // The excluded field loses its declared type: `notes` is `string | null` on the document and
    // `any` here. It does not become an error, because an exclusion projection keeps every other
    // field and the document's schemaless index signature keeps answering for all of them. That is
    // the accepted imprecision: an inclusion projection is a closed set and narrows properly, an
    // exclusion projection is not.
    const [error] = errorsIn(`
      const docs = await db.collection('orders').find({}, { projection: { notes: 0 } }).toArray();
      const stillTyped: number = docs[0]!.total;
      const noLongerTyped: number = docs[0]!.notes;
    `);
    expect(error).toBeUndefined();
  });

  it('an INCLUSION projection is a closed set, so it narrows properly', () => {
    // The half that does the work: `Pick` drops the index signature along with the fields, so a
    // field the projection left out is an error rather than a silent `any`. That is what a
    // projection is for.
    const [error] = errorsIn(`
      const docs = await db.collection('orders').find({}, { projection: { status: 1 } }).toArray();
      docs[0]!.aFieldTheSampleNeverSaw;
    `);
    expect(error).toContain('aFieldTheSampleNeverSaw');
  });

  it('applies to findOne, findOneAndUpdate and the cursor’s own .project()', () => {
    expect(
      errorsIn(`
        const one = await db.collection('orders').findOne({}, { projection: { status: 1 } });
        one!.status;
        const updated = await db.collection('orders')
          .findOneAndUpdate({}, { $set: {} }, { projection: { total: 1 } });
        updated!.total;
        const projected = await db.collection('orders').find({}).project({ status: 1 }).toArray();
        projected[0]!.status;
      `)
    ).toEqual([]);
    const [error] = errorsIn(`
      const one = await db.collection('orders').findOne({}, { projection: { status: 1 } });
      one!.orderNumber;
    `);
    expect(error).toContain('orderNumber');
  });
});

/**
 * The derivation errs toward the whole document, always.
 *
 * A field wrongly dropped is a red squiggle on valid code; a field wrongly kept is a suggestion
 * nobody wanted. These pin the three cases where the answer is deliberately the looser one.
 */
describe('a projection it cannot model falls back to the whole document', () => {
  it('a DOTTED key keeps every field', () => {
    // `{ 'shipping.city': 1 }` returns a `shipping` subdocument, not a field of that name.
    expect(
      errorsIn(`
        const docs = await db.collection('orders')
          .find({}, { projection: { 'shipping.city': 1 } })
          .toArray();
        docs[0]!.shipping;
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
  });

  it('a COMPUTED field is kept, even though the schema has never seen it', () => {
    expect(
      errorsIn(`
        const docs = await db.collection('orders')
          .find({}, { projection: { status: 1, priceWithTax: { $multiply: ['$total', 1.2] } } })
          .toArray();
        docs[0]!.status;
        docs[0]!.priceWithTax;
      `)
    ).toEqual([]);
  });

  it('no projection at all is the whole document, as before', () => {
    expect(
      errorsIn(`
        const docs = await db.collection('orders').find({}, { limit: 10, sort: { total: -1 } }).toArray();
        docs[0]!.orderNumber;
        docs[0]!.shipping;
      `)
    ).toEqual([]);
  });
});

describe('the options bag is the driver’s, not the shell’s', () => {
  it('reports a bare mongosh projection as the mistake it is', () => {
    // `dbProxy.ts` refuses this at run time; the type layer has to agree, or the editor reads as
    // permission to write the one spelling the sandbox rejects.
    const [error] = errorsIn(`
      const docs = await db.collection('orders').find({}, { status: 1 }).toArray();
    `);
    expect(error).toContain('status');
  });
});

/** `const docs = await …aggregate(<pipeline>).toArray();` */
const aggregating = (pipeline: string, collection = 'orders') =>
  `const docs = await db.collection('${collection}').aggregate(${pipeline}).toArray();`;

/**
 * The completions the fold is not allowed to cost.
 *
 * `PipelineStage` is a single flat interface, because Monaco contextually types each
 * `$stage: { … }` body from it; that is what makes `$lookup: { | }` offer `from` and `as`.
 * Inferring a pipeline needs a type parameter in exactly that position, and the obvious spelling
 * (`pipeline?: P`) trades the completions away: an unresolved `P` gives the array element no
 * contextual type, so the stage position falls through to global scope and offers
 * `AbortController`. That fails no type assertion, which is why these are completion assertions.
 */
describe('the pipeline fold costs no completion', () => {
  it('a stage position still offers stages, not the global scope', () => {
    const first = completionsAt(`db.collection('orders').aggregate([{ | }]);`);
    expect(first).toEqual(expect.arrayContaining(['$match', '$group', '$project', '$lookup']));
    expect(first).not.toContain('AbortController');
    expect(first).not.toContain('Math');
  });

  it('and still does after an earlier stage has been written', () => {
    const later = completionsAt(`db.collection('orders').aggregate([{ $match: {} }, { | }]);`);
    expect(later).toEqual(expect.arrayContaining(['$group', '$unwind', '$facet']));
    expect(later).not.toContain('AbortController');
  });

  it('a stage BODY still offers exactly that stage’s keys', () => {
    expect(
      completionsAt(`db.collection('orders').aggregate([{ $lookup: { | } }]);`).sort()
    ).toEqual(['as', 'foreignField', 'from', 'let', 'localField', 'pipeline']);
  });

  it('and the cursor shorthands keep theirs too', () => {
    // The same trap one level over: `.addStage()` and `.lookup()` have type parameters in exactly
    // the position that costs completions when it is spelled wrong.
    expect(completionsAt(`db.collection('orders').aggregate([]).addStage({ | });`)).toEqual(
      expect.arrayContaining(['$match', '$group'])
    );
    expect(completionsAt(`db.collection('orders').aggregate([]).lookup({ | });`).sort()).toEqual([
      'as',
      'foreignField',
      'from',
      'let',
      'localField',
      'pipeline'
    ]);
  });

  it('an invalid stage is still an error — the parameter did not go permissive', () => {
    expect(errorsIn(`db.collection('orders').aggregate([{ $limit: 'ten' }]);`)[0]).toContain(
      'string'
    );
    // `as` is the one required key of `$lookup`.
    expect(
      errorsIn(`db.collection('orders').aggregate([{ $lookup: { from: 'users' } }]);`)[0]
    ).toContain('as');
    expect(errorsIn(`db.collection('orders').aggregate('nope');`)).not.toEqual([]);
  });
});

/**
 * A stage whose output is a closed set is the only kind that may narrow. `$group`, `$project` and
 * `$count` invent their own key list, and after one of them a field that is not in it is gone,
 * which is the reason to derive the type at all.
 */
describe('a pipeline narrows where its output is a closed set', () => {
  /**
   * Every "no errors" assertion below would also pass if the fold silently produced `any`. This
   * one reads the derived type out loud, so a fold that quietly stopped folding fails here rather
   * than passing everywhere.
   */
  it('derives a type at all — the assertions below are not vacuous', () => {
    expect(typeOf(aggregating(`[{ $match: {} }, { $limit: 5 }]`), 'docs[0]!')).toBe('OrdersDoc');
    expect(typeOf(aggregating(`[{ $count: 'n' }]`), 'docs[0]!')).toBe('{ n: number; }');
    expect(typeOf(aggregating(`[{ $group: { _id: null } }]`), 'docs[0]!')).not.toBe('any');
  });

  it('a $group keeps _id and its accumulators, and nothing else', () => {
    expect(
      errorsIn(`
        ${aggregating(`[
          { $match: { status: 'paid' } },
          { $group: { _id: '$currency', revenue: { $sum: '$total' }, orders: { $sum: 1 } } }
        ]`)}
        docs[0]!._id;
        docs[0]!.revenue;
        docs[0]!.orders;
      `)
    ).toEqual([]);
    // `total` went into the accumulator; it is not a field of the result.
    const [error] = errorsIn(`
      ${aggregating(`[{ $group: { _id: '$currency', revenue: { $sum: '$total' } } }]`)}
      docs[0]!.total;
    `);
    expect(error).toContain('total');
  });

  /**
   * The key set is what a fold is for, and most values stay `any` on purpose: reading
   * `$min: '$total'` means evaluating aggregation expressions at the type level. These are the
   * accumulators whose result cannot depend on the expression inside them, so typing them costs a
   * lookup table and no evaluation at all.
   */
  it('an accumulator whose result cannot vary carries its type', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: {
          _id: '$currency',
          revenue: { $sum: '$total' },
          average: { $avg: '$total' },
          seen: { $count: {} },
          numbers: { $push: '$orderNumber' },
          latest: { $max: '$createdAt' }
        } }]`)}
        const a: number = docs[0]!.revenue;
        const b: number = docs[0]!.average;
        const c: number = docs[0]!.seen;
        const d: number = docs[0]!.numbers.length;
        docs[0]!.latest;
      `)
    ).toEqual([]);
    // ...and reading one as the wrong type is an error rather than silence.
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: { _id: null, revenue: { $sum: '$total' } } }]`)}
        const wrong: string = docs[0]!.revenue;
      `)[0]
    ).toContain('number');
    // `$max` is the type of the field it reads, which needs the expression walk, so it stays `any`,
    // and reading it as anything is silence rather than a guess.
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: { _id: null, latest: { $max: '$createdAt' } } }]`)}
        const eitherWay: string = docs[0]!.latest;
      `)
    ).toEqual([]);
  });

  /**
   * `_id` is the one `$group` key that is not an accumulator: it is an ordinary expression, read by
   * the same rule `$replaceRoot` uses. `stageFields.ts` extracts `_id.year` for the completions
   * inside later stages, so the type layer must not stop at `any` there.
   */
  it('a $group key carries its own shape, by the same rule $replaceRoot uses', () => {
    // A field reference resolves to that field's declared type.
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: { _id: '$currency', revenue: { $sum: '$total' } } }]`)}
        const key: string = docs[0]!._id;
      `)
    ).toEqual([]);
    // A composite key is readable one level down.
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: {
          _id: { status: '$status', country: '$shipping.country' },
          revenue: { $sum: '$total' }
        } }]`)}
        docs[0]!._id.status;
        docs[0]!._id.country;
      `)
    ).toEqual([]);
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: { _id: { status: '$status' }, n: { $sum: 1 } } }]`)}
        docs[0]!._id.aKeyTheGroupNeverNamed;
      `)[0]
    ).toContain('aKeyTheGroupNeverNamed');
    // A computed key is an expression, not a document, so it gives up rather than deriving
    // `{ $year: any }`, a closed shape with one field nobody can read.
    expect(
      errorsIn(`
        ${aggregating(`[{ $group: { _id: { $year: '$createdAt' }, n: { $sum: 1 } } }]`)}
        docs[0]!._id.anythingAtAll;
      `)
    ).toEqual([]);
  });

  it('a $project narrows exactly as find’s projection does', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $project: { status: 1, total: 1 } }]`)}
        docs[0]!.status;
        docs[0]!.total;
        docs[0]!._id;
      `)
    ).toEqual([]);
    const [error] = errorsIn(`
      ${aggregating(`[{ $project: { status: 1 } }]`)}
      docs[0]!.orderNumber;
    `);
    expect(error).toContain('orderNumber');
  });

  it('a $count is one number under the name it was given', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $match: { status: 'paid' } }, { $count: 'paidOrders' }]`)}
        const n: number = docs[0]!.paidOrders;
      `)
    ).toEqual([]);
  });

  it('a $facet is its branch names, each an array', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $facet: {
          byStatus: [{ $sortByCount: '$status' }],
          byCurrency: [{ $sortByCount: '$currency' }]
        } }]`)}
        const rows: any[] = docs[0]!.byStatus;
        docs[0]!.byCurrency;
      `)
    ).toEqual([]);
    const [error] = errorsIn(`
      ${aggregating(`[{ $facet: { byStatus: [] } }]`)}
      docs[0]!.total;
    `);
    expect(error).toContain('total');
  });

  it('$sortByCount and a bare $bucket are both { _id, count }', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $sortByCount: '$status' }]`)}
        const n: number = docs[0]!.count;
        docs[0]!._id;
      `)
    ).toEqual([]);
    expect(
      errorsIn(`
        ${aggregating(`[{ $bucket: { groupBy: '$total', boundaries: [0, 100, 1000] } }]`)}
        const n: number = docs[0]!.count;
      `)
    ).toEqual([]);
    // ...and a $bucket WITH an output document is _id plus that document's keys.
    expect(
      errorsIn(`
        ${aggregating(`[{ $bucket: {
          groupBy: '$total', boundaries: [0, 100], output: { revenue: { $sum: '$total' } }
        } }]`)}
        docs[0]!.revenue;
        docs[0]!._id;
      `)
    ).toEqual([]);
  });

  it('$replaceRoot promotes a named subdocument, keeping its own fields typed', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $replaceRoot: { newRoot: '$shipping' } }]`)}
        const city: string = docs[0]!.city;
      `)
    ).toEqual([]);
  });

  it('a later stage folds onto the shape the earlier one produced', () => {
    expect(
      errorsIn(`
        ${aggregating(`[
          { $group: { _id: '$currency', revenue: { $sum: '$total' } } },
          { $addFields: { rank: 1 } },
          { $sort: { revenue: -1 } }
        ]`)}
        docs[0]!.revenue;
        docs[0]!.rank;
        docs[0]!._id;
      `)
    ).toEqual([]);
    const [error] = errorsIn(`
      ${aggregating(`[
        { $group: { _id: '$currency', revenue: { $sum: '$total' } } },
        { $addFields: { rank: 1 } }
      ]`)}
      docs[0]!.status;
    `);
    expect(error).toContain('status');
  });
});

/**
 * Everywhere else the fold errs toward the whole document, for the reason the projection tests
 * above give: a field wrongly dropped is a red squiggle on valid code, a field wrongly kept is a
 * suggestion nobody wanted. These cases must not narrow, and each would be a false error on code
 * that runs.
 */
describe('the pipeline fold errs toward the whole document', () => {
  it('pass-through stages change nothing at all', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $match: { status: 'paid' } }, { $sort: { total: -1 } }, { $limit: 5 }]`)}
        docs[0]!.orderNumber;
        docs[0]!.shipping;
        docs[0]!.aFieldTheSampleNeverSaw;
      `)
    ).toEqual([]);
  });

  it('a stage this file has never heard of passes its input through', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $match: {} }, { $someStageMongoDBAddedLastMonth: { x: 1 } }]`)}
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
  });

  it('a pipeline that is not written inline is the source document', () => {
    expect(
      errorsIn(`
        const stages = [{ $group: { _id: null } }];
        ${aggregating('stages')}
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
    expect(
      errorsIn(`
        ${aggregating('')}
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
  });

  it('a $unionWith reopens the key set, even after a $group closed it', () => {
    expect(
      errorsIn(`
        ${aggregating(`[
          { $group: { _id: '$currency', revenue: { $sum: '$total' } } },
          { $unionWith: { coll: 'users' } }
        ]`)}
        docs[0]!.revenue;
        docs[0]!.email;
      `)
    ).toEqual([]);
  });

  it('a COMPUTED $replaceRoot gives up rather than deriving a wrong closed shape', () => {
    // `{ $mergeObjects: … }` is an expression, not a document: deriving `{ $mergeObjects: any }`
    // from it would turn every line after this stage red.
    expect(
      errorsIn(`
        ${aggregating(`[{ $replaceRoot: { newRoot: { $mergeObjects: ['$$ROOT', { active: true }] } } }]`)}
        docs[0]!.orderNumber;
        docs[0]!.active;
        docs[0]!.anythingAtAll;
      `)
    ).toEqual([]);
  });

  it('an EXCLUSION $project and a $unset keep every field they did not name', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $project: { notes: 0 } }, { $unset: 'currency' }]`)}
        docs[0]!.status;
        docs[0]!.total;
        docs[0]!.aFieldTheSampleNeverSaw;
      `)
    ).toEqual([]);
  });
});

/** The additive stages: the incoming shape, plus what they write. */
describe('an additive stage adds its keys and keeps the rest', () => {
  it('$addFields, $set and $setWindowFields', () => {
    expect(
      errorsIn(`
        ${aggregating(`[
          { $addFields: { priceWithTax: { $multiply: ['$total', 1.2] } } },
          { $set: { flagged: true } },
          { $setWindowFields: { sortBy: { total: -1 }, output: { rolling: { $sum: '$total' } } } }
        ]`)}
        docs[0]!.orderNumber;
        docs[0]!.priceWithTax;
        docs[0]!.flagged;
        docs[0]!.rolling;
      `)
    ).toEqual([]);
  });

  it('$lookup and $graphLookup add their `as` field as an array', () => {
    expect(
      errorsIn(`
        ${aggregating(`[{ $lookup: { from: 'users', localField: 'customerId', foreignField: '_id', as: 'customer' } }]`)}
        const joined: any[] = docs[0]!.customer;
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
  });

  it('$unwind adds its index field only when it asks for one', () => {
    expect(
      errorsIn(`
        ${aggregating(`[
          { $group: { _id: '$currency', items: { $push: '$items' } } },
          { $unwind: { path: '$items', includeArrayIndex: 'itemIndex' } }
        ]`)}
        const i: number = docs[0]!.itemIndex;
        docs[0]!.items;
      `)
    ).toEqual([]);
  });

  /**
   * `$geoNear` is not a pass-through: it writes a field to every document it emits, so that field
   * must be typed and completed after the stage.
   */
  it('$geoNear adds the fields it names', () => {
    expect(
      errorsIn(`
        ${aggregating(`[
          {
            $geoNear: {
              near: { type: 'Point', coordinates: [0, 0] },
              distanceField: 'metres',
              includeLocs: 'matchedLoc',
              spherical: true
            }
          }
        ]`)}
        const d: number = docs[0]!.metres;
        docs[0]!.matchedLoc;
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
  });
});

/**
 * The cursor's stage shorthands append the same stages, so they must derive the same shapes as
 * the pipeline array.
 */
describe('the cursor’s stage shorthands fold like the stages they append', () => {
  it('.group(), .project() and .lookup() narrow the same way', () => {
    expect(
      errorsIn(`
        const grouped = await db.collection('orders')
          .aggregate([{ $match: {} }])
          .group({ _id: '$currency', revenue: { $sum: '$total' } })
          .toArray();
        grouped[0]!.revenue;
        const projected = await db.collection('orders').aggregate([]).project({ status: 1 }).toArray();
        projected[0]!.status;
        const joined = await db.collection('orders').aggregate([])
          .lookup({ from: 'users', localField: 'customerId', foreignField: '_id', as: 'customer' })
          .toArray();
        const rows: any[] = joined[0]!.customer;
        joined[0]!.orderNumber;
      `)
    ).toEqual([]);
    const [error] = errorsIn(`
      const grouped = await db.collection('orders').aggregate([])
        .group({ _id: '$currency' })
        .toArray();
      grouped[0]!.orderNumber;
    `);
    expect(error).toContain('orderNumber');
  });
});

/**
 * The fold and `parse/stageFields.ts` answer the same question, what a stage does to the field
 * set: one at compile time for the result type, one at run time for field completions inside
 * later stages. Deriving it twice gives two answers unless something holds them together; this
 * is that something.
 */
describe('the fold and stageFields.ts agree, stage by stage', () => {
  const RESHAPING: { stage: string; body: string; keys: string[] }[] = [
    {
      stage: '$group',
      body: `{ _id: '$currency', revenue: { $sum: '$total' } }`,
      keys: ['_id', 'revenue']
    },
    { stage: '$project', body: `{ status: 1, total: 1 }`, keys: ['_id', 'status', 'total'] },
    { stage: '$count', body: `'paidOrders'`, keys: ['paidOrders'] },
    { stage: '$sortByCount', body: `'$status'`, keys: ['_id', 'count'] },
    {
      stage: '$bucket',
      body: `{ groupBy: '$total', boundaries: [0, 100] }`,
      keys: ['_id', 'count']
    },
    { stage: '$facet', body: `{ byStatus: [], byCurrency: [] }`, keys: ['byStatus', 'byCurrency'] },
    { stage: '$replaceRoot', body: `{ newRoot: { a: 1, b: 2 } }`, keys: ['a', 'b'] }
  ];

  it.each(RESHAPING)('$stage produces the same key set in both layers', ({ stage, body, keys }) => {
    const runtime = extractStageOutputFields(stage, body);
    expect(runtime.reshapes).toBe(true);
    expect([...runtime.fields].sort()).toEqual([...keys].sort());

    const pipeline = `[{ ${stage}: ${body} }]`;
    // Every key the runtime named is readable...
    expect(
      errorsIn(`${aggregating(pipeline)}\n${keys.map((k) => `docs[0]!.${k};`).join('\n')}`)
    ).toEqual([]);
    // ...and a field of the SOURCE document is not, because the stage reshaped it away.
    expect(errorsIn(`${aggregating(pipeline)}\ndocs[0]!.orderNumber;`)[0]).toContain('orderNumber');
  });

  /**
   * The table above compares top-level key sets, which lets `_id`'s sub-keys drift:
   * `stageFields.ts` emits them as dotted paths, which a top-level comparison never looks at.
   */
  it('a composite $group key produces the same sub-keys in both layers', () => {
    const body = `{ _id: { status: '$status', country: '$shipping.country' }, n: { $sum: 1 } }`;
    const runtime = extractStageOutputFields('$group', body);
    const subKeys = runtime.fields
      .filter((f) => f.startsWith('_id.'))
      .map((f) => f.slice('_id.'.length));
    expect(subKeys.sort()).toEqual(['country', 'status']);

    const pipeline = `[{ $group: ${body} }]`;
    expect(
      errorsIn(`${aggregating(pipeline)}\n${subKeys.map((k) => `docs[0]!._id.${k};`).join('\n')}`)
    ).toEqual([]);
    // The negative half, and the one that carries the claim: reading every named sub-key also
    // passes when `_id` is `any`.
    expect(errorsIn(`${aggregating(pipeline)}\ndocs[0]!._id.notAGroupKey;`)[0]).toContain(
      'notAGroupKey'
    );
  });

  it('the pass-through list is the same list', () => {
    for (const stage of ['$match', '$sort', '$limit', '$skip', '$sample', '$out', '$merge']) {
      expect(extractStageOutputFields(stage, '{}')).toEqual({ fields: [], reshapes: false });
    }
    expect(
      errorsIn(`
        ${aggregating(`[
          { $match: {} }, { $sort: { total: 1 } }, { $limit: 1 }, { $skip: 1 },
          { $sample: { size: 1 } }
        ]`)}
        docs[0]!.orderNumber;
      `)
    ).toEqual([]);
  });
});
