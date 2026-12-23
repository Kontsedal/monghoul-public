import { afterEach, describe, expect, it } from 'bun:test';
import { isRedisTableWord } from '@shared/providers/redis/redisCommandTable';
import type { Tab } from '@shared/types';
import {
  forgetProviderResult,
  rememberProviderResult,
  withProviderSession
} from '@sidecar/workspace/tabs/providerSessionResults';

/**
 * The session's whole result of a provider tab: a read puts it back over the stored copy of the
 * same run, and each tab type takes its own engine's result only.
 */

afterEach(() => forgetProviderResult('t1'));

const redisTab = (operationId: string) =>
  ({
    id: 't1',
    type: 'redis',
    result: { providerId: 'redis', operationId, rowsWithheld: true }
  }) as unknown as Tab;

describe('withProviderSession', () => {
  it("puts a console's whole reply back over the stored copy of the same run", () => {
    rememberProviderResult('t1', { providerId: 'redis', operationId: 'op-1', reply: {} } as never);
    expect((withProviderSession(redisTab('op-1')) as { result: unknown }).result).toEqual({
      providerId: 'redis',
      operationId: 'op-1',
      reply: {}
    });
    // Another run's stored copy stays as it is.
    expect(withProviderSession(redisTab('op-2'))).toEqual(redisTab('op-2'));
  });

  it('never gives a Redis tab a SQL result, nor a SQL draft a Redis one', () => {
    rememberProviderResult('t1', { providerId: 'postgresql', operationId: 'op-1' } as never);
    expect(withProviderSession(redisTab('op-1'))).toEqual(redisTab('op-1'));
    rememberProviderResult('t1', { providerId: 'redis', operationId: 'op-1' } as never);
    const draft = {
      id: 't1',
      type: 'provider-query',
      result: { providerId: 'postgresql', operationId: 'op-1', rowsWithheld: true }
    } as unknown as Tab;
    expect(withProviderSession(draft)).toEqual(draft);
  });
});

describe('isRedisTableWord', () => {
  it('knows a command, a refused name and a container, and no other word', () => {
    expect(['GET', 'KEYS', 'CONFIG', 'XINFO'].map(isRedisTableWord)).toEqual([
      true,
      true,
      true,
      true
    ]);
    expect(['HUNTER2', 'GE', ''].map(isRedisTableWord)).toEqual([false, false, false]);
  });
});
