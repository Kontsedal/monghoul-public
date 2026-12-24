/**
 * The `declare const db` block `schemaTypes.ts` hands Monaco.
 *
 * These cases are about the shape of the declaration, not about TypeScript: the string is fed to
 * the editor's TS worker, so this file can only check that the right members are emitted for the
 * right collection names. `injectedTypes.typecheck.client.test.ts` compiles the emitted text.
 *
 * The module memoizes on a signature it derives from the schema set itself, so cases that pass
 * different collections are independent without having to arrange anything.
 */
import { getCachedSchemaTypes } from '@renderer/editor/mongodb/schemaTypes';
import type { SchemaField } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

const fields: SchemaField[] = [
  { name: '_id', types: ['ObjectId'], count: 10 } as SchemaField,
  { name: 'total', types: ['number'], count: 10 } as SchemaField
];

const schemaFor = (collectionName: string) => ({
  collectionName,
  schema: { sampleSize: 10, fields }
});

const generate = (names: string[]): string => getCachedSchemaTypes(names.map(schemaFor) as never);

describe('generateSchemaTypes — the db declaration', () => {
  it('gives each collection a shorthand property, so `db.orders.find()` resolves', () => {
    const types = generate(['orders']);

    expect(types).toContain('  orders: OrdersCollection;');
    // The explicit spelling keeps its overload: the shorthand is an addition, not a swap.
    expect(types).toContain('collection(name: "orders"): OrdersCollection;');
  });

  it('quotes a name that is not an identifier, so `db["user-events"]` resolves', () => {
    const types = generate(['user-events']);

    expect(types).toContain('  "user-events": UserEventsCollection;');
  });

  it('withholds the shorthand from a collection whose name is a driver member', () => {
    // `db.stats` is the driver's `stats()` at runtime (`dbProxy.ts` reaches for the collection
    // only when `Reflect.get` finds nothing), so declaring it as a collection would be a lie.
    const types = generate(['stats', 'admin', 'command']);

    expect(types).not.toMatch(/^ {2}stats: StatsCollection;$/m);
    expect(types).not.toMatch(/^ {2}admin: AdminCollection;$/m);
    expect(types).not.toMatch(/^ {2}command: CommandCollection;$/m);
    // They are still reachable the explicit way, which is what the runtime requires of them.
    expect(types).toContain('collection(name: "stats"): StatsCollection;');
  });

  it('falls back to `Collection<any>` for a name no schema covers', () => {
    // A collection the sample never reached, or one the query itself creates, must not be an error
    // in the editor: the runtime resolves it like any other.
    const types = generate(['orders']);

    expect(types).toContain('interface DbCollectionShorthand {');
    expect(types).toContain('[collectionName: string]: Collection<any>;');
    expect(types).toContain('} & DbCollectionShorthand;');
  });

  it('emits the declaration even with no schemas at all', () => {
    const types = generate([]);

    expect(types).toContain('declare const db: {');
    expect(types).toContain('} & DbCollectionShorthand;');
  });
});

/**
 * The cache, driven the way `queryEditor.tsx` drives it.
 *
 * An empty schema set is the one every editor mounts with (no schemas until the connection is up),
 * and it derives a near-empty signature. The unset marker is `null` and not `''`: against `''`
 * the empty signature would read as a cache hit and return the `''` sitting beside it, and that
 * empty string is registered as the one lib declaring `db`, so the session's first tab would lose
 * `db`.
 *
 * These cases import a fresh module each time, because the risk is in the cache's initial state.
 */
const freshModule = async (): Promise<typeof import('@renderer/editor/mongodb/schemaTypes')> => {
  vi.resetModules();
  return import('@renderer/editor/mongodb/schemaTypes');
};

describe('getCachedSchemaTypes — the cache seen from its caller', () => {
  it('declares `db` on the first call of the session, which passes the empty-set key', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();

    const types = get([]);

    expect(types).not.toBe('');
    expect(types).toContain('declare const db: {');
  });

  it('caches that answer under the empty-set key rather than falling through to it again', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const first = get([]);

    // The second call is the cache hit the first one could not be. Both must be the declaration.
    expect(get([])).toBe(first);
    expect(first).toContain('declare const db: {');
  });

  it('lets a real schema set displace the empty one', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    get([]);

    const schemas = [schemaFor('orders')];
    const types = get(schemas as never);

    expect(types).toContain('  orders: OrdersCollection;');
  });

  it('reports a cache once the empty set has populated it', async () => {
    const mod = await freshModule();
    expect(mod.hasCachedSchemaTypes()).toBe(false);

    mod.getCachedSchemaTypes([]);

    expect(mod.hasCachedSchemaTypes()).toBe(true);
  });
});

/**
 * What the key has to cover.
 *
 * The generator reads more than a field's name and type: optionality is `count < sampleSize`, and
 * `generateInterface` emits the whole `nested` subtree. A key built from names and types alone
 * would match across all three of the pairs below, so the second set of each pair would be served
 * the first one's `.d.ts`. The realistic route in is a re-analysis at a new sample size:
 * top-level names and types do not move, counts do.
 */
describe('getCachedSchemaTypes — the key covers everything the generator reads', () => {
  const collection = (schema: { sampleSize: number; fields: SchemaField[] }) => [
    { collectionName: 'orders', schema }
  ];

  it('separates two sets that differ only in a nested subfield', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const outer = (nested: SchemaField[]): SchemaField =>
      ({ name: 'meta', types: ['object'], count: 10, nested }) as SchemaField;

    const before = get(
      collection({
        sampleSize: 10,
        fields: [outer([{ name: 'source', types: ['string'], count: 10 } as SchemaField])]
      }) as never
    );
    const after = get(
      collection({
        sampleSize: 10,
        fields: [
          outer([
            { name: 'source', types: ['string'], count: 10 } as SchemaField,
            { name: 'channel', types: ['string'], count: 4 } as SchemaField
          ])
        ]
      }) as never
    );

    expect(before).not.toContain('channel');
    expect(after).toContain('channel');
  });

  it('separates two sets that differ only in a field count, which flips the `?` marker', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const withCount = (count: number) =>
      collection({
        sampleSize: 10,
        fields: [{ name: 'note', types: ['string'], count } as SchemaField]
      });

    // count === sampleSize → required; below it → optional.
    expect(get(withCount(10) as never)).toContain('note: string;');
    expect(get(withCount(4) as never)).toContain('note?: string;');
  });

  it('separates two sets that differ only in the sample size', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const fields = [{ name: 'note', types: ['string'], count: 10 } as SchemaField];

    // The same field against a bigger sample stops being required: the re-analysis case.
    expect(get(collection({ sampleSize: 10, fields }) as never)).toContain('note: string;');
    expect(get(collection({ sampleSize: 50, fields }) as never)).toContain('note?: string;');
  });
});

/**
 * The shapes the v2 schema can describe. A field with nested fields keeps its other types beside
 * the nested shape, and nesting goes deeper than two levels.
 */
describe('generated interfaces — v2 shapes', () => {
  const collection = (schema: { sampleSize: number; fields: SchemaField[] }) => [
    { collectionName: 'orders', schema }
  ];
  const leaf = (name: string, extra: Partial<SchemaField> = {}): SchemaField => ({
    name,
    types: ['string'],
    count: 10,
    ...extra
  });

  it('keeps null beside the shape of a field that is sometimes an object', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const types = get(
      collection({
        sampleSize: 10,
        fields: [{ name: 'shipping', types: ['null', 'object'], count: 10, nested: [leaf('city')] }]
      }) as never
    );
    expect(types).toMatch(/shipping: \{[\s\S]*city: string;[\s\S]*\} \| null;/);
  });

  it('types a third level of nesting', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const types = get(
      collection({
        sampleSize: 10,
        fields: [
          {
            name: 'a',
            types: ['object'],
            count: 10,
            nested: [{ name: 'b', types: ['object'], count: 10, nested: [leaf('c')] }]
          }
        ]
      }) as never
    );
    expect(types).toContain('c: string;');
  });

  it('marks a field optional when some array item lacks it', async () => {
    const { getCachedSchemaTypes: get } = await freshModule();
    const types = get(
      collection({
        sampleSize: 10,
        fields: [
          {
            name: 'items',
            types: ['array<object>'],
            count: 10,
            nested: [leaf('sku', { count: 10, present: 30, eligible: 32 })]
          }
        ]
      }) as never
    );
    expect(types).toContain('sku?: string;');
  });
});
