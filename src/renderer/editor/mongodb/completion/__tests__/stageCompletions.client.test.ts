import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

/**
 * The stage editor's own suggestions beside the operator lists: a `$sort` key's direction from the
 * collection's indexes, the date and shell helpers, the `$$` variables, the `$jsonSchema`
 * keywords, and the places where it offers nothing.
 */

const URI = 'inmemory://stage/own';

type Suggestion = { label: unknown; detail?: string; sortText?: string; insertText?: string };
let provide: (model: unknown, position: unknown, context: unknown) => { suggestions: Suggestion[] };
let contextMap: Map<string, unknown>;

beforeAll(async () => {
  const mod = await import('@renderer/editor/mongodb/completion/stageCompletions');
  mod.ensureGlobalProvider();
  const registered = (
    monacoStub.languages.registerCompletionItemProvider.mock.calls as unknown[][]
  ).at(-1);
  if (!registered) throw new Error('ensureGlobalProvider registered nothing');
  provide = (registered[1] as { provideCompletionItems: typeof provide }).provideCompletionItems;
  contextMap = mod.editorContextMap as unknown as Map<string, unknown>;
});

/** The suggestions at `|` of an editor open on `stageOperator`, asked by a key press. */
function suggest(
  stageOperator: string,
  code: string,
  extra: Record<string, unknown> = {},
  triggerKind = 0
): Suggestion[] {
  contextMap.set(URI, { stageOperator, fieldPaths: [], enumValues: new Map(), ...extra });
  const { model, position } = at(code, URI);
  return provide(model, position, { triggerKind }).suggestions;
}
const labels = (list: Suggestion[]) => list.map((s) => String(s.label));

describe('a $sort key from the indexes', () => {
  const indexes = [
    { name: 'a_1_b_-1', keys: { a: 1, b: -1 } },
    { name: 'c_1', keys: { c: 1 } }
  ];
  const ctx = { fieldPaths: ['a', 'b', 'c', 'd'], indexes, indexedFields: new Set(['a', 'c']) };

  it("offers the next key of a compound index first, in the index's direction", () => {
    const list = suggest('$sort', '{ a: 1, |', ctx);
    const b = list.filter((s) => String(s.label).startsWith('b:'));
    expect(labels(b)).toEqual(['b: -1', 'b: 1']);
    expect(b[0]?.detail).toBe('Sort descending (next in index)');
    expect(b[0]?.sortText?.startsWith('00')).toBe(true);
    // A field that is not next in any index takes ascending first, with no index words.
    const d = list.filter((s) => String(s.label).startsWith('d:'));
    expect(labels(d)).toEqual(['d: 1', 'd: -1']);
    expect(d[0]?.detail).toBe('Sort ascending');
  });

  it('names an indexed field and ranks it first, with no next-key hint before a key is typed', () => {
    const list = suggest('$sort', '{ |', ctx);
    const c = list.find((s) => s.label === 'c: 1');
    expect(c?.detail).toBe('Sort ascending (indexed)');
    expect(c?.sortText?.startsWith('0')).toBe(true);
    expect(list.some((s) => s.detail?.includes('next in index'))).toBe(false);
  });

  it('a $match names an indexed field; another stage does not rank by index', () => {
    const match = suggest('$match', '{ |', ctx);
    expect(match.find((s) => s.label === 'a')?.detail).toBe('Indexed field');
    const set = suggest('$set', '{ |', ctx);
    expect(set.find((s) => s.label === 'a')?.detail).toBe('Field');
  });
});

describe('the helpers it adds to what is typed', () => {
  it('ISODate and new Date with the time now, by their first letters', () => {
    expect(labels(suggest('$match', '{ at: iso|'))).toContain('ISODate');
    const date = suggest('$match', '{ at: da|');
    expect(labels(date)).toContain('new Date');
    expect(labels(date)).not.toContain('ISODate');
    expect(date.find((s) => s.label === 'new Date')?.insertText).toMatch(
      /^new Date\("\$\{1:\d{4}-\d{2}-\d{2}T/
    );
  });

  it('a shell constructor from two letters', () => {
    expect(labels(suggest('$match', '{ id: Ob|'))).toContain('ObjectId');
    expect(labels(suggest('$match', '{ id: O|'))).not.toContain('ObjectId');
  });

  it('the system variables in a $$ string, narrowed as more is typed', () => {
    // `$` is a trigger character: Monaco asks again at the second `$`, and filters as more is typed.
    const all = labels(suggest('$project', '{ at: "$$|" }', {}, 1));
    expect(all).toEqual(expect.arrayContaining(['$$ROOT', '$$NOW', '$$REMOVE']));
    expect(labels(suggest('$project', '{ at: "$$NO|" }', {}, 1))).toEqual(['$$NOW']);
  });
});

describe('the $jsonSchema keywords', () => {
  it('are offered at a key of the schema, by the operator fields', () => {
    const keys = suggest('$match', '{ $jsonSchema: { bsonT| } }');
    expect(keys.find((s) => s.label === 'bsonType')?.detail).toBe('JSON Schema');
  });

  it('are not offered as a value, in or out of the schema', () => {
    expect(labels(suggest('$match', '{ $jsonSchema: { bsonType: a| } }'))).not.toContain('allOf');
    expect(labels(suggest('$match', '{ $jsonSchema: { required: [ a| ] } }'))).not.toContain(
      'anyOf'
    );
    expect(labels(suggest('$match', '{ $jsonSchema: { minimum: 1 }, x: a|'))).not.toContain(
      'additionalProperties'
    );
  });
});

describe("a $lookup's own let variables", () => {
  it('offers them in a $$ string of its pipeline, as the query editor does', () => {
    const lookup = suggest(
      '$lookup',
      '{ from: "items", let: { orderId: "$_id" }, pipeline: [{ $match: { $expr: { $eq: ["$order", "$$ord|"] } } }], as: "x" }',
      {},
      1
    );
    expect(lookup.find((s) => s.label === '$$orderId')?.detail).toBe('$lookup let variable');
    expect(labels(lookup)).not.toContain('$$NOW');
  });

  it("another stage's editor reads its variables as before", () => {
    const list = suggest('$project', '{ a: { $let: { vars: { total: 1 }, in: "$$to|" } } }', {}, 1);
    expect(labels(list)).toEqual(['$$total']);
  });
});

describe('where it offers nothing', () => {
  it('inside a call of a script library', () => {
    // The same `$$` outside the call offers the variables.
    expect(suggest('$project', '{ at: "$$|" }', {}, 1).length).toBeGreaterThan(0);
    expect(suggest('$project', '{ at: _.map("$$|") }', {}, 1)).toEqual([]);
  });

  it('for an editor it holds no context for', () => {
    const { model, position } = at('{ $|', 'inmemory://stage/unknown');
    expect(provide(model, position, { triggerKind: 1 }).suggestions).toEqual([]);
  });

  it('in the middle of a word typed with no space before it', () => {
    // `+` is no word boundary: the user is typing, and no list should open.
    expect(suggest('$project', '{ n: a+isod|', {}, 0)).toEqual([]);
    // A trigger character opens it anyway.
    expect(suggest('$project', '{ n: a+isod|', {}, 1).length).toBeGreaterThan(0);
  });

  it('inside a comment, and in a string opened on an earlier line', () => {
    // The same `$` outside the comment offers the operators.
    expect(suggest('$match', '{\n  n: 1, $|\n}', {}, 1).length).toBeGreaterThan(0);
    expect(suggest('$match', '{\n  n: 1, // $|\n}', {}, 1)).toEqual([]);
    expect(suggest('$project', '{ note: `one\n$|` }')).toEqual([]);
  });
});
