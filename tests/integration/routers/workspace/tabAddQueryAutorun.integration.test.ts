import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { subscribe } from '@sidecar/platform/eventBus';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * `tab.addQuery` keeps the caller's `autorun`. Its input is a plain `z.object`, which drops a key
 * it does not declare. Without the declared key, the push never carries `autorun` and a collection
 * a detached window's palette opens does not run on open in the main window. No route of a real
 * sidecar is reached by the palette's own test, which mocks the client.
 */
let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`tab-autorun-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

describe('tab.addQuery and autorun', () => {
  it('the push carries autorun when the caller sends it, and none when it does not', async () => {
    const connectionId = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    const payloads: Record<string, unknown>[] = [];
    const stop = subscribe((event) => {
      if (event.type === 'workspace:tab-added') payloads.push(event.payload as never);
    });
    const tab = { connectionId, dbName: 'shop', code: 'db.x.find()', title: 'x' };
    try {
      await app.caller.tab.addQuery({ ...tab, panelId: app.defaultPanelId, autorun: true });
      await app.caller.tab.addQuery({ ...tab, panelId: app.defaultPanelId });
    } finally {
      stop();
    }
    expect(payloads[0]).toMatchObject({ source: 'user', autorun: true });
    // The push goes to the windows over the event stream, which drops an `undefined` value.
    expect(payloads[1]).toMatchObject({ source: 'user' });
    expect(payloads[1]?.['autorun']).toBeUndefined();
  });
});
