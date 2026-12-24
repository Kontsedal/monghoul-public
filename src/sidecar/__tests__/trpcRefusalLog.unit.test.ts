import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '@sidecar/platform/logger';
import { CatalogTokenError } from '@sidecar/providers/providerUnavailable';
import { isExpectedRefusal, logProcedureError } from '@sidecar/trpc';

/**
 * A stale palette cursor is a refusal the palette expects: it reads from the first page again. A
 * refusal that means the listing or the cache moved on logs at info; a token no client sends stays
 * an error, as does every other failure.
 */
describe('the tRPC error log', () => {
  afterEach(() => {
    // Each case makes its own spies; restore them so another file's logger is the real one.
    (logger.info as unknown as { mockRestore?: () => void }).mockRestore?.();
    (logger.error as unknown as { mockRestore?: () => void }).mockRestore?.();
  });

  it('logs a stale cursor or an expired listing at info, as a refusal', () => {
    const info = spyOn(logger, 'info').mockImplementation(() => {});
    const error = spyOn(logger, 'error').mockImplementation(() => {});
    for (const reason of ['snapshot', 'expired', 'superseded', 'revision'] as const) {
      logProcedureError(
        { cause: new CatalogTokenError(reason) },
        { code: 'BAD_REQUEST', path: 'providerCatalog.listCachedResources' }
      );
    }
    expect(error).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(4);
    expect(info.mock.calls[0]).toEqual([
      { code: 'BAD_REQUEST', path: 'providerCatalog.listCachedResources', reason: 'snapshot' },
      'tRPC refusal'
    ]);
  });

  it('keeps a malformed, unsigned or foreign token and any other failure at error', () => {
    const info = spyOn(logger, 'info').mockImplementation(() => {});
    const error = spyOn(logger, 'error').mockImplementation(() => {});
    for (const reason of ['malformed', 'signature', 'listing'] as const) {
      expect(isExpectedRefusal(new CatalogTokenError(reason))).toBe(false);
      logProcedureError({ cause: new CatalogTokenError(reason) }, { code: 'BAD_REQUEST' });
    }
    logProcedureError({ cause: new Error('boom') }, { code: 'INTERNAL_SERVER_ERROR', path: 'x' });
    expect(info).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(4);
    expect(error.mock.calls[3]?.[1]).toBe('tRPC error');
  });
});
