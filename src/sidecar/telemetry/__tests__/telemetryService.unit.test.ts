import { beforeEach, describe, expect, it } from 'bun:test';
import { NoopProvider } from '@sidecar/telemetry/providers/noopProvider';
import type { TelemetryDeps } from '@sidecar/telemetry/telemetryService';
import { getTelemetry, TelemetryService } from '@sidecar/telemetry/telemetryService';
import type { TelemetryProvider } from '@sidecar/telemetry/types';

/**
 * Telemetry is opt-in, and the opt-in is enforced in one place: the two-flag guard at the top of
 * `track` and `identify` (`initialized && enabled`). So the tests that matter try to get an event
 * out of a service the user never consented to: before `init`, after `setEnabled(false)`, after
 * `shutdown`, and on failure paths where an exception could leave a flag half-set.
 *
 * The provider is a recording stub rather than Mixpanel. Each test asserts whether a call reached
 * the provider AT ALL, since that is the moment data would leave the machine.
 */

/** Records every provider call so a test can assert on what would have left the process. */
function recordingProvider() {
  const calls = {
    init: [] as string[],
    identify: [] as Array<{ id: string; props?: Record<string, unknown> }>,
    track: [] as Array<{ event: string; props?: Record<string, unknown> }>,
    flush: 0,
    shutdown: 0
  };
  const provider: TelemetryProvider = {
    init: (token) => {
      calls.init.push(token);
    },
    identify: (id, props) => {
      calls.identify.push({ id, props });
    },
    track: (event, props) => {
      calls.track.push({ event, props });
    },
    flush: async () => {
      calls.flush++;
    },
    shutdown: async () => {
      calls.shutdown++;
    }
  };
  return { calls, provider };
}

/**
 * A stateful deps double. `enabled` is the persisted preference, so `setTelemetryEnabled` and
 * `isTelemetryEnabled` agree with each other the way `uiStateModel` does in the real app. That
 * matters for `setEnabled`, which re-reads the preference through `init`.
 */
function makeDeps(overrides: Partial<TelemetryDeps> & { enabled?: boolean } = {}) {
  const state = { enabled: overrides.enabled ?? true };
  const deps: TelemetryDeps = {
    getDeviceId: async () => 'device-id',
    ensureDeviceId: async () => 'ensured-device-id',
    getFingerprint: () => 'fingerprint-abc',
    isTelemetryEnabled: async () => state.enabled,
    setTelemetryEnabled: async (v) => {
      state.enabled = v;
    },
    getAppVersion: () => '1.8.3',
    getDistributionChannel: () => 'deb',
    ...overrides
  };
  return { deps, state };
}

/**
 * The constructor swaps in the real provider based on config, so a test that wants to observe
 * calls has to reach past it. Assigning the private field is deliberate: the alternative is
 * standing up a real MixpanelProvider and intercepting the network, which would test Mixpanel.
 */
function serviceWith(provider: TelemetryProvider, deps: TelemetryDeps) {
  const service = new TelemetryService({ token: '' }, deps);
  (service as unknown as { provider: TelemetryProvider }).provider = provider;
  return service;
}

describe('TelemetryService', () => {
  let rec: ReturnType<typeof recordingProvider>;

  beforeEach(() => {
    rec = recordingProvider();
  });

  describe('provider selection', () => {
    it('uses the no-op provider when no token is configured', () => {
      const { deps } = makeDeps();
      const service = new TelemetryService({ token: '' }, deps);

      expect((service as unknown as { provider: unknown }).provider).toBeInstanceOf(NoopProvider);
    });

    it('uses the no-op provider when the provider is explicitly noop', () => {
      const { deps } = makeDeps();
      const service = new TelemetryService({ token: 'tok', provider: 'noop' }, deps);

      expect((service as unknown as { provider: unknown }).provider).toBeInstanceOf(NoopProvider);
    });
  });

  describe('the opt-in gate', () => {
    /** The most important assertion in the file: no consent read yet means nothing goes out. */
    it('sends nothing before init', () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);

      service.track('query:executed', { rows: 5 });

      expect(rec.calls.track).toEqual([]);
    });

    it('sends nothing when the user has opted out', async () => {
      const { deps } = makeDeps({ enabled: false });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      service.track('query:executed');

      expect(rec.calls.track).toEqual([]);
      expect(rec.calls.identify).toEqual([]);
      expect(service.isEnabled()).toBe(false);
    });

    it('sends once the user has opted in and init has run', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      service.track('query:executed');

      expect(rec.calls.track).toHaveLength(1);
      expect(rec.calls.track[0]!.event).toBe('query:executed');
    });

    /**
     * `init` reads the preference itself rather than trusting a caller, so a service constructed
     * while opted out cannot be talked into sending by calling `init` twice.
     */
    it('stays silent across repeated init calls while opted out', async () => {
      const { deps } = makeDeps({ enabled: false });
      const service = serviceWith(rec.provider, deps);

      await service.init();
      await service.init();
      service.track('query:executed');

      expect(rec.calls.track).toEqual([]);
    });

    /**
     * A deps failure must fail CLOSED. If `isTelemetryEnabled` throws, the catch leaves both
     * flags at their initial `false` — consent is never assumed from an error.
     */
    it('fails closed when the consent read throws', async () => {
      const { deps } = makeDeps({
        isTelemetryEnabled: async () => {
          throw new Error('db is locked');
        }
      });
      const service = serviceWith(rec.provider, deps);

      await service.init();
      service.track('query:executed');

      expect(service.isEnabled()).toBe(false);
      expect(rec.calls.track).toEqual([]);
      expect(rec.calls.identify).toEqual([]);
    });

    it('fails closed when the identify during init throws', async () => {
      const { deps } = makeDeps({ enabled: true });
      const throwing: TelemetryProvider = {
        ...rec.provider,
        identify: () => {
          throw new Error('provider exploded');
        }
      };
      const service = serviceWith(throwing, deps);

      await service.init();
      service.track('query:executed');

      expect(rec.calls.track).toEqual([]);
    });
  });

  describe('init', () => {
    it('identifies by hardware fingerprint when one is available', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);

      await service.init();

      expect(rec.calls.identify).toHaveLength(1);
      expect(rec.calls.identify[0]!.id).toBe('fingerprint-abc');
    });

    /** Dev mode has no fingerprint; the stored device id is the fallback identity. */
    it('falls back to the stored device id when the fingerprint is empty', async () => {
      const { deps } = makeDeps({ enabled: true, getFingerprint: () => '' });
      const service = serviceWith(rec.provider, deps);

      await service.init();

      expect(rec.calls.identify[0]!.id).toBe('ensured-device-id');
    });

    it('attaches the app version and distribution channel to the identity', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);

      await service.init();

      expect(rec.calls.identify[0]!.props).toMatchObject({
        app_version: '1.8.3',
        distribution_channel: 'deb'
      });
    });
  });

  describe('distribution_channel', () => {
    it('is on every event', async () => {
      const { deps } = makeDeps({ enabled: true, getDistributionChannel: () => 'snap' });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      service.track('query:executed');

      expect(rec.calls.track[0]!.props).toMatchObject({ distribution_channel: 'snap' });
    });

    it('is on the people profile at init', async () => {
      const { deps } = makeDeps({ enabled: true, getDistributionChannel: () => 'appimage' });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      expect(rec.calls.identify).toHaveLength(1);
      expect(rec.calls.identify[0]!.props).toMatchObject({ distribution_channel: 'appimage' });
    });
  });

  describe('track', () => {
    async function enabledService() {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();
      return service;
    }

    it('attaches the default context to every event', async () => {
      const service = await enabledService();

      service.track('query:executed');

      expect(rec.calls.track[0]!.props).toMatchObject({
        app_version: '1.8.3',
        session_id: service.getSessionId()
      });
    });

    it('merges the caller properties over the defaults', async () => {
      const service = await enabledService();

      service.track('query:executed', { duration_bucket: '<100ms', app_version: 'overridden' });

      expect(rec.calls.track[0]!.props).toMatchObject({
        duration_bucket: '<100ms',
        app_version: 'overridden'
      });
    });

    it('uses one stable session id across events', async () => {
      const service = await enabledService();

      service.track('a');
      service.track('b');

      expect(rec.calls.track[0]!.props!['session_id']).toBe(
        rec.calls.track[1]!.props!['session_id'] as string
      );
    });

    /** Telemetry must never be able to break the feature that emitted it. */
    it('swallows a provider failure instead of propagating it to the caller', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(
        {
          ...rec.provider,
          track: () => {
            throw new Error('network down');
          }
        },
        deps
      );
      await service.init();

      expect(() => service.track('query:executed')).not.toThrow();
    });
  });

  describe('setEnabled', () => {
    it('persists the preference through deps', async () => {
      const { deps, state } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.setEnabled(false);

      expect(state.enabled).toBe(false);
      expect(service.isEnabled()).toBe(false);
    });

    it('stops sending immediately on opt-out', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.setEnabled(false);
      service.track('query:executed');

      expect(rec.calls.track).toEqual([]);
    });

    /** Opting in from a cold start has to run `init`, or the identity is never established. */
    it('initialises on the first opt-in', async () => {
      const { deps } = makeDeps({ enabled: false });
      const service = serviceWith(rec.provider, deps);
      await service.init();
      expect(rec.calls.identify).toEqual([]);

      await service.setEnabled(true);
      service.track('query:executed');

      expect(rec.calls.identify).toHaveLength(1);
      expect(rec.calls.track).toHaveLength(1);
    });

    it('does not re-identify when it was already initialised', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.setEnabled(false);
      await service.setEnabled(true);

      expect(rec.calls.identify).toHaveLength(1);
      service.track('query:executed');
      expect(rec.calls.track).toHaveLength(1);
    });

    /**
     * The opt-out/opt-in round trip, end to end. This is the sequence the settings toggle drives,
     * and the property that matters is that nothing leaks in the middle of it.
     */
    it('survives an off/on/off cycle without leaking an event', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.setEnabled(false);
      service.track('while-off-1');
      await service.setEnabled(true);
      service.track('while-on');
      await service.setEnabled(false);
      service.track('while-off-2');

      expect(rec.calls.track.map((c) => c.event)).toEqual(['while-on']);
    });
  });

  describe('shutdown', () => {
    /**
     * A send at exit races the process ending, so `shutdown` sends nothing. `markSessionEnded`
     * writes the facts to `ui_state` and the next boot reports them, which also makes a crash
     * visible: a session record left open never reached this method. See
     * `uiStateRepository.recordLaunch`.
     */
    it('sends nothing, because a send at exit cannot be relied on', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.shutdown();

      expect(rec.calls.track).toEqual([]);
    });

    it('sends nothing on shutdown when the user opted out', async () => {
      const { deps } = makeDeps({ enabled: false });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.shutdown();

      expect(rec.calls.track).toEqual([]);
    });

    it('flushes and shuts the provider down either way', async () => {
      const { deps } = makeDeps({ enabled: false });
      const service = serviceWith(rec.provider, deps);
      await service.init();

      await service.shutdown();

      expect(rec.calls.flush).toBe(1);
      expect(rec.calls.shutdown).toBe(1);
    });

    it('sends nothing after shutdown', async () => {
      const { deps } = makeDeps({ enabled: true });
      const service = serviceWith(rec.provider, deps);
      await service.init();
      await service.shutdown();
      rec.calls.track.length = 0;

      service.track('too-late');

      expect(rec.calls.track).toEqual([]);
    });
  });

  /**
   * `_instance` is a module-global that EVERY constructor overwrites, so `getTelemetry()` answers
   * with the most recently constructed service, process-wide. This is load-bearing in two
   * directions: the routers call `getTelemetry()` with no injection, and anyone who constructs a
   * second service silently repoints every one of those call sites.
   */
  describe('getTelemetry', () => {
    it('adopts the most recently constructed service', () => {
      const { deps } = makeDeps();
      const first = new TelemetryService({ token: '' }, deps);
      expect(getTelemetry()).toBe(first);

      const second = new TelemetryService({ token: '' }, deps);

      expect(getTelemetry()).toBe(second);
      expect(getTelemetry()).not.toBe(first);
    });

    /**
     * Why a bare `getTelemetry()` is safe anywhere: whatever it hands back, tracking through it
     * cannot throw and cannot send without consent. That holds for the lazily built fallback stub
     * (no token, every dep inert) and for a real service that has not opted in. The assertion
     * exercises the second, since a service constructed earlier in this file already owns the
     * singleton.
     */
    it('hands back something that never throws and never sends unbidden', async () => {
      const { deps } = makeDeps({ enabled: false });
      const owner = serviceWith(rec.provider, deps);
      await owner.init();

      const service = getTelemetry();

      expect(service).toBe(owner);
      expect(() => service.track('anything')).not.toThrow();
      expect(service.isEnabled()).toBe(false);
      expect(rec.calls.track).toEqual([]);
    });
  });
});
