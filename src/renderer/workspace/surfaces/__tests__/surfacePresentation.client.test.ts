import { QueryToolbar } from '@renderer/features/mongodbQuery/queryToolbar';
import { RedisConsoleToolbar } from '@renderer/features/redis/console/redisConsoleToolbar';
import { ProviderQueryToolbar } from '@renderer/features/sqlQuery/toolbar/providerToolbar';
import { SHIPPED_SURFACES } from '@renderer/workspace/surfaces/providerRegistry';
import {
  SURFACE_TOOLBARS,
  SURFACE_VIEWS,
  surfaceToolbarFor,
  surfaceViewFor
} from '@renderer/workspace/surfaces/surfacePresentation';
import { describe, expect, it } from 'vitest';

/**
 * The two registries agree. Every surface with a controller has a view, and every view has a
 * controller, so a missing half fails here and not at render time.
 */
describe('the surface registries', () => {
  it('hold the same surface IDs, both ways', () => {
    expect(Object.keys(SURFACE_VIEWS).sort()).toEqual([...SHIPPED_SURFACES.ids].sort());
  });

  it('answer no view for an ID this build does not know', () => {
    expect(surfaceViewFor('query')).toBe(SURFACE_VIEWS.query);
    expect(surfaceViewFor('schema-designer')).toBeUndefined();
    expect(surfaceViewFor('toString')).toBeUndefined();
  });

  it('register the query toolbar, and only for known surfaces', () => {
    expect(surfaceToolbarFor('query')).toBe(QueryToolbar);
    // A draft mounts MongoDB's toolbar view over the draft.
    expect(surfaceToolbarFor('provider-query')).toBe(ProviderQueryToolbar);
    // A Redis console mounts the same view over its own model.
    expect(surfaceToolbarFor('redis')).toBe(RedisConsoleToolbar);
    expect(Object.keys(SURFACE_TOOLBARS)).toEqual(['query', 'provider-query', 'redis']);
    for (const id of Object.keys(SURFACE_TOOLBARS)) expect(SHIPPED_SURFACES.ids).toContain(id);
    expect(surfaceToolbarFor('markdown')).toBeUndefined();
    expect(surfaceToolbarFor('toString')).toBeUndefined();
  });
});
