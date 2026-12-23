import { afterEach, describe, expect, it } from 'bun:test';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * `system.releasesSince`: the renderer's one way to the release notes. The sidecar reads them;
 * the route passes the version through and answers what the reader found.
 */

let app: TestApp | null = null;
afterEach(() => {
  app?.cleanup();
  app = null;
});

describe('system.releasesSince', () => {
  it('answers the releases the sidecar read, down to the version asked', async () => {
    const asked: string[] = [];
    app = await createTestApp(`releases-${Math.random().toString(36).slice(2, 8)}`, {
      readReleases: async (from) => {
        asked.push(from);
        return [{ version: '2.4.0', body: 'Monghoul 2.4.0' }];
      }
    });

    expect(await app.caller.system.releasesSince({ from: '2.3.0' })).toEqual([
      { version: '2.4.0', body: 'Monghoul 2.4.0' }
    ]);
    expect(asked).toEqual(['2.3.0']);
  });

  it('answers null when the read failed, and refuses a version that is not one', async () => {
    app = await createTestApp(`releases-${Math.random().toString(36).slice(2, 8)}`, {
      readReleases: async () => null
    });
    expect(await app.caller.system.releasesSince({ from: '2.3.0' })).toBeNull();
    const refused = await rejection(app.caller.system.releasesSince({ from: 'x'.repeat(100) }));
    expect(refused.message).toContain('64');
  });
});
