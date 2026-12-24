import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { AWKWARD_NAMES } from '@tests/helpers/app/generatedCode';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { at, emptyDatasets, monacoStub } from './completionHarness';

vi.mock('@renderer/editor/monacoSetup', () => ({ monaco: monacoStub }));

const hint = (
  from: string,
  to: string,
  shown: RelationshipHint['shown'] = 'verified',
  many = false
): RelationshipHint => {
  const [sc = '', ...sp] = from.split('.');
  const [tc = '', ...tp] = to.split('.');
  return {
    id: `rel-${from}`,
    source: { collection: sc, path: sp.join('.') },
    target: { collection: tc, path: tp.join('.') },
    shown,
    summary: `${shown === 'likely' ? 'Likely.' : 'Verified:'} 31 of 32 sampled ObjectIds found in ${tc}.`,
    many,
    as: tc.endsWith('s') ? tc.slice(0, -1) : tc
  };
};

const HINTS: RelationshipHint[] = [
  hint('orders.customerId', 'customers._id'),
  hint('orders.items.productId', 'products._id', 'verified', true),
  hint('payments.orderId', 'orders._id'),
  hint('orders.couponCode', 'coupons.code', 'likely')
];

type Item = { label: string; sortText?: string; detail?: string; insertText?: string };
type Provider = (model: unknown, position: unknown) => { suggestions: Item[] };

let rel: typeof import('@renderer/editor/mongodb/completion/relationshipCompletions');
let withHints: Provider;
let withoutHints: Provider;
let emptyHints: Provider;

const SCHEMAS = ['orders', 'customers', 'products', 'payments', 'coupons', 'audit'].map(
  (collectionName) => ({
    collectionName,
    schema: {
      fields: [
        { name: '_id', types: ['ObjectId'], count: 10 },
        { name: 'customerId', types: ['ObjectId'], count: 10 },
        { name: 'couponCode', types: ['string'], count: 10 },
        { name: 'code', types: ['string'], count: 10 },
        { name: 'orderId', types: ['ObjectId'], count: 10 }
      ],
      sampleSize: 10,
      analyzedAt: 'x'
    }
  })
);

beforeAll(async () => {
  rel = await import('@renderer/editor/mongodb/completion/relationshipCompletions');
  const { buildQueryCompletionProvider, collectAllFieldPaths, collectFieldPathsWithInfo } =
    await import('@renderer/editor/mongodb/completion/queryCompletions');
  const datasets = {
    ...emptyDatasets,
    dbSchemas: SCHEMAS,
    allCollectionNames: SCHEMAS.map((s) => s.collectionName),
    fieldPathsByCollection: new Map(
      SCHEMAS.map((s) => [s.collectionName, collectAllFieldPaths(s.schema.fields as never)])
    ),
    typedFieldsByCollection: new Map(
      SCHEMAS.map((s) => [s.collectionName, collectFieldPathsWithInfo(s.schema.fields as never)])
    )
  };
  withHints = buildQueryCompletionProvider({
    ...datasets,
    relationshipHints: HINTS
  } as never) as unknown as Provider;
  withoutHints = buildQueryCompletionProvider(datasets as never) as unknown as Provider;
  emptyHints = buildQueryCompletionProvider({
    ...datasets,
    relationshipHints: []
  } as never) as unknown as Provider;
});

const run = (provider: Provider, code: string) => {
  const { model, position } = at(code);
  return provider(model, position).suggestions;
};
/** In the order Monaco shows them: it compares `sortText` character by character. */
const sorted = (items: Item[]) =>
  [...items].sort((a, b) => ((a.sortText ?? '') < (b.sortText ?? '') ? -1 : 1)).map((i) => i.label);

describe('the map changes nothing without hints', () => {
  it.each([
    "db.getCollection('orders').aggregate([\n  { $lookup: { from: '|' } }\n])",
    "db.getCollection('orders').aggregate([\n  { $look| }\n])",
    "db.getCollection('orders').aggregate([\n  { $lookup: { from: 'customers', localField: '|' } }\n])"
  ])('gives the same list with no hints and with empty hints: %s', (code) => {
    expect(JSON.stringify(run(emptyHints, code))).toBe(JSON.stringify(run(withoutHints, code)));
  });
});

describe('from, localField and foreignField', () => {
  it('lists the related collections first, either way, and says why', () => {
    const items = run(
      withHints,
      "db.getCollection('orders').aggregate([\n  { $lookup: { from: '|' } }\n])"
    );
    expect(sorted(items).slice(0, 4)).toEqual(['customers', 'products', 'payments', 'coupons']);
    expect(items.find((i) => i.label === 'customers')?.detail).toBe(
      'Collection · verified reference'
    );
    expect(items.find((i) => i.label === 'audit')?.detail).toBe('Collection');
  });

  it('puts the referencing field first once from names the target', () => {
    const local = run(
      withHints,
      "db.getCollection('orders').aggregate([\n  { $lookup: { from: 'customers', localField: '|' } }\n])"
    );
    expect(sorted(local)[0]).toBe('customerId');
    // A reverse join: payments point at orders, so the local side is orders' `_id`.
    const reverse = run(
      withHints,
      "db.getCollection('orders').aggregate([\n  { $lookup: { from: 'payments', localField: '_id', foreignField: '|' } }\n])"
    );
    expect(sorted(reverse)[0]).toBe('orderId');
  });

  it('keeps its hands off after a stage that reshapes the documents', () => {
    const code =
      "db.getCollection('orders').aggregate([\n  { $group: { _id: '$status' } },\n  { $lookup: { from: '|' } }\n])";
    expect(JSON.stringify(run(withHints, code))).toBe(JSON.stringify(run(withoutHints, code)));
  });
});

describe('$lookup snippets at a stage position', () => {
  it('offers each relationship as a whole stage, a one-document variant, and a reverse join', () => {
    const labels = run(withHints, "db.getCollection('orders').aggregate([\n  { $look| }\n])")
      .map((i) => i.label)
      .filter((label) => label.startsWith('$lookup ') && label !== '$lookup (pipeline)');
    expect(labels).toEqual([
      '$lookup customers via customerId',
      '$lookup customers via customerId, one document',
      '$lookup products via items.productId',
      '$lookup payments of each order',
      '$lookup coupons via couponCode',
      '$lookup coupons via couponCode, one document'
    ]);
  });

  it('keeps the unmatched documents in the one-document variant', () => {
    const snippet = rel
      .lookupSnippets('orders', HINTS)
      .find((s) => s.label === '$lookup customers via customerId, one document');
    expect(snippet?.insertText).toContain('preserveNullAndEmptyArrays: true');
    expect(snippet?.insertText).toContain("path: '\\$customer'");
  });
});

describe('hintsHold', () => {
  it('holds after field-keeping stages only, and never inside a sub-pipeline', () => {
    expect(rel.hintsHold(['$match', '$sort', '$lookup'], [])).toBe(true);
    expect(rel.hintsHold(['$match', '$project'], [])).toBe(false);
    expect(rel.hintsHold([], ['$facet'])).toBe(false);
  });
});

describe('$lookup snippets, with any name', () => {
  /** The text Monaco inserts for a snippet with no placeholder: `\$`, `\}` and `\\` unescaped. */
  const inserted = (body: string) => body.replace(/\\([\\$}])/g, '$1');

  it.each(AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]))(
    'inserts a stage that names %s itself',
    (_label, name) => {
      const hints: RelationshipHint[] = [
        {
          id: 'r',
          source: { collection: 'orders', path: name },
          target: { collection: name, path: '_id' },
          shown: 'verified',
          summary: 'Verified.',
          many: false,
          as: name
        }
      ];
      const snippet = rel.lookupSnippets('orders', hints).find((s) => s.label.endsWith('document'));
      const stages = new Function(`return [${inserted(snippet?.insertText ?? '')}]`)() as [
        { $lookup: Record<string, string> },
        { $unwind: { path: string } }
      ];
      expect(stages[0].$lookup).toEqual({
        from: name,
        localField: name,
        foreignField: '_id',
        as: name
      });
      expect(stages[1].$unwind.path).toBe(`$${name}`);
    }
  );
});
