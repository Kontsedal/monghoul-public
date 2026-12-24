import { describe, expect, it } from 'bun:test';
import { type CdpClient, CdpPage } from '../cdp';

describe('CdpPage.open', () => {
  it('pins the time zone and the colour scheme, so a capture is the same on every machine', async () => {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const client = {
      send: async (method: string, params: Record<string, unknown> = {}) => {
        sent.push({ method, params });
        return { targetId: 'target', sessionId: 'session' };
      }
    } as unknown as CdpClient;

    await CdpPage.open(client);

    expect(sent).toContainEqual({
      method: 'Emulation.setTimezoneOverride',
      params: { timezoneId: 'UTC' }
    });
    expect(sent).toContainEqual({
      method: 'Emulation.setEmulatedMedia',
      params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
    });
  });
});
