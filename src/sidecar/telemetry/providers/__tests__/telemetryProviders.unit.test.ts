import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { MixpanelProvider } from '@sidecar/telemetry/providers/mixpanelProvider';
import { NoopProvider } from '@sidecar/telemetry/providers/noopProvider';

/**
 * The two telemetry providers. `MixpanelProvider` is the one place in the app where a raw device
 * ID could physically leave the machine.
 *
 * `.wiki/guides/telemetry-tracking.md` makes two promises about this class: the device ID is
 * hashed one way before it is sent, and telemetry never breaks the app. Both are enforced here:
 * `identify`'s hash and `track`'s `distinct_id` are the whole privacy boundary, and every call is
 * wrapped in a `try` whose only job is to swallow.
 *
 * The client is injected into the private field rather than built by `init`, because a real one
 * POSTs to Mixpanel, and a test that makes that call sends telemetry.
 */

const HASH = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 32);
const DEVICE_ID = 'device-abcdef-123456';

interface Recorded {
  peopleSet: Array<[string, Record<string, unknown>]>;
  tracked: Array<[string, Record<string, unknown>]>;
}

function withFakeClient(options: { throws?: boolean } = {}) {
  const provider = new MixpanelProvider();
  const recorded: Recorded = { peopleSet: [], tracked: [] };
  const boom = () => {
    throw new Error('mixpanel exploded');
  };
  (provider as unknown as { client: unknown }).client = {
    people: {
      set: options.throws
        ? boom
        : (id: string, props: Record<string, unknown>) => recorded.peopleSet.push([id, props])
    },
    track: options.throws
      ? boom
      : (event: string, props: Record<string, unknown>) => recorded.tracked.push([event, props])
  };
  return { provider, recorded };
}

describe('MixpanelProvider — the privacy boundary', () => {
  it('sends a one-way hash of the device ID, never the ID itself', () => {
    const { provider, recorded } = withFakeClient();

    provider.identify(DEVICE_ID, { plan: 'free' });

    expect(recorded.peopleSet).toHaveLength(1);
    const [id, props] = recorded.peopleSet[0]!;
    expect(id).toBe(HASH(DEVICE_ID));
    expect(id).not.toContain(DEVICE_ID);
    expect(id).toHaveLength(32);
    // The name shown in Mixpanel is the hash too, not a friendlier form of the real id.
    expect(props).toEqual({ $name: HASH(DEVICE_ID), plan: 'free' });
    expect(JSON.stringify(recorded.peopleSet)).not.toContain(DEVICE_ID);
  });

  it('carries the same hash onto every tracked event', () => {
    const { provider, recorded } = withFakeClient();

    provider.identify(DEVICE_ID);
    provider.track('query:executed', { duration_bucket: '<100ms' });

    expect(recorded.tracked).toEqual([
      ['query:executed', { distinct_id: HASH(DEVICE_ID), duration_bucket: '<100ms' }]
    ]);
  });

  it('lets an event property override nothing that identifies the machine', () => {
    // `distinct_id` is written first and the properties spread after it, so a caller COULD
    // overwrite it. Pinned because the day one does, the hash stops being the only identifier.
    const { provider, recorded } = withFakeClient();
    provider.identify(DEVICE_ID);
    provider.track('theme:changed', { distinct_id: 'injected' } as never);
    expect(recorded.tracked[0]![1]['distinct_id']).toBe('injected');
  });

  it('tracks with a null distinct_id when identify was never called', () => {
    const { provider, recorded } = withFakeClient();
    provider.track('app:started');
    expect(recorded.tracked).toEqual([['app:started', { distinct_id: null }]]);
  });
});

describe('MixpanelProvider — telemetry never breaks the app', () => {
  it('does nothing at all before init', () => {
    const provider = new MixpanelProvider();
    // No client, so both are no-ops rather than a crash on `this.client.people`.
    provider.identify(DEVICE_ID);
    provider.track('app:started');
  });

  it('leaves the client null when the SDK refuses the token', () => {
    // An unbaked `MIXPANEL_TOKEN` falls back to `''`, which the SDK rejects. That has to
    // disable telemetry, not take the sidecar down at boot.
    const provider = new MixpanelProvider();
    provider.init('');
    expect((provider as unknown as { client: unknown }).client).toBeNull();
    provider.identify(DEVICE_ID);
    provider.track('app:started');
  });

  it('swallows a throwing client on both paths', () => {
    const { provider } = withFakeClient({ throws: true });
    provider.identify(DEVICE_ID);
    provider.track('query:failed', { error_category: 'timeout' });
  });

  it('has no flush to do, and says so by resolving', async () => {
    const { provider } = withFakeClient();
    await provider.flush();
  });

  it('goes quiet after shutdown, forgetting the device it had identified', async () => {
    const { provider, recorded } = withFakeClient();
    provider.identify(DEVICE_ID);
    await provider.shutdown();

    provider.track('app:shutdown');
    provider.identify(DEVICE_ID);

    expect(recorded.tracked).toEqual([]);
    expect(recorded.peopleSet).toHaveLength(1); // only the one from before shutdown
    expect((provider as unknown as { deviceId: unknown }).deviceId).toBeNull();
  });
});

/**
 * The provider the service installs when telemetry is off or no token was baked in, which is
 * every development build and every user who opted out. It accepts the same calls and does
 * nothing, so a caller never has to ask which provider it holds.
 */
describe('NoopProvider', () => {
  it('accepts every call on the provider interface and does nothing', async () => {
    const provider = new NoopProvider();
    provider.init();
    provider.identify();
    provider.track();
    await provider.flush();
    await provider.shutdown();
  });

  it('stays silent after shutdown, where a real provider would have torn its client down', async () => {
    const provider = new NoopProvider();
    await provider.shutdown();
    provider.track();
    provider.identify();
    await provider.flush();
  });
});
