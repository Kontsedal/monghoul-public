import { AWKWARD_NAMES } from '@tests/helpers/app/generatedCode';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, emptyDatasets, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

/**
 * A collection or field name that a completion inserts into a string the user is typing. Whatever
 * the name holds, the string must still read as that name, in a `'`, `"` or template string.
 */

type Item = { label: unknown; insertText?: string };
type Provider = (model: unknown, position: unknown, context?: unknown) => { suggestions: Item[] };

const QUOTES = ["'", '"', '`'] as const;
const FIELDS = AWKWARD_NAMES.map((name) => ({ name, types: ['String'], count: 1 }));
const STAGE_URI = 'inmemory://stage/names';

let query: Provider;
let stage: Provider;
let contextMap: Map<string, unknown>;

beforeAll(async () => {
  const { buildQueryCompletionProvider, collectAllFieldPaths, collectFieldPathsWithInfo } =
    await import('@renderer/editor/mongodb/completion/queryCompletions');
  const schemas = ['orders', ...AWKWARD_NAMES].map((collectionName) => ({
    collectionName,
    schema: { fields: FIELDS, sampleSize: 1, analyzedAt: 'x' }
  }));
  query = buildQueryCompletionProvider({
    ...emptyDatasets,
    dbSchemas: schemas,
    allCollectionNames: schemas.map((s) => s.collectionName),
    fieldPathsByCollection: new Map(
      schemas.map((s) => [s.collectionName, collectAllFieldPaths(FIELDS as never)])
    ),
    typedFieldsByCollection: new Map(
      schemas.map((s) => [s.collectionName, collectFieldPathsWithInfo(FIELDS as never)])
    )
  } as never) as unknown as Provider;

  const stages = await import('@renderer/editor/mongodb/completion/stageCompletions');
  stages.ensureGlobalProvider();
  const registered = (monacoStub.languages.registerCompletionItemProvider.mock.calls as unknown[][])
    .at(-1)
    ?.at(1) as { provideCompletionItems: Provider };
  stage = registered.provideCompletionItems;
  contextMap = stages.editorContextMap as unknown as Map<string, unknown>;
});

/** What the string reads as, once the completion's text sits between its quotes. */
function read(quote: string, inserted: string | undefined): unknown {
  return new Function(`return ${quote}${inserted ?? ''}${quote}`)();
}

function insertedFor(items: Item[], label: string): string | undefined {
  return items.find((item) => item.label === label)?.insertText;
}

describe.each(QUOTES)('a name inserted in a %s string', (quote) => {
  const cases = AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]);

  it.each(cases)('the field of distinct reads as %s', (_label, name) => {
    const { model, position } = at(`db.getCollection('orders').distinct(${quote}|${quote})`);
    expect(read(quote, insertedFor(query(model, position).suggestions, name))).toBe(name);
  });

  it.each(cases)("a $lookup's from reads as %s", (_label, name) => {
    const { model, position } = at(
      `db.getCollection('orders').aggregate([{ $lookup: { from: ${quote}|${quote} } }])`
    );
    expect(read(quote, insertedFor(query(model, position).suggestions, name))).toBe(name);
  });

  it.each(cases)("a $lookup's localField reads as %s", (_label, name) => {
    const { model, position } = at(
      `db.getCollection('orders').aggregate([{ $lookup: { from: 'orders', localField: ${quote}|${quote} } }])`
    );
    expect(read(quote, insertedFor(query(model, position).suggestions, name))).toBe(name);
  });

  it.each(cases)('a field reference reads as $%s', (_label, name) => {
    const { model, position } = at(
      `db.getCollection('orders').aggregate([{ $group: { _id: ${quote}|${quote} } }])`
    );
    expect(read(quote, insertedFor(query(model, position).suggestions, `$${name}`))).toBe(
      `$${name}`
    );
  });

  it.each(cases)("the stage editor's $lookup from reads as %s", (_label, name) => {
    contextMap.set(STAGE_URI, {
      stageOperator: '$lookup',
      fieldPaths: [],
      enumValues: new Map(),
      collectionNames: [...AWKWARD_NAMES]
    });
    const { model, position } = at(`{\n  from: ${quote}|${quote}\n}`, STAGE_URI);
    const items = stage(model, position, { triggerKind: 1 }).suggestions;
    expect(read(quote, insertedFor(items, name))).toBe(name);
  });

  it.each(cases)("the stage editor's field reference reads as $%s", (_label, name) => {
    contextMap.set(STAGE_URI, {
      stageOperator: '$group',
      fieldPaths: [...AWKWARD_NAMES],
      enumValues: new Map()
    });
    const { model, position } = at(`{\n  _id: ${quote}|${quote}\n}`, STAGE_URI);
    const items = stage(model, position, { triggerKind: 1 }).suggestions;
    expect(read(quote, insertedFor(items, `$${name}`))).toBe(`$${name}`);
  });
});

// `isInCollectionCall` reads a `'` or `"` argument only, so a template string gets no list there.
describe.each(["'", '"'])('a collection name inserted in a %s string', (quote) => {
  it.each(AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]))(
    'the collection of db.getCollection reads as %s',
    (_label, name) => {
      const { model, position } = at(`db.getCollection(${quote}|${quote})`);
      expect(read(quote, insertedFor(query(model, position).suggestions, name))).toBe(name);
    }
  );
});

describe('a name that needs no escape', () => {
  it('goes in as it is', () => {
    const { model, position } = at("db.getCollection('|')");
    expect(insertedFor(query(model, position).suggestions, 'orders')).toBe('orders');
  });
});
