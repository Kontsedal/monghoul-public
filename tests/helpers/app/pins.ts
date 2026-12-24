import type { TestApp } from '../testApp';

/**
 * Pin and unpin a collection by its names through the provider catalog: `providerCatalog.pin`
 * takes a locator, and unpin takes a pin ID.
 */
export function pinCollection(
  app: TestApp,
  input: { connectionId: string; dbName: string; collectionName: string }
) {
  return app.caller.providerCatalog.pin({
    connectionId: input.connectionId,
    locator: {
      providerId: 'mongodb',
      version: 1,
      kind: 'collection',
      database: input.dbName,
      collection: input.collectionName
    }
  });
}

export async function unpinCollection(
  app: TestApp,
  input: { connectionId: string; dbName: string; collectionName: string }
) {
  const pin = (await app.caller.providerCatalog.listPins()).find(
    (p) =>
      'dbName' in p &&
      p.connectionId === input.connectionId &&
      p.dbName === input.dbName &&
      p.collectionName === input.collectionName
  );
  if (pin) await app.caller.providerCatalog.unpin({ pinId: pin.id });
}
