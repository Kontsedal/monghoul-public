import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import type { AppRouter } from '@shared/appRouter';
import { createTRPCProxyClient, TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';
import { createMockLink, mockError } from '../trpc';

/**
 * The story mock's failures: `mockError` with an app code rejects as a sidecar refusal does, a
 * `TRPCClientError` whose `data.appCode` is the code, both as a route's value and as a function's
 * answer; one with no code stays a plain failure.
 */
const clientOf = (answer: unknown) =>
  createTRPCProxyClient<AppRouter>({
    links: [createMockLink(() => ({ 'providerCatalog.describe': answer }) as never)]
  });

describe('mockError', () => {
  for (const returned of [false, true]) {
    const how = returned ? 'a function answers it' : 'it is the value';
    it(`carries its app code when ${how}`, async () => {
      const failure = mockError('permission denied', 'CATALOG_ACCESS_DENIED');
      const error = await clientOf(returned ? () => failure : failure)
        .providerCatalog.describe.query({} as never)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TRPCClientError);
      expect((error as Error).message).toBe('permission denied');
      expect(catalogErrorCode(error)).toBe('CATALOG_ACCESS_DENIED');
    });

    it(`with no app code stays a plain failure when ${how}`, async () => {
      const failure = mockError('timed out');
      const error = await clientOf(returned ? () => failure : failure)
        .providerCatalog.describe.query({} as never)
        .catch((caught: unknown) => caught);
      expect((error as Error).message).toBe('timed out');
      expect(catalogErrorCode(error)).toBeUndefined();
    });
  }
});
