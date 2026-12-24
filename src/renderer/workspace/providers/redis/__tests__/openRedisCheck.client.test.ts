import {
  checkTitleOf,
  NO_CHECK_KEYS_TEXT,
  openRedisCheck
} from '@renderer/workspace/providers/redis/openRedisCheck';
import { describe, expect, it, vi } from 'vitest';

/**
 * The opener of the read draft: a new console with the draft, titled with its first key, at most
 * ten keys, and words for none or for a cut.
 */

function deps() {
  const mutate = vi.fn(async (_input: Record<string, unknown>) => ({ tab: { id: 'tab-9' } }));
  return {
    deps: {
      trpc: { redisTabs: { openConsole: { mutate } } },
      toast: { info: vi.fn(), error: vi.fn() }
    },
    mutate
  };
}
const key = (name: string) => ({ key: new TextEncoder().encode(name), family: 'string' as const });

describe('openRedisCheck', () => {
  it('opens a console titled with the first key, with the draft, and runs nothing', async () => {
    const { deps: d, mutate } = deps();
    expect(
      await openRedisCheck(d as never, { connectionId: 'c1', database: 3, keys: [key('a')] })
    ).toBe('tab-9');
    expect(mutate).toHaveBeenCalledWith({
      connectionId: 'c1',
      database: 3,
      title: 'Check a',
      text: 'TYPE a\nPTTL a\nGETRANGE a 0 255'
    });
    expect(d.toast.info).not.toHaveBeenCalled();
  });

  it('cuts at ten keys and says so; no key opens nothing and says so', async () => {
    const { deps: d, mutate } = deps();
    const keys = Array.from({ length: 12 }, (_, i) => key(`k${i}`));
    await openRedisCheck(d as never, { connectionId: 'c1', database: 0, keys });
    expect(String(mutate.mock.calls[0]?.[0]['text']).split('\n\n')).toHaveLength(10);
    // The title counts the keys the draft holds.
    expect(mutate.mock.calls[0]?.[0]['title']).toBe('Check k0 and 9 more');
    expect(d.toast.info).toHaveBeenCalledWith('Showing the first 10 of 12 keys.');
    const none = deps();
    expect(
      await openRedisCheck(none.deps as never, { connectionId: 'c1', database: 0, keys: [] })
    ).toBeNull();
    expect(none.mutate).not.toHaveBeenCalled();
    expect(none.deps.toast.info).toHaveBeenCalledWith(NO_CHECK_KEYS_TEXT);
  });

  it('the title shows a key as the key list does, cut at 40 characters', () => {
    expect(checkTitleOf([key('café')])).toBe('Check café');
    expect(checkTitleOf([{ key: Uint8Array.from([0x61, 0xff]), family: null }])).toBe(
      'Check a\\xff'
    );
    expect(checkTitleOf([key('x'.repeat(60))])).toBe(`Check ${'x'.repeat(40)}…`);
    expect(checkTitleOf([key('')])).toBe('Check ""');
  });
});
