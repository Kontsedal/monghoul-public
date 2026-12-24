import type { QueryTab } from '@shared/types';
import { describe, expect, it } from 'vitest';
import { ORDERS_WITH_SOURCE, ORDERS_WITHOUT_SOURCE } from '../workspacesWorkflows';

/**
 * The result menus' two scenes differ in one thing: the source stamp. `queryTab()` stamps every
 * result that names its collection, so the stale scene says `source: undefined` to keep none.
 * Without it the "stale" bulk menu showed Delete on, as on the stamped result.
 */
const resultOf = (fixture: { tabs: unknown[] }) => (fixture.tabs[0] as QueryTab).result;

describe('the result menu scenes', () => {
  it('stamps the orders result of the live scene', () => {
    expect(resultOf(ORDERS_WITH_SOURCE)?.source?.operationId).toBe('op-staging-orders');
  });

  it('leaves the stale scene with no source, as a result stored before 2.0', () => {
    const result = resultOf(ORDERS_WITHOUT_SOURCE);
    expect(result?.collectionName).toBe('orders');
    expect(result?.source).toBeUndefined();
  });
});
