import { redisRevealTarget } from '@renderer/workspace/tabStrip/redisRevealTarget';
import type { RedisTab } from '@shared/providers/redis/redisTab';
import { describe, expect, it } from 'vitest';

/** What Reveal in Sidebar shows for a Redis tab. */

const tab = (patch: Partial<RedisTab>): RedisTab =>
  ({
    id: 't1',
    type: 'redis',
    title: 'db3 keys',
    connectionId: 'rd1',
    providerId: 'redis',
    database: '3',
    view: 'keys',
    ...patch
  }) as unknown as RedisTab;

describe('redisRevealTarget', () => {
  it("names the tab's database; an unreadable tab or a bad index reveals nothing", () => {
    expect(redisRevealTarget(tab({}))).toEqual({
      connectionId: 'rd1',
      locator: { version: 1, providerId: 'redis', kind: 'database', database: 3 },
      label: 'db3'
    });
    expect(redisRevealTarget(tab({ unavailable: { reason: 'unsupported' } as never }))).toBeNull();
    expect(redisRevealTarget(tab({ database: '03' }))).toBeNull();
  });
});
