import { describe, expect, it } from 'bun:test';
import {
  type AutoSchemaAnalysisInput,
  clearDefaultOverrides,
  countSchemaFields,
  type SchemaField,
  type SchemaSampleSizeInput
} from '@shared/connectionTypes';

/**
 * A payload as the router receives it. Declared rather than written inline at each call:
 * `clearDefaultOverrides` infers its generic from the argument, so an inline literal with
 * extra keys trips TypeScript's excess-property check against `SchemaOverrideInput`.
 */
type Payload = {
  name?: string;
  uri?: string;
  writeProtection?: { enabled: boolean; protectedDatabases?: string[] };
  autoSchemaAnalysis?: AutoSchemaAnalysisInput;
  schemaSampleSize?: SchemaSampleSizeInput;
};
const payload = (p: Payload): Payload => p;

/**
 * The one place the wire's `'default'` spelling is allowed to exist below Zod. Everything
 * deeper than the router deals in `ConnectionData`, where "no override" is the field being
 * absent — so what matters here is that `'default'` produces an ABSENT key rather than an
 * explicit `undefined` or a passed-through string. The repository's `overrideOrNull` turns
 * that absence into a `null` column; a passed-through `'default'` would be stored verbatim
 * and read back as an override nobody chose.
 */
describe('clearDefaultOverrides', () => {
  it('drops both overrides when both say default', () => {
    const out = clearDefaultOverrides(
      payload({ name: 'Local', autoSchemaAnalysis: 'default', schemaSampleSize: 'default' })
    );

    expect(out).toEqual({ name: 'Local' });
    expect('autoSchemaAnalysis' in out).toBe(false);
    expect('schemaSampleSize' in out).toBe(false);
  });

  it('keeps a real override on either field', () => {
    expect(clearDefaultOverrides({ autoSchemaAnalysis: 'off', schemaSampleSize: 500 })).toEqual({
      autoSchemaAnalysis: 'off',
      schemaSampleSize: 500
    });

    expect(
      clearDefaultOverrides({ autoSchemaAnalysis: 'on', schemaSampleSize: 'default' })
    ).toEqual({ autoSchemaAnalysis: 'on' });
  });

  it('leaves an already-absent field absent rather than adding an undefined key', () => {
    // A key present with value `undefined` is not the same thing: Drizzle OMITS an `undefined`
    // from the statement, so on an UPDATE it would leave the previous override in place. The
    // repository relies on reading `undefined` and writing an explicit `null`, which it does
    // whether the key is missing or set to `undefined` — but an explicit `undefined` in the
    // object would make `toEqual` comparisons here silently pass on the wrong shape.
    const out = clearDefaultOverrides(payload({ name: 'Local' }));

    expect(Object.keys(out)).toEqual(['name']);
  });

  it('passes every other field through untouched, including nested objects by reference', () => {
    const writeProtection = { enabled: true, protectedDatabases: ['admin'] };
    const out = clearDefaultOverrides(
      payload({
        name: 'Local',
        uri: 'mongodb://localhost:27017',
        autoSchemaAnalysis: 'default',
        writeProtection
      })
    );

    expect(out.name).toBe('Local');
    expect(out.uri).toBe('mongodb://localhost:27017');
    // A shallow rest spread: the caller's nested objects are shared, not cloned. The router
    // hands the result straight to the service, so nothing mutates them in between.
    expect(out.writeProtection).toBe(writeProtection);
  });

  it('treats 0 and the empty string as real values, not as absent', () => {
    // `schemaSampleSize` cannot be 0 through the type, but the guard is `!== undefined` rather than
    // truthiness, so a falsy override is not read as absent and replaced by the global.
    const out = clearDefaultOverrides(
      payload({
        autoSchemaAnalysis: '' as unknown as 'on',
        schemaSampleSize: 0 as unknown as 50
      })
    );

    expect(out.autoSchemaAnalysis).toBe('' as unknown as 'on');
    expect(out.schemaSampleSize).toBe(0 as unknown as 50);
  });
});

/**
 * The count both the schema modal's `Fields` header and the sidecar's "found N fields" toast read.
 * Both must print the same number for one collection, so these cases are about the depth being
 * counted.
 */
describe('countSchemaFields', () => {
  const field = (name: string, nested?: SchemaField[]): SchemaField => ({
    name,
    types: nested ? ['object'] : ['string'],
    count: 1,
    ...(nested ? { nested } : {})
  });

  it('counts nothing in an empty schema', () => {
    expect(countSchemaFields([])).toBe(0);
  });

  it('counts a flat schema as its own length', () => {
    expect(countSchemaFields([field('_id'), field('name'), field('email')])).toBe(3);
  });

  it('counts a nested field AND its children — the disagreement this exists for', () => {
    // `products`: two top-level fields, four counting the nested pair.
    const fields = [field('name'), field('dimensions', [field('depth'), field('width')])];
    expect(fields.length).toBe(2);
    expect(countSchemaFields(fields)).toBe(4);
  });

  it('recurses to every depth, not just one level down', () => {
    const fields = [field('a', [field('b', [field('c', [field('d')])])])];
    expect(countSchemaFields(fields)).toBe(4);
  });

  it('counts an empty `nested` array as a leaf and nothing more', () => {
    // The analyzer can report an object it saw no keys in; `1 + 0` rather than a crash.
    expect(countSchemaFields([field('meta', [])])).toBe(1);
  });
});
