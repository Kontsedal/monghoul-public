import { describe, expect, it } from 'bun:test';
import { fillCollectionName } from '@shared/snippetPlaceholder';

/**
 * The placeholder helper in the server's runtime too. The full cases are the client's
 * `src/shared/__tests__/snippetPlaceholder.client.test.ts`; these hold that a name names its collection
 * under Bun and that an attack through a regular expression runs nothing.
 */
describe('fillCollectionName under Bun', () => {
  const run = (code: string): unknown =>
    new Function('db', code)({ c: { find: () => null }, collection: (n: string) => ({ n }) });

  it('names the collection whose name holds quotes, a backtick and a backslash', () => {
    const name = 'o\'q"b`k\\s';
    expect(run(fillCollectionName("return db.collection('{{collectionName}}').n;", name))).toBe(
      name
    );
  });

  it('runs nothing from a name aimed at a regular expression that holds a quote', () => {
    const name = "x');globalThis.pwnedOnServer=1;//";
    const code = fillCollectionName(
      "db.c.find({ a: /'/ }); return db.collection('{{collectionName}}').n;",
      name
    );
    expect(run(code)).toBe(name);
    expect((globalThis as Record<string, unknown>)['pwnedOnServer']).toBeUndefined();
  });
});
