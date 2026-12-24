import { afterEach, describe, expect, it } from 'bun:test';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/** `system.remoteImage`: a Markdown preview's Load button. The route passes the address through. */

let app: TestApp | null = null;
afterEach(() => {
  app?.cleanup();
  app = null;
});

describe('system.remoteImage', () => {
  it('answers what the image reader answered, and refuses an address past 2048 characters', async () => {
    const asked: string[] = [];
    app = await createTestApp(`remote-image-${Math.random().toString(36).slice(2, 8)}`, {
      fetchImage: async (url) => {
        asked.push(url);
        return { dataUrl: 'data:image/png;base64,AA==' };
      }
    });

    expect(await app.caller.system.remoteImage({ url: 'https://example.com/a.png' })).toEqual({
      dataUrl: 'data:image/png;base64,AA=='
    });
    expect(asked).toEqual(['https://example.com/a.png']);
    const refused = await rejection(
      app.caller.system.remoteImage({ url: `https://example.com/${'a'.repeat(2048)}` })
    );
    expect(refused.message).toContain('2048');
  });
});
