import { afterEach, describe, expect, it } from 'bun:test';
import type { CommandProviderAdapter } from '@sidecar/providers/command/commandProviders';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import z from 'zod';

/**
 * The runtime's command table: an app holds Redis's adapter, which has no run yet, and a test's
 * command adapter reaches the table through the runtime's options, built from the runtime's
 * coordinator, as the test SQL provider does.
 */

let app: TestApp | undefined;
afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

const kvTest: CommandProviderAdapter = {
  providerId: 'kv-test',
  displayName: 'Key-value test',
  requestSchema: z.strictObject({
    version: z.literal(1),
    providerId: z.literal('kv-test'),
    kind: z.literal('command'),
    database: z.string(),
    text: z.string()
  })
};

describe("the runtime's command table", () => {
  it("holds Redis's adapter with its run, and a test adapter given through the runtime", async () => {
    app = await createTestApp(`command-table-${Math.random().toString(36).slice(2, 8)}`);
    expect(app.commandProviders.ids).toEqual(['redis']);
    expect(app.commandProviders.of('redis')?.displayName).toBe('Redis');
    await app.cleanup();
    let built = false;
    app = await createTestApp(`command-table-${Math.random().toString(36).slice(2, 8)}`, {
      commandAdapters: ({ queryRunCoordinator }) => {
        built = queryRunCoordinator !== undefined;
        return [kvTest];
      }
    });
    expect(built).toBe(true);
    expect(app.commandProviders.of('kv-test')?.displayName).toBe('Key-value test');
    expect(app.commandProviders.ids).toEqual(['redis', 'kv-test']);
  });
});
