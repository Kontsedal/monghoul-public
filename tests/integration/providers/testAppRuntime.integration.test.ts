import { describe, expect, it, spyOn } from 'bun:test';
import { createTestApp } from '@tests/helpers/testApp';

/**
 * The test app's own provider runtime: it builds and disposes one per app. In the integration suite
 * because it builds the whole app. No module getter reaches it.
 */
describe('the test app runtime', () => {
  it('a test app disposes its runtime at cleanup', async () => {
    const app = await createTestApp('provider-runtime-harness');
    const disposed = spyOn(app.runtime, 'dispose');

    await app.cleanup();

    expect(disposed).toHaveBeenCalledTimes(1);
  });
});
