/**
 * The Explain menu of a MongoDB query tab: the three verbosities, the default, and the choice
 * kept in the window's key-value store.
 */

import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createMongodbExplain,
  MONGODB_EXPLAIN_KEY,
  mongodbExplainMenu,
  verbosityOf
} from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.explainMenu';
import { describe, expect, it } from 'vitest';

const host = defineController((ctx) => createMongodbExplain(ctx));

function memoryKv(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    kv: {
      get: (key: string) => store.get(key) ?? null,
      set: (key: string, value: string | null) => {
        if (value === null) store.delete(key);
        else store.set(key, value);
      }
    }
  };
}

describe('mongodbExplainMenu', () => {
  it('lists the three verbosities with their words, the chosen one checked', () => {
    const [section] = mongodbExplainMenu('executionStats');
    expect(section?.title).toBe('Mode');
    expect(section?.items.map((item) => [item.label, item.hint, item.checked, item.next])).toEqual([
      [
        'Query planner',
        'Chooses a plan. Does not run the query to completion.',
        false,
        { mode: 'estimate', options: ['queryPlanner'] }
      ],
      [
        'Execution stats',
        'Runs the query to measure it.',
        true,
        { mode: 'analyze', options: ['executionStats'] }
      ],
      [
        'All plans',
        'Runs every candidate plan.',
        false,
        { mode: 'analyze', options: ['allPlansExecution'] }
      ]
    ]);
  });

  it('reads anything it does not know as Execution stats', () => {
    expect(verbosityOf(null)).toBe('executionStats');
    expect(verbosityOf('verbose')).toBe('executionStats');
    expect(verbosityOf('allPlansExecution')).toBe('allPlansExecution');
  });
});

describe('createMongodbExplain', () => {
  it('starts from the stored choice, and stores a pick', () => {
    const { kv, store } = memoryKv({ [MONGODB_EXPLAIN_KEY]: 'queryPlanner' });
    const c = createTestController(host, { deps: { kv } as never, props: undefined as never });
    expect(c.api.verbosity.peek()).toBe('queryPlanner');
    c.api.choose({ mode: 'analyze', options: ['allPlansExecution'] });
    expect(c.api.verbosity.peek()).toBe('allPlansExecution');
    expect(store.get(MONGODB_EXPLAIN_KEY)).toBe('allPlansExecution');
    c.dispose();
  });

  it('keeps a pick for the tab when the store refuses it', () => {
    const kv = {
      get: () => {
        throw new Error('blocked');
      },
      set: () => {
        throw new Error('blocked');
      }
    };
    const c = createTestController(host, { deps: { kv } as never, props: undefined as never });
    expect(c.api.verbosity.peek()).toBe('executionStats');
    c.api.choose({ mode: 'estimate', options: ['queryPlanner'] });
    expect(c.api.verbosity.peek()).toBe('queryPlanner');
    c.dispose();
  });
});
