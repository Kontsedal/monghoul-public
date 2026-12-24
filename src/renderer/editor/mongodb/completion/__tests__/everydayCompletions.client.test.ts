import {
  everydayDatasets,
  MERGED_TOP_LEVEL,
  ORDERS_TOP_LEVEL,
  ordersStageContext,
  USERS_TOP_LEVEL
} from '@tests/helpers/client/everydayWorld';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, filterTexts, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

/**
 * What an ordinary user gets, writing an ordinary query.
 *
 * The other tests in this directory are regression tests for exotic cursors (a `$vectorSearch`
 * pre-filter, a `$rankFusion` sub-pipeline, a quoted `"from"` key). None asks what
 * `db.collection('orders').find({ st| })` offers, so the suite would not notice the ordinary
 * path breaking.
 *
 * Every case runs against a schema (`everydayWorld.ts`), never `emptyDatasets`: with no
 * collections, field paths or enums, a test is right about operators and blind to a schema
 * leaking into positions that take nothing. Where the answer is small, the test asserts the whole
 * answer. Where it is a large family, it asserts membership plus a negative naming what must not
 * be in it.
 */

type Suggestion = {
  filterText?: string;
  label: unknown;
  insertText?: string;
  detail?: string;
  sortText?: string;
  /** The text a suggestion replaces when accepted. */
  range?: { startColumn: number; endColumn: number };
};
/** `incomplete` asks Monaco to call the provider again on the next keystroke. */
type Provided = { suggestions: Suggestion[]; incomplete?: boolean };

let queryProvider: (model: unknown, position: unknown) => Provided;
let stageProvide: (model: unknown, position: unknown, context: unknown) => Provided;
let stageContexts: Map<string, unknown>;
let lists: typeof import('@renderer/editor/mongodb/mongoSnippets');

const STAGE_URI = 'inmemory://stage/everyday';

beforeAll(async () => {
  const { buildQueryCompletionProvider } = await import(
    '@renderer/editor/mongodb/completion/queryCompletions'
  );
  queryProvider = buildQueryCompletionProvider(everydayDatasets as never) as never;

  // The stage provider is not exported — it exists only as the object handed to Monaco, so the
  // registration call is the only place a test can reach it.
  const stageModule = await import('@renderer/editor/mongodb/completion/stageCompletions');
  stageModule.ensureGlobalProvider();
  const calls = monacoStub.languages.registerCompletionItemProvider.mock.calls as unknown[][];
  const registered = calls.at(-1);
  if (!registered) throw new Error('ensureGlobalProvider registered nothing');
  stageProvide = (registered[1] as { provideCompletionItems: typeof stageProvide })
    .provideCompletionItems;
  stageContexts = stageModule.editorContextMap as unknown as Map<string, unknown>;

  lists = await import('@renderer/editor/mongodb/mongoSnippets');
});

/** Every suggestion the QUERY editor returns at the `|` marker. */
const itemsAt = (code: string): Suggestion[] => {
  const { model, position } = at(code);
  return queryProvider(model, position).suggestions;
};

/** What Monaco would filter on, at the `|` marker in the query editor. */
const offeredAt = (code: string): Set<string> => filterTexts(itemsAt(code));

/**
 * Every suggestion the STAGE editor returns, for an editor opened on `stageOperator`.
 *
 * `triggerKind: 1` (TriggerCharacter) is required whenever the cursor is inside a STRING: with
 * `0` the provider's boundary guard suppresses the call before it reads anything, and the test
 * records a working feature as broken.
 */
const stageItemsIn = (stageOperator: string, code: string, triggerKind = 0): Suggestion[] => {
  stageContexts.set(STAGE_URI, { stageOperator, ...ordersStageContext });
  const { model, position } = at(code, STAGE_URI);
  return stageProvide(model, position, { triggerKind })?.suggestions ?? [];
};

const stageOfferedIn = (stageOperator: string, code: string, triggerKind = 0): Set<string> =>
  filterTexts(stageItemsIn(stageOperator, code, triggerKind));

const sorted = (set: Set<string>): string[] => [...set].sort();

/** Every suggestion sharing one `filterText` — a `$sort` key produces two, one per direction. */
const entriesFor = (suggestions: Suggestion[], filterText: string): Suggestion[] =>
  suggestions.filter((s) => (s.filterText ?? String(s.label)) === filterText);

/** What accepting the suggestion actually puts in the document. */
const insertedFor = (suggestions: Suggestion[], filterText: string): string | undefined =>
  entriesFor(suggestions, filterText)[0]?.insertText;

const operatorsOf = (snippets: { operator: string }[]): string[] => snippets.map((s) => s.operator);

describe('finding documents', () => {
  it('an empty filter offers exactly the collection’s own top-level fields', () => {
    // The commonest cursor in the app.
    expect(sorted(offeredAt("db.getCollection('orders').find({ | })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('an empty filter on a different collection offers THAT collection’s fields', () => {
    // Scoping is the whole value of the feature: a `users` query must not be offered `orderNumber`.
    expect(sorted(offeredAt("db.getCollection('users').find({ | })"))).toEqual(
      [...USERS_TOP_LEVEL].sort()
    );
  });

  it('a partly typed field name narrows to the fields that contain it', () => {
    expect(sorted(offeredAt("db.getCollection('orders').find({ st| })"))).toEqual([
      'customerId', // cuSTomerId — the match is a substring, not a prefix
      'status'
    ]);
  });

  it('a value position after a field offers the query operators and no field names', () => {
    const offered = offeredAt("db.collection('orders').find({ status: | })");
    expect(sorted(offered)).toEqual([...operatorsOf(lists.QUERY_OPERATORS)].sort());
    // A `find()` filter is not an aggregation `$match`, so the one expression MongoDB accepts in
    // a predicate is correctly absent here.
    expect(offered.has('$sampleRate')).toBe(false);
  });

  it('a comparison operator’s brace offers the query operators, ranked by the field’s type', () => {
    const items = itemsAt("db.collection('orders').find({ total: { | } })");
    expect(sorted(filterTexts(items))).toEqual([...operatorsOf(lists.QUERY_OPERATORS)].sort());
    // `total` is a number, so the numeric comparisons sort ahead of the rest and say so.
    const gt = entriesFor(items, '$gt')[0];
    const regex = entriesFor(items, '$regex')[0];
    expect(gt?.sortText?.startsWith('0_')).toBe(true);
    expect(gt?.detail).toContain('number');
    expect(regex?.sortText?.startsWith('2_')).toBe(true);
  });

  it('$in’s array offers the field’s known values', () => {
    const offered = offeredAt('db.collection(\'orders\').find({ status: { $in: ["|"] } })');
    for (const value of ['pending', 'paid', 'shipped', 'cancelled']) {
      expect(offered.has(value)).toBe(true);
    }
    // ...and not the values of a DIFFERENT field, which is what an unscoped enum map would give.
    expect(offered.has('USD')).toBe(false);
    expect(offered.has('admin')).toBe(false);
  });

  it('$and’s array elements offer the collection’s fields', () => {
    expect(sorted(offeredAt("db.getCollection('orders').find({ $and: [{ | }] })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  /**
   * TypeScript offers every field of the generated `<Name>Filter` at a typed collection's filter,
   * and Monaco merges no items across providers, so this provider must leave the fields to it.
   */
  it('a typed collection’s filter leaves its fields to TypeScript', () => {
    for (const code of [
      "db.collection('orders').find({ | })",
      "db.collection('orders').find({ st| })",
      'db.orders.find({ | })',
      "db.collection('orders').find({ $or: [{ | }] })",
      "db.collection('orders').updateOne({ | }, { $set: {} })",
      "db.collection('orders').deleteMany({ status: 'paid', | })"
    ]) {
      expect(sorted(offeredAt(code)), code).toEqual([]);
    }
  });

  it('...and still names the fields where TypeScript has none to offer', () => {
    // Inside a sub-document the filter type offers operators; after an unquoted dot, nothing.
    expect(sorted(offeredAt("db.collection('orders').find({ shipping: { | } })"))).not.toEqual([]);
    expect(sorted(offeredAt("db.collection('orders').find({ shipping.| })"))).toEqual([
      'shipping.city',
      'shipping.country',
      'shipping.postcode'
    ]);
    expect(
      sorted(offeredAt("db.collection('orders').find({ items: { $elemMatch: { s| } } })"))
    ).toEqual(['customerId', 'items', 'notes', 'shipping', 'status']);
  });

  it('an $elemMatch body offers the query operators, then the fields once one is typed', () => {
    const fresh = offeredAt("db.collection('orders').find({ items: { $elemMatch: { | } } })");
    expect(sorted(fresh)).toEqual([...operatorsOf(lists.QUERY_OPERATORS)].sort());
    expect(
      sorted(offeredAt("db.collection('orders').find({ items: { $elemMatch: { s| } } })"))
    ).toEqual(['customerId', 'items', 'notes', 'shipping', 'status']);
  });

  it('typing ISO at a date comparison offers the ISODate helper', () => {
    // The one completion a date filter actually needs, and it is reachable by the three letters
    // anyone would type.
    expect(sorted(offeredAt("db.collection('orders').find({ createdAt: { $gt: ISO| } })"))).toEqual(
      ['ISODate']
    );
  });

  it('a quoted dotted prefix offers the nested fields under it, and only those', () => {
    expect(sorted(offeredAt("db.collection('orders').find({ \"shipping.| })"))).toEqual([
      'shipping.city',
      'shipping.country',
      'shipping.postcode'
    ]);
    expect(sorted(offeredAt("db.collection('orders').find({ \"items.| })"))).toEqual([
      'items.price',
      'items.qty',
      'items.sku'
    ]);
  });

  it('a second field after a comma offers the collection’s fields again', () => {
    expect(sorted(offeredAt('db.getCollection(\'orders\').find({ status: "paid", | })'))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  /**
   * `find`'s second argument is the driver's options bag, not a bare projection. The editor must
   * not complete the collection's field names there (mongosh's spelling): the injected `.d.ts`
   * reports them as excess properties on `FindOptions`, and `dbProxy.ts` refuses the call as shell
   * syntax.
   */
  it('the second argument of find offers the driver’s option keys', () => {
    const offered = offeredAt("db.collection('orders').find({}, { | })");
    for (const option of ['projection', 'sort', 'limit', 'skip', 'hint', 'collation']) {
      expect(offered.has(option)).toBe(true);
    }
    // ...and not the collection's fields.
    for (const field of ORDERS_TOP_LEVEL) expect(offered.has(field)).toBe(false);
  });

  it('...and every option key inserts itself ready for a value', () => {
    const items = itemsAt("db.collection('orders').find({}, { | })");
    expect(insertedFor(items, 'projection')).toBe('projection: ');
    expect(entriesFor(items, 'limit')[0]?.detail).toBe('number');
  });

  it('...and each write method gets its own option set', () => {
    const update = offeredAt("db.collection('orders').updateOne({}, { $set: {} }, { | })");
    for (const option of ['upsert', 'arrayFilters', 'collation', 'hint', 'writeConcern']) {
      expect(update.has(option)).toBe(true);
    }
    expect(update.has('projection')).toBe(false); // an update returns no document
    expect(sorted(offeredAt("db.collection('orders').insertOne({}, { | })"))).toEqual([
      'ordered',
      'writeConcern'
    ]);
    expect(
      offeredAt("db.collection('orders').findOneAndUpdate({}, {}, { | })").has('returnDocument')
    ).toBe(true);
  });

  it('a projection under the projection key offers the flags and the expressions', () => {
    // Since 4.4 a `find()` projection also takes a computed expression, so both belong.
    const offered = offeredAt("db.collection('orders').find({}, { projection: { status: | } })");
    for (const literal of ['1', '0', 'true', 'false']) expect(offered.has(literal)).toBe(true);
    for (const projectionOp of ['$slice', '$meta', '$elemMatch']) {
      expect(offered.has(projectionOp)).toBe(true);
    }
    expect(offered.has('$toUpper')).toBe(true); // a computed projection
  });

  it('...and its keys are the collection’s fields', () => {
    expect(sorted(offeredAt("db.collection('orders').find({}, { projection: { | } })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('a chained .sort() gets the two directions and $meta, and nothing else', () => {
    expect(sorted(offeredAt("db.collection('orders').find({}).sort({ createdAt: | })"))).toEqual([
      '$meta',
      '-1',
      '1'
    ]);
  });

  it('the cursor chain is offered right after the dot', () => {
    const offered = offeredAt("db.collection('orders').find({}).|");
    for (const method of ['sort', 'limit', 'skip', 'toArray', 'count']) {
      expect(offered.has(method)).toBe(true);
    }
  });

  it('...and survives the keystrokes it takes to reach the one you want', () => {
    // The method list must survive letters typed after the dot. Otherwise it dies on the first
    // letter and the field-name fallback offers suggestions that are not legal after a dot.
    expect(sorted(offeredAt("db.collection('orders').find({}).s|"))).toEqual([
      'showRecordId',
      'skip',
      'sort',
      'stream'
    ]);
    expect(sorted(offeredAt("db.collection('orders').find({}).so|"))).toEqual(['sort']);
  });

  it('...and replaces the dot the user typed rather than adding a second one', () => {
    // Every cursor-method snippet carries its own leading `.`, and the gate only fires once the
    // user has typed one. An empty range at the cursor would insert `find({})..sort(…)`.
    const sort = entriesFor(itemsAt("db.collection('orders').find({}).|"), 'sort')[0];
    expect(sort?.insertText).toBe('.sort({ ${1:field}: ${2:1} })');
    // Column 33 is the `.` the user typed; the cursor is at 34.
    expect(sort?.range).toMatchObject({ startColumn: 33, endColumn: 34 });
    // ...and with a partial method typed, the range covers that as well.
    const typed = entriesFor(itemsAt("db.collection('orders').find({}).so|"), 'sort')[0];
    expect(typed?.range).toMatchObject({ startColumn: 33, endColumn: 36 });
  });

  it('...and a chained call keeps the collection it was chained onto', () => {
    // `.sort()` is not a classified MongoDB method, so the collection must be carried through the
    // chain. Otherwise the field list falls back to the merged set across every collection.
    expect(sorted(offeredAt("db.collection('orders').find({}).sort({ | })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
    expect(sorted(offeredAt("db.collection('users').find({}).sort({ | })"))).toEqual(
      [...USERS_TOP_LEVEL].sort()
    );
    // What a lost scope looks like, named here so the assertion above cannot pass by accident.
    expect(MERGED_TOP_LEVEL.length).toBeGreaterThan(ORDERS_TOP_LEVEL.length);
  });

  it('a numeric cursor argument is offered nothing', () => {
    // `.limit(` and `.skip(` take an integer, so they are offered nothing. A field name there is
    // the empty-list-means-append-the-schema shape, fired outside any document.
    expect(offeredAt("db.collection('orders').find({}).limit(|)").size).toBe(0);
    expect(offeredAt("db.collection('orders').find({}).skip(|)").size).toBe(0);
  });

  it('a bare element of $in’s array is offered nothing', () => {
    // It is an unquoted VALUE: the known values arrive when the user opens a quote, and the
    // collection's field NAMES belong in neither spelling.
    expect(offeredAt("db.collection('orders').find({ status: { $in: [|] } })").size).toBe(0);
  });

  it('a string value offers the field’s known values and NOT the field names', () => {
    // `{ status: "…" }` holds application data. Field names must not arrive beside the real
    // answers: accepting one produces `{ status: "orderNumber" }`, and since the match is a
    // substring they would poison the filtering too (typing `p` for `paid` would keep `shipping`).
    expect(sorted(offeredAt("db.collection('orders').find({ status: \"| })"))).toEqual([
      'cancelled',
      'paid',
      'pending',
      'shipped'
    ]);
    expect(sorted(offeredAt("db.collection('orders').find({ status: \"p| })"))).toEqual([
      'paid',
      'pending',
      'shipped'
    ]);
  });

  it('an unquoted dotted prefix offers the nested fields, exactly as the quoted one does', () => {
    // Monaco's word stops at a dot, so the level filter must read the dotted prefix. Otherwise it
    // sees an empty prefix and answers with the top-level fields the cursor just left.
    expect(sorted(offeredAt("db.collection('orders').find({ shipping.| })"))).toEqual([
      'shipping.city',
      'shipping.country',
      'shipping.postcode'
    ]);
    expect(sorted(offeredAt("db.collection('orders').find({ items.| })"))).toEqual([
      'items.price',
      'items.qty',
      'items.sku'
    ]);
  });

  it('...and accepting one replaces the whole dotted prefix', () => {
    const city = entriesFor(
      itemsAt("db.collection('orders').find({ shipping.| })"),
      'shipping.city'
    )[0];
    expect(city?.insertText).toBe('"shipping.city"');
    // Columns 32-41 are `shipping.`, so accepting does not leave `shipping.shipping.city`.
    expect(city?.range).toMatchObject({ startColumn: 32, endColumn: 41 });
  });
});

describe('building a pipeline', () => {
  it('an empty pipeline element offers the stages, and no operators from any other family', () => {
    const offered = offeredAt("db.collection('orders').aggregate([{ $| }])");
    for (const stage of ['$match', '$group', '$project', '$sort', '$lookup', '$unwind', '$limit']) {
      expect(offered.has(stage)).toBe(true);
    }
    // A pipeline element takes a STAGE. The families that would each be valid one level down are
    // the ones a bad routing rule reaches for.
    for (const wrong of ['$eq', '$sum', '$toUpper', '$set$'])
      expect(offered.has(wrong)).toBe(false);
    expect(offered.has('$inc')).toBe(false); // an update operator
  });

  it('a $group offers _id, and its accumulator slot offers the accumulators', () => {
    expect(sorted(offeredAt("db.collection('orders').aggregate([{ $group: { | } }])"))).toEqual([
      '_id'
    ]);
    const accumulators = offeredAt(
      "db.collection('orders').aggregate([\n  { $group: {\n  _id: null,\n  total: { $| } } }\n])"
    );
    expect(sorted(accumulators)).toEqual([...operatorsOf(lists.ACCUMULATORS)].sort());
  });

  it('a $group’s _id offers the collection’s fields as $-prefixed references', () => {
    // One level at a time, like every other field list — the nested paths arrive once the level
    // above them is typed. Both editors answer this cursor identically; see the parity sweep.
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([{ $group: { _id: \"$| } }])"))
    ).toEqual(ORDERS_TOP_LEVEL.map((f) => `$${f}`).sort());
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([{ $group: { _id: \"$items.| } }])"))
    ).toEqual(['$items.price', '$items.qty', '$items.sku']);
  });

  it('a $project value offers the expressions and the include/exclude flags', () => {
    const offered = offeredAt(
      "db.collection('orders').aggregate([\n  { $project: {\n  total: | } }\n])"
    );
    for (const literal of ['1', '0', 'true', 'false']) expect(offered.has(literal)).toBe(true);
    for (const expression of ['$toUpper', '$add', '$dateToString']) {
      expect(offered.has(expression)).toBe(true);
    }
    // A `$project` value is an expression, not a query predicate.
    expect(offered.has('$regex')).toBe(false);
    expect(offered.has('$elemMatch')).toBe(false);
  });

  it('a $sort direction offers the two directions and $meta, and nothing else', () => {
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([{ $sort: { createdAt: | } }])"))
    ).toEqual(['$meta', '-1', '1']);
  });

  it.each(['$project', '$sort', '$addFields'])(
    'a %s key position offers the collection’s fields',
    (stage) => {
      expect(sorted(offeredAt(`db.collection('orders').aggregate([{ ${stage}: { | } }])`))).toEqual(
        [...ORDERS_TOP_LEVEL].sort()
      );
    }
  );

  it('a $lookup offers exactly its five documented keys plus let', () => {
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([\n  { $lookup: {\n  | } }\n])"))
    ).toEqual(['as', 'foreignField', 'from', 'let', 'localField', 'pipeline']);
  });

  it('filling a $lookup in order: from, then localField, then foreignField', () => {
    // `from` takes a collection NAME...
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([{ $lookup: { from: \"| } }])"))
    ).toEqual(['orders', 'users']);

    // ...`localField` names a field on THIS collection, as a plain path...
    const local = offeredAt(
      'db.collection(\'orders\').aggregate([{ $lookup: { from: "users", localField: "| } }])'
    );
    expect(local.has('customerId')).toBe(true);
    expect(local.has('$customerId')).toBe(false);

    // ...and `foreignField` names one on the collection just chosen in `from`.
    const foreign = offeredAt(
      'db.collection(\'orders\').aggregate([{ $lookup: { from: "users", localField: "customerId", foreignField: "|" } }])'
    );
    expect(foreign.has('email')).toBe(true);
    expect(foreign.has('orderNumber')).toBe(false); // that is an `orders` field
    // ...one level at a time, like every other field list.
    expect(foreign.has('profile')).toBe(true);
    expect(foreign.has('profile.firstName')).toBe(false);
  });

  it('an $unwind offers its three keys, and its path as a $-prefixed reference', () => {
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([\n  { $unwind: {\n  | } }\n])"))
    ).toEqual(['includeArrayIndex', 'path', 'preserveNullAndEmptyArrays']);
    const path = offeredAt('db.collection(\'orders\').aggregate([{ $unwind: { path: "|" } }])');
    expect(path.has('$items')).toBe(true);
    expect(path.has('items')).toBe(false);
  });

  it('a stage after a $group offers the fields the $group produced, not the original ones', () => {
    const offered = offeredAt(
      'db.collection(\'orders\').aggregate([\n  { $group: { _id: "$status", total: { $sum: "$total" } } },\n  { $sort: { | } }\n])'
    );
    expect(sorted(offered)).toEqual(['_id', 'total']);
  });

  it('a stage after an $addFields offers the field it added', () => {
    const offered = offeredAt(
      'db.collection(\'orders\').aggregate([\n  { $addFields: { grandTotal: { $add: ["$total", 5] } } },\n  { $project: { "|" } }\n])'
    );
    expect(offered.has('$grandTotal')).toBe(true);
    expect(offered.has('$total')).toBe(true);
  });

  it('a $unwind after a $lookup offers the joined collection’s fields under the alias', () => {
    const offered = offeredAt(
      'db.collection(\'orders\').aggregate([\n  { $lookup: { from: "users", localField: "customerId", foreignField: "_id", as: "customer" } },\n  { $unwind: "$|" }\n])'
    );
    expect(offered.has('$customer')).toBe(true);
    expect(offered.has('$customer.email')).toBe(false); // one level at a time
    // ...and the joined collection's own fields are there once the alias is typed.
    const under = offeredAt(
      'db.collection(\'orders\').aggregate([\n  { $lookup: { from: "users", localField: "customerId", foreignField: "_id", as: "customer" } },\n  { $unwind: "$customer.|" }\n])'
    );
    expect(under.has('$customer.email')).toBe(true);
    expect(under.has('$customer.profile')).toBe(true);
  });

  /**
   * The first thing anyone types in a pipeline is a `$match`, and the answer must not depend on
   * where the newline is. With the brace on the cursor's line, a type-aware gate that reads
   * `$match` as the field whose value-brace was opened would offer the 33 query operators; with
   * the body on its own line the field names answer. This pair pins one answer for both.
   */
  it('a $match body offers the same thing wherever the user put the newline', () => {
    const sameLine = offeredAt("db.collection('orders').aggregate([{ $match: { | } }])");
    const ownLine = offeredAt(
      "db.collection('orders').aggregate([\n  {\n    $match: {\n      |\n    }\n  }\n])"
    );
    expect(sorted(sameLine)).toEqual([...ORDERS_TOP_LEVEL].sort());
    expect(sorted(ownLine)).toEqual(sorted(sameLine));
  });

  it('...and the document-level operators are one `$` away from either of them', () => {
    const expected = [
      ...operatorsOf(lists.QUERY_OPERATORS),
      '$sampleRate' // the one expression a `$match` predicate takes directly
    ].sort();
    expect(sorted(offeredAt("db.collection('orders').aggregate([{ $match: { $| } }])"))).toEqual(
      expected
    );
    expect(
      sorted(
        offeredAt(
          "db.collection('orders').aggregate([\n  {\n    $match: {\n      $|\n    }\n  }\n])"
        )
      )
    ).toEqual(expected);
  });
});

describe('the stage editor', () => {
  it('a $sort body offers each field twice, once per direction, with the insert written out', () => {
    const items = stageItemsIn('$sort', '{\n  |\n}');
    expect(sorted(filterTexts(items))).toEqual([...ORDERS_TOP_LEVEL].sort());
    expect(entriesFor(items, 'createdAt').map((s) => s.insertText)).toEqual([
      'createdAt: 1',
      'createdAt: -1'
    ]);
  });

  it('a $sort marks the indexed fields, and names the next key of a compound index', () => {
    const fresh = stageItemsIn('$sort', '{\n  |\n}');
    expect(entriesFor(fresh, 'status')[0]?.detail).toContain('(indexed)');
    expect(entriesFor(fresh, 'orderNumber')[0]?.detail).not.toContain('(indexed)');

    // `status_1_createdAt_-1` is a compound index: having sorted by `status`, the descending
    // `createdAt` is the one that keeps the sort covered, and it is offered first and labelled.
    const afterStatus = stageItemsIn('$sort', '{\n  status: 1,\n  |\n}');
    const next = entriesFor(afterStatus, 'createdAt');
    expect(next[0]?.insertText).toBe('createdAt: -1');
    expect(next[0]?.detail).toContain('next in index');
  });

  it('a $project body offers each field as an include and an exclude', () => {
    const items = stageItemsIn('$project', '{\n  |\n}');
    expect(sorted(filterTexts(items))).toEqual([...ORDERS_TOP_LEVEL].sort());
    expect(entriesFor(items, 'status').map((s) => s.insertText)).toEqual([
      'status: 1',
      'status: 0'
    ]);
  });

  it('a $group body offers _id, and its accumulator slot offers the accumulators', () => {
    expect(sorted(stageOfferedIn('$group', '{\n  |\n}'))).toEqual(['_id']);
    expect(sorted(stageOfferedIn('$group', '{\n  _id: null,\n  total: { $| }\n}'))).toEqual(
      [...operatorsOf(lists.ACCUMULATORS)].sort()
    );
  });

  it('a $lookup body offers its keys, then a collection list for from', () => {
    expect(sorted(stageOfferedIn('$lookup', '{\n  |\n}'))).toEqual([
      'as',
      'foreignField',
      'from',
      'let',
      'localField',
      'pipeline'
    ]);
    // A cursor inside a string needs the TriggerCharacter kind — see `stageItemsIn`.
    expect(sorted(stageOfferedIn('$lookup', '{\n  from: "|"\n}', 1))).toEqual(['orders', 'users']);
  });

  it('a $match body offers the collection’s own values inside a string', () => {
    const offered = stageOfferedIn('$match', '{\n  status: "|"\n}', 1);
    for (const value of ['pending', 'paid', 'shipped', 'cancelled']) {
      expect(offered.has(value)).toBe(true);
    }
  });

  it('an $unwind path offers a $-prefixed reference, not a bare name', () => {
    const offered = stageOfferedIn('$unwind', '{\n  path: "|"\n}', 1);
    expect(offered.has('$items')).toBe(true);
    expect(offered.has('items')).toBe(false);
  });

  it('an $addFields body offers the collection’s fields as plain keys', () => {
    expect(sorted(stageOfferedIn('$addFields', '{\n  |\n}'))).toEqual([...ORDERS_TOP_LEVEL].sort());
  });

  it('an operator slot offers the operators and NOT the collection’s fields', () => {
    // `{ total: { | } }` is where the comparison operators go. Field names must not arrive on top
    // of them: a key-position test that sees a trailing `{` could read it as "the user is naming a
    // field", while the query editor answers the same cursor with operators alone.
    const offered = stageOfferedIn('$match', '{\n  total: { | }\n}');
    expect(offered.has('$gt')).toBe(true);
    for (const field of ORDERS_TOP_LEVEL) expect(offered.has(field)).toBe(false);
  });

  it('a $match body offers the same thing wherever the user put the newline', () => {
    // The stage editor's half: the cursor on the brace's line and on the line below must give the
    // same answer.
    expect(sorted(stageOfferedIn('$match', '{ |\n}'))).toEqual([...ORDERS_TOP_LEVEL].sort());
    expect(sorted(stageOfferedIn('$match', '{\n  |\n}'))).toEqual([...ORDERS_TOP_LEVEL].sort());
  });
});

/**
 * `{ "shipping.city": "Berlin" }` is how a filter reaches into a sub-document, so a word typed at
 * a filter's key offers the dotted paths that contain it, beside the top-level name.
 *
 * In the query editor's `find` filter, TypeScript offers them: `schemaTypes.ts` writes every
 * dotted path into the generated `<Name>Filter` (`injectedTypes.typecheck.client.test.ts` pins it). The
 * builder's stage editor edits an untyped `{ … }`, and a pipeline's `$match` is `Filter<any>`, so
 * this provider has to offer the dotted paths there.
 */
describe('a filter key names a nested field directly', () => {
  const SHIPPING = ['shipping', 'shipping.city', 'shipping.country', 'shipping.postcode'];

  /** The whole result, `incomplete` included, from the stage editor. */
  const stageResultIn = (stageOperator: string, code: string): Provided => {
    stageContexts.set(STAGE_URI, { stageOperator, ...ordersStageContext });
    const { model, position } = at(code, STAGE_URI);
    return stageProvide(model, position, { triggerKind: 0 });
  };

  /** The whole result, `incomplete` included, from the query editor. */
  const queryResultAt = (code: string): Provided => {
    const { model, position } = at(code);
    return queryProvider(model, position);
  };

  it('a $match stage editor offers the dotted paths of the word typed', () => {
    // A word that names a parent offers the dotted paths under it too.
    expect(sorted(stageOfferedIn('$match', '{\n  ship|\n}'))).toEqual(SHIPPING);
    expect(sorted(stageOfferedIn('$match', '{\n  status: "paid",\n  ship|\n}'))).toEqual(SHIPPING);
  });

  it('...and so does a $match in the query editor, the same list', () => {
    const sameLine = offeredAt("db.collection('orders').aggregate([{ $match: { ship| } }])");
    expect(sorted(sameLine)).toEqual(SHIPPING);
    expect(sorted(stageOfferedIn('$match', '{ ship|\n}'))).toEqual(sorted(sameLine));
  });

  it('...and a quoted key, in both editors', () => {
    expect(sorted(stageOfferedIn('$match', '{\n  "ship|"\n}', 1))).toEqual(SHIPPING);
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([{ $match: { \"ship| } }])"))
    ).toEqual(SHIPPING);
  });

  it('a word that names only a nested field reaches it', () => {
    // `city` is under `shipping` and nowhere at the top level.
    expect(sorted(stageOfferedIn('$match', '{\n  city|\n}'))).toEqual(['shipping.city']);
  });

  it('a dotted key is inserted quoted, over the word typed, so the stage stays valid', () => {
    // `{ shipping.city: "Berlin" }` is a syntax error; the quoted key is the legal spelling.
    const items = stageItemsIn('$match', '{\n  ship|\n}');
    expect(insertedFor(items, 'shipping.city')).toBe('"shipping.city"');
    expect(insertedFor(items, 'shipping')).toBe('shipping');
    expect(entriesFor(items, 'shipping.city')[0]?.range).toMatchObject({
      startColumn: 3,
      endColumn: 7
    });
  });

  it('the top-level field ranks above the paths under it', () => {
    const ranked = [...stageItemsIn('$match', '{\n  ship|\n}')]
      .map((s) => ({ key: s.sortText ?? '', text: s.filterText ?? String(s.label) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((s) => s.text);
    expect(ranked[0]).toBe('shipping');
  });

  it('an empty key still offers one level, and asks to be asked again once a word is typed', () => {
    // Progressive disclosure holds where nothing is typed yet. The list is marked incomplete so
    // that Monaco calls the provider again on the first keystroke, rather than filtering this
    // top-level list down to `shipping` alone.
    const stageEmpty = stageResultIn('$match', '{\n  |\n}');
    expect(sorted(filterTexts(stageEmpty.suggestions))).toEqual([...ORDERS_TOP_LEVEL].sort());
    expect(stageEmpty.incomplete).toBe(true);
    expect(stageResultIn('$match', '{\n  ship|\n}').incomplete).toBeFalsy();

    const queryEmpty = queryResultAt("db.collection('orders').aggregate([{ $match: { | } }])");
    expect(queryEmpty.incomplete).toBe(true);
    expect(
      queryResultAt("db.collection('orders').aggregate([{ $match: { ship| } }])").incomplete
    ).toBeFalsy();
  });

  it('a find filter leaves the dotted paths to TypeScript, which already offers them', () => {
    // Offering them here too would list each one twice, once from each provider. On a typed
    // collection TypeScript offers the top-level keys too; `getCollection` is
    // typed `Collection<any>`, so this provider names the level there.
    expect(sorted(offeredAt("db.getCollection('orders').find({ ship| })"))).toEqual(['shipping']);
    expect(queryResultAt("db.getCollection('orders').find({ | })").incomplete).toBeFalsy();
  });

  it('a $sort or $project key offers the dotted paths of the word typed, in both editors', () => {
    for (const stage of ['$sort', '$project']) {
      expect(sorted(stageOfferedIn(stage, '{\n  ship|\n}'))).toEqual(SHIPPING);
      expect(
        sorted(offeredAt(`db.collection('orders').aggregate([{ ${stage}: { ship| } }])`))
      ).toEqual(SHIPPING);
      // An empty key still offers one level, and asks to be asked again.
      expect(stageResultIn(stage, '{\n  |\n}').incomplete).toBe(true);
    }
    expect(entriesFor(stageItemsIn('$sort', '{\n  ship|\n}'), 'shipping.city')[0]?.insertText).toBe(
      '"shipping.city": 1'
    );
    expect(
      entriesFor(stageItemsIn('$project', '{\n  ship|\n}'), 'shipping.city')[0]?.insertText
    ).toBe('"shipping.city": 1');
  });

  it('a key that is not a filter, a sort or a projection still discloses one level at a time', () => {
    expect(sorted(stageOfferedIn('$addFields', '{\n  ship|\n}'))).toEqual(['shipping']);
    expect(sorted(offeredAt("db.collection('orders').insertOne({ ship| })"))).toEqual(['shipping']);
    expect(stageResultIn('$addFields', '{\n  |\n}').incomplete).toBeFalsy();
  });

  it('a nested path typed through its dot is inserted quoted in every stage', () => {
    // `.` is a trigger character, so the probe says so: with an Invoke the boundary guard sees
    // the dot before the empty word and returns nothing.
    const afterDot = (stage: string) => stageItemsIn(stage, '{\n  shipping.|\n}', 1);
    expect(insertedFor(afterDot('$match'), 'shipping.city')).toBe('"shipping.city"');
    expect(entriesFor(afterDot('$sort'), 'shipping.city').map((s) => s.insertText)).toEqual([
      '"shipping.city": 1',
      '"shipping.city": -1'
    ]);
    expect(entriesFor(afterDot('$project'), 'shipping.city').map((s) => s.insertText)).toEqual([
      '"shipping.city": 1',
      '"shipping.city": 0'
    ]);
  });
});

describe('writing data', () => {
  it('an insertOne document offers the collection’s fields', () => {
    expect(sorted(offeredAt("db.collection('orders').insertOne({ | })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
    expect(sorted(offeredAt("db.collection('orders').insertMany([{ | }])"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('an insert document offers NO operators — a top-level $ key is illegal there', () => {
    expect(offeredAt("db.collection('orders').insertOne({ $| })").size).toBe(0);
  });

  it('an updateOne filter offers the collection’s fields', () => {
    expect(sorted(offeredAt("db.getCollection('orders').updateOne({ | }, { $set: {} })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('an update document offers exactly the update operators', () => {
    const offered = offeredAt("db.collection('orders').updateOne({}, { $| })");
    // Deduplicated: `$push` is listed twice on purpose, plain and as the `$each` form, and the
    // two share an operator name because that is what the user types to reach either.
    expect(sorted(offered)).toEqual([...new Set(operatorsOf(lists.UPDATE_OPERATORS))].sort());
    for (const op of ['$set', '$inc', '$push', '$pull', '$unset', '$addToSet']) {
      expect(offered.has(op)).toBe(true);
    }
    // A query operator in an update document is a suggestion that always fails.
    expect(offered.has('$eq')).toBe(false);
    expect(offered.has('$regex')).toBe(false);
  });

  it('updateMany offers the same update operators as updateOne', () => {
    expect(sorted(offeredAt("db.collection('orders').updateMany({}, { $| })"))).toEqual(
      sorted(offeredAt("db.collection('orders').updateOne({}, { $| })"))
    );
  });

  it('a $set body offers the fields to set, and a $inc body the same', () => {
    expect(sorted(offeredAt("db.collection('orders').updateOne({}, { $set: { | } })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
    expect(sorted(offeredAt("db.collection('orders').updateOne({}, { $inc: { | } })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('a $set value on an enum field offers that field’s known values', () => {
    const offered = offeredAt('db.collection(\'orders\').updateOne({}, { $set: { status: "|" } })');
    for (const value of ['pending', 'paid', 'shipped', 'cancelled']) {
      expect(offered.has(value)).toBe(true);
    }
  });

  it('a $push argument offers the array modifiers and nothing else', () => {
    expect(
      sorted(offeredAt("db.collection('orders').updateOne({}, { $push: { items: { $| } } })"))
    ).toEqual(['$each', '$position', '$slice', '$sort']);
  });

  it('a deleteOne filter offers the collection’s fields', () => {
    expect(sorted(offeredAt("db.getCollection('orders').deleteOne({ | })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('a replaceOne replacement document offers the collection’s fields', () => {
    expect(sorted(offeredAt("db.collection('orders').replaceOne({}, { | })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('a nested document offers the keys of THAT document, relative to it', () => {
    // Filling in `shipping` on a new order, the useful list is `city`, `country`, `postcode`, and
    // the keys are written bare, because the enclosing document already names the path. The
    // top-level fields are the level the cursor just left.
    const items = itemsAt("db.collection('orders').insertOne({ shipping: { | } })");
    expect(sorted(filterTexts(items))).toEqual(['city', 'country', 'postcode']);
    expect(insertedFor(items, 'city')).toBe('"city"');
    // ...and inside a `$set`, which is the same document one operator down.
    expect(
      sorted(offeredAt("db.collection('orders').updateOne({}, { $set: { shipping: { | } } })"))
    ).toEqual(['city', 'country', 'postcode']);
  });

  it('...and a document whose keys are NOT schema fields still offers the top level', () => {
    // The guard that keeps the rule above safe: `total` has no children, so nothing prefixes it
    // and the enclosing-document walk resolves to nothing rather than to an empty list.
    expect(sorted(offeredAt("db.collection('orders').insertOne({ total: { | } })"))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
  });

  it('reaching the update document by the brace offers the same operators as typing $', () => {
    // Typing `$` gives the update operators, so the bare brace must too. A field name would insert
    // `{ "status": }`, which the server rejects with "Update document requires atomic operators".
    const viaBrace = offeredAt("db.collection('orders').updateOne({}, { | })");
    const viaDollar = offeredAt("db.collection('orders').updateOne({}, { $| })");
    expect(sorted(viaBrace)).toEqual(sorted(viaDollar));
    expect(viaBrace.has('$set')).toBe(true);
    expect(viaBrace.has('status')).toBe(false);
  });

  it('the options argument offers the driver’s options, not the collection’s fields', () => {
    // `updateOne`'s third argument takes `upsert`, `arrayFilters`, `collation`, `hint` and
    // `writeConcern`, not the collection's fields: accepting a field would be a syntax error.
    const update = offeredAt("db.collection('orders').updateOne({}, { $set: {} }, { | })");
    expect(update.has('upsert')).toBe(true);
    for (const field of ORDERS_TOP_LEVEL) expect(update.has(field)).toBe(false);

    const remove = offeredAt("db.collection('orders').deleteOne({}, { | })");
    expect(sorted(remove)).toEqual(['collation', 'hint', 'let', 'writeConcern']);
  });

  it('...but an options key that DOES hold the user’s document still offers the fields', () => {
    // `arrayFilters` is a query predicate over the user's own fields, so the flag that suppresses
    // the schema in an options document must not apply to it.
    const offered = offeredAt(
      "db.collection('orders').updateOne({}, { $set: {} }, { arrayFilters: [{ | }] })"
    );
    expect(offered.has('status')).toBe(true);
  });
});

describe('schema-driven suggestions', () => {
  it('db.collection() offers the collection names', () => {
    expect(sorted(offeredAt("db.collection('|')"))).toEqual(['orders', 'users']);
  });

  it('a nested field is reached one level at a time, not all at once', () => {
    // Progressive disclosure: the top level first, then the children of what was typed.
    const top = offeredAt("db.collection('orders').find({ \"| })");
    expect(top.has('shipping')).toBe(true);
    expect(top.has('shipping.city')).toBe(false);
    expect(sorted(offeredAt("db.collection('orders').find({ \"shipping.| })"))).toEqual([
      'shipping.city',
      'shipping.country',
      'shipping.postcode'
    ]);
  });

  it('a nested field of the OTHER collection is scoped to that collection', () => {
    expect(sorted(offeredAt("db.collection('users').find({ \"profile.| })"))).toEqual([
      'profile.country',
      'profile.firstName',
      'profile.lastName'
    ]);
  });

  it('a field with a small set of known values offers them, scoped to the collection', () => {
    const status = offeredAt("db.collection('orders').find({ status: \"| })");
    for (const value of ['pending', 'paid', 'shipped', 'cancelled']) {
      expect(status.has(value)).toBe(true);
    }
    const role = offeredAt("db.collection('users').find({ role: \"| })");
    for (const value of ['admin', 'editor', 'viewer']) expect(role.has(value)).toBe(true);
    expect(role.has('paid')).toBe(false); // an `orders` value, in a `users` query
  });

  it('a nested field’s known values are offered too', () => {
    const offered = offeredAt('db.collection(\'orders\').find({ "shipping.country": "| })');
    for (const value of ['US', 'DE', 'GB']) expect(offered.has(value)).toBe(true);
  });

  /**
   * A comparison operator's value is a value for the field one level up.
   *
   * In `status: { $eq: "|" }` both providers read the key before the string, and there the key is
   * `$eq`, which no field is called. `$in: ["|"]` works because its `[` hides the key from that
   * read, so the AST walk that knows the field is asked instead.
   */
  describe('a comparison operator’s value offers the field’s known values', () => {
    const STATUS = ['cancelled', 'paid', 'pending', 'shipped'];
    const COUNTRY = ['DE', 'GB', 'US'];

    it.each([
      ['$eq', 'db.collection(\'orders\').find({ status: { $eq: "|" } })'],
      ['$ne', 'db.collection(\'orders\').find({ status: { $ne: "|" } })'],
      ['$in', 'db.collection(\'orders\').find({ status: { $in: ["|"] } })'],
      ['$nin', 'db.collection(\'orders\').find({ status: { $nin: ["|"] } })'],
      [
        '$in, a later element',
        'db.collection(\'orders\').find({ status: { $in: ["paid", "|"] } })'
      ],
      [
        'a $match $eq',
        'db.collection(\'orders\').aggregate([{ $match: { status: { $eq: "|" } } }])'
      ]
    ])('%s, in the query editor', (_name, code) => {
      expect(sorted(offeredAt(code))).toEqual(STATUS);
    });

    it('a quoted dotted key, written the way a formatter lays it out', () => {
      // The world's own nested enum field.
      const code =
        "db.collection('orders')\n  .find({\n    'shipping.country': {\n      $eq: \"|\"\n    }\n  })\n  .project({})\n  .sort({ _id: -1 })\n  .limit(100);";
      expect(sorted(offeredAt(code))).toEqual(COUNTRY);
      expect(
        sorted(offeredAt("db.collection('orders').find({ 'shipping.country': { $ne: '|' } })"))
      ).toEqual(COUNTRY);
    });

    it.each([
      ['$eq', '{\n  status: { $eq: "|" }\n}', STATUS],
      ['$ne', '{\n  status: { $ne: "|" }\n}', STATUS],
      ['$in', '{\n  status: { $in: ["|"] }\n}', STATUS],
      ['a quoted dotted key', '{\n  "shipping.country": {\n    $eq: "|"\n  }\n}', COUNTRY]
    ])('%s, in a $match stage editor', (_name, body, expected) => {
      expect(sorted(stageOfferedIn('$match', body, 1))).toEqual(expected);
    });

    it.each([
      ['$type, which takes a BSON type name', '{ status: { $type: "|" } }'],
      ['$regex, which takes a pattern', '{ status: { $regex: "|" } }'],
      ['$options, which takes regex flags', '{ status: { $regex: "a", $options: "|" } }'],
      ['$gt, a range bound', '{ status: { $gt: "|" } }'],
      ['an operator KEY', '{ status: { "|" } }']
    ])('%s offers none of them', (_name, filter) => {
      const inQuery = offeredAt(`db.collection('orders').find(${filter})`);
      const inStage = stageOfferedIn('$match', filter, 1);
      for (const value of STATUS) {
        expect(inQuery.has(value)).toBe(false);
        expect(inStage.has(value)).toBe(false);
      }
    });
  });

  /**
   * The `db.orders` shorthand, which the query sandbox supports and documents as equivalent to
   * `db.collection('orders')`. It must resolve to the collection: otherwise every field list falls
   * back to the merged set across the whole database, which looks right but answers from the wrong
   * schema.
   */
  it('the db.orders shorthand is scoped exactly like db.collection(“orders”)', () => {
    // A projection's keys: the filter's are TypeScript's on a typed collection.
    expect(sorted(offeredAt('db.orders.find({}, { projection: { | } })'))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
    expect(sorted(offeredAt('db.users.find({}, { projection: { | } })'))).toEqual(
      [...USERS_TOP_LEVEL].sort()
    );
    expect(sorted(offeredAt('db.orders.aggregate([{ $match: { | } }])'))).toEqual(
      [...ORDERS_TOP_LEVEL].sort()
    );
    expect(sorted(offeredAt('db.orders.find({ status: "| })'))).toEqual([
      'cancelled',
      'paid',
      'pending',
      'shipped'
    ]);
    // The merged list is what a lost scope looks like — named so the above cannot pass by luck.
    expect(MERGED_TOP_LEVEL.length).toBeGreaterThan(ORDERS_TOP_LEVEL.length);
  });

  it('...and a database-level pipeline is still database-level', () => {
    // `db.aggregate([{ | }])` must keep offering the stages that need no collection, which the
    // shorthand branch must not swallow by reading `aggregate` as a collection name.
    const offered = offeredAt('db.aggregate([\n  { $| }\n])');
    expect(offered.has('$documents')).toBe(true);
    expect(offered.has('$currentOp')).toBe(true);
  });
});

describe('typing progressively', () => {
  it('a stage name narrows with every character and never empties out', () => {
    const steps = ['$', '$m', '$ma', '$mat'].map((typed) =>
      offeredAt(`db.collection('orders').aggregate([{ ${typed}| }])`)
    );
    expect(steps.map((s) => s.size)).toEqual([41, 2, 1, 1]);
    expect(sorted(steps[1]!)).toEqual(['$match', '$merge']);
    expect(sorted(steps[3]!)).toEqual(['$match']);
    // Monotonic: every later list is a subset of the one before it.
    for (let i = 1; i < steps.length; i++) {
      expect([...steps[i]!].filter((x) => !steps[i - 1]!.has(x))).toEqual([]);
    }
  });

  it('a comparison operator narrows with every character', () => {
    expect(sorted(offeredAt("db.collection('orders').find({ total: { $g| } })"))).toEqual([
      '$geoIntersects',
      '$geoWithin',
      '$gt',
      '$gte'
    ]);
    expect(sorted(offeredAt("db.collection('orders').find({ total: { $gt| } })"))).toEqual([
      '$gt',
      '$gte'
    ]);
  });

  it('a field name narrows with every character and still matches at the end', () => {
    const steps = ['s', 'st', 'sta', 'stat', 'statu', 'status'].map((typed) =>
      offeredAt(`db.getCollection('orders').find({ ${typed}| })`)
    );
    expect(steps.map((s) => s.size)).toEqual([5, 2, 1, 1, 1, 1]);
    // The one that matters: a fully typed field name still offers itself, so the list does not
    // vanish under the user at the moment they are about to accept it.
    expect(sorted(steps.at(-1)!)).toEqual(['status']);
  });

  it('a collection name narrows with every character', () => {
    expect(sorted(offeredAt("db.collection('o|')"))).toEqual(['orders']);
    expect(sorted(offeredAt("db.collection('or|')"))).toEqual(['orders']);
    expect(sorted(offeredAt("db.collection('ord|')"))).toEqual(['orders']);
  });

  it('a collection name inside $lookup.from narrows the same way', () => {
    expect(
      sorted(offeredAt("db.collection('orders').aggregate([{ $lookup: { from: \"u| } }])"))
    ).toEqual(['users']);
  });

  it('a known value narrows with every character', () => {
    const paid = offeredAt("db.collection('orders').find({ status: \"pa| })");
    expect(sorted(paid)).toEqual(['paid']);
    const pai = offeredAt("db.collection('orders').find({ status: \"pai| })");
    expect(sorted(pai)).toEqual(['paid']);
  });

  it('a field name in the stage editor narrows with every character', () => {
    // A `$project` key takes dotted paths, so `st` reaches `shipping.postcode` too.
    expect(sorted(stageOfferedIn('$project', '{\n  st|\n}'))).toEqual([
      'customerId',
      'shipping.postcode',
      'status'
    ]);
    expect(sorted(stageOfferedIn('$project', '{\n  sta|\n}'))).toEqual(['status']);
  });

  it('a known value in the stage editor narrows with every character', () => {
    expect(sorted(stageOfferedIn('$match', '{\n  status: "pa|"\n}', 1))).toEqual(['paid']);
  });
});

/**
 * `insertText` matters as much as the label. A snippet that inserts `$embedding` where the server
 * reads a literal field name is worse than no suggestion at all. These pin the form for the
 * completions a user accepts every day.
 */
describe('accepting a suggestion', () => {
  it('a field key is inserted quoted, because it is going into a JavaScript object', () => {
    const items = itemsAt("db.getCollection('orders').find({ | })");
    expect(insertedFor(items, 'status')).toBe('"status"');
    expect(insertedFor(items, 'shipping')).toBe('"shipping"');
    // The label stays unquoted so it matches what the user is typing.
    expect(entriesFor(items, 'status')[0]?.label).toBe('status');
  });

  it('a field inside a string is inserted bare, because the quotes are already there', () => {
    expect(
      insertedFor(itemsAt("db.collection('orders').find({ \"shipping.| })"), 'shipping.city')
    ).toBe('shipping.city');
  });

  it('a known value is inserted bare', () => {
    expect(insertedFor(itemsAt("db.collection('orders').find({ status: \"| })"), 'paid')).toBe(
      'paid'
    );
    expect(
      insertedFor(
        itemsAt('db.collection(\'orders\').find({ status: { $in: ["|"] } })'),
        'cancelled'
      )
    ).toBe('cancelled');
  });

  it('a collection name is inserted bare, inside the quotes the user already typed', () => {
    expect(insertedFor(itemsAt("db.collection('|')"), 'orders')).toBe('orders');
    expect(
      insertedFor(
        itemsAt('db.collection(\'orders\').aggregate([{ $lookup: { from: "|" } }])'),
        'users'
      )
    ).toBe('users');
  });

  it('a field REFERENCE keeps its $ and a field NAME does not — the two are one key apart', () => {
    // `$unwind.path` is documented as `"$items"`, and `$lookup.localField` as the bare name.
    // Getting either backwards produces a stage that runs and does nothing.
    expect(
      insertedFor(
        itemsAt('db.collection(\'orders\').aggregate([{ $unwind: { path: "|" } }])'),
        '$items'
      )
    ).toBe('$items');
    expect(
      insertedFor(
        itemsAt('db.collection(\'orders\').aggregate([{ $lookup: { localField: "|" } }])'),
        'customerId'
      )
    ).toBe('customerId');
    // ...and the stage editor inserts the same two forms at the same two keys.
    expect(insertedFor(stageItemsIn('$unwind', '{\n  path: "|"\n}', 1), '$items')).toBe('$items');
    expect(insertedFor(stageItemsIn('$lookup', '{\n  localField: "|"\n}', 1), 'customerId')).toBe(
      'customerId'
    );
  });

  it('a $group _id is inserted as a $-prefixed reference in both editors', () => {
    expect(
      insertedFor(
        itemsAt('db.collection(\'orders\').aggregate([{ $group: { _id: "|" } }])'),
        '$status'
      )
    ).toBe('$status');
    expect(insertedFor(stageItemsIn('$group', '{\n  _id: "|"\n}', 1), '$status')).toBe('$status');
  });

  /**
   * A literal `$` is written `\$` in a Monaco snippet, because a bare one starts a placeholder. The
   * escape is in the insert text and not in the label, so a test that only checks what is listed
   * cannot see it.
   */
  it('a stage snippet inserts a whole runnable stage', () => {
    const items = itemsAt("db.collection('orders').aggregate([{ $| }])");
    expect(insertedFor(items, '$limit')).toBe('{"\\$limit": ${1:10}\n}');
    expect(insertedFor(items, '$lookup')).toContain('from: "${1:foreignCollection}"');
    expect(insertedFor(items, '$match')).toContain('"\\$match"');
  });

  it('an update operator inserts its own body', () => {
    const items = itemsAt("db.collection('orders').updateOne({}, { $| })");
    expect(insertedFor(items, '$set')).toBe('{"\\$set": { "${1:field}": "${2:}" }}');
    expect(insertedFor(items, '$inc')).toBe('{"\\$inc": { "${1:field}": ${2:1} }}');
    expect(insertedFor(items, '$unset')).toBe('{"\\$unset": { "${1:field}": "" }}');
  });

  it('a comparison operator inserts a typed placeholder that matches the operator', () => {
    const items = itemsAt("db.collection('orders').find({ total: { $| } })");
    // The braces are in the insert text AND in the replaced range — `calculateSnippetRange`
    // expands over the `{ $ }` the user opened — so accepting leaves one pair, not two.
    expect(insertedFor(items, '$gt')).toBe('{"\\$gt": ${1:0}}');
    expect(insertedFor(items, '$in')).toBe('{"\\$in": ["${1:}", "${2:}"]}');
    expect(insertedFor(items, '$exists')).toBe('{"\\$exists": ${1:true}}');
  });

  it('a stage-editor $sort or $project key inserts the key AND its value', () => {
    expect(
      entriesFor(stageItemsIn('$sort', '{\n  |\n}'), 'status').map((s) => s.insertText)
    ).toEqual(['status: 1', 'status: -1']);
    expect(
      entriesFor(stageItemsIn('$project', '{\n  |\n}'), 'total').map((s) => s.insertText)
    ).toEqual(['total: 1', 'total: 0']);
  });

  it('a stage-editor option key inserts the key and its colon, ready for a value', () => {
    const items = stageItemsIn('$lookup', '{\n  |\n}');
    expect(insertedFor(items, 'from')).toBe('from: ');
    expect(insertedFor(items, 'as')).toBe('as: ');
    // `as` is required and sorts ahead of the optional keys.
    expect(entriesFor(items, 'as')[0]?.detail).toContain('required');
    expect(entriesFor(items, 'let')[0]?.detail).not.toContain('required');
  });
});

describe('things that must not happen', () => {
  it('nothing is offered inside a string the user is writing', () => {
    expect(offeredAt('db.collection(\'orders\').find({ notes: "hello wor|" })').size).toBe(0);
    expect(stageOfferedIn('$match', '{\n  notes: "hello wor|"\n}', 1).size).toBe(0);
  });

  it('nothing is offered inside a comment, in either editor', () => {
    expect(offeredAt("db.collection('orders').find({}) // note |").size).toBe(0);
    expect(offeredAt("db.collection('orders').find({ // note |\n })").size).toBe(0);
    expect(offeredAt("db.collection('orders')/* note | */.find({})").size).toBe(0);
    expect(stageOfferedIn('$match', '{\n  // note |\n}').size).toBe(0);
  });

  it('nothing is offered inside a regular expression', () => {
    expect(offeredAt("db.collection('orders').find({ orderNumber: /^AB| /})").size).toBe(0);
    expect(stageOfferedIn('$match', '{\n  orderNumber: /^AB|/\n}').size).toBe(0);
  });

  it('nothing is offered inside a utility library call', () => {
    expect(offeredAt('const ids = _.map(docs, |').size).toBe(0);
  });

  it('no MongoDB operator is offered in a plain JavaScript region of the tab', () => {
    for (const code of [
      'const x = |',
      "db.collection('orders').find({})\nconst y = |",
      "const ids = |\ndb.collection('orders').find({ _id: { $in: ids } })"
    ]) {
      const offered = offeredAt(code);
      expect([...offered].filter((x) => x.startsWith('$'))).toEqual([]);
    }
  });

  it('an incomplete document mid-typing does not throw, in either editor', () => {
    const halfWritten = [
      "db.collection('orders').find({ status:|",
      "db.collection('orders').find({ status: { $in: [ |",
      "db.collection('orders').aggregate([{ $group: { _id: |",
      "db.collection('orders').aggregate([{ $lookup: { from: |",
      "db.collection('orders').updateOne({}, { $set: {|"
    ];
    for (const code of halfWritten) expect(() => offeredAt(code)).not.toThrow();
    for (const body of ['{\n  status:|', '{\n  total: { $gt: |', '{\n  "unclosed|']) {
      expect(() => stageOfferedIn('$match', body, 1)).not.toThrow();
    }
  });

  it('an empty tab does not throw and offers no operators', () => {
    expect(() => offeredAt('|')).not.toThrow();
    expect([...offeredAt('|')].filter((x) => x.startsWith('$'))).toEqual([]);
  });

  it('a window operator is never offered outside a window', () => {
    // Valid only in `$setWindowFields.output`; offering `$rank` in a `$group` is a suggestion
    // that always fails.
    for (const offered of [
      offeredAt("db.collection('orders').aggregate([{ $group: { _id: null, r: { $| } } }])"),
      stageOfferedIn('$group', '{\n  _id: null,\n  r: { $| }\n}')
    ]) {
      expect(offered.has('$rank')).toBe(false);
      expect(offered.has('$denseRank')).toBe(false);
    }
  });
});

/**
 * The recurring bug in this subsystem has one shape: a rule applied at some of the places that
 * ask it. It stays invisible until something compares the places against each other, which is
 * why the parity sweep is the most productive test in the file.
 *
 * This is that sweep over the ordinary positions, the stages a person actually opens in the
 * aggregation builder, with a schema loaded, which the existing sweep does not have.
 */
describe('the two editors agree about an ordinary stage', () => {
  const pairs: [name: string, stage: string, stageBody: string, queryCode: string][] = [
    [
      'a $match operator position',
      '$match',
      '{\n  $|\n}',
      "db.collection('orders').aggregate([\n  { $match: {\n  $| } }\n])"
    ],
    [
      'a $match field’s value slot',
      '$match',
      '{\n  status: |\n}',
      "db.collection('orders').aggregate([\n  { $match: {\n  status: | } }\n])"
    ],
    [
      'the top of a $match body',
      '$match',
      '{\n  |\n}',
      "db.collection('orders').aggregate([\n  { $match: {\n  | } }\n])"
    ],
    [
      'a $match field’s operator slot',
      '$match',
      '{\n  total: { | }\n}',
      "db.collection('orders').aggregate([\n  { $match: {\n  total: { | } } }\n])"
    ],
    [
      'a $group accumulator slot',
      '$group',
      '{\n  _id: null,\n  t: |\n}',
      "db.collection('orders').aggregate([\n  { $group: {\n  _id: null,\n  t: | } }\n])"
    ],
    [
      'a $group accumulator being typed',
      '$group',
      '{\n  _id: null,\n  t: { $| }\n}',
      "db.collection('orders').aggregate([\n  { $group: {\n  _id: null,\n  t: { $| } } }\n])"
    ],
    [
      'a $project value',
      '$project',
      '{\n  t: |\n}',
      "db.collection('orders').aggregate([\n  { $project: {\n  t: | } }\n])"
    ],
    [
      'a $project expression being typed',
      '$project',
      '{\n  t: { $| }\n}',
      "db.collection('orders').aggregate([\n  { $project: {\n  t: { $| } } }\n])"
    ],
    [
      'a $sort direction',
      '$sort',
      '{\n  createdAt: |\n}',
      "db.collection('orders').aggregate([\n  { $sort: {\n  createdAt: | } }\n])"
    ],
    [
      'a $lookup’s option keys',
      '$lookup',
      '{\n  |\n}',
      "db.collection('orders').aggregate([\n  { $lookup: {\n  | } }\n])"
    ],
    [
      'an $unwind’s option keys',
      '$unwind',
      '{\n  |\n}',
      "db.collection('orders').aggregate([\n  { $unwind: {\n  | } }\n])"
    ]
  ];

  it.each(pairs)('%s', (_name, stage, stageBody, queryCode) => {
    expect(sorted(stageOfferedIn(stage, stageBody))).toEqual(sorted(offeredAt(queryCode)));
  });

  it('...and about a collection name in $lookup.from', () => {
    expect(sorted(stageOfferedIn('$lookup', '{\n  from: "|"\n}', 1))).toEqual(
      sorted(offeredAt('db.collection(\'orders\').aggregate([{ $lookup: { from: "|" } }])'))
    );
  });

  it('...and about how deep a field reference list goes', () => {
    // The five stage-aware string slots in the query editor must disclose one level at a time, like
    // the stage editor's general branch, and not list every path (`$items.sku` and `$shipping.city`
    // from the first keystroke).
    const topLevel = '{\n  _id: "$|"\n}';
    const oneDown = '{\n  _id: "$items.|"\n}';
    expect(sorted(stageOfferedIn('$group', topLevel, 1))).toEqual(
      sorted(offeredAt('db.collection(\'orders\').aggregate([{ $group: { _id: "$|" } }])'))
    );
    expect(sorted(stageOfferedIn('$group', oneDown, 1))).toEqual(
      sorted(offeredAt('db.collection(\'orders\').aggregate([{ $group: { _id: "$items.|" } }])'))
    );
    // ...and the level is a real one, not two empty lists agreeing.
    expect(sorted(stageOfferedIn('$group', oneDown, 1))).toEqual([
      '$items.price',
      '$items.qty',
      '$items.sku'
    ]);
  });
});

/**
 * What Monaco shows first. Every other assertion here compares sets: the right things are
 * offered. None asks what a user sees without scrolling. Monaco orders by `sortText`, and
 * `queryCompletions.ts` authors that string at thirteen independent sites in four notations
 * (`0_`/`1_`/`2_` digits, bare `a`/`b` letters, `d00a_` operator keys, `a01_` stage keys).
 *
 * The bands differ in form but do not collide in effect, because each context yields one
 * coherent family: `find({ | })` offers ten items, all this collection's own top-level fields,
 * `_id` first. These tests pin that order.
 */
describe('what comes back FIRST', () => {
  /** The order Monaco would render, best first. */
  const rankedAt = (code: string): string[] =>
    [...itemsAt(code)]
      .map((s) => ({ key: s.sortText ?? '', text: s.filterText ?? String(s.label) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((s) => s.text);

  it('offers a filter position this collection’s fields, and only those', () => {
    const ranked = rankedAt("db.getCollection('orders').find({ | })");
    // `find({` is where you name a field, so nothing that starts with `$` belongs in front of
    // one — and in fact nothing that starts with `$` is offered here at all.
    expect(ranked.filter((t) => t.startsWith('$'))).toEqual([]);
    expect(ranked).toEqual([...ORDERS_TOP_LEVEL].sort());
    expect(ranked[0]).toBe('_id');
  });

  it('flips to operators, and only operators, once a $ is typed', () => {
    const ranked = rankedAt("db.collection('orders').find({ $| })");
    expect(ranked.length).toBeGreaterThan(20);
    expect(ranked.every((t) => t.startsWith('$'))).toBe(true);
    // The comparisons a filter is usually reaching for lead.
    expect(ranked.slice(0, 6)).toEqual(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte']);
  });

  it('leads a predicate brace with the operators the field’s type accepts', () => {
    const ranked = rankedAt("db.collection('orders').find({ total: { | } })");
    // `total` is a number: the numeric comparisons come first and `$regex`, which cannot match
    // one, comes after them rather than being hidden.
    expect(ranked.slice(0, 6)).toEqual(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte']);
    expect(ranked.indexOf('$regex')).toBeGreaterThan(ranked.indexOf('$mod'));
  });

  it('leads a pipeline with $match rather than alphabetically', () => {
    const ranked = rankedAt("db.collection('orders').aggregate([{ | }])");
    expect(ranked[0]).toBe('$match');
    // Alphabetical would put `$addFields` first; the list is ordered by how often a stage is
    // reached for.
    expect(ranked.indexOf('$match')).toBeLessThan(ranked.indexOf('$addFields'));
  });

  /**
   * The guard the hand-authored bands need. A duplicated `sortText` is two rows in an order Monaco
   * picks for itself. A band collision would show up as "the list moves around", which no set
   * assertion catches.
   */
  it.each([
    ["db.collection('orders').find({ | })", 'a filter position'],
    ["db.collection('orders').find({ $| })", 'a typed $'],
    ["db.collection('orders').find({ total: { | } })", 'a predicate brace'],
    ["db.collection('orders').aggregate([{ | }])", 'a pipeline stage'],
    ['db.collection(\'orders\').aggregate([{ $group: { _id: "$|" } }])', 'a field reference']
  ])('gives every suggestion at %s a unique rank', (code) => {
    const keys = itemsAt(code).map((s) => s.sortText ?? '');
    expect(keys.filter((k) => k === '')).toEqual([]);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
